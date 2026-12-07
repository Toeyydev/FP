import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { isAdmin } from "@/lib/roles";
import { audit } from "@/lib/audit";
import { isApproved } from "@/lib/jobsheet";
import { SHEET_BOOKING_STATUSES } from "@/lib/sheet-bookings";
import { DASHBOARD_CACHE_KEY, forgetCached } from "@/lib/api-cache";
import { syncDepartureCalendar } from "@/lib/tour-calendar-sync";
import { jobBookings, tourChangeBlockers, tourChangeNote, tourChoices } from "@/lib/job-tour-change";

export const dynamic = "force-dynamic";

// Change tour — admin only (lib/job-tour-change). GET is the plan and writes nothing: the
// tours to choose from, the bookings that would move, and what blocks the change. POST makes
// it, in one transaction, with the reason and the before/after in the history. The admin is
// checked in the session AND the database; the audit names them.
const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const keyZ = z.object({ guideId: z.string().min(1).max(40), date: z.string().regex(dateRe), slotIdx: z.number().int().min(0).max(20) });
const postZ = keyZ.extend({ tourId: z.string().min(1).max(40), reason: z.string().max(300) });
type Key = z.infer<typeof keyZ>;

async function adminActor(): Promise<{ id: string; role: string; name: string } | null> {
  const session = await auth();
  if (!isAdmin(session?.user?.role) || !session?.user?.id) return null;
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, role: true, fullName: true, displayName: true, email: true } });
  if (!me || me.role !== "ADMIN") return null;
  return { id: me.id, role: me.role, name: (me.fullName || me.displayName || me.email || me.id).trim() };
}

async function load(k: Key) {
  const sheet = await prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: k }, select: { id: true, ref: true, tourId: true, bookings: true, operatorNote: true, approvalStatus: true, peakDocumentNo: true, peakSyncStatus: true, updatedAt: true } });
  if (!sheet) return null;
  const [tours, assignment, tourPayment, payJob, batchItem, handover, atSlot, others] = await Promise.all([
    prisma.tour.findMany({ select: { id: true, name: true, time: true } }),
    prisma.assignment.findUnique({ where: { guideId_date_slotIdx: k }, select: { id: true, tourId: true } }),
    prisma.tourPayment.findUnique({ where: { guideId_date_slotIdx: k }, select: { status: true } }),
    prisma.guidePaymentJob.findFirst({ where: { ...k, active: true }, select: { id: true } }),
    prisma.paymentBatchItem.findUnique({ where: { guideId_date_slotIdx: k }, select: { id: true } }),
    prisma.tourHandover.findFirst({ where: { date: k.date, slotIdx: k.slotIdx, OR: [{ fromGuideId: k.guideId }, { toGuideId: k.guideId }] }, select: { id: true } }),
    prisma.booking.findMany({ where: { date: k.date, slotIdx: k.slotIdx, status: { in: [...SHEET_BOOKING_STATUSES] } }, select: { id: true, tourId: true, assignedGuideId: true, externalRef: true, confirmationCode: true, customerName: true, pax: true } }),
    prisma.assignment.findMany({ where: { date: k.date, slotIdx: k.slotIdx, guideId: { not: k.guideId } }, select: { guideId: true, tourId: true } }),
  ]);
  const rows = (sheet.bookings as { bookingNo?: string | null }[] | null) ?? [];
  const bookings = jobBookings(atSlot, {
    guideId: k.guideId, tourId: sheet.tourId, sheetRefs: rows.map((r) => r.bookingNo ?? ""),
    otherGuidesOnTour: others.some((o) => o.tourId === sheet.tourId),
  });
  const state = {
    approved: isApproved(sheet.approvalStatus), paid: tourPayment?.status === "PAID", inPayment: !!payJob, inBatch: !!batchItem,
    peakDocumentNo: sheet.peakSyncStatus === "VOIDED" ? null : sheet.peakDocumentNo ?? null, handover: !!handover,
  };
  return { sheet, tours, assignment, tourPayment, bookings, others, state };
}

export async function GET(req: NextRequest) {
  if (!(await adminActor())) return NextResponse.json({ error: "forbidden", reasons: ["Only an admin can change a job's tour"] }, { status: 403 });
  const q = req.nextUrl.searchParams;
  const k = keyZ.safeParse({ guideId: q.get("guideId"), date: q.get("date"), slotIdx: Number(q.get("slotIdx")) });
  if (!k.success) return NextResponse.json({ error: "bad-query" }, { status: 400 });
  const f = await load(k.data);
  if (!f) return NextResponse.json({ error: "not-found", reasons: ["No such job sheet"] }, { status: 404 });
  // What blocks it whatever tour is chosen — a reason is still to be written.
  const blockers = tourChangeBlockers({ fromTourId: f.sheet.tourId, toTourId: "-", tours: [{ id: "-", name: "" }], reason: "---", sheet: f.state });
  return NextResponse.json({
    tour: f.tours.find((t) => t.id === f.sheet.tourId) ?? { id: f.sheet.tourId, name: f.sheet.tourId },
    choices: tourChoices(f.tours, k.data.slotIdx, f.sheet.tourId),
    bookings: f.bookings.map((b) => ({ ref: b.externalRef || b.confirmationCode || b.id, name: b.customerName ?? "", pax: b.pax ?? 0 })),
    blockers,
  });
}

export async function POST(req: NextRequest) {
  const actor = await adminActor();
  if (!actor) return NextResponse.json({ error: "forbidden", reasons: ["Only an admin can change a job's tour"] }, { status: 403 });
  const p = postZ.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { tourId: toTourId, reason, ...k } = p.data;
  const f = await load(k);
  if (!f) return NextResponse.json({ error: "not-found", reasons: ["No such job sheet"] }, { status: 404 });
  const fromTourId = f.sheet.tourId;
  const reasons = tourChangeBlockers({ fromTourId, toTourId, tours: f.tours, reason, sheet: f.state });
  if (reasons.length) return NextResponse.json({ error: "not-changeable", reasons }, { status: 409 });

  const name = (id: string) => f.tours.find((t) => t.id === id)?.name ?? id;
  // Another guide already runs the new tour here: the moved bookings are tagged to this guide,
  // so the two jobs keep their own guests. Otherwise their tag is left as it was (#372).
  const tag = f.others.some((o) => o.tourId === toTourId);
  const ids = f.bookings.map((b) => b.id);
  const where = { guideId: k.guideId, date: k.date, slotIdx: k.slotIdx };
  const ok = await prisma.$transaction(async (tx) => {
    // Saved by someone else since the plan was read: change nothing, say so.
    const hit = await tx.jobSheet.updateMany({
      where: { id: f.sheet.id, updatedAt: f.sheet.updatedAt },
      data: { tourId: toTourId, operatorNote: tourChangeNote(f.sheet.operatorNote, { from: name(fromTourId), to: name(toTourId), reason }) },
    });
    if (!hit.count) return false;
    if (f.assignment) await tx.assignment.update({ where: { id: f.assignment.id }, data: { tourId: toTourId } });
    await tx.jobOffer.updateMany({ where: { date: k.date, slotIdx: k.slotIdx, tourId: fromTourId, assignedGuideId: k.guideId }, data: { tourId: toTourId } });
    // Pinned, so the channel sync does not file them back under the old tour.
    if (ids.length) await tx.booking.updateMany({ where: { id: { in: ids } }, data: { tourId: toTourId, datePinned: true, ...(tag ? { assignedGuideId: k.guideId } : {}) } });
    await tx.checkin.updateMany({ where, data: { tourId: toTourId } });
    await tx.tourReport.updateMany({ where, data: { tourId: toTourId } });
    await tx.guideRating.updateMany({ where, data: { tourId: toTourId } });
    if (f.tourPayment) await tx.tourPayment.updateMany({ where: { ...where, status: { not: "PAID" } }, data: { tourId: toTourId } });
    return true;
  });
  if (!ok) return NextResponse.json({ error: "stale", reasons: ["This job sheet changed meanwhile — reload and try again"] }, { status: 409 });

  await audit({
    actorId: actor.id, actorRole: actor.role, action: "jobsheet.tour_changed", entityType: "JobSheet", entityId: f.sheet.id,
    detail: { ref: f.sheet.ref, ...k, actorName: actor.name, reason: reason.trim(),
      before: { tourId: fromTourId, tourName: name(fromTourId) }, after: { tourId: toTourId, tourName: name(toTourId) },
      bookings: f.bookings.map((b) => ({ id: b.id, ref: b.externalRef || b.confirmationCode, tourIdBefore: b.tourId })), taggedToGuide: tag },
  });
  forgetCached(DASHBOARD_CACHE_KEY);
  // The guide's calendar event carries the tour name. After the commit; best-effort.
  if (f.assignment) await syncDepartureCalendar(k.date, k.slotIdx).catch(() => {});
  return NextResponse.json({ ok: true, tourId: toTourId, tourName: name(toTourId), bookings: ids.length });
}
