// Availability slots = the actual tour departure times. Each slot is a real tour
// a guide can be assigned to.
export type Slot = { idx: number; start: string; end: string; label: string };

//
// The POSITION in this list is what every table stores (slotIdx) and what FolkOPS Mobile
// sends, so a time is only ever ADDED AT THE END — never inserted, moved or removed. Lists on
// screen use SLOTS_BY_TIME and rows sort with bySlot: position is not time order.
export const SLOT_TIMES = ["08:30", "10:00", "13:30", "14:00", "15:00", "16:30", "17:30", "18:30",
  // Bókun's times for the private tours, 26 Dec 2026. Without them a 12:30 booking was filed at 13:30.
  "07:00", "09:30", "10:30", "12:30",
  // The fourth private round (owner, 26 Dec 2026: 08:30, 10:30, 12:30, 14:30).
  "14:30",
  // The food tour's rounds on the hour (owner, 31 Dec 2026): 16:00, 17:00, 18:00.
  "16:00", "17:00", "18:00"];

/** How many times there were before 26 Dec 2026: the length of every availability saved until
 *  then, and of every one FolkOPS Mobile still sends. */
export const LEGACY_SLOT_COUNT = 8;
/** A guide's day as sent by a page or app that may be older than the newest times. */
export const isSlotArray = (s: boolean[]): boolean => s.length >= LEGACY_SLOT_COUNT && s.length <= SLOT_TIMES.length;

export const SLOTS: Slot[] = SLOT_TIMES.map((t, idx) => ({ idx, start: t, end: t, label: t }));

export const SLOT_COUNT = SLOTS.length;

/** The departures in the order of the day — for every list a person reads. */
export const SLOTS_BY_TIME: Slot[] = [...SLOTS].sort((a, b) => a.start.localeCompare(b.start));

/** Sort two slot indexes by the time of day they depart; unknown ones last. */
export function bySlot(a: number, b: number): number {
  const x = slotStartMin(a), y = slotStartMin(b);
  if (Number.isNaN(x) || Number.isNaN(y)) return Number.isNaN(x) && Number.isNaN(y) ? a - b : Number.isNaN(x) ? 1 : -1;
  return x - y;
}

/** Rows the database ordered by date (then slotIdx), put in time order within each run of one
 *  date. The order of dates, and of rows at one time, stays as it was. */
export function inTimeOrder<T extends { date?: string | null; slotIdx: number | null }>(rows: T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && rows[j].date === rows[i].date) j++;
    out.push(...rows.slice(i, j).sort((a, b) => bySlot(a.slotIdx ?? -1, b.slotIdx ?? -1)));
    i = j;
  }
  return out;
}

// The old time each added time was filed under until it existed (the nearest one).
const FILED_UNDER: Record<number, number> = Object.fromEntries(
  SLOT_TIMES.slice(LEGACY_SLOT_COUNT).map((_, k) => {
    const idx = LEGACY_SLOT_COUNT + k;
    let best = 0;
    for (let i = 1; i < LEGACY_SLOT_COUNT; i++) if (Math.abs(slotStartMin(i) - slotStartMin(idx)) < Math.abs(slotStartMin(best) - slotStartMin(idx))) best = i;
    return [idx, best];
  }),
);

/**
 * A guide's busy times at full length. One saved before a time was added says nothing about
 * it, so it takes the answer of the time it used to be filed under: a guide who took the whole
 * day off is still off at 09:30, and nobody becomes free by our adding a time.
 */
export function fullSlots(saved: boolean[] | null | undefined): boolean[] {
  const s = saved ?? [];
  return SLOT_TIMES.map((_, i) => s[i] ?? (i in FILED_UNDER ? s[FILED_UNDER[i]] ?? false : false));
}

/**
 * What to store when a guide saves their day. FolkOPS Mobile knows only the first eight times:
 * an added time follows its old time when the guide changed that one, and otherwise keeps what
 * was saved on the web. Added times carrying a job (locked) are never touched.
 */
export function mergeSlots(sent: boolean[], saved: boolean[] | null | undefined, locked: number[] = []): boolean[] {
  const before = fullSlots(saved);
  return SLOT_TIMES.map((_, i) => {
    if (i < sent.length) return sent[i];
    const old = FILED_UNDER[i];
    return locked.includes(i) || sent[old] === before[old] ? before[i] : sent[old];
  });
}

// Evening departures (16:00+): the China Town food tours run here; the daytime
// Grand Palace / temple tours never do. Used to reject a daytime channel default
// (e.g. "GetYourGuide" → Grand Palace) for an evening booking.
export const isEveningSlot = (idx: number | null | undefined): boolean =>
  typeof idx === "number" && idx >= 0 && idx < SLOT_TIMES.length && parseInt(SLOT_TIMES[idx], 10) >= 16;

// Two tours the SAME guide runs on one day must start at least this many minutes
// apart — a guide can't be in two places at once. Tuned to the departure grid:
// 13:30 & 14:00 are exactly 30 min apart and must never both land on one guide.
// (Distinct guides on one slot is a hybrid split, not a clash — this is per-guide.)
export const SLOT_CLASH_GAP_MIN = 30;

// Minutes-into-the-day of a slot's departure time (NaN for an unknown index).
export function slotStartMin(idx: number): number {
  const t = SLOT_TIMES[idx];
  if (!t) return NaN;
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

// The times added for the private tours run a 4-hour tour (07:00: the 8-hour day), an hour or
// less from other departures, so the 30-minute gap alone would let one guide hold 08:30 and
// 09:30. Pairs of the older times keep their rule.
const DAY_TOUR_MIN = 240;
// The food tour's rounds on the hour (31 Dec 2026) run 3 hours; the palace-only 14:00 tour is
// over by 15:30, so its guide can still take a 16:00 food tour.
const LONG_TOUR_MIN: Record<string, number> = { "07:00": 480, "14:00": 90, "16:00": 180, "17:00": 180, "18:00": 180 };

// Do two slots clash for one guide? Start times within the clash gap (a slot always clashes
// with itself), or — where one of them is an added time — the later one starts before the
// earlier tour is over. Unknown indexes only clash with themselves.
export function slotsClash(a: number, b: number): boolean {
  const sa = slotStartMin(a), sb = slotStartMin(b);
  if (Number.isNaN(sa) || Number.isNaN(sb)) return a === b;
  const gap = Math.abs(sa - sb);
  if (gap <= SLOT_CLASH_GAP_MIN) return true;
  if (a < LEGACY_SLOT_COUNT && b < LEGACY_SLOT_COUNT) return false;
  return gap < (LONG_TOUR_MIN[SLOT_TIMES[sa < sb ? a : b]] ?? DAY_TOUR_MIN);
}

// Every slot index that clashes with `idx` (includes idx itself) — used to find a
// guide's conflicting assignments before offering or accepting a slot.
export function clashingSlotIdxs(idx: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < SLOT_TIMES.length; i++) if (slotsClash(idx, i)) out.push(i);
  return out;
}

/** The slots whose "busy" also rules a guide out of `idx`: those starting within the clash gap.
 *  Narrower than a job's clash — a guide is busy only in the times they blocked (owner, 28 Oct 2026). */
export const busyNearIdxs = (idx: number): number[] =>
  SLOT_TIMES.map((_, i) => i).filter((i) => i === idx || Math.abs(slotStartMin(i) - slotStartMin(idx)) <= SLOT_CLASH_GAP_MIN);
