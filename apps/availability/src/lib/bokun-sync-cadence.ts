// How often FolkOPS reads bookings and cancellations from Bokun (owner, 28 Dec 2026: every
// 20 minutes). One place, because the web loop, the payment-worker and the shared throttle
// must agree.

/** The beat of the web loop and of the payment-worker. */
export const BOKUN_SYNC_EVERY_MS = 20 * 60_000;

/** A pull newer than this makes the next caller skip. It must be shorter than the beat: the
 *  marker is written a moment AFTER the tick fires, so with equal values the next tick finds
 *  it just inside the window, skips, and every other pull is lost. */
export const BOKUN_SYNC_THROTTLE_MS = BOKUN_SYNC_EVERY_MS - 60_000;

/** Three failed pulls inside this window alert the operators. Room for three beats plus slack;
 *  30 minutes could never hold three, so the alert could never fire. */
export const BOKUN_SYNC_FAIL_WINDOW_MS = 3 * BOKUN_SYNC_EVERY_MS + 10 * 60_000;
