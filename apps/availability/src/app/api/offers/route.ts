import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { heldElsewhere } from "@/lib/booking-twins";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { timeRangeLabel, sweepExpiredOffers, createOffer, acceptOffer } from "@/lib/offers";
import { SLOT_COUNT, SLOT_TIMES, inTimeOrder } from "@/lib/slots";
import { MIXED_REASON, crowdsPrivate } from "@/lib/private-tour";
import { paxIndex } from "@/lib/assigned-pax";

function ops(role?: string) {
  return role === "OPERATOR" || role === "ADMIN";
}

// GET — open/recent offers with their status (operator dispatch view).
export async function GET() {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  await sweepExpiredOffers(); // expire + alert on anything past its deadline
  const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  const allOffers = await prisma.jobOffer.findMany({ where: { date: { gte: today } }, orderBy: { createdAt: "desc" }, take: 200, include: { responses: true } });

  // Upcoming assigned jobs (all guides), so the operator sees what's booked.
  const assigns = inTimeOrder(await prisma.assignment.findMany({
    where: { date: { gte: today } }, include: { tour: true }, orderBy: [{ date: "asc" }, { slotIdx: "asc" }], take: 200,
  }));

  // One row per tour-slot: keep only the most recent offer, and hide offers for slots
  // already filled (those show under assignments). Stops a slot's repeated re-offers
  // from stacking up as many duplicate UNFILLED rows.
  // Read for the offers' own dates, not from the capped list above: an accepted offer far
  // ahead must not reappear under Offers because 200 nearer assignments filled the list.
  const offerDates = [...new Set(allOffers.map((o) => o.date))];
  const filled = offerDates.length ? await prisma.assignment.findMany({ where: { date: { in: offerDates } }, select: { date: true, slotIdx: true, tourId: true } }) : [];
  const assignedKey = new Set([...assigns, ...filled].map((a) => `${a.date}|${a.slotIdx}|${a.tourId}`));
  const seenSlot = new Set<string>();
  const offers = allOffers.filter((o) => {
    const k = `${o.date}|${o.slotIdx}|${o.tourId}`;
    if (assignedKey.has(k) || seenSlot.has(k)) return false;
    seenSlot.add(k);
    return true;
  });

  // Recount pax from live bookings: both Assignment.pax and JobOffer.pax are
  // frozen at the moment the offer went out, so anything booked, moved in, or
  // cancelled since then never showed up on the dispatch view.
  const livePax = paxIndex(await prisma.booking.findMany({
    where: { date: { gte: today }, tourId: { not: null }, slotIdx: { not: null }, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } },
    select: { tourId: true, date: true, slotIdx: true, pax: true, assignedGuideId: true, isPrivate: true, status: true },
  }));

  // Today's guests ticked "มาแล้ว" by the guide (Booking.arrivedAt), counted like pax so a
  // split departure shows each guide their own share.
  const arrivedPax = paxIndex((await prisma.booking.findMany({
    where: { date: today, arrivedAt: { not: null }, tourId: { not: null }, slotIdx: { not: null }, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } },
    select: { tourId: true, date: true, slotIdx: true, pax: true, noShowPax: true, assignedGuideId: true, isPrivate: true, status: true },
  })).map((b) => ({ ...b, pax: Math.max(0, (b.pax ?? 0) - (b.noShowPax ?? 0)) })));

  const tourIds = [...new Set(offers.map((o) => o.tourId))];
  const guideIds = [...new Set([
    ...offers.flatMap((o) => o.responses.map((r) => r.guideId)),
    ...offers.map((o) => o.assignedGuideId).filter((x): x is string => !!x),
    ...assigns.map((a) => a.guideId),
  ])];
  const [tours, guides, checkins] = await Promise.all([
    prisma.tour.findMany({ where: { id: { in: tourIds } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { guideId: { in: guideIds } }, select: { guideId: true, displayName: true } }),
    prisma.checkin.findMany({ where: { date: { gte: today } }, orderBy: { at: "asc" }, select: { guideId: true, date: true, slotIdx: true, type: true, at: true } }),
  ]);
  const tourName = new Map(tours.map((t) => [t.id, t.name]));
  const gDisp = (gid: string) => guides.find((g) => g.guideId === gid)?.displayName ?? "";
  const gName = (gid: string | null) => (gid ? `${gid} ${gDisp(gid)}`.trim() : null);
  // Latest check-in event per tour instance → lifecycle state.
  const ck: Record<string, { type: string; at: Date }> = {};
  for (const c of checkins) ck[`${c.guideId}|${c.date}|${c.slotIdx}`] = { type: c.type, at: c.at };
  const nowD = new Date(Date.now() + 7 * 3600 * 1000);
  const nowMin = nowD.getUTCHours() * 60 + nowD.getUTCMinutes();
  const startMin = (i: number) => { const [h, m] = (SLOT_TIMES[i] || "00:00").split(":").map(Number); return h * 60 + m; };

  return NextResponse.json({
    assignments: assigns.map((a) => {
      const c = ck[`${a.guideId}|${a.date}|${a.slotIdx}`];
      const state = c ? c.type : "NONE";
      return {
        guideId: a.guideId, guideName: gDisp(a.guideId), date: a.date, slotIdx: a.slotIdx,
        time: SLOT_TIMES[a.slotIdx] ?? "", tourId: a.tourId, tourName: a.tour?.name ?? a.tourId, pax: livePax.for(a.tourId, a.date, a.slotIdx, a.guideId) ?? a.pax, note: a.note,
        state, checkedAt: c ? c.at.toISOString() : null, arrived: a.date === today ? (arrivedPax.for(a.tourId, a.date, a.slotIdx, a.guideId) ?? 0) : null, overdue: a.date === today && state === "NONE" && nowMin >= startMin(a.slotIdx),
      };
    }),
    offers: offers.map((o) => ({
      id: o.id, tourId: o.tourId, tourName: tourName.get(o.tourId) ?? o.tourId, date: o.date, slotIdx: o.slotIdx,
      time: timeRangeLabel(o.slotIdx, o.durationMin), pax: livePax.for(o.tourId, o.date, o.slotIdx, o.assignedGuideId ?? "") ?? o.pax, note: o.note, status: o.status, expiresAt: o.expiresAt,
      assignedGuide: gName(o.assignedGuideId),
      soloGuideId: o.responses.length === 1 ? o.responses[0].guideId : null, // single-guide offer → prep its sheet
      candidates: o.responses.length,
      accepted: o.responses.filter((r) => r.response === "ACCEPTED").map((r) => gName(r.guideId)),
      denied: o.responses.filter((r) => r.response === "DENIED").map((r) => gName(r.guideId)),
      pending: o.responses.filter((r) => r.response === "OFFERED").length,
      awaiting: o.responses.filter((r) => r.response === "OFFERED").map((r) => gName(r.guideId)).filter((x): x is string => !!x),
    })),
  });
}

// POST { tourId, date, slotIdx, pax?, note?, ttlMinutes? } — operator/admin only.
// Broadcasts a job offer to every available guide with Accept/Deny LINE buttons.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const parsed = z.object({
    tourId: z.string().min(1),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    slotIdx: z.number().int().min(0).max(SLOT_COUNT - 1),
    pax: z.number().int().min(1).max(50).optional(),
    durationMin: z.number().int().min(15).max(720).optional(),
    note: z.string().max(300).optional(),
    ttlMinutes: z.number().int().min(5).max(1440).optional(),
    guideId: z.string().min(1).optional(), // offer to one specific guide
    replacesGuideId: z.string().min(1).optional(), // the departure has this guide: the offer replaces them
  }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { tourId, date, slotIdx, pax, note, durationMin, guideId, replacesGuideId } = parsed.data;

  // An offer is for everyone waiting at this time: private and join-in guests need two guides.
  const waiting = await prisma.booking.findMany({ where: { date, slotIdx, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] }, assignedGuideId: replacesGuideId ? { in: [replacesGuideId] } : null }, select: { isPrivate: true } });
  if (crowdsPrivate(waiting)) return NextResponse.json({ error: "private-mix", reasons: [`${MIXED_REASON} (Split across guides)`] }, { status: 409 });

  // One booking, one guide (lib/booking-twins).
  const ids = (await prisma.booking.findMany({ where: { date, slotIdx, status: { in: ["PENDING", "OFFERED"] }, assignedGuideId: null }, select: { id: true } })).map((b) => b.id);
  const held = await heldElsewhere(ids);
  if (held.length) return NextResponse.json({ error: "held-elsewhere", reasons: held }, { status: 409 });

  const r = await createOffer({ tourId, date, slotIdx, pax, note, durationMin, ttlMinutes: parsed.data.ttlMinutes, createdById: session!.user!.id ?? null, onlyGuideId: guideId ?? null, replacesGuideId: replacesGuideId ?? null });
  if (r.noTour) return NextResponse.json({ error: "no-tour" }, { status: 400 });
  // Already guided: say by whom, and that the offer must say it replaces them (or use Split).
  if (r.staffed) {
    const who = r.staffed.map((g) => `${g.guideId} ${g.name}`).join(", ");
    return NextResponse.json({ error: "slot-staffed", staffed: r.staffed, reasons: [`This tour already has a guide: ${who}. Offer it again only to replace them, or add a second guide with Split on Jobs.`] }, { status: 409 });
  }
  if (r.replaceBlocked) return NextResponse.json({ error: "replace-blocked", reasons: [r.replaceBlocked] }, { status: 409 });
  // The tour already ran — offering it would ask a guide to accept the past.
  if (r.past) return NextResponse.json({ error: "past-date" }, { status: 400 });
  await audit({
    actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null,
    action: "offer.created", entityType: "JobOffer", entityId: r.offerId ?? undefined,
    detail: { date, slotIdx, tourId, candidates: r.candidates, lineSent: r.lineSent, ...(replacesGuideId ? { replacesGuideId } : {}) },
  });
  return NextResponse.json({ ok: true, offerId: r.offerId, candidates: r.candidates, lineSent: r.lineSent });
}

// PATCH { id, guideId } — operator only. Take an OPEN offer and give it to a
// named guide, without waiting for them to tap accept.
//
// 182 offers in production expired with nobody accepting. Some guides never
// respond in the app at all — the job is agreed by phone or LINE and the offer
// just sits there until it lapses, leaving the operator to build the assignment
// by hand afterwards. This closes the offer the same way an acceptance would, so
// one action produces the assignment, the job sheet and the audit trail.
export async function PATCH(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ id: z.string().min(1), guideId: z.string().min(1) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { id, guideId } = parsed.data;

  const guide = await prisma.user.findUnique({ where: { guideId }, select: { guideId: true } });
  if (!guide) return NextResponse.json({ error: "unknown-guide" }, { status: 400 });

  // Reuse the guide's own accept path so every rule it enforces still applies —
  // the clash check that stops one guide holding two overlapping tours, the
  // assignment, the job sheet, the calendar. An operator acting for a guide must
  // not get a laxer path than the guide would.
  const r = await acceptOffer(id, guideId);
  if (!r.ok) {
    const why = r.reason === "taken" ? "Another guide already took this offer."
      : r.reason === "expired" ? "This offer has expired — create a new one, or assign the guide directly."
      : r.reason === "clash" ? "That guide already has a tour overlapping this one."
      : r.reason === "not-offered" ? "This offer was not sent to that guide."
      : r.reason === "already-yours" ? "That guide already has this job."
      : "This offer is no longer open.";
    return NextResponse.json({ error: r.reason ?? "closed", detail: why }, { status: 409 });
  }

  await audit({
    actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null,
    // A distinct action from the guide's own acceptance: the record must show
    // that the operator decided this, not that the guide agreed to it.
    action: "offer.assigned_by_operator", entityType: "JobOffer", entityId: id,
    detail: { guideId },
  });
  return NextResponse.json({ ok: true, guideId });
}

// DELETE { id } — operator only. Cancels/removes a job offer and clears it from
// every guide's bell. Does NOT touch an assignment already made from it.
export async function DELETE(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ id: z.string().min(1) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { id } = parsed.data;
  const offer = await prisma.jobOffer.findUnique({ where: { id }, select: { date: true, slotIdx: true } });
  await prisma.notification.deleteMany({ where: { offerId: id } });
  await prisma.jobOfferResponse.deleteMany({ where: { offerId: id } });
  await prisma.jobOffer.deleteMany({ where: { id } });
  // Return the slot's bookings to pending (if unassigned) so the job isn't stranded.
  if (offer) {
    const assigned = await prisma.assignment.findFirst({ where: { date: offer.date, slotIdx: offer.slotIdx }, select: { id: true } });
    if (!assigned) await prisma.booking.updateMany({ where: { date: offer.date, slotIdx: offer.slotIdx, status: "OFFERED" }, data: { status: "PENDING" } });
  }
  await audit({ actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null, action: "offer.deleted", entityType: "JobOffer", entityId: id });
  return NextResponse.json({ ok: true });
}
