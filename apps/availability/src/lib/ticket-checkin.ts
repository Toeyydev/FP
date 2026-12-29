// Scan a ticket, check the guest in — on the guide's own open job (the job sheet in the
// guide's web app, and FolkOPS Mobile's job screen). The server decides everything: the booking must be live, on THIS departure, and in
// this guide's share of it. A guest's arrival is one fact, Booking.arrivedAt (the "มาแล้ว"
// tick the job sheet and the office's Today screens already read), so a scan, a typed number
// and a manual tick all write the same field and a ticket can never count twice.
//
// What is never done here: nothing is sent to Bókun or the OTA, and a booking that is not this
// guide's is never checked in — the guide is told whose guest it is instead (name, party,
// time and the guide; no phone, no email).
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { SLOT_TIMES } from "@/lib/slots";
import { bookingRef } from "@/lib/booking-ref";
import { waitingForRoom } from "@/lib/group-room";
import { guideShare } from "@/lib/guide-schedule";
import { isPrivateJob, jobTourName } from "@/lib/private-tour";
import { NO_SHOW_WINDOW_MS, recordNoShow, slotStartMs } from "@/lib/guide-lifecycle";
import { LIVE_STATUSES, scanTokens } from "@/lib/ticket-scan";
import { lookupTicket } from "@/lib/ticket-lookup";

/** A typed search needs this many characters before it matches part of a number or a name. */
export const MIN_TYPED = 3;

/** The production switch: a one-guest ticket checks in on the first read only when this is on. */
export const scanAutoCheckin = () => process.env.SCAN_AUTO_CHECKIN === "1";

/** How the guest was checked in — kept in the audit log beside the guide and the time. */
export type CheckinMethod = "scan" | "typed" | "manual";

/** What the guide is shown about their OWN guest. Never a phone or an email. */
export type CheckinGuest = {
  bookingNo: string; // the reference the job sheet and the no-show report use
  name: string;
  pax: number;
  tour: string | null;
  date: string;
  time: string;
  guide: string; // the guide asking — the booking is theirs
  arrivedAt: string | null;
};

export type CheckinAnswer =
  /** Green: checked in now. `partialSaved` false = the absent count could not be saved yet (before the start) — the app keeps it for the report. */
  | { kind: "CHECKED_IN"; guest: CheckinGuest; presentPax: number; noShowPax: number; partialSaved: boolean }
  /** Green, one more tap: a group voucher (or automatic check-in is off) — say how many are here. */
  | { kind: "CONFIRM"; guest: CheckinGuest }
  /** Orange: this ticket was checked in before, at `guest.arrivedAt`. Nothing changes. */
  | { kind: "ALREADY"; guest: CheckinGuest }
  /** The guide's own guest, but arrivals are not open: not checked in at the meeting point yet, or past start + 30 min. */
  | { kind: "NOT_OPEN"; guest: CheckinGuest; why: "before-checkin" | "closed" }
  /** Typed text fits several of the guide's own guests — pick one. */
  | { kind: "CHOOSE"; guests: CheckinGuest[] }
  /** Red: a real, live booking — but not on this guide's departure. Never checked in. `where`
   *  says whose guest it is (owner, 30 Dec 2026: "ให้รู้ว่าแขกของไกด์คนไหน"), so the guide can
   *  send the guest to the right group; absent when FolkOPS cannot say. */
  | { kind: "WRONG"; where?: WrongWhere }
  /** The booking was cancelled. No details. */
  | { kind: "CANCELLED" }
  /** Nothing in FolkOPS matches what was read. */
  | { kind: "UNKNOWN" };

/** Where a guest who is not on this departure belongs. Never a phone or an email. */
export type WrongWhere = {
  name: string;
  pax: number | null;
  tour: string | null;
  date: string | null;
  time: string | null;
  /** The guide who has them; null when nobody has yet, or the booking is for another day. */
  guide: string | null;
  /** True when it is this guide's own guest, on another of their departures. */
  yours: boolean;
};

export type CheckinResult = { ok: true; answer: CheckinAnswer } | { ok: false; status: 404; error: "not-assigned" } | { ok: false; status: 400; error: "bad-count" };

const same = (value: string) => ({ equals: value, mode: "insensitive" as const });
const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** What an unreadable code looked like, with every letter and digit masked — enough to learn a
 *  channel's ticket format from the audit log, never the content. */
export function scanShape(text: string): string {
  const t = text.trim();
  let host = "";
  try { if (/^https?:\/\//i.test(t)) host = new URL(t).host; } catch { /* not a link */ }
  const masked = t.slice(0, 80).replace(/[a-z]/g, "a").replace(/[A-Z]/g, "A").replace(/\d/g, "9");
  return host ? `link ${host} · ${masked.length} chars` : `${masked}${t.length > 80 ? "…" : ""} · ${t.length} chars`;
}

type OwnRow = { id: string; customerName: string | null; confirmationCode: string | null; externalRef: string | null; externalId: string | null; pax: number | null; noShowPax: number; arrivedAt: Date | null; assignedGuideId: string | null; isPrivate: boolean; status: string };

/** The guide's own guests on one departure — the list their job screen shows (lib/guide-schedule). */
async function ownGuests(guideId: string, tourId: string, date: string, slotIdx: number): Promise<OwnRow[]> {
  const atSlot = await prisma.booking.findMany({
    where: { tourId, date, slotIdx, status: { in: [...LIVE_STATUSES] } },
    select: { id: true, customerName: true, confirmationCode: true, externalRef: true, externalId: true, pax: true, noShowPax: true, arrivedAt: true, assignedGuideId: true, isPrivate: true, status: true },
    orderBy: { createdAt: "asc" },
  });
  const full = waitingForRoom(atSlot);
  return guideShare(atSlot.filter((b) => !full.has(b)), guideId);
}

export async function checkInTicket(o: {
  guideId: string;
  guideName: string;
  date: string;
  slotIdx: number;
  /** What the camera read, or what the guide typed. */
  text: string;
  method: CheckinMethod;
  /** Guests of this booking who are here. Absent = not said yet. */
  presentPax?: number;
  /** false = never check in on the first read; always ask the guide to confirm (the switch
   *  that stays off in production until real OTA tickets have been read). */
  auto: boolean;
  /** Where it was sent from, for the audit log: FolkOPS Mobile or the guide's web app. */
  via?: "mobile" | "web";
  actorId: string | null;
  actorRole: string;
}, nowMs: number = Date.now()): Promise<CheckinResult> {
  const { guideId, date, slotIdx } = o;
  const assignment = await prisma.assignment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { tourId: true } });
  if (!assignment) return { ok: false, status: 404, error: "not-assigned" };
  const tourId = assignment.tourId;

  const [own, tour] = await Promise.all([ownGuests(guideId, tourId, date, slotIdx), prisma.tour.findUnique({ where: { id: tourId }, select: { name: true } })]);
  const tourName = jobTourName(tour?.name, isPrivateJob(own)) || null;
  const card = (b: OwnRow): CheckinGuest => ({
    bookingNo: bookingRef(b.externalRef, b.confirmationCode), name: (b.customerName ?? "").trim(), pax: b.pax ?? 0,
    tour: tourName, date, time: SLOT_TIMES[slotIdx] ?? "", guide: o.guideName, arrivedAt: b.arrivedAt?.toISOString() ?? null,
  });

  // Every booking the text names, whatever its state: by either reference, and by the number
  // inside Bókun's own "GET-123" / "VIA-123" code, which is the booking's Bókun id.
  const tokens = scanTokens(o.text);
  const ids = tokens.map((t) => /^[A-Z]{2,4}-(\d{5,})$/i.exec(t)?.[1]).filter((n): n is string => !!n);
  const named = tokens.length
    ? await prisma.booking.findMany({
        where: { OR: [...tokens.flatMap((t) => [{ externalRef: same(t) }, { confirmationCode: same(t) }]), ...(ids.length ? [{ externalId: { in: ids } }] : [])] },
        select: { id: true, status: true, externalRef: true }, orderBy: { createdAt: "desc" }, take: 40,
      })
    : [];
  // The code may be the hidden copy's (Bókun delivers each booking twice): the copies share the OTA number.
  const namedIds = new Set(named.map((r) => r.id));
  const namedRefs = new Set(named.map((r) => lower(r.externalRef)).filter(Boolean));
  let mine = own.filter((b) => namedIds.has(b.id) || (!!lower(b.externalRef) && namedRefs.has(lower(b.externalRef))));

  // Typed by hand and no number fits whole: the end of a number or part of a name — among this guide's own guests only.
  const q = o.text.trim();
  if (!mine.length && o.method !== "scan" && q.length >= MIN_TYPED && q.length <= 60) {
    const tail = lower(q.replace(/\s+/g, ""));
    mine = own.filter((b) => lower(b.externalRef).endsWith(tail) || lower(b.confirmationCode).endsWith(tail) || lower(b.customerName).includes(lower(q)));
    if (mine.length > 1) return { ok: true, answer: { kind: "CHOOSE", guests: mine.slice(0, 8).map(card) } };
  }

  if (!mine.length) {
    // Not this guide's: never checked in. The audit log keeps no name.
    const kind = named.some((r) => LIVE_STATUSES.includes(r.status)) ? "WRONG" : named.some((r) => r.status === "CANCELLED") ? "CANCELLED" : "UNKNOWN";
    await audit({ actorId: o.actorId, actorRole: o.actorRole, action: "booking.scan_refused", entityType: "Booking", detail: { guideId, date, slotIdx, result: kind, by: o.method, ...(kind === "UNKNOWN" ? { shape: scanShape(o.text) } : {}) } });
    if (kind !== "WRONG") return { ok: true, answer: { kind } };
    // Whose guest, by the rule the office's own screens use (lib/ticket-lookup). Only for a code
    // read whole — a typed fragment never reaches another guide's list.
    const found = (await lookupTicket({ text: o.text, typed: false, viewerGuideId: guideId }, nowMs)).find((a) => a.kind !== "CANCELLED");
    const where: WrongWhere | undefined = found && { name: found.name, pax: found.pax, tour: found.tour, date: found.date, time: found.time, guide: found.guide, yours: found.kind === "MINE" };
    return { ok: true, answer: where ? { kind, where } : { kind } };
  }

  const b = mine[0];
  const pax = b.pax ?? 0;
  if (b.arrivedAt) return { ok: true, answer: { kind: "ALREADY", guest: card(b) } };

  // The same window as the manual "มาแล้ว" tick (recordArrival): from the guide's own check-in
  // at the meeting point until 30 minutes after the start.
  const started = await prisma.checkin.count({ where: { guideId, date, slotIdx } });
  if (!started) return { ok: true, answer: { kind: "NOT_OPEN", guest: card(b), why: "before-checkin" } };
  if (nowMs > slotStartMs(date, slotIdx) + NO_SHOW_WINDOW_MS) return { ok: true, answer: { kind: "NOT_OPEN", guest: card(b), why: "closed" } };

  // One guest on the ticket and automatic check-in on: nothing to ask. A group voucher always asks how many came.
  const present = o.presentPax ?? (o.auto && o.method === "scan" && pax <= 1 ? Math.max(pax, 1) : undefined);
  if (present === undefined) return { ok: true, answer: { kind: "CONFIRM", guest: card(b) } };
  if (present < 1 || (pax > 0 && present > pax)) return { ok: false, status: 400, error: "bad-count" };

  // Only a ticket not yet checked in is written, in one statement — two phones reading the
  // same ticket at once cannot both check it in.
  const at = new Date(nowMs);
  const wrote = await prisma.booking.updateMany({ where: { id: b.id, arrivedAt: null, status: { in: [...LIVE_STATUSES] } }, data: { arrivedAt: at } });
  if (wrote.count !== 1) {
    const now = await prisma.booking.findUnique({ where: { id: b.id }, select: { arrivedAt: true, status: true } });
    if (now?.arrivedAt) return { ok: true, answer: { kind: "ALREADY", guest: { ...card(b), arrivedAt: now.arrivedAt.toISOString() } } };
    return { ok: true, answer: { kind: now?.status === "CANCELLED" ? "CANCELLED" : "WRONG" } };
  }

  // Fewer came than booked: the absent ones are a no-show count, saved by the one routine that
  // keeps the booking, the job sheet and the ticket costs in step. Before the start it is not
  // accepted yet (owner's window) — the app keeps the count and sends it with the report.
  const noShowPax = pax > 0 ? pax - present : 0;
  let partialSaved = true;
  if (noShowPax > 0 || b.noShowPax > 0) {
    const r = await recordNoShow({ guideId, date, slotIdx, bookingNo: bookingRef(b.externalRef, b.confirmationCode), noShowPax, tourId, operator: false, actorId: o.actorId, actorRole: o.actorRole, via: `${o.via ?? "mobile"}-${o.method}` }, nowMs);
    partialSaved = r.ok || noShowPax === 0;
  }
  await audit({ actorId: o.actorId, actorRole: o.actorRole, action: "booking.arrived", entityType: "Booking", entityId: b.id, detail: { guideId, date, slotIdx, bookingNo: bookingRef(b.externalRef, b.confirmationCode), previous: null, arrivedAt: at.toISOString(), presentPax: present, bookedPax: pax, by: `${o.via ?? "mobile"}-${o.method}`, method: o.method } });
  return { ok: true, answer: { kind: "CHECKED_IN", guest: { ...card(b), arrivedAt: at.toISOString() }, presentPax: present, noShowPax, partialSaved } };
}

/** Untick a guest the guide checked in by mistake — their own guest, inside the same window. */
export async function undoCheckIn(o: { guideId: string; date: string; slotIdx: number; bookingNo: string; actorId: string | null; actorRole: string }, nowMs: number = Date.now()): Promise<{ ok: true } | { ok: false; status: 403 | 404; error: "not-assigned" | "booking-not-found" | "not-in-window" }> {
  const { guideId, date, slotIdx } = o;
  const assignment = await prisma.assignment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { tourId: true } });
  if (!assignment) return { ok: false, status: 404, error: "not-assigned" };
  const b = (await ownGuests(guideId, assignment.tourId, date, slotIdx)).find((x) => [lower(x.externalRef), lower(x.confirmationCode)].includes(lower(o.bookingNo)));
  if (!b) return { ok: false, status: 404, error: "booking-not-found" };
  const started = await prisma.checkin.count({ where: { guideId, date, slotIdx } });
  if (!started || nowMs > slotStartMs(date, slotIdx) + NO_SHOW_WINDOW_MS) return { ok: false, status: 403, error: "not-in-window" };
  if (b.arrivedAt) {
    await prisma.booking.update({ where: { id: b.id }, data: { arrivedAt: null } });
    await audit({ actorId: o.actorId, actorRole: o.actorRole, action: "booking.arrived_cleared", entityType: "Booking", entityId: b.id, detail: { guideId, date, slotIdx, bookingNo: o.bookingNo, previous: b.arrivedAt.toISOString(), by: "mobile" } });
  }
  return { ok: true };
}
