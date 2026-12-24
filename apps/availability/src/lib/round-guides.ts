import { prisma } from "@/lib/db";
import { SHEET_BOOKING_STATUSES } from "@/lib/sheet-bookings";
import { currentOwners } from "@/lib/private-tour";

export type RoundGuide = { guideId: string; name: string; tourId: string; pax: number; bookings: number; kind: "private" | "joint" | "mixed" | null };

/** Every guide at one date and time, with their guests and whether they are private or join-in. */
export async function roundGuides(date: string, slotIdx: number): Promise<RoundGuide[]> {
  const [assigns, bookings, sheets] = await Promise.all([
    prisma.assignment.findMany({ where: { date, slotIdx }, select: { guideId: true, tourId: true, pax: true }, orderBy: { createdAt: "asc" } }),
    prisma.booking.findMany({ where: { date, slotIdx, status: { in: [...SHEET_BOOKING_STATUSES] } }, select: { id: true, tourId: true, pax: true, assignedGuideId: true, isPrivate: true, externalRef: true, confirmationCode: true, status: true } }),
    prisma.jobSheet.findMany({ where: { date, slotIdx }, select: { guideId: true, bookings: true } }),
  ]);
  if (!assigns.length) return [];
  const users = await prisma.user.findMany({ where: { guideId: { in: assigns.map((a) => a.guideId) } }, select: { guideId: true, displayName: true } });
  const owners = currentOwners(bookings, assigns, sheets);
  return assigns.map((a) => {
    const mine = bookings.filter((b) => owners.get(b.id) === a.guideId);
    const priv = mine.filter((b) => b.isPrivate).length;
    return {
      guideId: a.guideId, name: users.find((u) => u.guideId === a.guideId)?.displayName ?? a.guideId, tourId: a.tourId,
      pax: mine.length ? mine.reduce((s, b) => s + (b.pax ?? 0), 0) : a.pax ?? 0, bookings: mine.length,
      kind: !mine.length ? null : priv === mine.length ? "private" : priv ? "mixed" : "joint",
    };
  });
}
