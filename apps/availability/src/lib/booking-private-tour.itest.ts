import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// Private tour (owner, Dec 2026): Bókun's "Private … your group only" rate on the palace tour
// runs at the shared 08:30 / 13:30 times but is its own job — its own tour name on the sheet
// (T-010 / T-011), no entrance-ticket rows (the guests pay on site), and never merged with
// another group. Real database; notifications mocked. All data invented.
vi.hoisted(() => { process.env.BOOKING_RECONCILE_FLAG_SINCE = "2000-01-01"; });
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false, linePush: vi.fn(async () => true), linePushFlex: vi.fn(async () => true) }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { importParsed } from "@/lib/booking-import";
import { toSheetBooking, type SheetBooking } from "@/lib/sheet-bookings";
import { productKey, type ParsedBooking } from "@/lib/bookings";

const DATE = new Date(Date.now() + 5 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const A = "G-981", B = "G-982";
const PRODUCT = "Temple Walk Example";
const PRIVATE = "Private only your group no entrance tickets";
const booking = (ref: string, pax: number, rateTitle?: string): ParsedBooking => ({ externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, slotIdx: 0, pax, productName: PRODUCT, ...(rateTitle ? { rateTitle } : {}) });
const importIt = (p: ParsedBooking) => importParsed(p, { source: "Folkpaths.com", cancelled: false, via: "webhook" });
const live = (ref: string) => prisma.booking.findFirstOrThrow({ where: { externalRef: ref, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } } });
const rowsOf = async (g: string) => {
  const s = await prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: { guideId: g, date: DATE, slotIdx: 0 } } });
  return s ? (s.bookings as unknown as SheetBooking[]).map((r) => r.bookingNo) : [];
};

/** Guide `g` runs the shared 08:30 with `ref` already on their sheet. */
async function onSharedJob(g: string, ref: string) {
  await prisma.booking.updateMany({ where: { externalRef: ref }, data: { assignedGuideId: g, status: "OFFERED" } });
  const b = await live(ref);
  await prisma.assignment.create({ data: { guideId: g, date: DATE, slotIdx: 0, tourId: "T-001", pax: b.pax ?? 0 } });
  await prisma.jobSheet.create({ data: { ref: `FOLK-TEST-PRIV-${g}`, guideId: g, date: DATE, slotIdx: 0, tourId: "T-001", status: "Confirmed", bookings: [toSheetBooking(b)] as never, expenses: [] as never } });
}

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide(A, { displayName: "Fon Example" });
  await seedGuide(B, { displayName: "Mai Example", email: "g982@example.test" });
  for (const [id, name] of [["T-001", "Temple Walk Example"], ["T-002", "Temple Walk Example"], ["T-010", "Private · Temple Walk Example"], ["T-011", "Private · Temple Walk Example"]]) {
    await prisma.tour.create({ data: { id, name, time: "08:30", durationMin: 300 } });
  }
  await prisma.productMap.deleteMany({});
  await prisma.productMap.create({ data: { productKey: productKey(PRODUCT), productName: PRODUCT, tourId: "T-001" } });
});

describe("a Private rate on the shared palace tour", () => {
  it("imports as the Private tour at that time, not the shared one", async () => {
    await importIt(booking("PRIVNEW2", 2, PRIVATE));
    expect((await live("PRIVNEW2")).tourId).toBe("T-010");
    await importIt(booking("SHAREDNEW3", 3));
    expect((await live("SHAREDNEW3")).tourId).toBe("T-001");
  });

  // As on the first real Private booking: it was merged into a guide's shared job.
  async function mergedIntoShared(tagged: boolean) {
    await importIt(booking("SHAREDA5", 5));
    await importIt(booking("PRIVLATE2", 2));
    await onSharedJob(A, "SHAREDA5");
    await prisma.booking.updateMany({ where: { externalRef: "PRIVLATE2" }, data: { assignedGuideId: tagged ? A : null, status: "OFFERED" } });
    const s = await prisma.jobSheet.findUniqueOrThrow({ where: { guideId_date_slotIdx: { guideId: A, date: DATE, slotIdx: 0 } } });
    await prisma.jobSheet.update({ where: { id: s.id }, data: { bookings: [...(s.bookings as unknown as SheetBooking[]), toSheetBooking(await live("PRIVLATE2"))] as never } });
    await importIt(booking("PRIVLATE2", 2, PRIVATE));
  }

  it("re-imported as Private and untagged: it leaves the shared guide's sheet and waits for a guide", async () => {
    await mergedIntoShared(false);
    const b = await live("PRIVLATE2");
    expect(b.tourId).toBe("T-010");
    expect(b.status).toBe("PENDING");
    expect(await rowsOf(A)).toEqual(["SHAREDA5"]);
    expect((await live("SHAREDA5")).assignedGuideId).toBe(A);
  });

  it("re-imported as Private but still tagged to the shared guide: flagged for the office, nothing moved", async () => {
    await mergedIntoShared(true);
    expect((await live("PRIVLATE2")).tourId).toBe("T-010");
    expect(await rowsOf(A)).toEqual(["SHAREDA5", "PRIVLATE2"]);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "booking.reconciliation_required" } });
    expect((a.detail as { why: string }).why).toMatch(/T-010/);
  });

  it("a second Private group is never merged onto a guide whose Private job already has one", async () => {
    await importIt(booking("PRIVONE2", 2, PRIVATE));
    await prisma.booking.updateMany({ where: { externalRef: "PRIVONE2" }, data: { assignedGuideId: B, status: "OFFERED" } });
    await prisma.assignment.create({ data: { guideId: B, date: DATE, slotIdx: 0, tourId: "T-010", pax: 2 } });
    await prisma.jobSheet.create({ data: { ref: "FOLK-TEST-PRIV-B", guideId: B, date: DATE, slotIdx: 0, tourId: "T-010", status: "Confirmed", bookings: [toSheetBooking(await live("PRIVONE2"))] as never, expenses: [] as never } });

    await importIt(booking("PRIVTWO4", 4, PRIVATE));
    const two = await live("PRIVTWO4");
    expect(two.tourId).toBe("T-010");
    expect(two.assignedGuideId).not.toBe(B);
    expect(await rowsOf(B)).toEqual(["PRIVONE2"]);
  });
});
