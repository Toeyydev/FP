import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// "ถ้าเห็น Private Locked เลย" (owner, 24 Dec 2026): a booking whose Rate or product says
// Private is locked as a private tour the moment it is imported — as if an operator ticked
// ส่วนตัว. An operator's untick sticks. Real database; notifications mocked. All data invented.
vi.hoisted(() => { process.env.BOOKING_RECONCILE_FLAG_SINCE = "2000-01-01"; });
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false, linePush: vi.fn(async () => true), linePushFlex: vi.fn(async () => true) }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { importParsed, reconcileAssignedBookings } from "@/lib/booking-import";
import { productKey, type ParsedBooking } from "@/lib/bookings";
import { POST as bookingsPost } from "@/app/api/bookings/route";

const DATE = new Date(Date.now() + 5 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const PRODUCT = "Riverside Temples";
const parsed = (ref: string, rateTitle: string | null, productName = PRODUCT): ParsedBooking => ({ externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, slotIdx: 0, pax: 2, productName, ...(rateTitle ? { rateTitle } : {}) });
const importIt = (p: ParsedBooking) => importParsed(p, { source: "Folkpaths.com", cancelled: false, via: "webhook" });
const bk = (ref: string) => prisma.booking.findFirstOrThrow({ where: { externalRef: ref } });

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide("G-981", { displayName: "Fon Example" });
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
  await prisma.productMap.deleteMany({});
  for (const name of [PRODUCT, "Private Riverside Walk", "Temples with a private guide"]) await prisma.productMap.create({ data: { productKey: productKey(name), productName: name, tourId: "T-900" } });
});

describe("a booking that says Private is locked on arrival", () => {
  it("by its Rate — locked and on record with why", async () => {
    await importIt(parsed("PRIVRATE1", "Private only your group no entrance tickets"));
    expect((await bk("PRIVRATE1")).isPrivate).toBe(true);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "booking.private_auto_locked" } });
    expect(a.detail).toMatchObject({ rateTitle: "Private only your group no entrance tickets", via: "webhook" });
  });
  it("by its product name too", async () => {
    await importIt(parsed("PRIVPROD1", "Standard rate", "Private Riverside Walk"));
    expect((await bk("PRIVPROD1")).isPrivate).toBe(true);
  });
  it("not a join-in booking, nor 'with a private guide'", async () => {
    await importIt(parsed("JOIN1", "Tour with all entrance tickets"));
    await importIt(parsed("JOIN2", null, "Temples with a private guide"));
    expect((await bk("JOIN1")).isPrivate).toBe(false);
    expect((await bk("JOIN2")).isPrivate).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "booking.private_auto_locked" } })).toBe(0);
  });
  it("an existing booking is locked when it is imported again (the next sync)", async () => {
    await importIt(parsed("LATER1", null));
    expect((await bk("LATER1")).isPrivate).toBe(false);
    await importIt(parsed("LATER1", "Private Tour – Your Group Only"));
    expect((await bk("LATER1")).isPrivate).toBe(true);
  });
  // A booking that arrived before the lock existed and that no sync writes again (a website
  // booking): the regular sweep locks it. A join-in booking and an unticked one are left.
  it("a booking already here is locked by the sweep, a join-in one and an unticked one are not", async () => {
    await importIt(parsed("OLD1", "Private only your group no entrance tickets"));
    await importIt(parsed("OLDJOIN1", "Tour with a private guide"));
    await importIt(parsed("OLDUNTICK1", "Private only your group no entrance tickets"));
    await prisma.booking.updateMany({ where: { externalRef: "OLD1" }, data: { isPrivate: false } });
    await prisma.auditLog.deleteMany({ where: { action: "booking.private_auto_locked" } });
    const u = await bk("OLDUNTICK1");
    await bookingsPost(new NextRequest("http://test.local/api/bookings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "update", id: u.id, isPrivate: false }) }));
    await reconcileAssignedBookings(true);
    expect((await bk("OLD1")).isPrivate).toBe(true);
    expect((await bk("OLDJOIN1")).isPrivate).toBe(false);
    expect((await bk("OLDUNTICK1")).isPrivate).toBe(false);
    const a = await prisma.auditLog.findMany({ where: { action: "booking.private_auto_locked" } });
    expect(a).toHaveLength(1);
    expect(a[0].detail).toMatchObject({ via: "sweep" });
    await reconcileAssignedBookings(true);
    expect(await prisma.auditLog.count({ where: { action: "booking.private_auto_locked" } })).toBe(1);
  });
  it("an operator's untick sticks: the next import does not lock it again", async () => {
    await importIt(parsed("UNTICK1", "Private only your group no entrance tickets"));
    const b = await bk("UNTICK1");
    const r = await bookingsPost(new NextRequest("http://test.local/api/bookings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "update", id: b.id, isPrivate: false }) }));
    expect(r.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "booking.private_unlocked", entityId: b.id } })).toBe(1);
    await importIt(parsed("UNTICK1", "Private only your group no entrance tickets"));
    expect((await bk("UNTICK1")).isPrivate).toBe(false);
  });
});
