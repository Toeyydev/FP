"use client";
import { useEffect, useMemo, useState } from "react";
import { SLOTS } from "@/lib/slots";
import { PAX_PER_GUIDE } from "@/lib/capacity";
import { looksPrivate } from "@/lib/private-tour";
import type { RoundGuide } from "@/lib/round-guides";

// แยกไกด์: some of this job's guests get another guide at the same date and time, with their
// own job sheet (api/bookings/separate). Opens with the private guests ticked — marked so, or
// whose booking says so — and never picks the guide: the operator chooses.
type Row = { name: string; bookingNo: string; bookedPax: number | null };
type Slot = { externalRef: string | null; confirmationCode: string | null; isPrivate?: boolean; specialRequests?: string | null; rateTitle?: string | null; productName?: string | null };
type Guide = { guideId: string; displayName: string };

const dLong = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export default function SeparateGuideDialog({ guideId, guideName, date, slotIdx, tourName, rows, round, onClose, onDone }: {
  guideId: string; guideName: string; date: string; slotIdx: number; tourName: string; rows: Row[]; round: RoundGuide[]; onClose: () => void; onDone: () => void;
}) {
  const movable = useMemo(() => rows.filter((r) => r.bookingNo.trim()), [rows]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [isPrivate, setIsPrivate] = useState(true);
  const [free, setFree] = useState<Guide[] | null>(null);
  const [hints, setHints] = useState<Record<string, "marked" | "text">>({});
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [done, setDone] = useState<null | { toGuideId: string; toGuideName: string; ref: string | null; pax: number; expensesKept: string[] }>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/offers/candidates?date=${date}&slotIdx=${slotIdx}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : { guides: [] }))
      .then((d) => { if (live) setFree(d.guides ?? []); }).catch(() => { if (live) setFree([]); });
    fetch(`/api/bookings?slot=1&date=${date}&slotIdx=${slotIdx}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : { bookings: [] }))
      .then((d) => {
        if (!live) return;
        const h: Record<string, "marked" | "text"> = {};
        for (const r of movable) {
          const b = (d.bookings as Slot[]).find((x) => [x.externalRef, x.confirmationCode].includes(r.bookingNo.trim()));
          if (b?.isPrivate) h[r.bookingNo] = "marked";
          else if (b && looksPrivate(b.specialRequests, b.rateTitle, b.productName)) h[r.bookingNo] = "text";
        }
        setHints(h);
        if (Object.keys(h).length < movable.length) setPicked(new Set(Object.keys(h)));
      }).catch(() => { /* the operator ticks by hand */ });
    return () => { live = false; };
  }, [date, slotIdx, movable]);

  const paxOf = (l: Row[]) => l.reduce((s, r) => s + (r.bookedPax ?? 0), 0);
  const leaving = movable.filter((r) => picked.has(r.bookingNo));
  const pax = paxOf(leaving), stay = paxOf(rows) - pax;
  const others = round.filter((g) => g.guideId !== guideId);
  const target = others.find((g) => g.guideId === to);
  const toName = target?.name ?? free?.find((g) => g.guideId === to)?.displayName ?? "";
  const over = pax + (target?.pax ?? 0) > PAX_PER_GUIDE;
  const toggle = (no: string) => setPicked((p) => { const n = new Set(p); if (n.has(no)) n.delete(no); else n.add(no); return n; });
  const none = leaving.length === rows.length;

  async function submit() {
    // Over the seat cap is the office's call (owner, 25 Dec 2026) — asked once, then sent as such.
    if (over && !confirm(`${toName} จะดูแล ${pax + (target?.pax ?? 0)} pax — เกิน ${PAX_PER_GUIDE} คนต่อไกด์\n\nยืนยันย้ายลูกค้าไปให้ ${toName}?`)) return;
    setBusy(true); setProblems([]);
    try {
      const r = await fetch("/api/bookings/separate", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ guideId, date, slotIdx, refs: leaving.map((x) => x.bookingNo), toGuideId: to, isPrivate, ...(over ? { overCap: true } : {}) }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setProblems(Array.isArray(d.reasons) ? d.reasons : [`ยังไม่ได้แยก (${r.status}) โหลดหน้าใหม่แล้วลองอีกครั้ง`]); return; }
      setDone({ toGuideId: d.toGuideId, toGuideName: d.toGuideName, ref: d.ref, pax: d.pax, expensesKept: d.expensesKept ?? [] });
    } catch { setProblems(["การเชื่อมต่อหลุด โหลดหน้าใหม่เพื่อดูว่าแยกแล้วหรือยัง"]); }
    finally { setBusy(false); }
  }
  const finish = () => { onDone(); onClose(); };

  return (
    <div className="scrim show no-print" onClick={(e) => { if (e.target === e.currentTarget && !busy) (done ? finish() : onClose()); }}>
      <div className="modal js-separate" role="dialog" aria-modal="true" aria-labelledby="sep-h" style={{ width: "min(520px, 100%)" }}>
        <h3 id="sep-h">แยกไกด์ · Separate guide</h3>
        <div className="mctx">{tourName} · {dLong(date)} {SLOTS[slotIdx]?.start} · {guideName}</div>
        {done ? (
          <div className="mbody js-separate-done">
            <div>✓ {done.toGuideName} ดูแล {done.pax} pax{isPrivate ? " (ส่วนตัว)" : ""} · {guideName} เหลือ {stay} pax</div>
            {done.ref && <div>ใบงานใหม่ <b>{done.ref}</b></div>}
            <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>แจ้งไกด์ทั้งสองคนในแอปแล้ว ตรวจค่าไกด์และค่าใช้จ่ายในใบงานใหม่ด้วย</div>
            {done.expensesKept.length > 0 && <div style={{ color: "var(--danger)", fontSize: 13 }}>จำนวนคนในรายการนี้ไม่ได้ปรับให้ ตรวจในใบงานเดิม: {done.expensesKept.join(", ")}</div>}
            <a className="btn sm" href={`/job-sheet?guideId=${encodeURIComponent(done.toGuideId)}&date=${date}&slotIdx=${slotIdx}`}>เปิดใบงานของ {done.toGuideName}</a>
          </div>
        ) : (
          <div className="mbody">
            <div>
              <label className="fl">ลูกค้าที่จะแยกไปหาไกด์อีกคน</label>
              {movable.length ? movable.map((r) => (
                <label key={r.bookingNo} className="js-separate-row">
                  <input type="checkbox" style={{ width: 20, height: 20, flex: "none" }} checked={picked.has(r.bookingNo)} onChange={() => toggle(r.bookingNo)} />
                  <span><b>{r.name || "—"}</b> <span className="muted">· {r.bookedPax ?? "?"} pax · {r.bookingNo}</span>{hints[r.bookingNo] && <> <span className="js-kind private">{hints[r.bookingNo] === "marked" ? "ส่วนตัว" : "น่าจะส่วนตัว"}</span></>}</span>
                </label>
              )) : <div className="muted">ใบงานนี้ไม่มีลูกค้าที่มีเลข booking</div>}
            </div>
            <div>
              <label className="fl">กลุ่มที่แยกออกไปเป็น</label>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
                <label className="js-separate-row"><input type="radio" name="sep-kind" style={{ width: "auto" }} checked={isPrivate} onChange={() => { setIsPrivate(true); if (target) setTo(""); }} />ส่วนตัว (Private)</label>
                <label className="js-separate-row"><input type="radio" name="sep-kind" style={{ width: "auto" }} checked={!isPrivate} onChange={() => setIsPrivate(false)} />Joint group</label>
              </div>
            </div>
            <div>
              <label className="fl" htmlFor="sep-guide">ไกด์ของกลุ่มนี้</label>
              <select id="sep-guide" value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">{free === null ? "กำลังโหลด…" : "เลือกไกด์"}</option>
                {others.length > 0 && <optgroup label="มีงานรอบนี้อยู่แล้ว">{others.map((g) => <option key={g.guideId} value={g.guideId} disabled={isPrivate || g.kind === "private" || g.kind === "mixed"}>{g.guideId} · {g.name} ({g.pax} pax{g.kind === "private" ? ", ส่วนตัว" : ""})</option>)}</optgroup>}
                {free && free.length > 0 && <optgroup label="ว่างรอบนี้">{free.map((g) => <option key={g.guideId} value={g.guideId}>{g.guideId} · {g.displayName}</option>)}</optgroup>}
              </select>
              {free?.length === 0 && <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>ไม่มีไกด์ว่างในรอบนี้</div>}
              <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>ไกด์จะได้งานทันทีโดยไม่ต้องกดรับ ควรคุยกับไกด์ก่อน</div>
            </div>
            {leaving.length > 0 && to && <div className="js-separate-sum" style={{ fontSize: 14, fontWeight: 600 }}>{guideName} {stay} pax · {toName} {pax + (target?.pax ?? 0)} pax{over ? ` (เกิน ${PAX_PER_GUIDE})` : ""}</div>}
            {none && leaving.length > 0 && <div style={{ color: "var(--danger)", fontSize: 13 }}>ต้องเหลือลูกค้าให้ {guideName} อย่างน้อย 1 booking</div>}
            {problems.length > 0 && <div className="js-separate-problems" role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{problems.map((p) => <div key={p}>{p}</div>)}</div>}
          </div>
        )}
        <div className="mfoot">
          {done ? <button className="btn primary" onClick={finish}>เสร็จ</button> : <>
            <button className="btn" onClick={onClose} disabled={busy}>ยกเลิก</button>
            <button className="btn primary js-separate-submit" onClick={submit} disabled={busy || !leaving.length || none || !to}>{busy ? "กำลังแยก…" : "แยกไกด์"}</button>
          </>}
        </div>
      </div>
    </div>
  );
}
