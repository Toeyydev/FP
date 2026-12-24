// Is this guide's job a private tour? (owner, 24 Dec 2026: a private job sheet carries its
// own tour name — "Private · <tour>" — even at the same time as the join-in group.)
// Read live from the bookings, never stored, so ticking or unticking ส่วนตัว on a booking
// renames the job everywhere at once. The rule itself is lib/private-tour isPrivateJob.
import { prisma } from "@/lib/db";
import { guideSlotBookings, SHEET_BOOKING_STATUSES } from "@/lib/sheet-bookings";
import { isPrivateJob, jobTourName } from "@/lib/private-tour";

export async function jobIsPrivate(key: { guideId: string; date: string; slotIdx: number }): Promise<boolean> {
  if (!key.guideId) return false;
  const atSlot = await prisma.booking.findMany({
    where: { date: key.date, slotIdx: key.slotIdx, status: { in: [...SHEET_BOOKING_STATUSES] } },
    select: { externalRef: true, confirmationCode: true, pax: true, assignedGuideId: true, isPrivate: true, status: true, tourId: true },
    orderBy: { createdAt: "asc" },
  });
  return isPrivateJob(guideSlotBookings(atSlot, key.guideId));
}

/** The tour name to show on this guide's job. */
export async function jobTourNameFor(key: { guideId: string; date: string; slotIdx: number }, name: string | null | undefined): Promise<string> {
  return jobTourName(name, await jobIsPrivate(key));
}
