// The booking reference FolkOPS works from.
//
//  - GetYourGuide puts its GYG… code in externalRef.
//  - Viator sends TWO: an internal booking number in externalRef (e.g. 1440878485)
//    and a voucher code in confirmationCode (e.g. VIA-102007809).
//
// externalRef wins. Per the operator (2026-09-01), Viator's internal number is the
// one their reports and settlements are keyed on, so it is the number to reconcile
// against; the VIA-… voucher code is not needed operationally. Preferring one
// field for every channel also removes the split where a GetYourGuide row showed
// externalRef while a Viator row beside it showed confirmationCode.
//
// Sheets saved before this change hold the VIA-… code. They keep matching: the
// no-show and dedupe lookups register BOTH fields as keys.
export function bookingRef(externalRef?: string | null, confirmationCode?: string | null): string {
  const e = (externalRef || "").trim(), c = (confirmationCode || "").trim();
  return e || c;
}

// A direct booking (website, WhatsApp, LINE, email, walk-in, payment link) has no channel
// number, so FolkOPS gives it one: FOLK-DIR-YYYYMMDD-NNN — the tour's date as booked and a
// running number for that date (lib/direct-booking-ref reserves it on the server). It is kept
// in confirmationCode, so every screen that shows bookingRef() shows it. Not a job number:
// FOLK-BKK-… names a guide's job, and one job can hold bookings from several channels.
export const DIRECT_SOURCE = "direct";
export const DIRECT_REF = /^FOLK-DIR-\d{8}-\d{3,}$/;
export const isDirectRef = (ref?: string | null): boolean => DIRECT_REF.test((ref || "").trim());
/** At least three digits; a fourth appears by itself after 999 — never cut. */
export const makeDirectRef = (date: string, seq: number): string => `FOLK-DIR-${date.replace(/-/g, "")}-${String(seq).padStart(3, "0")}`;
