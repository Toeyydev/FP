// A booking joins a guide's group by itself only while the group stays within the seat cap
// (owner, 24 Dec 2026). One that would take it past the cap waits in Bookings for an operator.
//
// Pure. lib/booking-reconcile decides with the job sheets in hand (planDeparture); the
// screens that count or list a guide's guests from bookings alone leave out the same ones.
import { PAX_PER_GUIDE } from "@/lib/capacity";

type RoomBooking = { status?: string | null; assignedGuideId?: string | null; pax?: number | null; tourId?: string | null };

/** Which of these newcomers do not fit beside `held` guests — taken in the order given; one
 *  that is too big does not stop a smaller one behind it. */
export function overRoom<T extends { pax?: number | null }>(held: number, newcomers: T[], cap = PAX_PER_GUIDE): Set<T> {
  const over = new Set<T>();
  let n = held;
  for (const b of newcomers) { if (n + (b.pax ?? 0) > cap) over.add(b); else n += b.pax ?? 0; }
  return over;
}

/** The bookings at ONE departure still waiting because the group is full: in the inbox
 *  (PENDING), given to nobody, and too many beside the guests already placed. Without a
 *  status on the rows, or with nobody placed yet, none is. */
export function waitingForRoom<T extends RoomBooking>(atSlot: T[]): Set<T> {
  const over = new Set<T>();
  for (const tour of new Set(atSlot.map((b) => b.tourId ?? null))) {
    const here = atSlot.filter((b) => (b.tourId ?? null) === tour);
    const waiting = here.filter((b) => b.status === "PENDING" && !b.assignedGuideId);
    const placed = here.filter((b) => !waiting.includes(b));
    if (!waiting.length || !placed.length) continue;
    for (const b of overRoom(placed.reduce((s, b) => s + (b.pax ?? 0), 0), waiting)) over.add(b);
  }
  return over;
}
