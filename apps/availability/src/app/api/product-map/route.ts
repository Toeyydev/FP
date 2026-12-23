import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { productKey, slotAwareTourId, rateAwareTourId, isChannelProductName } from "@/lib/bookings";
import { reconcileBookings } from "@/lib/booking-reconcile";
import { audit } from "@/lib/audit";

const ops = (r?: string) => r === "OPERATOR" || r === "ADMIN";

// GET — operator: existing product→tour maps, all tours, and the distinct product names of
// live bookings that no mapping covers. Not only bookings with no tour: a booking can take a
// tour from its hidden twin (the channel's Grand Palace default) while its own product name
// is mapped to nothing, and then the name never showed here and could not be mapped
// (GYG "Wat Pho & Wat Arun … No Tickets Included", Dec 2026). A name that is only the
// channel's ("GetYourGuide") names no tour and is left out.
export async function GET() {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const [maps, tours, unmappedBookings] = await Promise.all([
    prisma.productMap.findMany({ orderBy: { productName: "asc" } }),
    prisma.tour.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.booking.findMany({ where: { productName: { not: null }, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } }, select: { productName: true } }),
  ]);
  const tourName = new Map(tours.map((t) => [t.id, t.name]));
  const mapped = new Set(maps.map((m) => m.productKey));
  const counts: Record<string, { name: string; count: number }> = {};
  for (const b of unmappedBookings) {
    const name = b.productName!; const k = productKey(name);
    if (mapped.has(k) || isChannelProductName(name)) continue;
    counts[k] = counts[k] || { name, count: 0 }; counts[k].count++;
  }
  return NextResponse.json({
    maps: maps.map((m) => ({ ...m, tourName: tourName.get(m.tourId) ?? m.tourId })),
    tours,
    unmapped: Object.values(counts).sort((a, b) => b.count - a.count),
  });
}

// POST { productName, tourId } — map a product to a tour, and BACKFILL existing
// tour-less bookings of that product so they group into one job immediately.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ productName: z.string().min(1), tourId: z.string().min(1) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { productName, tourId } = parsed.data;
  const key = productKey(productName);
  await prisma.productMap.upsert({ where: { productKey: key }, create: { productKey: key, productName, tourId }, update: { tourId, productName } });

  // Each waiting booking takes the tour of its own departure time (slotAwareTourId): one
  // food-tour product sells 16:30, 17:30 and 18:30, which are three tours here.
  const candidates = await prisma.booking.findMany({ where: { tourId: null, productName: { not: null } }, select: { id: true, productName: true, slotIdx: true, rateTitle: true } });
  const byTour = new Map<string, string[]>();
  for (const b of candidates) {
    if (productKey(b.productName!) !== key) continue;
    // ...and a Private rate of the combined tour takes the Private tour (lib/bookings).
    const t = rateAwareTourId(slotAwareTourId(tourId, b.slotIdx), b.slotIdx, b.rateTitle)!;
    byTour.set(t, [...(byTour.get(t) ?? []), b.id]);
  }
  let backfilled = 0;
  for (const [t, ids] of byTour) backfilled += (await prisma.booking.updateMany({ where: { id: { in: ids } }, data: { tourId: t } })).count;
  // Put them on their guide's job now, not at the next 30-minute sweep — a same-day
  // booking can be hours from departure.
  const filed = [...byTour.values()].flat();
  if (filed.length) { try { await reconcileBookings(filed.map((id) => ({ id })), { source: "manual-sync", reason: "product mapped to a tour" }); } catch { /* the mapping is saved; the sweep retries */ } }
  await audit({ actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null, action: "productmap.set", entityType: "ProductMap", detail: { productName, tourId, backfilled } });
  return NextResponse.json({ ok: true, backfilled });
}

// DELETE ?key= — remove a mapping.
export async function DELETE(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const key = req.nextUrl.searchParams.get("key");
  if (!key) return NextResponse.json({ error: "no-key" }, { status: 400 });
  await prisma.productMap.delete({ where: { productKey: key } }).catch(() => {});
  return NextResponse.json({ ok: true });
}
