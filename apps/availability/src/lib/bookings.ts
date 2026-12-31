import { SLOT_TIMES } from "@/lib/slots";

// Bokun's exact webhook shape varies, so we deep-search for the first value
// under any of the candidate keys. Raw payload is always stored for refinement.
function deepFind(obj: unknown, keys: string[], seen = new Set<unknown>()): unknown {
  if (!obj || typeof obj !== "object" || seen.has(obj)) return undefined;
  seen.add(obj);
  const o = obj as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (keys.includes(k) && o[k] != null && typeof o[k] !== "object") return o[k];
  }
  for (const k of Object.keys(o)) {
    const found = deepFind(o[k], keys, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

// A channel timestamp as ISO: epoch ms / seconds, or a date-time string that states its
// time zone. Anything else (a bare date, a time with no zone, garbage) is undefined — the
// moment would have to be guessed, and a guessed time is worse than an unknown one.
function toISO(v: unknown): string | undefined {
  if (v == null || v === "" || typeof v === "object" || typeof v === "boolean") return undefined;
  const s = String(v).trim();
  let d: Date;
  if (typeof v === "number" || /^\d{10,}$/.test(s)) { const n = Number(v); d = new Date(n > 1e12 ? n : n * 1000); }
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) d = new Date(s);
  else return undefined;
  return isNaN(d.getTime()) ? undefined : d.toISOString();
}

function toYMD(v: unknown): string | undefined {
  if (v == null) return undefined;
  // epoch millis or seconds
  if (typeof v === "number") {
    const ms = v > 1e12 ? v : v * 1000;
    const d = new Date(ms);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(v);
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return undefined;
}

// Normalized key for matching a product name to a learned tour mapping.
export function productKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

// Sales-channel labels that sometimes arrive INSTEAD of a real product title (the
// OTA feed can carry only the channel). We never learn a channel→tour rule from
// these — doing so would re-file every booking of that channel — and we don't
// trust a channel default for evening tours.
const CHANNEL_PRODUCT_KEYS = new Set(["getyourguide", "gyg", "viator", "viator.com", "bokun", "folkpaths", "direct"]);
export function isChannelProductName(name?: string | null): boolean {
  return !!name && CHANNEL_PRODUCT_KEYS.has(productKey(name));
}

// The 14:00 departure is the palace-only tour "Wat Phrakaew & Grand Palace" (T-005), NOT
// the combined "Grand Palace, Wat Pho & Wat Arun" day tour (T-001 morning / T-002 early
// afternoon). Channel-only products (GetYourGuide / Viator) match by name to the combined
// tour regardless of time, so a booking that lands on the 14:00 slot must be corrected to
// the palace-only tour. Every other slot's mapping is left exactly as resolved.
const COMBINED_PALACE_TOUR_IDS = new Set(["T-001", "T-002"]);
export const PALACE_ONLY_TOUR_ID = "T-005";
const SLOT_1400 = SLOT_TIMES.indexOf("14:00");
//
// And the other way (owner, 2026-10-25): the palace-only tour runs ONLY at 14:00. A booking
// filed under it at 08:30 or 13:30 — a channel product mapped by name, or a booking moved off
// 14:00 — is the combined tour that departs then: T-001 in the morning, T-002 at 13:30. Filed
// wrong, it never joined the 13:30 guide's job and sat in "Ready to offer" (GYG, 27 Oct 2026).
// At any other time it is left alone: nobody has said which tour that would be.
//
// The combined tour itself is one channel product sold at 08:30 and 13:30, mapped by name to
// ONE of T-001/T-002 (owner, 2026-10-27: 13:30 runs only the combined tour). A 13:30 booking
// filed under T-001 never reached the 13:30 guide's job — three bookings, 5 guests, missed it
// (27 Oct 2026). So the combined tour, too, is filed under the id of the time it departs.
// Guests merged in from 14:00 (รวมรอบ) are unaffected: they arrive as T-005 and become T-002.
//
// Since 26 Dec 2026 Bókun sells it at 09:30, 10:30 and 12:30 too, and at 14:00 — beside the
// palace-only tour. So at 14:00 a product whose own name lists all three temples stays the
// combined tour; without such a name 14:00 is still the palace-only one.
const COMBINED_BY_SLOT: Record<number, string> = Object.fromEntries(
  ([["08:30", "T-001"], ["09:30", "T-001"], ["10:30", "T-001"], ["12:30", "T-002"], ["13:30", "T-002"], ["14:30", "T-002"]] as const).map(([t, id]) => [SLOT_TIMES.indexOf(t), id]),
);
const COMBINED_1400 = "T-002";
//
// The private combined tour has its own codes, one per round (owner, 26 Dec 2026): T-010 08:30,
// T-011 10:30, T-012 12:30, T-013 14:30 (prisma/seed.ts). Which bookings are private is
// Booking.isPrivate; the code follows it (tourForKind). At a time that is not a private round
// the booking keeps the join-in code and is still locked as private.
export const PRIVATE_TOURS = [["T-010", "08:30"], ["T-011", "10:30"], ["T-012", "12:30"], ["T-013", "14:30"]] as const;
const PRIVATE_BY_SLOT: Record<number, string> = Object.fromEntries(PRIVATE_TOURS.map(([id, t]) => [SLOT_TIMES.indexOf(t), id]));
const PRIVATE_TOUR_IDS = new Set<string>(PRIVATE_TOURS.map(([id]) => id));
/** A private tour's own code — the combined tour's (T-010…T-013) or the food tour's (T-017…T-022). */
export const isPrivateTourId = (id: string | null | undefined): boolean => !!id && (PRIVATE_TOUR_IDS.has(id) || PRIVATE_FOOD_IDS.has(id));
const combinedAt = (slotIdx: number | null | undefined): string => (slotIdx != null && COMBINED_BY_SLOT[slotIdx]) || (slotIdx != null && slotIdx === SLOT_1400 ? COMBINED_1400 : "T-001");
/** 10:30, 12:30 and 14:30 run only as private tours (owner, 27 Dec 2026): a booking of the
 *  combined tour there is private, whatever its Rate is called, so it is locked and named so.
 *  08:30 is a private round too, but the join-in group leaves then as well: it follows the Rate. */
export const PRIVATE_ONLY_SLOTS: number[] = ["10:30", "12:30", "14:30"].map((t) => SLOT_TIMES.indexOf(t)).filter((i) => i >= 0);
export const inPrivateOnlyRound = (tourId: string | null | undefined, slotIdx: number | null | undefined): boolean =>
  !!tourId && slotIdx != null && PRIVATE_ONLY_SLOTS.includes(slotIdx) && (PRIVATE_TOUR_IDS.has(tourId) || COMBINED_PALACE_TOUR_IDS.has(tourId));
/** The combined tour's code for a private or a join-in booking at this time. Other tours as they are. */
export function tourForKind(tourId: string | null, slotIdx: number | null | undefined, isPrivate: boolean): string | null {
  // The food tour: private takes the private code of its round, join-in the join-in one.
  if (tourId && FOOD_TOUR_IDS.has(tourId)) {
    const at = slotIdx != null ? (isPrivate ? PRIVATE_FOOD_BY_SLOT : FOOD_TOUR_BY_SLOT)[slotIdx] : undefined;
    return at ?? (isPrivate === PRIVATE_FOOD_IDS.has(tourId) ? tourId : (slotIdx != null && FOOD_TOUR_BY_SLOT[slotIdx]) || tourId);
  }
  if (!tourId || !(PRIVATE_TOUR_IDS.has(tourId) || COMBINED_PALACE_TOUR_IDS.has(tourId))) return tourId;
  const own = isPrivate && slotIdx != null ? PRIVATE_BY_SLOT[slotIdx] : undefined;
  return own ?? (PRIVATE_TOUR_IDS.has(tourId) ? combinedAt(slotIdx) : tourId);
}
/** Does the product's own name list the palace, Wat Pho and Wat Arun? */
export const namesCombinedTour = (name: string | null | undefined): boolean =>
  !!name && /grand\s+palace|phra\s*kaew/i.test(name) && /wat\s+pho/i.test(name) && /wat\s+arun/i.test(name);
/** The join-in code, at this time, of a product whose own name lists all three temples; null at a
 *  time no palace tour leaves. A new private product then needs nobody to map it (27 Dec 2026:
 *  "Private Grand Palace, Wat Pho & Wat Arun" waited on no board the night before its tour). */
export const combinedTourByName = (name: string | null | undefined, slotIdx: number | null | undefined): string | null =>
  slotIdx != null && PALACE_SLOTS.has(slotIdx) && namesCombinedTour(name) ? slotAwareTourId("T-001", slotIdx, name) : null;
//
// The China Town food tour is one tour run at six times, kept as one tour id per
// departure: T-007 16:30, T-008 17:30, T-009 18:30 and, on the hour since 31 Dec 2026,
// T-014 16:00, T-015 17:00, T-016 18:00. A product name maps to ONE of them, so
// a food booking is filed under the id of the time it actually departs. The channel renamed
// the product in Oct 2026 ("Eat Like a Local" → "Bangkok Chinatown Street Food Tour"), and a
// name mapped to one food tour must not file the other two times under it.
// At a time no food tour runs it is left alone.
//
// A private food tour has its own code at each of the six times (owner, 31 Dec 2026), as the
// private combined tour has: T-017 16:00, T-018 16:30, T-019 17:00, T-020 17:30, T-021 18:00,
// T-022 18:30. Booking.isPrivate decides which of the two codes a booking takes (tourForKind).
/** The food tour's rounds: [time, join-in code, private code]. The first three codes are the
 *  old ones; a code is only ever added, never given another time. */
export const FOOD_ROUNDS = [["16:00", "T-014", "T-017"], ["16:30", "T-007", "T-018"], ["17:00", "T-015", "T-019"], ["17:30", "T-008", "T-020"], ["18:00", "T-016", "T-021"], ["18:30", "T-009", "T-022"]] as const;
const FOOD_TOUR_BY_SLOT: Record<number, string> = Object.fromEntries(FOOD_ROUNDS.map(([t, join]) => [SLOT_TIMES.indexOf(t), join]));
const PRIVATE_FOOD_BY_SLOT: Record<number, string> = Object.fromEntries(FOOD_ROUNDS.map(([t, , own]) => [SLOT_TIMES.indexOf(t), own]));
const FOOD_JOIN_IDS = new Set<string>(FOOD_ROUNDS.map(([, join]) => join));
const PRIVATE_FOOD_IDS = new Set<string>(FOOD_ROUNDS.map(([, , own]) => own));
const FOOD_TOUR_IDS = new Set<string>([...FOOD_JOIN_IDS, ...PRIVATE_FOOD_IDS]);
export const FOOD_JOIN_TOUR_IDS: readonly string[] = [...FOOD_JOIN_IDS];
export const PRIVATE_FOOD_TOUR_IDS: readonly string[] = [...PRIVATE_FOOD_IDS];
export function slotAwareTourId(tourId: string | null | undefined, slotIdx: number | null | undefined, productName?: string | null): string | null {
  if (!tourId) return tourId ?? null;
  if (PRIVATE_FOOD_IDS.has(tourId)) return (slotIdx != null && PRIVATE_FOOD_BY_SLOT[slotIdx]) || tourId;
  if (FOOD_JOIN_IDS.has(tourId) && slotIdx != null && FOOD_TOUR_BY_SLOT[slotIdx]) return FOOD_TOUR_BY_SLOT[slotIdx];
  if (SLOT_1400 >= 0 && slotIdx === SLOT_1400 && COMBINED_PALACE_TOUR_IDS.has(tourId)) return namesCombinedTour(productName) ? COMBINED_1400 : PALACE_ONLY_TOUR_ID;
  if ((tourId === PALACE_ONLY_TOUR_ID || COMBINED_PALACE_TOUR_IDS.has(tourId)) && slotIdx != null && COMBINED_BY_SLOT[slotIdx]) return COMBINED_BY_SLOT[slotIdx];
  return tourId;
}

// The same booking can arrive twice — the webhook copy with the channel's real product name,
// the search copy with only the channel's name — and when one copy is hidden as a duplicate,
// the copy that stays may take the hidden copy's tour (#300). A tour that came from the
// channel's name alone is the Grand Palace default, which is right only at the times a palace
// tour departs (PALACE_SLOTS). At any other time it is a guess, and a wrong one: a
// 15:00 "Wat Pho & Wat Arun … No Tickets" booking took T-001 from its twin and its job showed
// "Grand Palace" (GYG, 19 Nov 2026). There the staying copy keeps no tour, and the unmapped-
// product alert asks an operator to map its real name.
const PALACE_SLOTS = new Set(["08:30", "09:30", "10:30", "12:30", "13:30", "14:00", "14:30"].map((t) => SLOT_TIMES.indexOf(t)));
export function tourFromDuplicate(
  hidden: { tourId?: string | null; productName?: string | null },
  kept: { tourId?: string | null; productName?: string | null },
  slotIdx: number | null | undefined,
): string | null {
  if (!hidden.tourId || kept.tourId) return null;
  const guessFromChannel = isChannelProductName(hidden.productName) && !!kept.productName && !isChannelProductName(kept.productName);
  if (guessFromChannel && (slotIdx == null || !PALACE_SLOTS.has(slotIdx))) return null;
  return hidden.tourId;
}

// A booking that arrives with only the channel's name ("GetYourGuide") says nothing about
// which tour it is — but 16:30, 17:30 and 18:30 run only the food tour (owner, 2026-10-27),
// and so do 16:00, 17:00 and 18:00 (its rounds on the hour, 31 Dec 2026),
// so at those times the time alone names it. Left without a tour, an 18:30 food booking sat
// on no board on the day it departed. Any other evening time is left for the operator.
/** The food tour, at any of its times, join-in or private — by id, whatever its display name. */
export const isFoodTourId = (tourId: string | null | undefined): boolean => !!tourId && FOOD_TOUR_IDS.has(tourId);

export function channelOnlyEveningTourId(slotIdx: number | null | undefined): string | null {
  return slotIdx != null ? FOOD_TOUR_BY_SLOT[slotIdx] ?? null : null;
}

// Tours that are one tour run at different times, kept under one id per departure (above).
// Jobs made before the ids were filed by time can carry the other id of the same tour — a
// 13:30 job under T-001 — so a booking follows the guide's job when it is the same tour
// under another id (lib/booking-import followGuideTour). Otherwise the two never meet: the
// board shows the guide's tour with no guests and the guests as a tour with no guide.
const TOUR_FAMILIES: string[][] = [["T-001", "T-002"], [...FOOD_JOIN_IDS]];
export function sameTour(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a === b || TOUR_FAMILIES.some((f) => f.includes(a) && f.includes(b));
}

/** The id a booking should take to meet a guide's job at its departure: when no job there
 *  runs the booking's own id, but exactly one id of the same tour is running (a 13:30 job
 *  filed under T-001, the booking under T-002 — GYG, 23 Dec 2026). Otherwise null. Pure. */
export function kinJobTourId(bookingTourId: string | null | undefined, jobTourIds: string[]): string | null {
  if (!bookingTourId || jobTourIds.includes(bookingTourId)) return null;
  const kin = [...new Set(jobTourIds.filter((t) => sameTour(t, bookingTourId)))];
  return kin.length === 1 ? kin[0] : null;
}

export function normTime(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = String(v).replace(".", ":");
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (!m) return undefined;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

// Map a "HH:MM" start time to our slot index (exact, else nearest by minutes).
export function timeToSlot(time: string | undefined): number | undefined {
  if (!time) return undefined;
  const mins = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  const target = mins(time);
  let best = -1, bestDiff = Infinity;
  SLOT_TIMES.forEach((t, i) => { const d = Math.abs(mins(t) - target); if (d < bestDiff) { bestDiff = d; best = i; } });
  return best >= 0 ? best : undefined;
}

export type ParsedBooking = {
  externalId?: string; confirmationCode?: string; externalRef?: string; productName?: string;
  date?: string; startTime?: string; slotIdx?: number; pax?: number; customerName?: string; durationMin?: number;
  phone?: string; // the guest's own number, when the channel passes it unmasked
  // The channel said the guest's contact details are withheld (contactDetailsHidden). An
  // import then CLEARS any number held from before, rather than keeping a stale one.
  phoneHidden?: boolean;
  // The same Bokun booking reaches us in two shapes: the webhook's confirmation code is the
  // product confirmation code and its booking id is `bookingId`; the booking search's code is
  // the channel's ("GET-…"), with the product code and `parentBookingId` alongside. Keeping
  // both lets an import recognise a copy stored the other way — and refuse one that isn't.
  productConfirmationCode?: string;
  bokunBookingId?: string;
  // The Bókun BOOKING's own confirmation code — the webhook's top-level code, which for a
  // GetYourGuide booking is the "GET-…" code the booking search stores the same booking
  // under. Read only for a single-product booking: with several products one booking code
  // names them all, so it cannot say which FolkOPS record a cancellation is for.
  bookingConfirmationCode?: string;
  // This product is cancelled but the Bókun booking it belongs to is still CONFIRMED: an
  // amendment (a date change books a new product under the same booking). The cancellation
  // is for this product only — never for a record now holding the booking's other product.
  amendmentCancel?: boolean;
  // When the channel cancelled it (Bokun cancellationDate), as ISO. The source's own
  // event time — never the moment FolkOPS happened to receive the cancellation.
  cancelledAt?: string;
  // The Rate the guest booked, as Bókun names it ("Tour with all entrance tickets",
  // "Standard rate", …). Drives the default payer of the job's expense rows (lib/rate-payer).
  rateTitle?: string;
};

type Any = Record<string, unknown>;
const obj = (v: unknown): Any => (v && typeof v === "object" ? (v as Any) : {});
const arr = (v: unknown): Any[] => (Array.isArray(v) ? (v as Any[]) : []);

// Where the guest's own number can be, in the order it is trusted. The booking CUSTOMER
// first — the person who booked — then the lead passenger, then the invoice recipient.
// Explicit paths only: seller / vendor / reseller / supplier objects carry phone numbers
// too (seller.phoneNumber is Folkpaths' own, on every booking), so nothing here searches.
const PHONE_KEYS = ["phoneNumber", "phone", "mobilePhone", "mobileNumber", "mobile", "telephone", "telephoneNumber"] as const;

/**
 * The guest's phone from a Bokun payload, and whether the channel withheld it.
 *
 * On every production payload checked (2026-09-29) the number sits at customer.phoneNumber,
 * with Bokun's own international form beside it in customer.phoneNumberLinkable
 * ("+<country><number>") and contactDetailsHidden=false. The linkable form is preferred
 * when it is a clean international number: phoneNumber is sometimes "US+1 …"-style.
 * The other key names and the contactDetails nesting are accepted because channels and
 * API versions differ; none of them is ever read from a seller-side object.
 */
export function guestPhone(r: Any, ab: Any = obj(arr(r.activityBookings)[0])): { phone: string | undefined; hidden: boolean } {
  const cust = obj(r.customer);
  const passenger = obj(obj(arr(ab.pricingCategoryBookings)[0]).passengerInfo);
  const recipient = obj(obj(r.invoice).recipient);
  const sources = [cust, obj(cust.contactDetails), obj(r.contactDetails), passenger, obj(passenger.contactDetails), recipient];
  // contactDetailsHidden is the channel telling us the guest's details are withheld; on
  // the customer or the passenger it covers the guest, so no fallback may reveal them.
  const hidden = [cust, obj(cust.contactDetails), obj(r.contactDetails), passenger, obj(passenger.contactDetails)].some((o) => o.contactDetailsHidden === true);
  if (hidden) return { phone: undefined, hidden: true };
  const clean = (v: unknown) => (typeof v === "string" || typeof v === "number") && String(v).trim() ? String(v).trim().slice(0, 40) : undefined;
  for (const o of sources) {
    const linkable = clean(o.phoneNumberLinkable);
    if (linkable && /^\+[1-9]\d{6,14}$/.test(linkable)) return { phone: linkable, hidden: false };
    for (const k of PHONE_KEYS) {
      const v = clean(o[k]);
      if (v) return { phone: v, hidden: false };
    }
  }
  return { phone: undefined, hidden: false };
}

// Parser tuned to the real Bokun booking webhook shape, with deep-search fallbacks.
export function parseBokun(raw: unknown): ParsedBooking {
  const r = obj(raw);
  const ab = obj(arr(r.activityBookings)[0]);              // the activity booking
  const abInv = obj(ab.invoice);
  const pi = obj(arr(obj(r.invoice).productInvoices)[0]);  // the product invoice
  const product = obj(ab.product || pi.product);

  const externalId = r.bookingId ?? ab.bookingId ?? deepFind(raw, ["bookingId"]);
  const productName = product.title ?? ab.title ?? deepFind(raw, ["title", "productTitle"]);
  const confirmationCode = ab.productConfirmationCode ?? pi.productConfirmationCode ?? obj(ab.barcode).value
    ?? deepFind(raw, ["productConfirmationCode", "confirmationCode", "bookingCode"]);
  // Original OTA ref if Bokun passes one; otherwise reuse the confirmation code.
  const externalRef = deepFind(raw, ["externalBookingReference", "externalReference", "resellerReference", "agencyReference"]) ?? confirmationCode;
  // Read from known places only: a deep search could pick up another booking's id or code.
  const bokunBookingId = externalId ?? r.parentBookingId;
  const productConfirmationCode = ab.productConfirmationCode ?? pi.productConfirmationCode ?? r.productConfirmationCode;
  // A product cancelled inside a booking that is itself still CONFIRMED is an amendment —
  // Bókun moving a date cancels the old product and books a new one under the same booking
  // (GET-…). The booking code then names the live booking, not this cancelled product, so it
  // is not read: a cancellation must never reach the booking's live copy through it.
  // (27 Oct 2026: a guest moved to 29 Oct vanished from the guide's job this way.)
  const productCancelled = typeof ab.status === "string" && /cancel/i.test(ab.status);
  const bookingLive = typeof r.status === "string" && r.status.trim() !== "" && !/cancel/i.test(r.status);
  const bookingCodeRaw = arr(r.activityBookings).length === 1 && !(productCancelled && bookingLive) ? r.confirmationCode : undefined;
  const cancelledAt = toISO(r.cancellationDate ?? ab.cancellationDate);
  // The webhook carries the Rate on the activity booking; the booking search on the item
  // itself (or its fields). Known places only — a deep search could find another's title.
  const rateRaw = ab.rateTitle ?? r.rateTitle ?? obj(r.fields).rateTitle ?? obj(ab.fields).rateTitle;
  const rateTitle = typeof rateRaw === "string" && rateRaw.trim() ? rateRaw.trim() : undefined;

  // Bokun encodes the local wall-clock start time as a UTC epoch — read it back
  // with UTC so 08:30 stays 08:30. Prefer the product-invoice timestamp (has the
  // time); fall back to the activity date.
  // Prefer any field that carries the TIME (product-invoice timestamp /
  // startDateTime) over date-only fields — startDate is midnight, so reading it
  // first dropped every booking-search tour into 00:00 -> the 08:30 slot.
  const startRaw = pi.timestamp ?? abInv.timestamp ?? deepFind(raw, ["startDateTime"]) ?? ab.startDate ?? ab.date ?? deepFind(raw, ["startDate", "date"]);
  const startMs = typeof startRaw === "string" && /^\d{10,}$/.test(startRaw) ? Number(startRaw) : startRaw;
  let date: string | undefined, startTime: string | undefined;
  if (typeof startMs === "number") {
    const iso = new Date(startMs).toISOString();
    date = iso.slice(0, 10);
    startTime = iso.slice(11, 16);
  } else {
    date = toYMD(deepFind(raw, ["startDate", "date"]));
    startTime = normTime(deepFind(raw, ["startTime", "time"]));
  }

  // pax = sum of line-item quantities.
  const lineItems = arr(abInv.lineItems).length ? arr(abInv.lineItems) : arr(pi.lineItems);
  let pax = lineItems.reduce((s, li) => s + (Number(li.quantity) || Number(li.people) || 0), 0);
  if (!pax) pax = Number(deepFind(raw, ["totalParticipants", "pax", "participants"])) || 0;

  const first = r.customer ? obj(r.customer).firstName : deepFind(raw, ["firstName"]);
  const last = r.customer ? obj(r.customer).lastName : deepFind(raw, ["lastName"]);
  const customerName = (first || last) ? `${first ?? ""} ${last ?? ""}`.trim() : undefined;

  // Bokun DOES send the guest's phone — we just never read it, so every Booking.phone
  // sat empty while the payload carried one. Read these explicit paths only: a deep
  // search for "phoneNumber" also finds seller.phoneNumber, which is FOLKPATHS' own
  // number and is present on every booking — that would give every guest our number.
  // contactDetailsHidden is the channel telling us the guest's details are withheld;
  // honour it. The email Bokun sends is an OTA relay address
  // (@reply.getyourguide.com, @expmessaging.tripadvisor.com), not the guest's own, so
  // it is deliberately not read here.
  const { phone, hidden: phoneHidden } = guestPhone(r, ab);

  // Hours and minutes: a 1½-hour tour used to be read as 1 hour (the minutes were dropped).
  const durMin = Math.round((Number(product.duration ?? obj(ab.activity).durationHours) || 0) * 60 + (product.duration != null ? 0 : Number(obj(ab.activity).durationMinutes) || 0));
  // Snap to a fixed slot, and make startTime mirror that slot so the two never diverge
  // (the slot is the operative time; a stale raw startTime must not contradict it).
  const slotIdx = timeToSlot(startTime);
  const slotTime = slotIdx != null ? (SLOT_TIMES[slotIdx] ?? startTime) : startTime;

  return {
    externalId: externalId != null ? String(externalId) : undefined,
    confirmationCode: confirmationCode != null ? String(confirmationCode) : undefined,
    externalRef: externalRef != null ? String(externalRef) : undefined,
    productName: productName != null ? String(productName) : undefined,
    date, startTime: slotTime, slotIdx,
    pax: pax || undefined, customerName, phone, ...(phoneHidden ? { phoneHidden: true } : {}),
    durationMin: durMin || undefined,
    productConfirmationCode: productConfirmationCode != null && typeof productConfirmationCode !== "object" ? String(productConfirmationCode) : undefined,
    bokunBookingId: bokunBookingId != null && typeof bokunBookingId !== "object" ? String(bokunBookingId) : undefined,
    ...(typeof bookingCodeRaw === "string" && bookingCodeRaw.trim() ? { bookingConfirmationCode: bookingCodeRaw.trim() } : {}),
    ...(productCancelled && bookingLive ? { amendmentCancel: true } : {}),
    cancelledAt,
    ...(rateTitle ? { rateTitle } : {}),
  };
}

// Which sales channel the booking came through (Bokun aggregates them).
export function detectChannel(raw: unknown): string {
  const r = obj(raw);
  const title = obj(r.bookingChannel).title ?? obj(r.seller).title;
  if (title) return String(title);
  const s = JSON.stringify(raw ?? "").toLowerCase();
  if (s.includes("viator")) return "Viator";
  if (s.includes("getyourguide") || s.includes("gyg.me")) return "GetYourGuide";
  const c = deepFind(raw, ["channelTitle", "salesChannel", "agencyTitle", "agency"]);
  return c ? String(c) : "Bokun";
}

// Detect a cancellation from the event/action field.
// Collect EVERY primitive value found under any of the given keys (deep).
function collectAll(obj: unknown, keys: string[], out: string[], seen = new Set<unknown>()): void {
  if (!obj || typeof obj !== "object" || seen.has(obj)) return;
  seen.add(obj);
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (keys.includes(k) && v != null && typeof v !== "object") out.push(String(v));
    else if (v && typeof v === "object") collectAll(v, keys, out, seen);
  }
}

export function isCancellation(raw: unknown): boolean {
  // Check ALL state/status/event fields (not just the first one deepFind hits), so
  // a non-cancel field earlier in the payload can't mask a real CANCELLED status
  // deeper down. "type" is intentionally excluded (cancellationPolicy.type etc.).
  const vals: string[] = [];
  collectAll(raw, ["action", "eventType", "status", "state", "bookingStatus", "confirmationStatus", "productConfirmationStatus"], vals);
  return vals.some((v) => v.toUpperCase().includes("CANCEL"));
}
