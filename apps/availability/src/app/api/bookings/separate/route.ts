import { tourForKind } from "@/lib/bookings";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DASHBOARD_CACHE_KEY, forgetCached } from "@/lib/api-cache";
import { PAX_PER_GUIDE } from "@/lib/capacity";
import { SLOT_COUNT, SLOT_TIMES } from "@/lib/slots";
import { isApproved, type Expense } from "@/lib/jobsheet";
import type { ProtectedRow } from "@/lib/protected-expense-fields";
import { SHEET_BOOKING_STATUSES, type SheetBooking } from "@/lib/sheet-bookings";
import { bookingKeys, removeMovedRows } from "@/lib/departure-move";
import { currentOwners, separateBlockers, separateNote } from "@/lib/private-tour";
import { pinSlotOwners, recountExpenses } from "@/lib/slot-owners";
import { directAssign, directAssignBlockers } from "@/lib/direct-assign";
import { handoverLock } from "@/lib/tour-handover-server";
import { reconcileDeparture } from "@/lib/booking-reconcile";
import { notifyGuide } from "@/lib/booking-import";
import { pushTourToCalendars } from "@/lib/tour-calendar-sync";
import { tourStartMs } from "@/lib/no-show-count";

export const dynamic = "force-dynamic";

class Changed extends Error {}

// POST /api/bookings/separate — operators only. แยกไกด์ from a job sheet: the chosen guests of
// one guide's job get another guide at the SAME date and time, with a job sheet, number and
// fee of their own. For a private party beside a join-in group (isPrivate marks them), or any
// group that should be guided apart. The other guide may already have a job at this time.
// Nobody else's job is touched, and any blocker means nothing is written.
const bodyZ = z.object({
  guideId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slotIdx: z.number().int().min(0).max(SLOT_COUNT - 1),
  refs: z.array(z.string().min(1).max(80)).min(1).max(40),
  toGuideId: z.string().min(1),
  isPrivate: z.boolean(),
  // The operator confirmed a group over the seat cap (owner, 25 Dec 2026). Never the default.
  overCap: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const session = await auth();
  const role = session?.user?.role;
  if (role !== "OPERATOR" && role !== "ADMIN") return NextResponse.json({ error: "operators only" }, { status: 403 });
  const parsed = bodyZ.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { guideId, date, slotIdx, toGuideId, isPrivate } = parsed.data;
  const at = { date, slotIdx };
  const refuse = (reasons: string[]) => NextResponse.json({ error: "not-separable", reasons }, { status: 409 });

  const jobState = async (g: string) => {
    const k = { guideId: g, ...at };
    const [sheet, pay, payJob, user] = await Promise.all([
      prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: k } }),
      prisma.tourPayment.findUnique({ where: { guideId_date_slotIdx: k }, select: { status: true } }),
      prisma.guidePaymentJob.findFirst({ where: { ...k, active: true }, select: { id: true } }),
      prisma.user.findUnique({ where: { guideId: g }, select: { displayName: true } }),
    ]);
    return { sheet, name: user?.displayName ?? g, approved: isApproved(sheet?.approvalStatus), paid: pay?.status === "PAID" || !!payJob,
      peakDocumentNo: sheet?.peakSyncStatus === "VOIDED" ? null : sheet?.peakDocumentNo ?? null };
  };
  const [assigns, sheets, live, from, to, handover] = await Promise.all([
    prisma.assignment.findMany({ where: at, select: { id: true, guideId: true, tourId: true } }),
    prisma.jobSheet.findMany({ where: at, select: { guideId: true, bookings: true } }),
    prisma.booking.findMany({ where: { ...at, status: { in: [...SHEET_BOOKING_STATUSES] } }, select: { id: true, status: true, tourId: true, pax: true, assignedGuideId: true, isPrivate: true, externalRef: true, confirmationCode: true } }),
    jobState(guideId), jobState(toGuideId), handoverLock(date, slotIdx),
  ]);
  const fromJob = assigns.find((a) => a.guideId === guideId);
  if (!fromJob) return refuse([`${guideId} is not on this tour any more — reload`]);
  const toJob = assigns.find((a) => a.guideId === toGuideId);

  const refs = [...new Set(parsed.data.refs.map((r) => r.trim()).filter(Boolean))];
  const found = refs.map((ref) => ({ ref, booking: live.find((b) => bookingKeys(b).includes(ref.toLowerCase())) ?? null }));
  const chosen = [...new Set(found.map((f) => f.booking).filter((b): b is (typeof live)[number] => !!b))];
  const owners = currentOwners(live, assigns, sheets);
  const there = toJob ? live.filter((b) => owners.get(b.id) === toGuideId) : [];
  const staying = live.filter((b) => owners.get(b.id) === guideId && !chosen.includes(b));
  const toPaxAfter = [...there, ...chosen].reduce((s, b) => s + (b.pax ?? 0), 0);
  const reasons = separateBlockers({
    refs, unmatched: found.filter((f) => !f.booking).map((f) => f.ref),
    notTheirs: found.filter((f) => f.booking && owners.get(f.booking.id) !== guideId).map((f) => f.ref),
    started: tourStartMs(date, slotIdx) <= Date.now(), sameGuide: toGuideId === guideId,
    staying, there, joining: chosen.map(() => ({ isPrivate })),
    joiningPax: toPaxAfter, maxPax: PAX_PER_GUIDE, overCap: parsed.data.overCap === true,
    from, to: toJob ? to : null,
  });
  if (handover) reasons.push(handover);
  // The guests' own tour when they all have one (a private product); else this job's tour.
  const tours = [...new Set(chosen.map((b) => b.tourId))];
  const theirs = tours.length === 1 && tours[0] ? tours[0] : fromJob.tourId;
  // A new private job takes the private tour's code (lib/bookings tourForKind).
  const filed = tourForKind(theirs, slotIdx, isPrivate) ?? theirs;
  const tourId = toJob && toJob.tourId === theirs ? theirs : filed;
  if (!toJob && toGuideId !== guideId) reasons.push(...(await directAssignBlockers({ guideId: toGuideId, ...at, tourId: fromJob.tourId }, { joining: true })));
  else if (toJob && toJob.tourId !== tourId) reasons.push(`${to.name} runs another tour at this time`);
  if (reasons.length) return refuse(reasons);

  // 1 — who is with whom, and the sheet the guests leave, together. The sheet is written only
  // if nobody saved it since it was read.
  const ids = chosen.map((b) => b.id);
  const pax = chosen.reduce((s, b) => s + (b.pax ?? 0), 0);
  const rows = (from.sheet?.bookings as unknown as SheetBooking[] | null) ?? [];
  const cut = removeMovedRows(rows, new Set(chosen.flatMap(bookingKeys)));
  const guests = (l: SheetBooking[]) => l.reduce((s, r) => s + (Number(r.bookedPax) || 0), 0);
  const expenses = recountExpenses((from.sheet?.expenses as unknown as (Expense & ProtectedRow)[] | null) ?? [], guests(rows), guests(cut.kept), !!from.sheet?.guideExpensesAt);
  try {
    await prisma.$transaction(async (tx) => {
      await pinSlotOwners(tx, date, slotIdx);
      const hit = await tx.booking.updateMany({ where: { id: { in: ids }, assignedGuideId: guideId, ...at, status: { in: [...SHEET_BOOKING_STATUSES] } }, data: { assignedGuideId: toGuideId, status: "OFFERED", isPrivate, ...(tourId !== theirs ? { tourId } : {}) } });
      if (hit.count !== ids.length) throw new Changed();
      if (from.sheet) {
        const w = await tx.jobSheet.updateMany({
          where: { id: from.sheet.id, updatedAt: from.sheet.updatedAt },
          data: { bookings: cut.kept as unknown as Prisma.InputJsonValue, expenses: expenses.rows as unknown as Prisma.InputJsonValue, operatorNote: separateNote(from.sheet.operatorNote, { guide: `${to.name} (${toGuideId})`, isPrivate, refs }) },
        });
        if (w.count !== 1) throw new Changed();
      }
    });
  } catch (e) {
    if (e instanceof Changed) return refuse(["Someone changed this job at the same time — reload and try again"]);
    throw e;
  }

  // 2 — the other guide's job. A new one brings its assignment, job sheet, number, calendar
  // invite and notice (lib/direct-assign). If that fails, everything goes back as it was.
  if (!toJob) {
    try {
      await directAssign({ guideId: toGuideId, ...at, tourId, pax, note: `${isPrivate ? "Private · " : ""}${refs.join(", ")}`.slice(0, 280) }, { id: session!.user!.id ?? null, role: role ?? null }, { joining: true });
    } catch (e) {
      await prisma.$transaction(async (tx) => {
        for (const b of chosen) await tx.booking.update({ where: { id: b.id }, data: { assignedGuideId: guideId, status: b.status, isPrivate: b.isPrivate, tourId: b.tourId } });
        if (from.sheet) await tx.jobSheet.update({ where: { id: from.sheet.id }, data: { bookings: from.sheet.bookings as Prisma.InputJsonValue, expenses: from.sheet.expenses as Prisma.InputJsonValue, operatorNote: from.sheet.operatorNote } });
        await tx.assignment.deleteMany({ where: { guideId: toGuideId, ...at } });
      });
      return NextResponse.json({ error: "assign-failed", reasons: [`Could not put ${to.name} on the tour — nothing changed. ${(e as Error).message ?? ""}`.trim()] }, { status: 500 });
    }
  }
  // 3 — both jobs' expected guests follow (and the rows, for a guide who already had a job).
  const since = new Date();
  try { await reconcileDeparture(at, { source: "manual-sync", reason: `แยกไกด์: ${refs.join(", ")} → ${toGuideId}` }); } catch { /* best-effort: the guests are placed; the sweep retries */ }
  // The Tickets an operator had written on the rows go with the guests.
  const toKey = { guideId_date_slotIdx: { guideId: toGuideId, ...at } };
  const toSheet = await prisma.jobSheet.findUnique({ where: toKey, select: { id: true, ref: true, bookings: true, updatedAt: true } });
  const toRows = (toSheet?.bookings as unknown as SheetBooking[] | null) ?? [];
  const carried = toRows.map((r) => {
    const b = chosen.find((x) => bookingKeys(x).includes((r.bookingNo ?? "").trim().toLowerCase()));
    const was = b && cut.removed.find((x) => bookingKeys(b).includes((x.bookingNo ?? "").trim().toLowerCase()));
    return was?.tickets?.trim() && was.tickets !== r.tickets ? { ...r, tickets: was.tickets } : r;
  });
  if (toSheet && carried.some((r, i) => r !== toRows[i])) await prisma.jobSheet.updateMany({ where: { id: toSheet.id, updatedAt: toSheet.updatedAt }, data: { bookings: carried as unknown as Prisma.InputJsonValue } });

  await audit({ actorId: session!.user!.id ?? null, actorRole: role, action: "bookings.separated", entityType: "JobSheet", entityId: from.sheet?.id ?? `${guideId}|${date}|${slotIdx}`,
    detail: { guideId, toGuideId, ...at, tourId, refs, pax, isPrivate, guideAdded: !toJob, expensesKept: expenses.kept, ...(toPaxAfter > PAX_PER_GUIDE ? { overCap: true, cap: PAX_PER_GUIDE, toGuidePax: toPaxAfter } : {}) } });
  forgetCached(DASHBOARD_CACHE_KEY);

  // The first guide hears once: from the sync when it announced a new count, else from here.
  try {
    const told = await prisma.auditLog.count({ where: { action: "booking.guide_state_notified", entityId: fromJob.id, createdAt: { gte: since } } });
    const left = staying.reduce((s, b) => s + (b.pax ?? 0), 0);
    if (!told) await notifyGuide(guideId, `Your group changed: ${date} · ${SLOT_TIMES[slotIdx] ?? ""} · ${refs.join(", ")} (${pax} pax) now ${refs.length === 1 ? "has" : "have"} another guide. You guide ${left} pax.`, "Your group changed", `${date} · ${SLOT_TIMES[slotIdx] ?? ""} · ${left} pax`, undefined, { url: `/tour-details?date=${date}&slotIdx=${slotIdx}`, email: false });
  } catch { /* a notice never undoes the change */ }
  try { await pushTourToCalendars(guideId, date, slotIdx); } catch { /* the calendar never blocks this */ }
  return NextResponse.json({ ok: true, toGuideId, toGuideName: to.name, ref: toSheet?.ref ?? null, pax, onSheet: !!toSheet, expensesKept: expenses.kept });
}
