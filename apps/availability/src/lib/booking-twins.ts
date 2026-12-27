// One booking, one guide (owner, 27 Dec 2026: "อย่าให้เกิดปัญหาแบบนี้อีก").
//
// Bókun delivers one booking twice: the webhook's copy (FOLK-T…, externalId = Bókun's booking
// number) and the search's copy (GET-/VIA-<the same number>). Normally one is hidden. When both
// were live at two times, one private party of four was given to two guides, at 12:30 and 13:30.
// Here: a booking number a guide already has is refused to a second guide, and the copy still
// waiting is hidden once a guide has the other.
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { SLOT_TIMES } from "@/lib/slots";

const LIVE = ["PENDING", "OFFERED", "ASSIGNED"];
const today = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

type Copy = { id: string; externalId: string | null; confirmationCode: string | null; externalRef: string | null; date: string | null; slotIdx: number | null; tourId: string | null; status: string; assignedGuideId: string | null };
const SELECT = { id: true, externalId: true, confirmationCode: true, externalRef: true, date: true, slotIdx: true, tourId: true, status: true, assignedGuideId: true } as const;

/** Bókun's own number for the booking, whichever copy this is; null when it carries none. */
export const bokunNumber = (b: { externalId?: string | null; confirmationCode?: string | null }): string | null =>
  /^(?:GET|VIA)-(\d+)$/i.exec((b.confirmationCode ?? "").trim())?.[1] ?? (/^\d+$/.test((b.externalId ?? "").trim()) ? b.externalId!.trim() : null);

/** The guide who has this copy: its tag, or the only guide running its tour once it was given out. */
async function holdersOf(copies: Copy[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const open = copies.filter((c) => c.date && c.slotIdx != null);
  if (!open.length) return out;
  const assigns = await prisma.assignment.findMany({ where: { OR: open.map((c) => ({ date: c.date!, slotIdx: c.slotIdx! })) }, select: { guideId: true, date: true, slotIdx: true, tourId: true } });
  for (const c of open) {
    const at = assigns.filter((a) => a.date === c.date && a.slotIdx === c.slotIdx);
    if (c.assignedGuideId) { if (at.some((a) => a.guideId === c.assignedGuideId)) out.set(c.id, c.assignedGuideId); continue; }
    const run = at.filter((a) => a.tourId === c.tourId);
    if (c.status !== "PENDING" && run.length === 1) out.set(c.id, run[0].guideId);
  }
  return out;
}

/** Why these bookings cannot be given to a guide: another guide already has the same booking
 *  number at another copy. [] when they can. Tours already past are history, not a claim. */
export async function heldElsewhere(ids: string[]): Promise<string[]> {
  const mine = await prisma.booking.findMany({ where: { id: { in: ids } }, select: { externalRef: true } });
  const refs = [...new Set(mine.map((b) => b.externalRef).filter((r): r is string => !!r))];
  if (!refs.length) return [];
  const others = await prisma.booking.findMany({ where: { externalRef: { in: refs }, id: { notIn: ids }, status: { in: LIVE }, date: { gte: today() } }, select: SELECT });
  const holders = await holdersOf(others);
  if (!holders.size) return [];
  const names = new Map((await prisma.user.findMany({ where: { guideId: { in: [...new Set(holders.values())] } }, select: { guideId: true, displayName: true } })).map((u) => [u.guideId, u.displayName]));
  return others.filter((o) => holders.has(o.id)).map((o) => {
    const g = holders.get(o.id)!;
    return `${o.externalRef} มีไกด์แล้ว · already with ${g} ${names.get(g) ?? ""}`.trimEnd() + ` (${o.date} ${SLOT_TIMES[o.slotIdx!] ?? ""}) — one booking, one guide. Take it off that job first, or set this copy to IGNORED`;
  });
}

/** Copies of one Bókun booking that are both live: the one still waiting is hidden when a guide
 *  has the other, and when both wait at the same departure. Two waiting at two times are left for
 *  an operator (the inbox marks them). Never touches a copy a guide has. */
export async function hideWaitingTwins(): Promise<number> {
  const live = await prisma.booking.findMany({ where: { date: { gte: today() }, externalRef: { not: null }, status: { in: LIVE } }, select: SELECT });
  const byNumber = new Map<string, Copy[]>();
  for (const b of live) { const n = bokunNumber(b); if (n) byNumber.set(n, [...(byNumber.get(n) ?? []), b]); }
  const pairs = [...byNumber.values()].filter((l) => l.length > 1 && new Set(l.map((b) => b.externalRef)).size === 1);
  if (!pairs.length) return 0;
  const holders = await holdersOf(pairs.flat());
  let hidden = 0;
  for (const copies of pairs) {
    const held = copies.find((c) => holders.has(c.id));
    const waiting = copies.filter((c) => c.status === "PENDING" && !c.assignedGuideId && !holders.has(c.id));
    const sameTime = copies.every((c) => c.date === copies[0].date && c.slotIdx === copies[0].slotIdx);
    const keep = held ?? (sameTime ? copies.find((c) => c.externalId) ?? copies[0] : null);
    if (!keep) continue;
    for (const c of waiting) {
      if (c.id === keep.id) continue;
      const hit = await prisma.booking.updateMany({ where: { id: c.id, status: "PENDING", assignedGuideId: null }, data: { status: "IGNORED", notes: "Auto-hidden: the same Bókun booking is live on another record" } });
      if (!hit.count) continue;
      hidden++;
      await audit({ action: "booking.twin_hidden", entityType: "Booking", entityId: c.id, detail: { ref: c.externalRef, code: c.confirmationCode, date: c.date, slotIdx: c.slotIdx, kept: { id: keep.id, code: keep.confirmationCode, date: keep.date, slotIdx: keep.slotIdx, guideId: holders.get(keep.id) ?? null } } });
    }
  }
  return hidden;
}
