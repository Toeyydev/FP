// Change tour (admin only): a job filed under the wrong tour moves to the right one in one
// act — its job sheet, the guide's assignment and accepted offer, the job's bookings, and the
// check-in, report, rating and unpaid payment kept for it. Owner, 2026-12-07: a 15:00 GYG
// "Wat Pho & Wat Arun … No Tickets Included" booking was filed under T-001 (Grand Palace)
// and its job sheet carried that tour name; there was no way to put it right.
//
// Pure: the route (api/jobsheet/tour) loads the facts and writes the result.
import { SLOT_TIMES } from "@/lib/slots";
import { normTime, sameTour } from "@/lib/bookings";

export type TourOption = { id: string; name: string; time?: string | null };

export type TourChangeFacts = {
  fromTourId: string;
  toTourId: string | null;
  tours: TourOption[];
  reason: string;
  sheet: { approved: boolean; paid: boolean; inPayment: boolean; inBatch: boolean; peakDocumentNo: string | null; handover: boolean };
};

/** Every reason the change cannot be made — all at once; [] when it can. Nothing changes otherwise. */
export function tourChangeBlockers(f: TourChangeFacts): string[] {
  const r: string[] = [];
  if (!f.toTourId) r.push("Choose the new tour");
  else if (f.toTourId === f.fromTourId) r.push("Choose a different tour");
  else if (!f.tours.some((t) => t.id === f.toTourId)) r.push("That tour does not exist — reload and choose again");
  if (f.reason.trim().length < 3) r.push("Write the reason");
  if (f.sheet.approved) r.push("Approved — undo the approval to change the tour");
  if (f.sheet.paid || f.sheet.inPayment || f.sheet.inBatch) r.push("This job is already in a guide payment — its tour cannot change");
  if (f.sheet.peakDocumentNo) r.push(`This job is in PEAK (${f.sheet.peakDocumentNo}) — its tour cannot change`);
  if (f.sheet.handover) r.push("A handover is recorded on this job — undo it first");
  return r;
}

/** Tours to choose from: those that depart at this job's time first, then the rest by name. */
export function tourChoices(tours: TourOption[], slotIdx: number, currentId: string): TourOption[] {
  const at = SLOT_TIMES[slotIdx];
  const sameTime = (t: TourOption) => !!at && normTime(t.time ?? "") === at;
  return tours
    .filter((t) => t.id !== currentId)
    .sort((a, b) => Number(sameTime(b)) - Number(sameTime(a)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const norm = (s?: string | null) => (s ?? "").trim().toLowerCase();
type BookingRow = { id: string; tourId: string | null; assignedGuideId: string | null; externalRef: string | null; confirmationCode: string | null };

/**
 * The bookings that are this job's: the ones on its sheet, and any tagged to its guide on its
 * tour. A booking of the same tour nobody tagged belongs to this job only when no other guide
 * runs that tour here — otherwise it is another guide's to keep.
 */
export function jobBookings<B extends BookingRow>(all: B[], o: { guideId: string; tourId: string; sheetRefs: string[]; otherGuidesOnTour: boolean }): B[] {
  const refs = new Set(o.sheetRefs.map(norm).filter(Boolean));
  return all.filter((b) => {
    if ([b.externalRef, b.confirmationCode].some((k) => k && refs.has(norm(k)))) return true;
    if (!sameTour(b.tourId, o.tourId)) return false;
    if (b.assignedGuideId === o.guideId) return true;
    return !b.assignedGuideId && !o.otherGuidesOnTour;
  });
}

/** The line the change adds to the sheet's operator note. */
export function tourChangeNote(existing: string | null | undefined, m: { from: string; to: string; reason: string }): string {
  const line = `เปลี่ยนทัวร์ ${m.from} → ${m.to} · ${m.reason.trim()}`;
  const prev = (existing ?? "").trim();
  return prev ? `${prev}\n${line}` : line;
}
