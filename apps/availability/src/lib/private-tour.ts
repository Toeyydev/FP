// Private and join-in (joint) guests at one departure time (owner, 24 Dec 2026).
//
// A private party and a join-in group often leave at the same time — 08:30 private beside the
// 08:30 join-in — and each needs its own guide, job sheet, FOLK-BKK number and fee. FolkOPS
// treated everything at one time as one job, so the private guests landed on the join-in
// guide's sheet. Booking.isPrivate marks them; the job sheet's "แยกไกด์" gives them a guide.
//
// Pure: api/bookings/separate loads the facts and writes the result.
/** Said wherever an action would put private and join-in guests on one guide. */
export const MIXED_REASON = "Private and join-in guests cannot share one guide — give the private guests their own · ทัวร์ส่วนตัวกับ Joint group ต้องแยกไกด์";

/** Said when something would put another booking on a private tour's job. */
export const LOCKED_REASON = "This is a private tour — it is locked, no other booking can join it. Give the booking another guide · งานส่วนตัวล็อกแล้ว booking อื่นเข้าไม่ได้";

type Kind = { isPrivate?: boolean | null };
/** Would these guests, on one guide, mix a private tour with a join-in group? */
export const mixesPrivate = (bookings: Kind[]): boolean =>
  bookings.some((b) => b.isPrivate) && bookings.some((b) => !b.isPrivate);

/** A private booking is alone on its job (owner, 24 Dec 2026): not even another private one. */
export const crowdsPrivate = (bookings: Kind[]): boolean => bookings.length > 1 && bookings.some((b) => b.isPrivate);

/** Why these bookings cannot join a guide's job, or null when they can. A private job takes
 *  nobody, and a private booking joins nobody. */
export const joinRefusal = (there: Kind[], coming: Kind[]): string | null =>
  !there.length || !coming.length ? null : there.some((b) => b.isPrivate) ? LOCKED_REASON : coming.some((b) => b.isPrivate) ? MIXED_REASON : null;

/** A guide's job is a private tour when every one of its guests is a private booking (owner,
 *  24 Dec 2026: the job sheet carries its own tour name). A mixed job is not — it is told to
 *  separate — and a job with no booking yet is not either. */
export const isPrivateJob = (bookings: Kind[]): boolean => bookings.length > 0 && bookings.every((b) => !!b.isPrivate);

/** What a private job is called wherever its tour name is shown: "Private · <tour>". */
export const PRIVATE_NAME_PREFIX = "Private · ";
export function jobTourName(name: string | null | undefined, isPrivate: boolean): string {
  const n = (name ?? "").trim();
  if (!isPrivate || !n || n.toLowerCase().startsWith("private")) return n;
  return PRIVATE_NAME_PREFIX + n;
}

/** Does the listing itself — the booked Rate or the product — say Private? Locks the booking
 *  on import (lib/booking-import autoLockPrivate). The guest's own notes are not read here:
 *  "can we have a private guide?" must not lock a join-in booking. */
export const privateFromListing = (rateTitle: string | null | undefined, productName: string | null | undefined): boolean =>
  looksPrivate(rateTitle, productName) || ONLY_FOR_YOU.test(rateTitle ?? "");
/** The Rate "Only for you" is a private tour (owner, 27 Dec 2026). Read in the Rate only. */
const ONLY_FOR_YOU = /^\s*only\s+for\s+you\b/i;

/** Words in the booking that suggest a private tour. "Private guide" alone does not (a join-in
 *  listing may boast of one), but "your group only" does, whatever stands beside it: Bókun's
 *  "Full-Day Private Guide – Your Group Only" (26 Dec 2026). */
export const looksPrivate = (...texts: (string | null | undefined)[]): boolean =>
  texts.some((t) => /\bprivate\b(?!\s+(?:guide|driver|car|van))|\byour\s+group\s+only\b|\bonly\s+your\s+group\b|ส่วนตัว/i.test(t ?? ""));

type OwnerBooking = { isPrivate?: boolean | null; id: string; tourId: string | null; assignedGuideId: string | null; externalRef: string | null; confirmationCode: string | null; status: string };
const norm = (s?: string | null) => (s ?? "").trim().toLowerCase();

/**
 * Whose is each booking at this time today, untagged ones included: its tag; else the one
 * job sheet listing it; else the only guide running its tour (unless it is still waiting in
 * the inbox). Tagging one guide's guests makes the time "split", and from then on an untagged
 * guest belongs to nobody — so everybody's guests are tagged first, or they vanish.
 */
export function currentOwners(bookings: OwnerBooking[], assigns: { guideId: string; tourId: string }[], sheets: { guideId: string; bookings: unknown }[]): Map<string, string> {
  const on = new Set(assigns.map((a) => a.guideId));
  const out = new Map<string, string>();
  for (const b of bookings) {
    if (b.assignedGuideId) { if (on.has(b.assignedGuideId)) out.set(b.id, b.assignedGuideId); continue; }
    const keys = [b.externalRef, b.confirmationCode].map(norm).filter(Boolean);
    const holders = sheets.filter((s) => on.has(s.guideId) && Array.isArray(s.bookings) && (s.bookings as { bookingNo?: string | null }[]).some((r) => keys.includes(norm(r.bookingNo))));
    if (holders.length === 1) { out.set(b.id, holders[0].guideId); continue; }
    if (holders.length > 1 || b.status === "PENDING") continue;
    const running = assigns.filter((a) => a.tourId === b.tourId);
    // On no sheet and untagged beside a private tour: nobody's, never the private guide's.
    if (crowdsPrivate(bookings.filter((x) => x.id === b.id || x.tourId === b.tourId))) continue;
    if (running.length === 1) out.set(b.id, running[0].guideId);
  }
  return out;
}

export type SeparateFacts = {
  refs: string[]; unmatched: string[];
  /** Chosen bookings that are not this guide's. */
  notTheirs: string[];
  started: boolean; sameGuide: boolean;
  /** Guests staying with this guide, and moving to the other one — with who is there already. */
  staying: { isPrivate: boolean }[]; joining: { isPrivate: boolean }[]; there: { isPrivate: boolean }[];
  joiningPax: number; maxPax: number;
  /** The operator chose to go over the seat cap (owner, 25 Dec 2026): the cap is then not a reason. */
  overCap?: boolean;
  from: { name: string; approved: boolean; paid: boolean; peakDocumentNo: string | null };
  /** The other guide's job at this time, when they already have one. */
  to: { name: string; approved: boolean; paid: boolean; peakDocumentNo: string | null } | null;
};

/** Every reason the guests cannot get their own guide — all at once; [] when they can. */
export function separateBlockers(f: SeparateFacts): string[] {
  const r: string[] = [];
  if (!f.refs.length) r.push("Choose the guests to give another guide");
  if (f.unmatched.length) r.push(`No booking at this time for ${f.unmatched.join(", ")} — add it in Bookings first`);
  if (f.notTheirs.length) r.push(`${f.notTheirs.join(", ")} is not ${f.from.name}'s guest — reload`);
  if (f.started) r.push("This tour has started — use Hand over instead");
  if (f.sameGuide) r.push("Choose a different guide");
  if (f.refs.length && !f.staying.length) r.push(`${f.from.name} would have no guests left — change the guide instead (Return to operator)`);
  const locked = joinRefusal(f.there, f.joining);
  if (locked) r.push(locked);
  if (f.joiningPax > f.maxPax && !f.overCap) r.push(`${f.joiningPax} guests is over ${f.maxPax} for one guide`);
  for (const j of [f.from, f.to]) {
    if (!j) continue;
    if (j.approved) r.push(`${j.name}'s job sheet is approved — unapprove it first`);
    if (j.paid) r.push(`${j.name}'s job is already paid`);
    if (j.peakDocumentNo) r.push(`${j.name}'s job is in PEAK (${j.peakDocumentNo})`);
  }
  return r;
}

/** The line added to the operator note of the sheet the guests left. */
export const separateNote = (existing: string | null | undefined, m: { guide: string; isPrivate: boolean; refs: string[] }): string => {
  const line = `แยกไกด์${m.isPrivate ? " (ส่วนตัว)" : ""} → ${m.guide} · ${m.refs.join(", ")}`;
  const prev = (existing ?? "").trim();
  return prev ? `${prev}\n${line}` : line;
};
