// Whose guest is this? — the booking a scanned ticket names, and the guide who has it
// (lib/ticket-scan). Reads only; nothing is written.
//
// What a guide may look up: any booking by its exact number (the guest is standing there with
// the ticket), and by the end of a number or part of a name only among TODAY's live bookings.
// The answer carries the guest's name, party size, time and the guide — never a phone or email.
import { prisma } from "@/lib/db";
import { SLOT_TIMES } from "@/lib/slots";
import { bookingRef } from "@/lib/booking-ref";
import { currentOwners, jobTourName } from "@/lib/private-tour";
import { LIVE_STATUSES, pickRows, scanKind, scanTokens, type ScanAnswer } from "@/lib/ticket-scan";

const SELECT = { id: true, status: true, date: true, slotIdx: true, startTime: true, tourId: true, externalRef: true, confirmationCode: true, customerName: true, pax: true, isPrivate: true, assignedGuideId: true } as const;
const MAX_ANSWERS = 5;
/** A typed search needs this many characters before it matches part of a number or a name. */
export const MIN_TYPED = 3;

const bangkokDay = (ms: number) => new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
const same = (value: string) => ({ equals: value, mode: "insensitive" as const });

export async function lookupTicket(o: { text: string; typed: boolean; viewerGuideId: string | null }, nowMs: number = Date.now()): Promise<ScanAnswer[]> {
  const today = bangkokDay(nowMs);
  const tokens = scanTokens(o.text);
  let rows = tokens.length
    ? await prisma.booking.findMany({ where: { OR: tokens.flatMap((t) => [{ externalRef: same(t) }, { confirmationCode: same(t) }]) }, select: SELECT, orderBy: { createdAt: "desc" }, take: 40 })
    : [];
  // The number on the barcode may be the hidden copy's: every copy of that booking number.
  const refs = [...new Set(rows.map((r) => r.externalRef).filter((r): r is string => !!r))];
  if (refs.length) {
    const copies = await prisma.booking.findMany({ where: { externalRef: { in: refs }, id: { notIn: rows.map((r) => r.id) } }, select: SELECT, orderBy: { createdAt: "desc" }, take: 40 });
    rows = [...rows, ...copies];
  }
  // Typed by hand and no number matches whole: the end of a number, or part of a name — today only.
  const q = o.text.trim();
  if (o.typed && !pickRows(rows, today).length && q.length >= MIN_TYPED && q.length <= 60) {
    const tail = q.replace(/\s+/g, "");
    rows = await prisma.booking.findMany({
      where: { date: today, status: { in: [...LIVE_STATUSES] }, OR: [{ externalRef: { endsWith: tail, mode: "insensitive" } }, { confirmationCode: { endsWith: tail, mode: "insensitive" } }, { customerName: { contains: q, mode: "insensitive" } }] },
      select: SELECT, orderBy: [{ slotIdx: "asc" }, { createdAt: "asc" }], take: 40,
    });
  }

  // Who has each of today's live bookings — the rule the office's own screens use.
  const owners = new Map<string, string>();
  const slots = new Set(rows.filter((r) => r.date === today && r.slotIdx != null && LIVE_STATUSES.includes(r.status)).map((r) => r.slotIdx!));
  for (const slotIdx of slots) {
    const [bookings, assigns, sheets] = await Promise.all([
      prisma.booking.findMany({ where: { date: today, slotIdx, status: { in: [...LIVE_STATUSES] } }, select: { id: true, tourId: true, assignedGuideId: true, isPrivate: true, externalRef: true, confirmationCode: true, status: true } }),
      prisma.assignment.findMany({ where: { date: today, slotIdx }, select: { guideId: true, tourId: true } }),
      prisma.jobSheet.findMany({ where: { date: today, slotIdx }, select: { guideId: true, bookings: true } }),
    ]);
    for (const [id, guideId] of currentOwners(bookings, assigns, sheets)) owners.set(id, guideId);
  }

  const picked = pickRows(rows, today, new Set(owners.keys())).slice(0, MAX_ANSWERS);
  if (!picked.length) return [];
  const guideIds = [...new Set(picked.map((r) => owners.get(r.id)).filter((g): g is string => !!g))];
  const tourIds = [...new Set(picked.map((r) => r.tourId).filter((t): t is string => !!t))];
  const [guides, tours] = await Promise.all([
    guideIds.length ? prisma.user.findMany({ where: { guideId: { in: guideIds } }, select: { guideId: true, displayName: true } }) : [],
    tourIds.length ? prisma.tour.findMany({ where: { id: { in: tourIds } }, select: { id: true, name: true } }) : [],
  ]);
  const guideName = new Map(guides.map((g) => [g.guideId, g.displayName]));
  const tourName = new Map(tours.map((t) => [t.id, t.name]));

  return picked.map((r) => {
    const owner = owners.get(r.id) ?? null;
    const kind = scanKind(r, today, owner, o.viewerGuideId);
    return {
      kind,
      name: (r.customerName ?? "").trim(),
      ref: bookingRef(r.externalRef, r.confirmationCode),
      pax: r.pax,
      date: r.date,
      time: (r.slotIdx != null ? SLOT_TIMES[r.slotIdx] : null) ?? r.startTime ?? null,
      tour: r.tourId ? jobTourName(tourName.get(r.tourId), r.isPrivate) || null : null,
      guide: owner && (kind === "OTHER" || kind === "ASSIGNED") ? guideName.get(owner) ?? owner : null,
    };
  });
}
