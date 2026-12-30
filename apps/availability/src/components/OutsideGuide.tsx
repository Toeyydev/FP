"use client";

// An outside ("ขาจร") guide who is not in FolkOPS: the choice at the end of a guide list,
// the two fields it opens, and the call that gives them a guide number (api/guides/one-off).
// They never log in and are never sent an offer — an operator puts them on the tour.

export const NEW_GUIDE = "__new";
export const OUTSIDE_LABEL = "+ ไกด์นอก · Outside guide, not on the list…";
export type OutsideDraft = { fullName: string; phone: string };
export const outsideReady = (o: OutsideDraft | undefined) => (o?.fullName ?? "").trim().length >= 2;

export async function createOutsideGuide(o: OutsideDraft | undefined): Promise<{ ok: true; guideId: string; name: string } | { ok: false; reason: string }> {
  try {
    const r = await fetch("/api/guides/one-off", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fullName: o?.fullName ?? "", phone: o?.phone.trim() || undefined }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.guideId) return { ok: false, reason: (d.reasons ?? []).join(" · ") || `Could not add the guide (${r.status})` };
    return { ok: true, guideId: String(d.guideId), name: String(d.name) };
  } catch {
    return { ok: false, reason: "Connection problem — nothing was recorded" };
  }
}

export function OutsideGuideFields({ label, value, onChange, disabled }: { label: string; value: OutsideDraft | undefined; onChange: (v: OutsideDraft) => void; disabled?: boolean }) {
  const v = value ?? { fullName: "", phone: "" };
  return (
    <div className="js-outside-guide" style={{ flex: "1 1 100%", display: "flex", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
      <input aria-label={`Outside guide's full name for ${label}`} className="search" style={{ flex: "2 1 180px", minWidth: 0 }} placeholder="Full name · ชื่อ-นามสกุล *" autoComplete="off" value={v.fullName} disabled={disabled} onChange={(e) => onChange({ ...v, fullName: e.target.value })} />
      <input aria-label={`Outside guide's phone for ${label}`} className="search" style={{ flex: "1 1 120px", minWidth: 0 }} placeholder="Phone · เบอร์โทร" inputMode="tel" autoComplete="off" value={v.phone} disabled={disabled} onChange={(e) => onChange({ ...v, phone: e.target.value })} />
    </div>
  );
}
