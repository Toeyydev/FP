import { waitingForRoom } from "@/lib/group-room";
import { prisma } from "@/lib/db";
import { ticketsFromRate } from "@/lib/rate-kind";
import { SLOT_TIMES, inTimeOrder } from "@/lib/slots";
import { paxIndex } from "@/lib/assigned-pax";
import { bookingRef } from "@/lib/booking-ref";
import { defaultExpensesForTour, isApproved, isReviewExpense, type Booking as SheetBooking, type Expense } from "@/lib/jobsheet";
import { isPrivateJob, jobTourName } from "@/lib/private-tour";
import { guideSlotBookings } from "@/lib/sheet-bookings";

// A guide's own tours, as the web My Tours (/api/schedule, /api/tour-details) and
// FolkOPS Mobile (/api/mobile/*) both show them. The routes differ only in how
// they know who the guide is — a session cookie or a bearer token — so what they
// answer is worked out once, here, and the two can never drift apart.

export type ScheduleItem = {
  date: string;
  slotIdx: number;
  time: string;
  tourId: string;
  tourName: string;
  pax: number | null;
  note: string | null;
  meetingPoint: string | null;
  durationMin: number | null;
  checkinState: string | null;
  /** Whether the guide has filed the end-of-tour report for this departure. */
  reported: boolean;
};

// "Today" in Bangkok (UTC+7) so a tour earlier today still shows.
export function bangkokToday(nowMs: number = Date.now()): string {
  return new Date(nowMs + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

/** How far back FolkOPS Mobile still lists a tour the guide has not reported on.
 *  Long enough to catch up after a few days off; anything older is the operator's
 *  to chase, not a reminder a guide scrolls past every morning. */
export const UNREPORTED_LOOKBACK_DAYS = 7;

function shiftDay(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// The guide's assigned tours from today onward — and, with `unreportedDays`, the
// ones from the days before that still owe their end-of-tour report.
//
// Without that, a tour vanished from the app at midnight whether or not it had
// been reported: a guide who finished at 18:30 and meant to report in the morning
// woke to nothing to report, and no badge saying they owed one. Nothing on the
// server stops a late report; only the list did.
export async function guideSchedule(guideId: string, nowMs: number = Date.now(), opts: { unreportedDays?: number } = {}): Promise<ScheduleItem[]> {
  const today = bangkokToday(nowMs);
  const lookback = Math.max(0, Math.floor(opts.unreportedDays ?? 0));
  const since = lookback > 0 ? shiftDay(today, -lookback) : today;

  const rows = await prisma.assignment.findMany({
    where: { guideId, date: { gte: since } },
    include: { tour: true },
    orderBy: [{ date: "asc" }, { slotIdx: "asc" }],
    take: 200,
  });

  // Reconcile pax to the SOURCE OF TRUTH (actual bookings for each tour instance),
  // so My Tours matches the job sheet/summary instead of the free-hand offer number.
  let livePax = paxIndex([]);
  // Departures where every one of this guide's guests is a private booking: "Private · <tour>".
  const privateJobs = new Set<string>();
  if (rows.length) {
    const bookings = await prisma.booking.findMany({
      where: { OR: rows.map((a) => ({ tourId: a.tourId, date: a.date, slotIdx: a.slotIdx })), status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } },
      select: { tourId: true, date: true, slotIdx: true, pax: true, assignedGuideId: true, isPrivate: true, status: true },
    });
    // Shared with the operator board, so the two screens can never disagree —
    // and split slots give each guide their own share, not the whole departure.
    livePax = paxIndex(bookings);
    for (const a of rows) {
      const here = bookings.filter((b) => b.tourId === a.tourId && b.date === a.date && b.slotIdx === a.slotIdx);
      if (isPrivateJob(guideShare(here, guideId))) privateJobs.add(`${a.date}|${a.slotIdx}`);
    }
  }

  // Current lifecycle state per tour instance (latest check-in event).
  const state: Record<string, string> = {};
  // Which departures already have the guide's end-of-tour report, so the app can
  // nudge for the ones still missing one.
  const reported = new Set<string>();
  if (rows.length) {
    const [checkins, reports] = await Promise.all([
      prisma.checkin.findMany({
        where: { guideId, OR: rows.map((a) => ({ date: a.date, slotIdx: a.slotIdx })) },
        orderBy: { at: "asc" }, select: { date: true, slotIdx: true, type: true },
      }),
      prisma.tourReport.findMany({
        where: { guideId, OR: rows.map((a) => ({ date: a.date, slotIdx: a.slotIdx })) },
        select: { date: true, slotIdx: true },
      }),
    ]);
    for (const c of checkins) state[`${c.date}|${c.slotIdx}`] = c.type; // ordered asc → last wins
    for (const r of reports) reported.add(`${r.date}|${r.slotIdx}`);
  }

  // Before today, only what is still owed: a past tour already reported is done.
  // Without a lookback the list is exactly what it always was.
  return inTimeOrder(rows).filter((a) => lookback === 0 || a.date >= today || !reported.has(`${a.date}|${a.slotIdx}`)).map((a) => {
    const real = livePax.for(a.tourId, a.date, a.slotIdx, guideId);
    return {
      date: a.date, slotIdx: a.slotIdx, time: SLOT_TIMES[a.slotIdx] ?? "",
      tourId: a.tourId, tourName: jobTourName(a.tour?.name, privateJobs.has(`${a.date}|${a.slotIdx}`)) || a.tourId, pax: real && real > 0 ? real : a.pax, note: a.note,
      meetingPoint: a.tour?.meetingPoint ?? null, durationMin: a.tour?.durationMin ?? null, checkinState: state[`${a.date}|${a.slotIdx}`] ?? null,
      reported: reported.has(`${a.date}|${a.slotIdx}`),
    };
  });
}

// The bookings that are one guide's on a departure. A split departure tags each
// booking with its guide (assignedGuideId): there a guide has only their own, and a
// booking not yet handed to either guide belongs to neither — the operator places
// it. An untagged departure has one guide, who has them all.
// Tags that name only this guide are not a split. One rule with the job sheet (lib/sheet-bookings).
export function guideShare<T extends { assignedGuideId: string | null; isPrivate?: boolean | null }>(bookings: T[], guideId: string): T[] {
  return guideSlotBookings(bookings, guideId);
}

// How long a guide keeps a guest's phone number: until 24 hours after the tour ends
// (owner, 2026-10-17). Enough to return lost property or settle a question the next
// day; after that the number is not the guide's to keep. The tour's end is its
// departure plus the tour's own length, or a full day out when that is not set.
export const GUEST_PHONE_AFTER_TOUR_MS = 24 * 3600_000;
export const DEFAULT_TOUR_MINUTES = 8 * 60;

/** When a guide stops being sent a guest's phone for this departure, in epoch ms. */
export function guestPhoneVisibleUntilMs(date: string, slotIdx: number, durationMin: number | null | undefined): number {
  const [sh, sm] = (SLOT_TIMES[slotIdx] ?? "00:00").split(":").map(Number);
  const [yy, mm, dd] = date.split("-").map(Number);
  const startMs = Date.UTC(yy, mm - 1, dd, sh, sm) - 7 * 3600_000; // Bangkok is UTC+7
  return startMs + (durationMin && durationMin > 0 ? durationMin : DEFAULT_TOUR_MINUTES) * 60_000 + GUEST_PHONE_AFTER_TOUR_MS;
}

// The full details for one assigned job: the assignment + operator tour info +
// the booking customers with the no-shows recorded against each, and how far the
// guide has got (latest check-in). Null when the guide is not assigned to that
// departure. `ownShareOnly` (FolkOPS Mobile) lists only the guide's share of a
// split departure; the web My Tours still lists the whole departure.
export async function guideTourDetails(guideId: string, date: string, slotIdx: number, opts: { ownShareOnly?: boolean; everyPhone?: boolean; nowMs?: number } = {}) {
  const assignment = await prisma.assignment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } } });
  if (!assignment) return null;

  const [tour, atSlot, lastCheckin, sheet, payment] = await Promise.all([
    prisma.tour.findUnique({ where: { id: assignment.tourId } }),
    prisma.booking.findMany({
      where: { tourId: assignment.tourId, date, slotIdx, status: { in: ["OFFERED", "ASSIGNED", "PENDING"] } },
      // A fixed order: without it the list reshuffles each time a guest is checked in.
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      // assignedGuideId and isPrivate are read to work out the guide's share, never sent.
      // `id` is sent: the app needs it to report per-booking no-shows precisely.
      // `arrivedAt` is sent: when the guest was checked in (scan or tick), so the list shows it.
      // `phone` IS sent — the guide calls the guest from the job screen. The channel
      // passes it unmasked (contactDetailsHidden=false on every booking checked), and
      // parseBokun drops it when that flag says otherwise. The OTA relay email is
      // deliberately never carried: mail to it goes back through the channel, not to
      // the guest, so it would only look like a contact detail without being one.
      select: { id: true, customerName: true, confirmationCode: true, externalRef: true, pax: true, source: true, noShowPax: true, arrivedAt: true, phone: true, assignedGuideId: true, isPrivate: true, status: true, rateTitle: true },
    }),
    prisma.checkin.findFirst({ where: { guideId, date, slotIdx }, orderBy: { at: "desc" }, select: { type: true } }),
    prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { bookings: true, expenses: true, approvalStatus: true } }),
    prisma.tourPayment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { status: true } }),
  ]);

  // A booking waiting because the group is full is nobody's guest yet (lib/group-room).
  const full = waitingForRoom(atSlot);
  const bookings = atSlot.filter((b) => !full.has(b));

  // Whether a booking's guests already have their entrance tickets is the job
  // sheet's Tickets tag, matched the way the sheet writes its rows: by booking
  // reference. A value someone chose on the sheet always wins. A blank (or no row)
  // is filled from the booking's Rate where the Rate is unambiguous (lib/rate-kind),
  // by the same rule the job sheet itself shows (api/jobsheet GET): only while the
  // sheet is neither approved nor paid — an approved or paid sheet is shown as saved.
  // The guide sees both screens, so they must agree. Unknown stays "" (no badge).
  const inferTickets = !sheet || (!isApproved(sheet.approvalStatus) && payment?.status !== "PAID");
  const ticketsByRef = new Map<string, SheetBooking["tickets"]>();
  for (const row of ((sheet?.bookings as SheetBooking[] | null) ?? [])) {
    if (row?.bookingNo) ticketsByRef.set(row.bookingNo, row.tickets ?? "");
  }
  const ticketsFor = (ref: string, rateTitle: string | null): string => {
    const saved = ticketsByRef.get(ref);
    if (saved?.trim() || !inferTickets) return saved ?? "";
    return ticketsFromRate(rateTitle);
  };

  // The costs this tour actually runs up. The operator's saved set when there is
  // one, otherwise the standard set for this tour — so a guide reporting an evening
  // Wat Pho tour is not handed the Grand Palace's tickets to delete by hand.
  // Review rewards are the guide's compensation, not a tour cost, and are left out.
  const sheetExpenses = (sheet?.expenses as Expense[] | null) ?? null;
  const expenses = (sheetExpenses?.length ? sheetExpenses : defaultExpensesForTour(tour?.name, assignment.tourId))
    .filter((e) => !isReviewExpense(e))
    .map((e) => ({ description: e.description, price: e.price ?? null, pax: e.pax ?? null, unit: e.unit ?? null, expenseType: e.expenseType ?? null, paidBy: e.paidBy ?? null }));

  const own = guideShare(bookings, guideId);
  const shown = opts.ownShareOnly ? own : bookings;
  // A split departure lists every guest on the web view, but a guest's phone goes only to
  // the guide they are assigned to. The other guide sees the name, never the number. An
  // operator (everyPhone) keeps seeing every number, as they always have.
  // A guide's numbers also lapse 24 hours after the tour ends (guestPhoneVisibleUntilMs).
  // The operator's view keeps them: the company still holds the booking.
  const phoneVisibleUntil = guestPhoneVisibleUntilMs(date, slotIdx, tour?.durationMin);
  const phonesLapsed = !opts.everyPhone && (opts.nowMs ?? Date.now()) > phoneVisibleUntil;
  const mine = new Set(phonesLapsed ? [] : (opts.everyPhone ? bookings : own).map((b) => b.id));
  return {
    date, slotIdx, time: SLOT_TIMES[slotIdx] ?? "",
    pax: assignment.pax, note: assignment.note, checkinState: lastCheckin?.type ?? null,
    tour: tour ? {
      id: tour.id, name: jobTourName(tour.name, isPrivateJob(own)), time: tour.time,
      meetingPoint: tour.meetingPoint, itinerary: tour.itinerary, included: tour.included, bring: tour.bring,
      // Where the guide checks in and how close counts — so the app can show the
      // distance before they press the button, by the same rule recordCheckin applies.
      meetingLat: tour.meetingLat ?? null, meetingLng: tour.meetingLng ?? null, meetingRadiusM: tour.meetingRadiusM ?? null,
    } : null,
    expenses,
    // When the guide stops being sent the guests' numbers, so the app can say so.
    phoneVisibleUntil: opts.everyPhone ? null : new Date(phoneVisibleUntil).toISOString(),
    bookings: shown.map((b) => ({ id: b.id, customerName: b.customerName, confirmationCode: b.confirmationCode, externalRef: b.externalRef, pax: b.pax, source: b.source, noShowPax: b.noShowPax, arrivedAt: b.arrivedAt?.toISOString() ?? null, phone: mine.has(b.id) ? b.phone : null, tickets: ticketsFor(bookingRef(b.externalRef, b.confirmationCode), b.rateTitle) })),
  };
}
