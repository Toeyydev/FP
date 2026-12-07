"use client";

// Everything the guide wrote about this job, at the top of the operator's job sheet (owner,
// 2 Dec 2026; lib/guide-notes). One tick per note: read. Nothing shows when the guide wrote nothing.
import { useCallback, useEffect, useState } from "react";

type Note = { key: string; source: string; label: string; at: string | null; text: string; read: { by: string | null; at: string } | null };

/** Why the office cannot sell on this job (lib/upsell/sales officeExtras), in its own words. */
async function whyNoSale(job: { guideId: string; date: string; slotIdx: number }): Promise<string | null> {
  const q = `guideId=${encodeURIComponent(job.guideId)}&date=${job.date}&slotIdx=${job.slotIdx}`;
  const r = await fetch(`/api/upsell/hand-in/by-job?${q}`, { cache: "no-store" }).catch(() => null);
  if (r?.status === 404) return "Extras is switched off."; // the route answers 404 while Extras is off
  const j = r?.ok ? await r.json().catch(() => null) : null;
  if (!j?.jobSheetId) return null;
  const o = await fetch(`/api/upsell/jobs/office-extras?jobSheetId=${encodeURIComponent(j.jobSheetId)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return typeof o?.extras?.reason === "string" ? o.extras.reason : null;
}

/** Go to the office's Extras form on this sheet (UpsellJobStaff) and open it — or say why there is none. */
async function openSale(say: (m: string) => void, job: { guideId: string; date: string; slotIdx: number }) {
  const box = document.querySelector(".js-extras-staff");
  if (!box) {
    const why = await whyNoSale(job);
    say(`Extras is not open on this job${why ? ` — ${why}` : " — no product can be sold for it."}`);
    return;
  }
  box.scrollIntoView({ behavior: "smooth", block: "center" });
  (box.querySelector(".js-office-sale-open") as HTMLButtonElement | null)?.click();
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }) : "");

export default function GuideNotesPanel({ guideId, date, slotIdx, version }: { guideId: string; date: string; slotIdx: number; version?: string | null }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    const r = await fetch(`/api/jobsheet/guide-notes?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`, { cache: "no-store" }).catch(() => null);
    if (r?.ok) setNotes(((await r.json()) as { notes: Note[] }).notes);
  }, [guideId, date, slotIdx]);
  useEffect(() => { void load(); }, [load, version]);

  async function tick(n: Note, read: boolean) {
    setErr("");
    setNotes((xs) => xs?.map((x) => (x.key === n.key ? { ...x, read: read ? { by: null, at: new Date().toISOString() } : null } : x)) ?? xs);
    const r = await fetch("/api/jobsheet/guide-notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId, date, slotIdx, key: n.key, read }) }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) { setErr(d.hint || "Not saved — try again."); await load(); return; }
    setNotes(d.notes);
  }

  if (!notes || !notes.length) return null;
  const unread = notes.filter((n) => !n.read).length;
  return (
    <section className="no-print js-guide-notes" style={{ background: "var(--card,#fff)", border: "1px solid #F1D9AE", borderRadius: 12, padding: "12px 14px", margin: "0 0 14px", display: "grid", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: "4px 10px" }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>หมายเหตุจากไกด์{" "}
          <span className="js-guide-notes-count" style={{ fontSize: 13, fontWeight: 700, color: unread ? "#9A3412" : "var(--green)" }}>{unread ? `(ยังไม่อ่าน ${unread})` : "(อ่านครบแล้ว ✓)"}</span>
        </h3>
        <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>ทุกอย่างที่ไกด์เขียนเกี่ยวกับงานนี้</span>
      </div>
      {notes.map((n) => (
        <div key={n.key} className="js-guide-note" data-source={n.source} data-read={n.read ? "1" : "0"} style={{ display: "flex", flexWrap: "wrap", gap: "6px 10px", alignItems: "flex-start", borderTop: "1px solid #F0E6CF", paddingTop: 8, opacity: n.read ? 0.6 : 1 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, color: "var(--ink-soft)", whiteSpace: "nowrap", minHeight: 32, cursor: "pointer" }}>
            <input type="checkbox" className="js-guide-note-read" checked={!!n.read} onChange={(e) => void tick(n, e.target.checked)} style={{ width: 18, height: 18, margin: 0, accentColor: "var(--green,#0E7A43)" }} />
            อ่านแล้ว
          </label>
          <div style={{ minWidth: 0, flex: "1 1 220px" }}>
            <div style={{ fontSize: 12, color: "var(--ink-soft)" }}><b style={{ color: "var(--ink)" }}>{n.label}</b>{n.at ? ` · ${when(n.at)}` : ""}</div>
            <div className="js-guide-note-text" style={{ fontSize: 14, lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n.text}</div>
          </div>
          {/* A guide's own words may report an extra sale (an upgrade sold on the spot): one press to
              the office's Extras form on this sheet, which gives the guide the Job Ref to transfer with. */}
          {(n.source === "TOUR_REPORT" || n.source === "EXPENSE_REPORT") && (
            <button type="button" className="btn sm js-guide-note-sale" style={{ alignSelf: "center", whiteSpace: "nowrap", marginLeft: "auto" }} onClick={() => void openSale(setErr, { guideId, date, slotIdx })}>บันทึกขายเพิ่ม →</button>
          )}
        </div>
      ))}
      {err && <div role="alert" style={{ color: "var(--danger)", fontSize: 12.5 }}>{err}</div>}
    </section>
  );
}
