"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScanAnswer, ScanKind } from "@/lib/ticket-scan";
import type { CheckinAnswer, CheckinGuest } from "@/lib/ticket-checkin";

// Scan a guest's ticket (a guide's request, 29 Dec 2026). The camera opens as the page does;
// the first barcode it reads is looked up and the answer fills the screen in large type:
// your guest, another guide's (and whose), or nobody's yet. A number or a name can be typed
// instead, and a phone whose browser gives no live camera takes a photo.
//
// On a job sheet (`job`) it is the check-in: it opens over the sheet, the server checks the
// ticket against that departure (lib/ticket-checkin), a one-guest ticket is checked in and a
// group asks how many came, then it closes and the sheet's list shows the tick.
// In the look of www.folkpaths.com (owner, 29 Dec 2026) — globals.css `.scan`.

type Read = (src: HTMLVideoElement | HTMLCanvasElement) => Promise<string | null>;
type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue?: string }[]> };
type DetectorClass = { new (o: { formats: string[] }): Detector; getSupportedFormats: () => Promise<string[]> };

const LOOK: Record<ScanKind, { tone: "ok" | "no" | "wait"; head: string }> = {
  MINE: { tone: "ok", head: "ลูกค้าของคุณ" },
  OTHER: { tone: "no", head: "ไม่ใช่ลูกค้าของคุณ" },
  ASSIGNED: { tone: "ok", head: "มีไกด์แล้ว" },
  WAITING: { tone: "wait", head: "ยังไม่ได้ Assign ให้ใคร" },
  OTHER_DAY: { tone: "wait", head: "ไม่ใช่วันนี้" },
  CANCELLED: { tone: "no", head: "บุ๊คกิ้งนี้ยกเลิกแล้ว" },
};
const bkkClock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });
/** How long the green "checked in" stays up before the scanner closes itself. */
const CLOSE_AFTER_MS = 1600;
export type ScanJob = { date: string; slotIdx: number };
export type ScanCheckedIn = { bookingNo: string; arrivedAt: string; noShowChanged: boolean };
const thaiDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short" });

/** The phone's own barcode reader where it has one (Android); else ours (lib/barcode-decode). */
async function ownReader(): Promise<Read> {
  const { decodeLuma, lumaOf } = await import("@/lib/barcode-decode");
  const canvas = document.createElement("canvas");
  // A striped barcode held at arm's length needs the detail a smaller picture loses, and each
  // size reads some that the other misses: a photo is tried at both, video frames take turns.
  const sizes = [1280, 1920];
  let turn = 0;
  const readAt = (src: HTMLVideoElement | HTMLCanvasElement, longest: number): string | null => {
    const w = src instanceof HTMLVideoElement ? src.videoWidth : src.width;
    const h = src instanceof HTMLVideoElement ? src.videoHeight : src.height;
    if (!w || !h) return null;
    const scale = Math.min(1, longest / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return decodeLuma(lumaOf(px.data, px.width, px.height), px.width, px.height);
  };
  return async (src) => src instanceof HTMLVideoElement ? readAt(src, sizes[turn++ % 2]) : readAt(src, sizes[0]) ?? readAt(src, sizes[1]);
}
async function phoneReader(): Promise<Read | null> {
  const BD = (window as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (!BD) return null;
  try {
    const formats = await BD.getSupportedFormats();
    if (!formats.length) return null;
    const detector = new BD({ formats });
    return async (src) => (await detector.detect(src))[0]?.rawValue?.trim() || null;
  } catch {
    return null;
  }
}

type Tone = "ok" | "no" | "wait" | "again" | "none";
const MARK: Record<Tone, string> = {
  ok: "M5 12.5l4.5 4.5L19 7.5", no: "M7 7l10 10M17 7L7 17", wait: "M12 6.5v7M12 17.4v.1",
  again: "M12 7v5.3l3.4 2", none: "M9.2 9.3a2.9 2.9 0 1 1 4.2 2.6c-.9.5-1.4 1-1.4 2M12 17.4v.1",
};
/** The answer in one glance: a mark as well as a colour, for a bright street and colour-blind eyes. */
function Head({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <div className="scan-head">
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d={MARK[tone]} /></svg>
      <span>{children}</span>
    </div>
  );
}

export default function TicketScanner({ home, job, onClose, onArrived }: { home?: string; job?: ScanJob; onClose?: () => void; onArrived?: (c: ScanCheckedIn) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const run = useRef(0); // each camera start gets a number; a newer one ends the older loop
  const [cam, setCam] = useState<"starting" | "on" | "off">("starting");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ read: string; answers: ScanAnswer[] } | null>(null);
  const [note, setNote] = useState("");
  const [q, setQ] = useState("");
  // On a job sheet: what the server decided about the last ticket, and the count being confirmed.
  const [checkin, setCheckin] = useState<{ read: string; typed: boolean; answer: CheckinAnswer } | null>(null);
  const [present, setPresent] = useState(1);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The sheet re-renders as ticks land; the camera must not restart with it, so what the
  // sheet passes in is read through a ref and only the departure itself is a dependency.
  const cb = useRef({ onClose, onArrived });
  cb.current = { onClose, onArrived };
  const jobDate = job?.date ?? null, jobSlot = job?.slotIdx ?? null;
  useEffect(() => () => { if (closing.current) clearTimeout(closing.current); }, []);

  const stop = useCallback(() => {
    run.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const ask = useCallback(async (text: string, typed: boolean, presentPax?: number) => {
    stop();
    setBusy(true); setNote(""); setCam("starting");
    if (jobDate !== null && jobSlot !== null) {
      try {
        const res = await fetch("/api/jobsheet/guest-checkin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: jobDate, slotIdx: jobSlot, text, method: typed ? "typed" : "scan", ...(presentPax ? { presentPax } : {}) }) });
        // fetch resolves on a refusal and follows a sign-in redirect: only a real answer counts.
        const d = res.ok && (res.headers.get("content-type") ?? "").includes("json") ? await res.json().catch(() => null) : null;
        const answer = d?.ok ? (d.answer as CheckinAnswer) : null;
        if (!answer?.kind) {
          setNote(res.status === 429 ? "สแกนถี่เกินไป รอสักครู่แล้วลองใหม่" : res.status === 401 || res.redirected ? "หมดเวลาเข้าระบบ เข้าสู่ระบบใหม่อีกครั้ง" : res.status === 404 ? "งานนี้ไม่อยู่ในตารางของคุณแล้ว" : "ยังไม่ได้เช็กอิน — ลองอีกครั้ง");
          setCheckin(null); setCam("off");
          return;
        }
        setCheckin({ read: text, typed, answer });
        if (answer.kind === "CONFIRM") setPresent(Math.max(1, answer.guest.pax));
        if ((answer.kind === "CHECKED_IN" || answer.kind === "ALREADY") && answer.guest.arrivedAt) {
          cb.current.onArrived?.({ bookingNo: answer.guest.bookingNo, arrivedAt: answer.guest.arrivedAt, noShowChanged: answer.kind === "CHECKED_IN" && answer.noShowPax > 0 && answer.partialSaved });
        }
        // Checked in: the green stays a moment, then the sheet is back, ready for the next guest.
        if (answer.kind === "CHECKED_IN") closing.current = setTimeout(() => cb.current.onClose?.(), CLOSE_AFTER_MS);
        try { navigator.vibrate?.(answer.kind === "CHECKED_IN" ? 60 : [40, 60, 40]); } catch { /* not every phone vibrates */ }
      } catch {
        // No answer at all: nothing was confirmed, and the screen must not look as if it was.
        setNote("เน็ตหลุด ยังไม่ได้เช็กอิน — ลองอีกครั้ง หรือติ๊ก “มาแล้ว” ในรายชื่อ");
        setCheckin(null); setCam("off");
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const res = await fetch("/api/scan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, typed }) });
      // fetch resolves on a refusal and follows a sign-in redirect: only a real answer counts.
      const d = res.ok && (res.headers.get("content-type") ?? "").includes("json") ? await res.json().catch(() => null) : null;
      if (!d || !Array.isArray(d.answers)) {
        setNote(res.status === 429 ? "สแกนถี่เกินไป รอสักครู่แล้วลองใหม่" : res.status === 401 || res.redirected ? "หมดเวลาเข้าระบบ เข้าสู่ระบบใหม่อีกครั้ง" : "ค้นหาไม่สำเร็จ ลองอีกครั้ง");
        setResult(null); setCam("off");
        return;
      }
      setResult({ read: text, answers: d.answers });
      try { navigator.vibrate?.(60); } catch { /* not every phone vibrates */ }
    } catch {
      setNote("เน็ตหลุด ลองอีกครั้ง");
      setResult(null); setCam("off");
    } finally {
      setBusy(false);
    }
  }, [stop, jobDate, jobSlot]);

  const start = useCallback(async () => {
    stop();
    const mine = run.current;
    if (closing.current) { clearTimeout(closing.current); closing.current = null; }
    setResult(null); setCheckin(null); setNote(""); setCam("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera here");
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      if (mine !== run.current) { s.getTracks().forEach((t) => t.stop()); return; }
      stream.current = s;
      s.getVideoTracks()[0]?.addEventListener("ended", () => { if (mine === run.current) setCam("off"); });
      const v = video.current;
      if (!v) throw new Error("no video");
      v.srcObject = s;
      await v.play();
      if (mine !== run.current) return;
      setCam("on");
      let read = (await phoneReader()) ?? (await ownReader());
      let failures = 0;
      const tick = async () => {
        if (mine !== run.current) return;
        let text: string | null = null;
        try { text = await read(v); } catch {
          // The phone's reader can refuse (no service on this device): ours takes over.
          if (++failures === 3) read = await ownReader();
        }
        if (mine !== run.current) return;
        if (text) void ask(text, false); else setTimeout(tick, 180);
      };
      void tick();
    } catch {
      if (mine === run.current) setCam("off");
    }
  }, [ask, stop]);

  useEffect(() => { void start(); return stop; }, [start, stop]);

  // No live camera (refused, or a browser inside another app): one photo is read instead.
  async function fromPhoto(file: File | undefined) {
    if (!file) return;
    setBusy(true); setNote("");
    let text: string | null = null;
    try {
      const img = new Image();
      img.src = URL.createObjectURL(file);
      await img.decode();
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      const phone = await phoneReader();
      text = phone ? await phone(canvas).catch(() => null) : null;
      if (!text) text = await (await ownReader())(canvas);
    } catch { /* an unreadable file reads as no barcode */ }
    setBusy(false);
    if (text) void ask(text, false); else setNote("อ่านบาร์โค้ดไม่ได้ ถ่ายใหม่ให้ชัด หรือพิมพ์เลขด้านล่าง");
  }

  const typed = q.trim();
  const many = (result?.answers.length ?? 0) > 1;

  const a = checkin?.answer ?? null;
  const guestCard = (g: CheckinGuest, tone: Tone, head: string, kind: string, extra?: React.ReactNode) => {
    const cut = Math.max(0, g.bookingNo.length - 4);
    return (
      <section className={`scan-card ${tone} js-scan-answer`} data-kind={kind}>
        <Head tone={tone}>{head}</Head>
        <div className="scan-body">
          <div className="scan-name">{g.name || "—"}</div>
          <div className="scan-pax">{g.pax} คน · {thaiDay(g.date)} · {g.time}</div>
          {g.bookingNo && <div className="scan-ref">{g.bookingNo.slice(0, cut)}<b>{g.bookingNo.slice(cut)}</b></div>}
          {g.tour && <div className="scan-tour">{g.tour}</div>}
          <div className="scan-ref">ไกด์ <b>{g.guide}</b></div>
          {extra}
        </div>
      </section>
    );
  };

  return (
    <main className={job ? "scan scan-over" : "scan"} role={job ? "dialog" : undefined} aria-modal={job ? true : undefined} aria-label={job ? "สแกนตั๋วลูกค้า" : undefined}>
      <div className="scan-in">
        <div className="scan-top">
          {job ? <button type="button" className="scan-back js-scan-close" onClick={onClose}>‹ กลับ</button> : <a className="scan-back" href={home}>‹ กลับ</a>}
          <h1>{job ? "สแกนเช็กอิน" : "สแกนตั๋วลูกค้า"}</h1>
        </div>

        {a && (
          <div aria-live="assertive">
            {a.kind === "CHECKED_IN" && guestCard(a.guest, "ok", "เช็กอินแล้ว", a.kind, <>
              <div className="scan-who">มา<b>{a.presentPax} คน</b>{a.noShowPax > 0 ? ` · ไม่มา ${a.noShowPax} คน` : ""}</div>
              {a.noShowPax > 0 && !a.partialSaved && <div className="scan-ref js-scan-partial">จำนวนที่ไม่มายังไม่ถูกบันทึก — บันทึกได้หลังทัวร์เริ่ม</div>}
            </>)}
            {a.kind === "CONFIRM" && guestCard(a.guest, "ok", "ลูกค้าของคุณ", a.kind, <>
              {a.guest.pax > 1 && (
                <div className="scan-count">
                  <p>มากี่คน?</p>
                  <button type="button" className="js-scan-less" aria-label="ลดจำนวน" disabled={present <= 1 || busy} onClick={() => setPresent((n) => Math.max(1, n - 1))}>−</button>
                  <output className="js-scan-present" aria-label="จำนวนที่มา">{present}</output><span>/ {a.guest.pax} คน</span>
                  <button type="button" className="js-scan-more" aria-label="เพิ่มจำนวน" disabled={present >= a.guest.pax || busy} onClick={() => setPresent((n) => Math.min(a.guest.pax, n + 1))}>+</button>
                </div>
              )}
              <button type="button" className="scan-btn js-scan-confirm" disabled={busy} onClick={() => void ask(a.guest.bookingNo, !!checkin?.typed, a.guest.pax > 1 ? present : 1)}>{busy ? "กำลังบันทึก…" : `เช็กอิน ${a.guest.pax > 1 ? present : 1} คน`}</button>
            </>)}
            {a.kind === "ALREADY" && guestCard(a.guest, "again", "เช็กอินไปแล้ว", a.kind, <div className="scan-who">เช็กอินครั้งแรกเวลา<b>{a.guest.arrivedAt ? bkkClock(a.guest.arrivedAt) : "—"}</b></div>)}
            {a.kind === "NOT_OPEN" && guestCard(a.guest, "wait", a.why === "closed" ? "ปิดรับเช็กอินแล้ว" : "เช็กอินตัวคุณก่อน", a.kind, <div className="scan-who">{a.why === "closed" ? "เกิน 30 นาทีหลังเวลาเริ่มทัวร์" : "กด Check in ที่จุดนัดพบก่อน แล้วสแกนใหม่"}{a.why === "closed" && <b>แจ้งออฟฟิศ</b>}</div>)}
            {a.kind === "CHOOSE" && (
              <section className="scan-card none js-scan-answer" data-kind={a.kind}>
                <Head tone="none">เลือกลูกค้า</Head>
                <div className="scan-body">
                  {a.guests.map((g) => <button key={g.bookingNo} type="button" className="scan-btn line js-scan-pick" disabled={busy} onClick={() => void ask(g.bookingNo, true)}>{g.name || g.bookingNo} · {g.pax} คน</button>)}
                </div>
              </section>
            )}
            {a.kind === "WRONG" && (
              <section className="scan-card no js-scan-answer" data-kind={a.kind}>
                <Head tone="no">{a.where?.yours ? "ไม่ใช่ลูกค้าของรอบนี้" : "ไม่ใช่ลูกค้าของคุณ"}</Head>
                <div className="scan-body">
                  {a.where && <>
                    <div className="scan-name">{a.where.name || "—"}</div>
                    <div className="scan-pax">{a.where.pax != null ? `${a.where.pax} คน` : ""}{a.where.date ? ` · ${thaiDay(a.where.date)}` : ""}{a.where.time ? ` · ${a.where.time}` : ""}</div>
                    {a.where.tour && <div className="scan-tour">{a.where.tour}</div>}
                  </>}
                  {a.where?.guide ? <div className="scan-who js-scan-guide">แขกของไกด์<b>{a.where.guide}</b></div>
                    : a.where?.yours ? <div className="scan-who js-scan-guide">แขกของคุณ แต่เป็นอีกรอบ<b>{a.where.time ?? "—"}</b></div>
                    : <div className="scan-who">{a.where ? "ยังไม่มีไกด์ หรือไม่ใช่วันนี้" : "ตั๋วนี้เป็นของไกด์คนอื่น หรือของรอบอื่น"}<b>แจ้งออฟฟิศ</b></div>}
                  <div className="scan-ref">ยังไม่ได้เช็กอิน</div>
                </div>
              </section>
            )}
            {a.kind === "CANCELLED" && (
              <section className="scan-card no js-scan-answer" data-kind={a.kind}>
                <Head tone="no">บุ๊คกิ้งนี้ยกเลิกแล้ว</Head>
                <div className="scan-body"><div className="scan-who">ยังไม่ได้เช็กอิน<b>แจ้งออฟฟิศ</b></div></div>
              </section>
            )}
            {a.kind === "UNKNOWN" && (
              <section className="scan-card none js-scan-answer" data-kind={a.kind}>
                <Head tone="none">ไม่พบในระบบ</Head>
                <div className="scan-body">
                  {!checkin?.typed && <div className="scan-ref">อ่านได้ <b>{(checkin?.read ?? "").slice(0, 80)}</b></div>}
                  <div className="scan-who">ยังไม่ได้เช็กอิน — สแกนใหม่ หรือพิมพ์ 4 ตัวท้ายของเลขบุ๊คกิ้ง / ชื่อลูกค้า</div>
                </div>
              </section>
            )}
            {a.kind !== "CHECKED_IN" && <button type="button" className="scan-btn line js-scan-next" disabled={busy} onClick={() => void start()}>สแกนใหม่</button>}
          </div>
        )}

        {!result && !a && (
          <>
            <div className={`scan-cam js-scan-cam${cam === "on" ? " on" : ""}`} hidden={cam === "off"}>
              <video ref={video} playsInline muted autoPlay />
              {cam === "on" && <><div className="scan-aim" aria-hidden="true"><i /><i /></div><p className="scan-hint">วางบาร์โค้ดให้อยู่ในกรอบ</p></>}
            </div>
            {cam === "starting" && <p className="scan-hint">{busy ? "กำลังค้นหา…" : "กำลังเปิดกล้อง…"}</p>}
            {cam === "off" && (
              <>
                {!note && <p className="scan-hint js-scan-nocam">{busy ? "กำลังค้นหา…" : "เปิดกล้องไม่ได้ — อนุญาตให้ใช้กล้อง หรือถ่ายรูปบาร์โค้ดแทน"}</p>}
                <button type="button" className="scan-btn js-scan-retry" disabled={busy} onClick={() => void start()}>เปิดกล้อง</button>
                <label className="scan-btn line">
                  ถ่ายรูปบาร์โค้ด
                  <input id="scan-photo" type="file" accept="image/*" capture="environment" hidden disabled={busy} onChange={(e) => { void fromPhoto(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
              </>
            )}
            {note && <p className="scan-note" role="alert">{note}</p>}
          </>
        )}

        {result && (
          <div className={many ? "scan-many" : undefined} aria-live="polite">
            {result.answers.length === 0 ? (
              <section className="scan-card none js-scan-answer" data-kind="NOT_FOUND">
                <Head tone="none">ไม่พบในระบบ</Head>
                <div className="scan-body">
                  <div className="scan-ref">อ่านได้ <b>{result.read.slice(0, 80)}</b></div>
                  <div className="scan-who">ลองพิมพ์ 4 ตัวท้ายของเลขบุ๊คกิ้ง หรือชื่อลูกค้า<b>แจ้งออฟฟิศ</b></div>
                </div>
              </section>
            ) : result.answers.map((a, i) => {
              const look = LOOK[a.kind];
              const cut = Math.max(0, a.ref.length - 4);
              return (
                <section key={i} className={`scan-card ${look.tone} js-scan-answer`} data-kind={a.kind}>
                  <Head tone={look.tone}>{look.head}</Head>
                  <div className="scan-body">
                    <div className="scan-name">{a.name || "—"}</div>
                    <div className="scan-pax">{a.pax != null ? `${a.pax} คน` : ""}{a.kind === "OTHER_DAY" && a.date ? ` · จองไว้ ${thaiDay(a.date)}` : ""}{a.time ? ` · ${a.time}` : ""}</div>
                    {a.ref && <div className="scan-ref">{a.ref.slice(0, cut)}<b>{a.ref.slice(cut)}</b></div>}
                    {a.tour && <div className="scan-tour">{a.tour}</div>}
                    {a.guide ? <div className="scan-who js-scan-guide">อยู่กับไกด์<b>{a.guide}</b></div>
                      : a.kind !== "MINE" ? <div className="scan-who"><b>แจ้งออฟฟิศ</b></div> : null}
                  </div>
                </section>
              );
            })}
            <button type="button" className="scan-btn js-scan-next" onClick={() => void start()}>สแกนคนต่อไป</button>
          </div>
        )}

        {a?.kind !== "CHECKED_IN" && <><p className="scan-or">{result || a ? "หรือพิมพ์ค้นหา" : "สแกนไม่ได้? พิมพ์แทนได้"}</p>
        <form className="scan-find" onSubmit={(e) => { e.preventDefault(); if (typed.length >= 3 && !busy) void ask(typed, true); }}>
          <input id="scan-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="4 ตัวท้าย หรือชื่อลูกค้า" aria-label="พิมพ์ 4 ตัวท้ายของเลขบุ๊คกิ้ง หรือชื่อลูกค้า" autoComplete="off" autoCapitalize="characters" enterKeyHint="search" maxLength={60} />
          <button type="submit" className="scan-btn line js-scan-find" disabled={typed.length < 3 || busy}>ค้นหา</button>
        </form></>}
      </div>
    </main>
  );
}
