// Folkpaths guide capacity rule (per operator decision):
//   - hard cap of 13 pax per guide / per group,
//   - at 14+ the tour must be split across more guides and the operator is
//     alerted to do the split manually (whole bookings only, never splitting a party).
// This *suggests* a guide count — the operator still confirms the split.
// NOTE: 10/11, then 12/13 (7 Aug 2026), then 13/14 (owner, 27 Dec 2026). This is the
// single source of truth for the cap — API routes and UI import it, never hardcode.
export const PAX_PER_GUIDE = 13;
export const SPLIT_AT = PAX_PER_GUIDE + 1;
// At most this many guides share one departure (owner, 8 Dec 2026).
export const MAX_GUIDES_PER_TOUR = 5;

export function guidesNeeded(pax: number): number {
  return Math.max(1, Math.ceil((pax || 0) / PAX_PER_GUIDE));
}
