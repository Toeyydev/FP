import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { isOps } from "@/lib/roles";
import { guideJobOrder } from "@/lib/job-order";
import { bookingRef } from "@/lib/booking-ref";
import { SLOT_TIMES, bySlot } from "@/lib/slots";
import type { JobOrderFacts } from "@/lib/job-order-form";

const noStore = { headers: { "cache-control": "private, no-store" } };

// What the Job order page can fill in by itself. Operators and admins; read-only — what staff
// type on the form stays in their browser.
//   GET ?date=                    the jobs of that day, to pick one
//   GET ?date=&guideId=&slotIdx=  what FolkOPS knows about one of them
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!isOps(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const q = req.nextUrl.searchParams;
  const date = q.get("date") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "bad-date" }, { status: 400 });

  const guideId = q.get("guideId");
  if (!guideId) {
    const rows = await prisma.assignment.findMany({
      where: { date },
      select: { guideId: true, slotIdx: true, guide: { select: { displayName: true } }, tour: { select: { name: true } } },
      orderBy: [{ slotIdx: "asc" }, { guideId: "asc" }],
    });
    return NextResponse.json({ jobs: rows.sort((a, b) => bySlot(a.slotIdx, b.slotIdx)).map((r) => ({ guideId: r.guideId, slotIdx: r.slotIdx, time: SLOT_TIMES[r.slotIdx] ?? "", tour: r.tour.name, guide: r.guide.displayName })) }, noStore);
  }

  const slotIdx = Number(q.get("slotIdx") ?? "-1");
  if (!Number.isInteger(slotIdx) || slotIdx < 0) return NextResponse.json({ error: "bad-slot" }, { status: 400 });
  const order = await guideJobOrder(guideId, date, slotIdx);
  if (!order.tour.id) return NextResponse.json({ error: "not-found" }, { status: 404 });
  const [guide, tour, live] = await Promise.all([
    prisma.user.findUnique({ where: { guideId }, select: { fullNameThai: true } }),
    prisma.tour.findUnique({ where: { id: order.tour.id }, select: { meetingPoint: true, itinerary: true } }),
    prisma.booking.findMany({ where: { date, slotIdx, nationality: { not: null } }, select: { externalRef: true, confirmationCode: true, nationality: true } }),
  ]);
  const nationality = new Map(live.map((b) => [bookingRef(b.externalRef, b.confirmationCode), b.nationality ?? ""]));
  const facts: JobOrderFacts = {
    ref: order.ref, date, time: order.time,
    // The order is a Thai legal document: the Thai legal name where the guide has given one.
    guide: { name: guide?.fullNameThai?.trim() || order.guide.name, licenseNo: order.guide.licenseNo },
    rate: order.rate,
    tour: { name: order.tour.name, meetingPoint: tour?.meetingPoint ?? "", itinerary: tour?.itinerary ?? "" },
    bookings: order.bookings.map((b) => ({ name: b.name ?? "", bookingNo: b.bookingNo ?? "", pax: b.bookedPax ?? 1, nationality: (b.bookingNo && nationality.get(b.bookingNo)) || "" })),
  };
  return NextResponse.json({ facts }, noStore);
}
