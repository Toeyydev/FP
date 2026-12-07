"use client";
import { useEffect, useState } from "react";

// Change tour (admin only): this job, the guide's job and its bookings move to another tour
// together — see lib/job-tour-change and api/jobsheet/tour. The guide fee is not touched.
type Choice = { id: string; name: string; time?: string | null };
type Plan = { tour: { id: string; name: string }; choices: Choice[]; bookings: { ref: string; name: string; pax: number }[]; blockers: string[] };

export default function ChangeTourDialog({ guideId, guideName, date, slotIdx, onClose, onChanged }: {
  guideId: string; guideName: string; date: string; slotIdx: number; onClose: () => void; onChanged: () => void;
}) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const dayLabel = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

  useEffect(() => {
    let live = true;
    fetch(`/api/jobsheet/tour?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`, { cache: "no-store" })
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!live) return;
        if (!r.ok) { setProblems(Array.isArray(d.reasons) ? d.reasons : [`Could not load (${r.status})`]); return; }
        setPlan(d as Plan); setPick((d as Plan).choices[0]?.id ?? ""); })
      .catch(() => { if (live) setProblems(["The connection dropped — try again"]); });
    return () => { live = false; };
  }, [guideId, date, slotIdx]);

  async function submit() {
    setBusy(true); setProblems([]);
    try {
      const r = await fetch("/api/jobsheet/tour", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId, date, slotIdx, tourId: pick, reason }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setProblems(Array.isArray(d.reasons) ? d.reasons : [`Not changed (${r.status}) — reload and try again`]); return; }
      onChanged(); onClose();
    } catch { setProblems(["The connection dropped — reload to see whether it changed"]); }
    finally { setBusy(false); }
  }

  const blocked = !!plan?.blockers.length;
  const label = (c: Choice) => `${c.name}${c.time ? ` — ${c.time.replace(".", ":").replace(/\s*[AP]M$/i, "")}` : ""}`;
  const pax = plan?.bookings.reduce((s, b) => s + b.pax, 0) ?? 0;
  return (
    <div className="scrim show no-print" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal js-change-tour" role="dialog" aria-modal="true" aria-labelledby="ct-h" style={{ width: "min(520px, 100%)" }}>
        <h3 id="ct-h">Change tour</h3>
        {!plan ? <div className="mbody">{problems.length ? null : <div className="muted">Loading…</div>}</div> : (
          <div className="mbody">
            <div>
              <label className="fl">Now</label>
              <div style={{ color: "var(--ink-soft)", textDecoration: "line-through" }}>{plan.tour.name}</div>
            </div>
            <div>
              <label className="fl" htmlFor="ct-tour">New tour</label>
              <select id="ct-tour" value={pick} onChange={(e) => setPick(e.target.value)} disabled={blocked}>
                {plan.choices.map((c) => <option key={c.id} value={c.id}>{label(c)}</option>)}
              </select>
            </div>
            <div>
              <label className="fl">This changes</label>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5 }}>
                <li>This job sheet</li>
                <li>{guideName}&apos;s job for {dayLabel}</li>
                <li>{plan.bookings.length ? `${plan.bookings.length} booking${plan.bookings.length === 1 ? "" : "s"} · ${plan.bookings.map((b) => b.ref).join(", ")} · ${pax} pax` : "No bookings"}</li>
              </ul>
            </div>
            <div>
              <label className="fl" htmlFor="ct-why">Reason</label>
              <textarea id="ct-why" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} disabled={blocked}
                placeholder="e.g. Booked as the Wat Pho & Wat Arun no-ticket tour" style={{ width: "100%", boxSizing: "border-box", font: "inherit" }} />
            </div>
          </div>
        )}
        {(problems.length > 0 || blocked) && (
          <div className="mbody js-change-tour-problems" role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>
            {[...(plan?.blockers ?? []), ...problems.filter((p) => !plan?.blockers.includes(p))].map((p) => <div key={p}>• {p}</div>)}
          </div>
        )}
        <div className="mfoot">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary js-change-tour-submit" onClick={submit} disabled={busy || !plan || blocked || !pick || reason.trim().length < 3}>{busy ? "Changing…" : "Change tour"}</button>
        </div>
      </div>
    </div>
  );
}
