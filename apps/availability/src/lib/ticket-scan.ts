// Scan a guest's ticket (a guide's request, 29 Dec 2026): at the meeting point a guest holds up
// a barcode, and finding their booking number in a list by eye is slow. The guide scans it and
// is told at once whether the guest is theirs, and if not, which guide has them.
//
// Pure: what a barcode may hold, and what to say about the booking it names. lib/ticket-lookup
// reads the bookings.

/** The codes a barcode, or a typed line, may hold: the whole text, and each run of letters,
 *  digits and hyphens of six or more — a QR code is often a link with the number inside it. */
export function scanTokens(text: string): string[] {
  const whole = text.trim();
  const out = new Set<string>();
  if (whole.length >= 4 && whole.length <= 60) out.add(whole);
  for (const part of whole.split(/[^A-Za-z0-9-]+/)) {
    const t = part.replace(/^-+|-+$/g, "");
    if (t.length < 6 || t.length > 40) continue;
    out.add(t);
    // Viator prints "BR-<number>"; the number is what the booking carries.
    const viator = /^BR-?(\d{6,})$/i.exec(t)?.[1];
    if (viator) out.add(viator);
  }
  return [...out].slice(0, 12);
}

export const LIVE_STATUSES: readonly string[] = ["PENDING", "OFFERED", "ASSIGNED"];

export type ScanRow = { id: string; status: string; date: string | null; externalRef: string | null };

/** One row per booking number: its live copy today, else its live copy on another day, else a
 *  cancelled one. Bókun delivers a booking twice and one copy is hidden (lib/booking-twins) —
 *  a barcode naming the hidden copy still answers with the live one. A booking that was only
 *  ever hidden is not answered at all. */
export function pickRows<T extends ScanRow>(rows: T[], today: string, owned: ReadonlySet<string> = new Set()): T[] {
  const rank = (r: T) =>
    LIVE_STATUSES.includes(r.status) ? (r.date === today ? (owned.has(r.id) ? 0 : 1) : 2) : r.status === "CANCELLED" ? (r.date === today ? 3 : 4) : 9;
  const best = new Map<string, T>();
  for (const r of rows) {
    if (rank(r) === 9) continue;
    const key = r.externalRef?.trim().toUpperCase() || r.id;
    const had = best.get(key);
    if (!had || rank(r) < rank(had)) best.set(key, r);
  }
  return [...best.values()].sort((a, b) => rank(a) - rank(b));
}

/** What the screen says about a booking.
 *  MINE — the guide scanning has it. OTHER — another guide has it. ASSIGNED — a guide has it,
 *  and the office is asking. WAITING — today, and no guide has it yet. OTHER_DAY — booked for
 *  another day. CANCELLED — cancelled. */
export type ScanKind = "MINE" | "OTHER" | "ASSIGNED" | "WAITING" | "OTHER_DAY" | "CANCELLED";

export function scanKind(b: { status: string; date: string | null }, today: string, ownerGuideId: string | null, viewerGuideId: string | null): ScanKind {
  if (!LIVE_STATUSES.includes(b.status)) return "CANCELLED";
  if (b.date !== today) return "OTHER_DAY";
  if (!ownerGuideId) return "WAITING";
  if (!viewerGuideId) return "ASSIGNED";
  return ownerGuideId === viewerGuideId ? "MINE" : "OTHER";
}

export type ScanAnswer = {
  kind: ScanKind;
  name: string;
  ref: string;
  pax: number | null;
  date: string | null;
  time: string | null;
  tour: string | null;
  /** The guide who has the booking — given for OTHER and ASSIGNED only. */
  guide: string | null;
};
