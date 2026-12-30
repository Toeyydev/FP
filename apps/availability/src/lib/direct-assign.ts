// Putting a guide on a tour still to come directly — no offer to accept (lib/manual-assign
// has the rules). Shared by the Assign dialog (api/assignments, direct) and Move departure
// (api/departures/move), so both check and write exactly the same way.
import { prisma } from "@/lib/db";
import { clashingSlotIdxs } from "@/lib/slots";
import { audit } from "@/lib/audit";
import { DASHBOARD_CACHE_KEY, forgetCached } from "@/lib/api-cache";
import { manualAssignBlockers } from "@/lib/manual-assign";
import { notifyGuide } from "@/lib/booking-import";
import { directAssignmentNotice } from "@/lib/assignment-notice";
import { ensureJobSheetForAssignment } from "@/lib/jobsheet-auto";
import { MIXED_REASON, crowdsPrivate } from "@/lib/private-tour";
import { MAX_GUIDES_PER_TOUR } from "@/lib/capacity";
import { heldElsewhere } from "@/lib/booking-twins";

export type DirectAssignInput = { guideId: string; date: string; slotIdx: number; tourId: string; pax?: number | null; note?: string | null };
type Actor = { id: string | null; role: string | null };
/** joining: one more guide on a tour that already has guides (api/bookings/place, add a guide). */
/** ownTour: beside other guides at this time, on a tour nobody runs yet — a private party, or the
 *  join-in group beside one (lib/bookings tourForKind). */
/** outside: the operator chose an outside (one-off) guide on purpose. */
type DirectAssignOpts = { joining?: boolean; ownTour?: boolean; outside?: boolean };

const todayBkk = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

/** Every reason the guide cannot be put on this tour directly — all at once; [] when they can. */
export async function directAssignBlockers(i: DirectAssignInput, opts: DirectAssignOpts = {}): Promise<string[]> {
  const [g, tour, blocked, leave, staffed, clash] = await Promise.all([
    prisma.user.findUnique({ where: { guideId: i.guideId }, select: { role: true, state: true, external: true } }),
    prisma.tour.findUnique({ where: { id: i.tourId }, select: { id: true } }),
    prisma.blockedDate.findUnique({ where: { date: i.date } }),
    prisma.leaveRequest.findFirst({ where: { guideId: i.guideId, status: "APPROVED", fromDate: { lte: i.date }, toDate: { gte: i.date } }, select: { id: true } }),
    prisma.assignment.findMany({ where: { date: i.date, slotIdx: i.slotIdx }, select: { guideId: true, tourId: true } }),
    prisma.assignment.findFirst({ where: { guideId: i.guideId, date: i.date, slotIdx: { in: clashingSlotIdxs(i.slotIdx).filter((x) => x !== i.slotIdx) } }, select: { slotIdx: true } }),
  ]);
  // Joining a shared tour: the guides already on it are the point, not a blocker — only the
  // guide's own place on this slot is, and the tour's guide limit.
  const staffedBy = staffed.map((a) => a.guideId);
  const r = manualAssignBlockers({
    guideId: i.guideId, date: i.date, today: todayBkk(), guide: g ? { role: g.role, state: g.state, external: !!g.external } : null, tourExists: !!tour,
    dateBlocked: !!blocked, onLeave: !!leave, staffedBy: opts.joining ? staffedBy.filter((x) => x === i.guideId) : staffedBy, clashSlotIdx: clash?.slotIdx ?? null,
    allowExternal: opts.outside === true,
  });
  // One guide for the whole time would take the private and the join-in guests together.
  if (!opts.joining && crowdsPrivate(await prisma.booking.findMany({ where: { date: i.date, slotIdx: i.slotIdx, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } }, select: { isPrivate: true } }))) r.push(`${MIXED_REASON} (Split across guides)`);
  // The guests this guide would take: none may already be with another guide under the same number.
  if (!opts.joining) {
    const waiting = await prisma.booking.findMany({ where: { date: i.date, slotIdx: i.slotIdx, status: { in: ["PENDING", "OFFERED"] }, assignedGuideId: null }, select: { id: true } });
    r.push(...(await heldElsewhere(waiting.map((b) => b.id))));
  }
  if (opts.joining) {
    const onTour = staffed.filter((a) => a.tourId === i.tourId).length;
    if (onTour === 0 && !opts.ownTour) r.push("No guide runs this tour yet — assign one from the tour card");
    if (onTour >= MAX_GUIDES_PER_TOUR) r.push(`This tour already has ${onTour} guides — ${MAX_GUIDES_PER_TOUR} is the most one tour takes`);
  }
  return r;
}

/**
 * Writes the assignment, puts the slot's waiting guests on the guide's job, closes open
 * offers, makes the job sheet, invites the guide on the company calendar and tells them.
 * Check directAssignBlockers first.
 */
export async function directAssign(i: DirectAssignInput, actor: Actor, opts: DirectAssignOpts = {}): Promise<{ bookings: number; offersClosed: number }> {
  const { guideId, date, slotIdx, tourId } = i;
  const a = await prisma.assignment.upsert({
    where: { guideId_date_slotIdx: { guideId, date, slotIdx } },
    create: { guideId, date, slotIdx, tourId, pax: i.pax ?? null, note: i.note ?? null },
    update: { tourId, pax: i.pax ?? null, note: i.note ?? null },
  });
  // The slot's guests are on this guide's job now — the same state an accepted offer
  // leaves them in — and any offer still asking other guides is over.
  // Joining a shared tour, the caller has already given this guide their bookings; the
  // slot's other guests and offers belong to the guides already on it.
  const booked = opts.joining ? { count: 0 } : await prisma.booking.updateMany({ where: { date, slotIdx, status: "PENDING", assignedGuideId: null }, data: { status: "OFFERED" } });
  const open = opts.joining ? [] : await prisma.jobOffer.findMany({ where: { date, slotIdx, status: "OPEN" }, select: { id: true } });
  if (open.length) {
    await prisma.jobOffer.updateMany({ where: { id: { in: open.map((o) => o.id) }, status: "OPEN" }, data: { status: "EXPIRED" } });
    await prisma.notification.deleteMany({ where: { offerId: { in: open.map((o) => o.id) } } });
  }
  await ensureJobSheetForAssignment(guideId, date, slotIdx, "direct-assign");
  await audit({
    actorId: actor.id, actorRole: actor.role,
    action: "assign.manual", entityType: "Assignment", entityId: a.id,
    detail: { guideId, date, slotIdx, tourId, bookings: booked.count, offersClosed: open.length, ...(opts.joining ? { joinedSharedTour: true } : {}) },
  });
  forgetCached(DASHBOARD_CACHE_KEY);
  // The company calendar event with this guide invited, as an accepted offer gets — the
  // departure's existing event when there is one (lib/tour-calendar-sync). Best-effort.
  try { await (await import("@/lib/tour-calendar-sync")).pushTourToCalendars(guideId, date, slotIdx); } catch { /* never block on calendar */ }
  // Every channel the guide can be reached on: in the app (the bell), a push to the
  // phone or browser where the app is installed, and LINE when linked. No email: the
  // calendar invitation comes from Google. (A slot the guide already holds is refused
  // by the blockers, so this is always news to them.)
  const [g, tour] = await Promise.all([
    prisma.user.findUnique({ where: { guideId }, select: { displayName: true, external: true } }),
    prisma.tour.findUnique({ where: { id: tourId }, select: { name: true, meetingPoint: true } }),
  ]);
  // An outside guide has no login, phone app or LINE with us: there is nobody to tell.
  if (g?.external) return { bookings: booked.count, offersClosed: open.length };
  const n = directAssignmentNotice({ guideName: g?.displayName ?? null, tourName: tour?.name ?? tourId, meetingPoint: tour?.meetingPoint ?? null, date, slotIdx, pax: i.pax ?? null });
  try {
    await notifyGuide(guideId, n.message, n.title, n.body, undefined, { url: `/tour-details?date=${date}&slotIdx=${slotIdx}`, email: false });
  } catch { /* never block the assignment on a notice */ }
  return { bookings: booked.count, offersClosed: open.length };
}
