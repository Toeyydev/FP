"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScanAnswer, ScanKind } from "@/lib/ticket-scan";

// Scan a guest's ticket (a guide's request, 29 Dec 2026). The camera opens as the page does;
// the first barcode it reads is looked up and the answer fills the screen in large type:
// your guest, another guide's (and whose), or nobody's yet. A number or a name can be typed
// instead, and a phone whose browser gives no live camera takes a photo.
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
const thaiDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short" });

/** The phone's own barcode reader where it has one (Android); else ours (lib/barcode-decode). */
async function ownReader(): Promise<Read> {
  const { decodeLuma, lumaOf } = await import("@/lib/barcode-decode");
  const canvas = document.createElement("canvas");
  return async (src) => {
    const w = src instanceof HTMLVideoElement ? src.videoWidth : src.width;
    const h = src instanceof HTMLVideoElement ? src.videoHeight : src.height;
    if (!w || !h) return null;
    const scale = Math.min(1, 1000 / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return decodeLuma(lumaOf(px.data, px.width, px.height), px.width, px.height);
  };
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

export default function TicketScanner({ home }: { home: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const run = useRef(0); // each camera start gets a number; a newer one ends the older loop
  const [cam, setCam] = useState<"starting" | "on" | "off">("starting");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ read: string; answers: ScanAnswer[] } | null>(null);
  const [note, setNote] = useState("");
  const [q, setQ] = useState("");

  const stop = useCallback(() => {
    run.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const ask = useCallback(async (text: string, typed: boolean) => {
    stop();
    setBusy(true); setNote(""); setCam("starting");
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
  }, [stop]);

  const start = useCallback(async () => {
    stop();
    const mine = run.current;
    setResult(null); setNote(""); setCam("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera here");
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } }, audio: false });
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
      const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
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

  return (
    <main className="scan">
      <div className="scan-in">
        <div className="scan-top">
          <a className="scan-back" href={home}>‹ กลับ</a>
          <h1>สแกนตั๋วลูกค้า</h1>
        </div>

        {!result && (
          <>
            <div className={`scan-cam js-scan-cam${cam === "on" ? " on" : ""}`} hidden={cam === "off"}>
              <video ref={video} playsInline muted autoPlay />
            </div>
            {cam === "on" && <p className="scan-hint">ส่องบาร์โค้ดของลูกค้า</p>}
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
                <div className="scan-head">ไม่พบในระบบ</div>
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
                  <div className="scan-head">{look.head}</div>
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

        <form className="scan-find" onSubmit={(e) => { e.preventDefault(); if (typed.length >= 3 && !busy) void ask(typed, true); }}>
          <input id="scan-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="พิมพ์ 4 ตัวท้าย หรือชื่อ" aria-label="พิมพ์ 4 ตัวท้ายของเลขบุ๊คกิ้ง หรือชื่อลูกค้า" autoComplete="off" autoCapitalize="characters" enterKeyHint="search" maxLength={60} />
          <button type="submit" className="scan-btn line js-scan-find" disabled={typed.length < 3 || busy}>ค้นหา</button>
        </form>
      </div>
    </main>
  );
}
