import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { SLOT_COUNT, SLOT_TIMES, inTimeOrder } from "@/lib/slots";
import { productKey, isChannelProductName, slotAwareTourId, kinJobTourId, tourForKind, isPrivateTourId, isFoodTourId } from "@/lib/bookings";
import { todayD, ymd } from "@/lib/dates";
import { reconcileAssignedBookings, autoAttachLate, autoSyncBokun, followGuideTour } from "@/lib/booking-import";
import { groupFullAt, reconcileBookingChange, reconcileWithdrawn, type Withdrawn } from "@/lib/booking-reconcile";
import { withTimeout } from "@/lib/api-cache";
import { DASHBOARD_CACHE_KEY, forgetCached } from "@/lib/api-cache";
import { DIRECT_SOURCE, isDirectRef } from "@/lib/booking-ref";
import { nextDirectBookingRef } from "@/lib/direct-booking-ref";

// What a booking was, just before an operator hides or deletes it: enough for its old
// departure to be reconciled afterwards (a deleted row cannot say where it was).
const WITHDRAWN_SELECT = { id: true, status: true, date: true, slotIdx: true, externalRef: true, confirmationCode: true, tourId: true, assignedGuideId: true, isPrivate: true, pax: true } as const;
async function reconcileAfterWithdrawal(before: Withdrawn[]): Promise<void> {
  // The job follows: the booking's row comes off like a cancellation's, under the same
  // rules (evidence kept, approved/certified/paid jobs left for review). Best-effort — the
  // operator's action is already saved; the sweep catches anything this misses.
  try { await reconcileWithdrawn(before, { source: "manual-sync", reason: "booking removed by an operator" }); } catch { /* see above */ }
}

function ops(role?: string) {
  return role === "OPERATOR" || role === "ADMIN";
}

// GET — operator inbox: recent non-ignored bookings + tours for mapping.
// With ?id=… returns that single booking in full (incl. the raw Bokun payload).
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = req.nextUrl.searchParams.get("id");
  if (id) {
    const booking = await prisma.booking.findUnique({ where: { id } });
    if (!booking) return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json({ booking });
  }
  const sp = req.nextUrl.searchParams;
  // Slot bookings for the Dispatch split modal: every guest at this date+slot with
  // its current guide tag, so an assigned tour can be re-split across guides.
  if (sp.get("slot") === "1") {
    const sd = sp.get("date") || ""; const si = Number(sp.get("slotIdx"));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sd) || !Number.isInteger(si)) return NextResponse.json({ error: "bad-params" }, { status: 400 });
    const rows = await prisma.booking.findMany({
      where: { date: sd, slotIdx: si, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } },
      select: { id: true, customerName: true, externalRef: true, confirmationCode: true, pax: true, assignedGuideId: true, isPrivate: true, tourId: true, specialRequests: true, rateTitle: true, productName: true },
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json({ bookings: rows });
  }
  // Full Bookings table view: ?view=all with optional status / source / q filters.
  if (sp.get("view") === "all") {
    const status = sp.get("status") || "";
    const source = sp.get("source") || "";
    const month = sp.get("month") || ""; // YYYY-MM — show only that month's bookings
    const q = (sp.get("q") || "").trim();
    const tour = sp.get("tour") || ""; // a tour id, or "none" for bookings with no tour connected
    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (tour === "none") where.tourId = null;
    else if (tour) where.tourId = tour;
    if (source) where.source = source;
    if (/^\d{4}-\d{2}$/.test(month)) where.date = { gte: `${month}-01`, lte: `${month}-31` };
    if (q) where.OR = [
      { customerName: { contains: q, mode: "insensitive" } },
      { confirmationCode: { contains: q, mode: "insensitive" } },
      { externalRef: { contains: q, mode: "insensitive" } },
      { productName: { contains: q, mode: "insensitive" } },
      { paymentRef: { contains: q, mode: "insensitive" } },
    ];
    const [found, tours, sourceRows] = await Promise.all([
      prisma.booking.findMany({
        where,
        orderBy: [{ date: "desc" }, { createdAt: "desc" }],
        take: 1000,
        select: { id: true, source: true, confirmationCode: true, externalRef: true, productName: true, tourId: true, date: true, startTime: true, slotIdx: true, pax: true, customerName: true, status: true, createdAt: true, assignedGuideId: true, isPrivate: true },
      }),
      prisma.tour.findMany({ orderBy: { id: "asc" }, select: { id: true, name: true, time: true } }),
      // The sources actually stored ("GetYourGuide", "Viator.com", …) — the filter must
      // offer these, not guessed short names that match nothing.
      prisma.booking.findMany({ distinct: ["source"], select: { source: true }, orderBy: { source: "asc" } }),
    ]);
    // One guest, one row: a hidden duplicate, or an earlier booking cancelled when the guest
    // rebooked under the same number, is not listed beside the live one — an old 08:30 row read
    // as "this guest is at 08:30" (27 Dec 2026). Asking for that status still shows them.
    const refs = [...new Set(found.filter((b) => b.externalRef && ["IGNORED", "CANCELLED"].includes(b.status)).map((b) => b.externalRef!))];
    const liveRefs = !status && refs.length ? new Set((await prisma.booking.findMany({ where: { externalRef: { in: refs }, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } }, select: { externalRef: true } })).map((b) => b.externalRef)) : new Set<string | null>();
    const bookings = found.filter((b) => !(["IGNORED", "CANCELLED"].includes(b.status) && b.externalRef && liveRefs.has(b.externalRef)));
    // Attach the assigned guide (if any) so the All-bookings view tracks who is
    // handling each tour — turning the list into a follow-everything board.
    const dates = [...new Set(bookings.filter((b) => b.date && b.slotIdx != null).map((b) => b.date!))];
    const assigns = dates.length ? await prisma.assignment.findMany({ where: { date: { in: dates } }, select: { date: true, slotIdx: true, guideId: true } }) : [];
    const guideIds = [...new Set(assigns.map((a) => a.guideId))];
    const guideUsers = guideIds.length ? await prisma.user.findMany({ where: { guideId: { in: guideIds } }, select: { guideId: true, displayName: true } }) : [];
    const gName = new Map(guideUsers.map((g) => [g.guideId, g.displayName]));
    const aMap = new Map<string, string[]>();
    for (const a of assigns) { const k = `${a.date}|${a.slotIdx}`; aMap.set(k, [...(aMap.get(k) ?? []), a.guideId]); }
    // The booking's own guide; with one guide on the slot, that guide. With several and no
    // tag, nobody's yet (owner, 22 Nov 2026) — not whichever guide happened to come last.
    // Nor while it still waits: a private booking beside a join-in guide was shown as that
    // guide's although nobody had it (27 Dec 2026). Past days keep the one guide's name.
    const waits = (b: { status: string; date: string | null; assignedGuideId: string | null }) =>
      b.status === "PENDING" && !b.assignedGuideId && !!b.date && b.date >= ymd(todayD());
    const withGuide = bookings.map((b) => {
      const at = b.date && b.slotIdx != null ? aMap.get(`${b.date}|${b.slotIdx}`) ?? [] : [];
      const gid = b.assignedGuideId && at.includes(b.assignedGuideId) ? b.assignedGuideId : at.length === 1 && !waits(b) ? at[0] : undefined;
      return { ...b, guideId: gid ?? null, guide: gid ? (gName.get(gid) ?? gid) : null };
    });
    return NextResponse.json({ bookings: withGuide, tours, sources: sourceRows.map((r) => r.source).filter(Boolean) });
  }

  // Auto-combine: fold any pending booking whose slot is already assigned into that
  // guide's job before listing, so the inbox self-reconciles with no manual step.
  void autoSyncBokun(); // background: keep the inbox current with Bokun (throttled), non-blocking
  // Best-effort auto-combine: race it against a timeout so a large/slow reconcile can
  // never block the inbox response (it keeps running in the background and is idempotent,
  // so anything it doesn't finish in time is folded in on the next load). Mirrors how the
  // dashboard guards the same sweep. This was previously an unbounded blocking await —
  // the main cause of the inbox getting slow as bookings accumulate.
  await withTimeout(reconcileAssignedBookings().catch(() => {}), 5_000, undefined);

  // Hide bookings whose tour date has already passed (Bangkok civil date) from the
  // incoming inbox — keep undated bookings (date == null) because those still need
  // the operator to map a date. Past bookings remain in the full ?view=all history.
  const today = ymd(todayD());
  const [waiting, tours] = await Promise.all([
    prisma.booking.findMany({
      where: {
        status: { in: ["PENDING", "OFFERED", "ASSIGNED"] },
        OR: [{ date: null }, { date: { gte: today } }],
      },
      orderBy: [{ date: "asc" }, { slotIdx: "asc" }, { createdAt: "asc" }],
      take: 500,
      select: { id: true, source: true, confirmationCode: true, externalRef: true, productName: true, tourId: true, date: true, startTime: true, slotIdx: true, pax: true, customerName: true, status: true, assignedGuideId: true, isPrivate: true },
    }),
    prisma.tour.findMany({ orderBy: { id: "asc" } }),
  ]);
  const bookings = inTimeOrder(waiting);
  // Attach the assigned guide (if the slot is already dispatched) so the inbox can
  // badge those groups as handled instead of offering them again.
  const aDates = [...new Set(bookings.filter((b) => b.date && b.slotIdx != null).map((b) => b.date!))];
  const aRows = aDates.length ? await prisma.assignment.findMany({ where: { date: { in: aDates } }, select: { date: true, slotIdx: true, guideId: true, tourId: true, pax: true }, orderBy: { guideId: "asc" } }) : [];
  const aGuideIds = [...new Set(aRows.map((a) => a.guideId))];
  const aUsers = aGuideIds.length ? await prisma.user.findMany({ where: { guideId: { in: aGuideIds } }, select: { guideId: true, displayName: true } }) : [];
  const aName = new Map(aUsers.map((g) => [g.guideId, g.displayName]));
  const heldPax = new Map<string, number>();
  for (const b of bookings) {
    if (!b.assignedGuideId || !b.date || b.slotIdx == null || !b.tourId) continue;
    const k = `${b.date}|${b.slotIdx}|${b.assignedGuideId}`;
    heldPax.set(k, (heldPax.get(k) ?? 0) + (b.pax ?? 0));
  }
  const aBySlot = new Map<string, typeof aRows>();
  for (const a of aRows) { const k = `${a.date}|${a.slotIdx}`; aBySlot.set(k, [...(aBySlot.get(k) ?? []), a]); }
  // Waiting because the guide's group is full (12) — decided with the job sheets, exactly as
  // the reconciliation does, so the inbox never names a guide whose sheet lacks the guest.
  const waitingDeps = new Map(bookings.filter((b) => b.status === "PENDING" && !b.assignedGuideId && b.date && b.slotIdx != null && aBySlot.has(`${b.date}|${b.slotIdx}`)).map((b) => [`${b.date}|${b.slotIdx}`, { date: b.date!, slotIdx: b.slotIdx! }]));
  const groupFull = await groupFullAt([...waitingDeps.values()]);
  // The guide of THIS booking's tour at its time. A guide on another tour at the same time
  // is not this booking's guide — it is named separately (otherTourGuide), so the inbox does
  // not badge the booking as handled (a GYG booking filed under the wrong tour, 27 Oct 2026).
  //
  // Several guides on this tour (owner, 22 Nov 2026): a booking tagged to none of them is
  // nobody's yet — never badged with the first guide's name. It comes back as needsGuide, the
  // guides with their current pax, so an operator gives it to one to balance the groups.
  const guideOf = (b: { id: string; status: string; isPrivate: boolean; date: string | null; slotIdx: number | null; tourId: string | null; assignedGuideId: string | null }) => {
    const at = b.date && b.slotIdx != null ? aBySlot.get(`${b.date}|${b.slotIdx}`) ?? [] : [];
    // Its own tour id, or — when no guide runs that id here — the one job of the same tour
    // under its other id (T-001 / T-002 at 13:30). The reconciliation re-files such a booking.
    const tourHere = kinJobTourId(b.tourId, at.map((a) => a.tourId)) ?? b.tourId;
    const onTour = at.filter((a) => !tourHere || a.tourId === tourHere);
    const tagged = b.assignedGuideId ? onTour.find((a) => a.guideId === b.assignedGuideId) : undefined;
    // Whether a guide there runs a private tour — and a booking still waiting beside a guide
    // of the other kind is nobody's: private and join-in guests never share (lib/private-tour).
    const placed = (g: string) => bookings.filter((x) => x.id !== b.id && x.date === b.date && x.slotIdx === b.slotIdx && x.status !== "PENDING" && (x.assignedGuideId === g || (!x.assignedGuideId && onTour.length === 1 && (x.tourId === b.tourId || x.tourId === tourHere))));
    const runsPrivate = (g: string) => placed(g).some((x) => x.isPrivate);
    const apart = !tagged && onTour.length === 1 && b.status === "PENDING" && placed(onTour[0].guideId).some((x) => x.isPrivate || b.isPrivate);
    const isFull = !tagged && groupFull.has(b.id);
    const mine = tagged ?? (onTour.length === 1 && !apart && !isFull ? onTour[0] : undefined);
    // Pax per guide = their tagged live bookings, the count api/bookings/place checks the cap
    // against (Assignment.pax is frozen at the offer and goes stale).
    const needsGuide = !mine && (onTour.length > 1 || apart || isFull)
      ? onTour.map((a) => ({ guideId: a.guideId, guide: aName.get(a.guideId) ?? a.guideId, pax: isFull ? Math.max(a.pax ?? 0, heldPax.get(`${a.date}|${a.slotIdx}|${a.guideId}`) ?? 0) : heldPax.get(`${a.date}|${a.slotIdx}|${a.guideId}`) ?? a.pax ?? 0, isPrivate: runsPrivate(a.guideId) }))
      : null;
    // Private and join-in at one time are two tours with two guides. While nobody runs this
    // booking's own tour, it gets its own guide here (api/bookings/place, addGuide): an offer is
    // for a whole time and would be refused.
    //
    // "Assigned" with no guide counts as waiting too: a booking moved to another round keeps the
    // status of the round it left, and nobody guides it here (30 Dec 2026 — a private party moved
    // to 08:30 beside the join-in group had only the two whole-time buttons, both refused).
    const waitingHere = b.status === "PENDING" || (b.status === "ASSIGNED" && !b.assignedGuideId);
    const otherKind = !mine && !needsGuide && !onTour.length && !!b.tourId && b.date != null && b.slotIdx != null && waitingHere
      && (at.some((a) => b.isPrivate || isPrivateTourId(a.tourId)) || bookings.some((x) => x.id !== b.id && x.date === b.date && x.slotIdx === b.slotIdx && x.tourId !== b.tourId && x.isPrivate !== b.isPrivate));
    if (otherKind) return { guideId: null, guide: null, needsGuide: [], groupFull: false, otherTourGuide: null };
    const other = mine || needsGuide ? undefined : at[0];
    return {
      guideId: mine?.guideId ?? null, guide: mine ? (aName.get(mine.guideId) ?? mine.guideId) : null,
      needsGuide, groupFull: isFull,
      otherTourGuide: other ? { guideId: other.guideId, guide: aName.get(other.guideId) ?? other.guideId, tourId: other.tourId } : null,
    };
  };
  // Every booking that needs a guide is listed, whichever channel sold it. Website
  // (Folkpaths.com) bookings used to be hidden here while the dashboard still counted them,
  // so its "Assign →" opened a day with nothing to assign (10 Dec 2026, owner: show them).
  const withGuide = bookings.map((b) => ({ ...b, ...guideOf(b) }));
  // "Incoming" = tours still to come: drop today's slots whose start time has already
  // passed (e.g. this morning's 08:30 once it's run). Future + undated bookings stay.
  const nowMin = (() => { const d = new Date(Date.now() + 7 * 3600 * 1000); return d.getUTCHours() * 60 + d.getUTCMinutes(); })();
  const slotMin = (i: number | null) => { const t = i != null ? SLOT_TIMES[i] : undefined; if (!t) return 24 * 60; const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  // A tour a guide has stays all day: the office sees the guests the guide sees (27 Dec 2026).
  const upcoming = withGuide.filter((b) => !!b.guideId || !(b.date === today && slotMin(b.slotIdx) <= nowMin));
  return NextResponse.json({ bookings: upcoming, tours });
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const actorId = session!.user!.id ?? null, actorRole = session!.user!.role ?? null;
  const body = await req.json().catch(() => null);
  const action = body?.action;

  // Manually add a booking (e.g. Viator) into the same inbox.
  if (action === "add") {
    const parsed = z.object({
      confirmationCode: z.string().max(80).optional(), productName: z.string().max(160).optional(),
      tourId: z.string().min(1), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      slotIdx: z.number().int().min(0).max(SLOT_COUNT - 1), pax: z.number().int().min(1).max(50).optional(),
      customerName: z.string().max(160).optional(), source: z.string().max(20).optional(),
      nationality: z.string().max(80).optional(), email: z.string().max(160).optional(), phone: z.string().max(40).optional(),
      specialRequests: z.string().max(500).optional(), notes: z.string().max(500).optional(),
      bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), paymentStatus: z.string().max(20).optional(), isPrivate: z.boolean().optional(),
      paymentRef: z.string().max(120).optional(),
    }).safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
    const d = parsed.data;
    // A direct booking gets its number here, on the server, from the tour date — never from
    // the browser. A number typed anyway (a payment reference, say) is kept in the notes.
    // FOLK-DIR-… is reserved: no other channel's booking may be given one by hand.
    const direct = d.source === DIRECT_SOURCE, typed = (d.confirmationCode ?? "").trim();
    if (!direct && isDirectRef(typed)) return NextResponse.json({ error: "reserved-ref" }, { status: 400 });
    const code = direct ? await nextDirectBookingRef(d.date) : d.confirmationCode ?? null;
    const notes = direct && typed && !isDirectRef(typed) ? [d.notes, `Other ref: ${typed}`].filter(Boolean).join(" · ").slice(0, 600) : d.notes ?? null;
    const b = await prisma.booking.create({
      data: {
        source: d.source || "manual", confirmationCode: code, productName: d.productName ?? null,
        // The food tour has one code per round, join-in and private: whichever of them the
        // operator picked, the booking is filed under the one for its time and kind.
        tourId: isFoodTourId(d.tourId) ? tourForKind(slotAwareTourId(d.tourId, d.slotIdx), d.slotIdx, d.isPrivate ?? false) ?? d.tourId : d.tourId,
        date: d.date, slotIdx: d.slotIdx, pax: d.pax ?? null, customerName: d.customerName ?? null,
        nationality: d.nationality ?? null, email: d.email ?? null, phone: d.phone ?? null,
        specialRequests: d.specialRequests ?? null, notes, paymentRef: d.paymentRef?.trim() || null,
        bookingDate: d.bookingDate ?? null, paymentStatus: d.paymentStatus || "unpaid", isPrivate: d.isPrivate ?? false, status: "PENDING",
      },
    });
    // If the slot is already assigned to a guide, attach this booking to their job now.
    await autoAttachLate(b, "manual-sync");
    await audit({ actorId, actorRole, action: "booking.added", entityType: "Booking", entityId: b.id, detail: { ref: b.confirmationCode, source: b.source } });
    return NextResponse.json({ ok: true, booking: b });
  }

  // Edit / map a booking (fix the tour, slot, date, pax).
  if (action === "update") {
    const parsed = z.object({
      id: z.string().min(1), tourId: z.string().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      slotIdx: z.number().int().min(0).max(SLOT_COUNT - 1).optional(), pax: z.number().int().min(1).max(50).optional(),
      confirmationCode: z.string().max(80).optional(), customerName: z.string().max(160).optional(),
      nationality: z.string().max(80).optional(), email: z.string().max(160).optional(), phone: z.string().max(40).optional(),
      specialRequests: z.string().max(500).optional(), notes: z.string().max(500).optional(),
      paymentStatus: z.enum(["unpaid", "deposit", "paid"]).optional(), isPrivate: z.boolean().optional(),
      paymentRef: z.string().max(120).nullable().optional(),
      status: z.enum(["PENDING", "OFFERED", "ASSIGNED", "CANCELLED", "IGNORED"]).optional(),
    }).safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
    const { id, ...rest } = parsed.data;
    if (typeof rest.paymentRef === "string") rest.paymentRef = rest.paymentRef.trim() || null;
    const was = await prisma.booking.findUnique({ where: { id }, select: { status: true, assignedGuideId: true, isPrivate: true, tourId: true, slotIdx: true, externalRef: true, confirmationCode: true } });
    // A direct booking number is issued once and stays: an edit, a move to another date or
    // a new guide never changes it. Nor can another booking be given one by hand.
    if (rest.confirmationCode !== undefined && rest.confirmationCode.trim() !== (was?.confirmationCode ?? "")) {
      if (isDirectRef(was?.confirmationCode)) delete rest.confirmationCode;
      else if (isDirectRef(rest.confirmationCode)) return NextResponse.json({ error: "reserved-ref" }, { status: 400 });
    }
    // Bókun sends one booking twice and FolkOPS hides the second copy (IGNORED). Bringing the
    // hidden one back beside the live one counted the guests twice (27 Dec 2026).
    if (was?.status === "IGNORED" && rest.status && ["PENDING", "OFFERED", "ASSIGNED"].includes(rest.status) && was.externalRef) {
      const live = await prisma.booking.findFirst({ where: { id: { not: id }, externalRef: was.externalRef, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } }, select: { id: true } });
      if (live) return NextResponse.json({ error: "copy-of-live" }, { status: 409 });
    }
    // Moving a booking's date or slot is a REBOOKING the operator made outside the
    // channel — a guest switching tour date, say. Pin it, or the 30-minute OTA sync
    // overwrites the move on its next pass and drags the guest back to Bokun's date.
    // The pin is only ever set here, by a human act; it is never inferred, and the
    // sync already honours it (lib/booking-import slotFields).
    const moved = rest.date !== undefined || rest.slotIdx !== undefined;
    const before = moved ? await prisma.booking.findUnique({ where: { id }, select: { date: true, slotIdx: true, tourId: true } }) : null;
    // ส่วนตัว ticked or unticked by a person: on record. An untick also stops the import from
    // locking it again from its Rate (lib/booking-import autoLockPrivate).
    const wasPrivate = rest.isPrivate !== undefined ? (await prisma.booking.findUnique({ where: { id }, select: { isPrivate: true } }))?.isPrivate : undefined;
    // A booking moved to another time takes the tour that departs then (lib/bookings
    // slotAwareTourId) — palace-only runs only at 14:00 — unless the operator chose a tour.
    const slotTour = before && rest.tourId === undefined
      ? await followGuideTour(rest.slotIdx == null || rest.slotIdx === before.slotIdx ? before.tourId : slotAwareTourId(before.tourId, rest.slotIdx), rest.date ?? before.date, rest.slotIdx ?? before.slotIdx)
      : null;
    // Private or join-in decides the combined tour's code (lib/bookings tourForKind) — while the
    // booking waits for a guide, or when it moves to another time; a guide's job keeps its code.
    const slotNow = rest.slotIdx ?? was?.slotIdx ?? null;
    const refile = !!was && ((was.status === "PENDING" && !was.assignedGuideId) || slotNow !== was.slotIdx);
    const tourNow = rest.tourId ?? (slotTour || was?.tourId) ?? null;
    const kindTour = refile ? tourForKind(tourNow, slotNow, rest.isPrivate ?? was!.isPrivate) : tourNow;
    const b = await prisma.booking.update({
      where: { id },
      data: { ...rest, ...(moved ? { datePinned: true } : {}), ...(rest.slotIdx != null ? { startTime: SLOT_TIMES[rest.slotIdx] } : {}), ...(kindTour && kindTour !== was?.tourId ? { tourId: kindTour } : {}) },
    });
    if (wasPrivate !== undefined && rest.isPrivate !== undefined && wasPrivate !== rest.isPrivate) {
      await audit({ actorId, actorRole, action: rest.isPrivate ? "booking.private_locked" : "booking.private_unlocked", entityType: "Booking", entityId: b.id,
        detail: { ref: b.confirmationCode ?? b.externalRef ?? null, rateTitle: b.rateTitle } });
    }
    // Learn the product → tour mapping so future bookings of this product auto-map,
    // and back-apply it to other pending bookings of the same product. NEVER learn
    // from a bare channel name (e.g. "GetYourGuide") — that would overwrite the
    // channel default and re-file every booking of that channel onto one tour. For
    // those, we just set this single booking's tour.
    // Nor from a private booking: its product also sells the join-in tour.
    if (rest.tourId && !b.isPrivate && !isPrivateTourId(rest.tourId) && b.productName && !isChannelProductName(b.productName)) {
      const key = productKey(b.productName);
      await prisma.productMap.upsert({
        where: { productKey: key },
        create: { productKey: key, productName: b.productName, tourId: rest.tourId },
        update: { tourId: rest.tourId, productName: b.productName },
      });
      await prisma.booking.updateMany({
        where: { productName: b.productName, tourId: null, status: { in: ["PENDING"] } },
        data: { tourId: rest.tourId },
      });
    }
    // A real move (another date or departure time): on record with where it was, and the
    // departure it LEFT is reconciled too — its job sheet must stop listing the guest.
    if (before && (before.date !== b.date || before.slotIdx !== b.slotIdx)) {
      await audit({ actorId, actorRole, action: "booking.moved", entityType: "Booking", entityId: b.id,
        detail: { ref: b.confirmationCode ?? b.externalRef ?? null, from: { date: before.date, slotIdx: before.slotIdx }, to: { date: b.date, slotIdx: b.slotIdx }, pinned: true } });
      const previous = before.date && before.slotIdx != null ? [{ date: before.date, slotIdx: before.slotIdx }] : [];
      try { await reconcileBookingChange(b.id, { source: "manual-sync", reason: "booking moved by an operator", previous }); } catch { /* best-effort; the move is saved */ }
      forgetCached(DASHBOARD_CACHE_KEY);
      return NextResponse.json({ ok: true, booking: b, moved: true });
    }
    // Setting a tour/slot may now match an assigned slot — attach to that guide.
    await autoAttachLate(b, "manual-sync");
    return NextResponse.json({ ok: true, booking: b });
  }

  // Hide a booking from the inbox (sticky — survives a Bokun re-send).
  if (action === "ignore") {
    const id = z.string().min(1).safeParse(body?.id);
    if (!id.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
    const before = await prisma.booking.findUnique({ where: { id: id.data }, select: WITHDRAWN_SELECT });
    await prisma.booking.update({ where: { id: id.data }, data: { status: "IGNORED" } });
    if (before) await reconcileAfterWithdrawal([before]);
    return NextResponse.json({ ok: true });
  }

  // Permanently remove a booking (drafts can be removed anytime).
  if (action === "delete") {
    const parsed = z.object({ ids: z.array(z.string().min(1)).min(1) }).or(z.object({ id: z.string().min(1) })).safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
    const ids = "ids" in parsed.data ? parsed.data.ids : [parsed.data.id];
    const before = await prisma.booking.findMany({ where: { id: { in: ids } }, select: WITHDRAWN_SELECT });
    await prisma.booking.deleteMany({ where: { id: { in: ids } } });
    await reconcileAfterWithdrawal(before);
    await audit({ actorId, actorRole, action: "booking.deleted", entityType: "Booking", detail: { count: ids.length } });
    return NextResponse.json({ ok: true });
  }

  // A tour that already ran with nobody on it and did not really happen (nobody came,
  // or the guests were taken elsewhere): close its bookings so it stops asking for a
  // guide. Past dates only, never a booking a guide is tagged to. Kept, not deleted.
  if (action === "closePast") {
    const parsed = z.object({ ids: z.array(z.string().min(1)).min(1).max(50) }).safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
    const today = ymd(todayD());
    const r = await prisma.booking.updateMany({
      where: { id: { in: parsed.data.ids }, date: { lt: today }, status: { in: ["PENDING", "OFFERED"] }, assignedGuideId: null },
      data: { status: "IGNORED" },
    });
    await audit({ actorId, actorRole, action: "booking.closed_unstaffed", entityType: "Booking", detail: { ids: parsed.data.ids, closed: r.count } });
    forgetCached(DASHBOARD_CACHE_KEY);
    return NextResponse.json({ ok: true, closed: r.count });
  }

  // The guest cancelled and the channel never said so (or said so somewhere FolkOPS did not
  // read): the operator marks the bookings CANCELLED. Only bookings nobody guides — one on a
  // guide's job is cancelled through the job, where the sheet and the pay follow. The status
  // is the operator's word, so cancelledAtSource (the CHANNEL's own time) stays empty.
  if (action === "cancelUnstaffed") {
    const parsed = z.object({ ids: z.array(z.string().min(1)).min(1).max(50), reason: z.string().max(200).optional() }).safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
    const where = { id: { in: parsed.data.ids }, status: { in: ["PENDING", "OFFERED"] }, assignedGuideId: null };
    const rows = await prisma.booking.findMany({ where, select: { id: true, confirmationCode: true, externalRef: true, date: true, slotIdx: true, status: true } });
    const r = await prisma.booking.updateMany({ where: { ...where, id: { in: rows.map((b) => b.id) } }, data: { status: "CANCELLED" } });
    await audit({ actorId, actorRole, action: "booking.cancelled_by_operator", entityType: "Booking",
      detail: { reason: (parsed.data.reason ?? "").trim() || null, cancelled: r.count, asked: parsed.data.ids.length,
        bookings: rows.map((b) => ({ id: b.id, ref: b.confirmationCode ?? b.externalRef ?? null, date: b.date, slotIdx: b.slotIdx, from: b.status })) } });
    forgetCached(DASHBOARD_CACHE_KEY);
    return NextResponse.json({ ok: true, cancelled: r.count });
  }

  // Mark a set of bookings as offered (after the operator sent the job offer).
  if (action === "markOffered") {
    const parsed = z.object({ ids: z.array(z.string().min(1)).min(1) }).safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
    await prisma.booking.updateMany({ where: { id: { in: parsed.data.ids } }, data: { status: "OFFERED" } });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
