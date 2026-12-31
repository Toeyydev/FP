import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// Direct bookings get their own number, FOLK-DIR-YYYYMMDD-NNN, from the server when they are
// saved. Real database, real routes; every message channel mocked. All data invented — this
// repo is public.
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { GET, POST } from "@/app/api/bookings/route";
import { POST as ASSIGN } from "@/app/api/assignments/route";
import { SLOT_TIMES } from "@/lib/slots";
import { importParsed } from "@/lib/booking-import";
import { productKey } from "@/lib/bookings";

const day = (n: number) => new Date(Date.now() + n * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const D1 = day(6), D2 = day(7), no = (d: string, n: string) => `FOLK-DIR-${d.replace(/-/g, "")}-${n}`;
const at = (t: string) => SLOT_TIMES.indexOf(t);
const NAME = "Example : Grand Palace , Wat Pho & Wat Arun";
const req = (body: unknown) => new NextRequest("http://test.local/api/bookings", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const call = async (body: Record<string, unknown>) => { const r = await POST(req(body)); return { status: r.status, body: await r.json() }; };
const add = (over: Record<string, unknown> = {}) => call({ action: "add", source: "direct", tourId: "T-001", date: D1, slotIdx: at("08:30"), pax: 2, customerName: "Guest Example", ...over });
const ref = async (over: Record<string, unknown> = {}) => (await add(over)).body.booking.confirmationCode as string;

beforeAll(requireTestDatabase);
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await seedGuide("G-961", { displayName: "Nok Example" });
  for (const id of ["T-001", "T-010", "T-011"]) await prisma.tour.create({ data: { id, name: `Example ${id}`, time: "", durationMin: 240 } });
  await prisma.productMap.deleteMany({});
  await prisma.productMap.create({ data: { productKey: productKey(NAME), productName: NAME, tourId: "T-001" } });
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
});

describe("a direct booking's number", () => {
  it("runs 001, 002, 003 on one tour date and starts again on another", async () => {
    expect([await ref(), await ref(), await ref()]).toEqual([no(D1, "001"), no(D1, "002"), no(D1, "003")]);
    expect(await ref({ date: D2 })).toBe(no(D2, "001"));
    expect(await ref()).toBe(no(D1, "004"));
  });
  it("is never the same for two operators saving at the same moment", async () => {
    const refs = await Promise.all(Array.from({ length: 20 }, () => ref()));
    expect(new Set(refs).size).toBe(20);
    expect([...refs].sort()).toEqual(Array.from({ length: 20 }, (_, i) => no(D1, String(i + 1).padStart(3, "0"))));
  });
  it("comes from the server whatever the browser sends; a typed number is kept in the notes", async () => {
    const r = await add({ confirmationCode: "PAY-EXAMPLE-77", notes: "paid by link" });
    expect(r.body.booking).toMatchObject({ confirmationCode: no(D1, "001"), source: "direct", externalRef: null, notes: "paid by link · Other ref: PAY-EXAMPLE-77" });
    expect((await add({ confirmationCode: no(D1, "900") })).body.booking.confirmationCode).toBe(no(D1, "002"));
  });
  it("is given to a private tour and to a join-in group alike", async () => {
    const priv = await add({ isPrivate: true, slotIdx: at("10:30"), tourId: "T-011" }), join = await add();
    expect(priv.body.booking).toMatchObject({ confirmationCode: no(D1, "001"), isPrivate: true });
    expect(join.body.booking).toMatchObject({ confirmationCode: no(D1, "002"), isPrivate: false });
  });
  it("stays when the booking moves to another date, is edited, or an edit tries to change it", async () => {
    const b = (await add()).body.booking;
    const moved = await call({ action: "update", id: b.id, date: D2, slotIdx: at("13:30"), confirmationCode: "SOMETHING-ELSE", customerName: "Guest Renamed" });
    expect(moved.status).toBe(200);
    expect(await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ confirmationCode: no(D1, "001"), date: D2, customerName: "Guest Renamed" });
    // The date it moved to has its own run, untouched by the visitor.
    expect(await ref({ date: D2 })).toBe(no(D2, "001"));
  });
  it("is not given again after a cancellation or a deletion", async () => {
    const a = (await add()).body.booking, b = (await add()).body.booking;
    await call({ action: "update", id: a.id, status: "CANCELLED" });
    await call({ action: "delete", id: b.id });
    expect(await prisma.booking.count({ where: { id: b.id } })).toBe(0);
    expect(await ref()).toBe(no(D1, "003"));
  });
  it("never starts below a number a booking already carries, even with the counter gone", async () => {
    await ref(); await ref();
    await prisma.$executeRawUnsafe('DELETE FROM "DirectBookingRefCounter"');
    expect(await ref()).toBe(no(D1, "003"));
  });
  it("cannot be held by two bookings — the database refuses", async () => {
    const first = await ref();
    await expect(prisma.booking.create({ data: { source: "direct", confirmationCode: first, date: D1, status: "PENDING" } })).rejects.toThrow();
  });
});

describe("the Stripe number", () => {
  it("is kept beside the booking number, found by searching, edited and cleared without touching the number", async () => {
    const b = (await add({ paymentRef: " pi_EXAMPLE0001 " })).body.booking;
    expect(b).toMatchObject({ confirmationCode: no(D1, "001"), paymentRef: "pi_EXAMPLE0001" });
    const found = (await (await GET(new NextRequest("http://test.local/api/bookings?view=all&q=pi_example0001"))).json()).bookings as { id: string }[];
    expect(found.map((x) => x.id)).toEqual([b.id]);
    expect((await call({ action: "update", id: b.id, paymentRef: "pi_EXAMPLE0002" })).body.booking).toMatchObject({ confirmationCode: no(D1, "001"), paymentRef: "pi_EXAMPLE0002" });
    expect((await call({ action: "update", id: b.id, paymentRef: "" })).body.booking.paymentRef).toBeNull();
    expect((await call({ action: "update", id: b.id, customerName: "Guest Renamed" })).body.booking.paymentRef).toBeNull();
    expect((await add()).body.booking.paymentRef).toBeNull();
  });
});

describe("other channels are left as they are", () => {
  it("a channel booking keeps the number it came with, added by hand or imported", async () => {
    const typed = await add({ source: "viator", confirmationCode: "EX-1440000001" });
    expect(typed.body.booking).toMatchObject({ source: "viator", confirmationCode: "EX-1440000001" });
    expect((await add({ source: "agent" })).body.booking.confirmationCode).toBeNull();
    await importParsed(
      { externalId: "EX-9", externalRef: "GYGEXAMPLE09", confirmationCode: "CODE-9", customerName: "Guest Nine", date: D1, pax: 2, productName: NAME, rateTitle: "Standard rate", startTime: "08:30", slotIdx: at("08:30") },
      { source: "GetYourGuide", cancelled: false, via: "webhook" });
    expect(await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYGEXAMPLE09" } })).toMatchObject({ confirmationCode: "CODE-9", source: "GetYourGuide" });
    expect(await prisma.directBookingRefCounter.count()).toBe(0);
  });
  it("cannot be given a FOLK-DIR number by hand", async () => {
    expect(await add({ source: "viator", confirmationCode: no(D1, "005") })).toMatchObject({ status: 400, body: { error: "reserved-ref" } });
    const b = (await add({ source: "viator", confirmationCode: "EX-1440000002" })).body.booking;
    expect(await call({ action: "update", id: b.id, confirmationCode: no(D1, "005") })).toMatchObject({ status: 400, body: { error: "reserved-ref" } });
    expect((await call({ action: "update", id: b.id, confirmationCode: "EX-1440000003" })).body.booking.confirmationCode).toBe("EX-1440000003");
  });
});

describe("where the number shows", () => {
  it("is found by searching, and is the number on the guide's job sheet", async () => {
    const b = (await add({ pax: 3 })).body.booking;
    const found = (await (await GET(new NextRequest(`http://test.local/api/bookings?view=all&q=${no(D1, "001")}`))).json()).bookings as { id: string }[];
    expect(found.map((x) => x.id)).toEqual([b.id]);
    const byChannel = (await (await GET(new NextRequest("http://test.local/api/bookings?view=all&source=direct"))).json()).bookings as { id: string }[];
    expect(byChannel.map((x) => x.id)).toEqual([b.id]);
    const placed = await ASSIGN(new NextRequest("http://test.local/api/assignments", { method: "POST", body: JSON.stringify({ guideId: "G-961", date: D1, slotIdx: at("08:30"), tourId: "T-001", pax: 3, direct: true }), headers: { "content-type": "application/json" } }));
    expect(placed.status, JSON.stringify(await placed.clone().json())).toBe(200);
    const sheet = await prisma.jobSheet.findFirstOrThrow({ where: { guideId: "G-961", date: D1 } });
    expect((sheet.bookings as { bookingNo: string }[]).map((x) => x.bookingNo)).toEqual([no(D1, "001")]);
    expect(sheet.ref).toMatch(/^FOLK-BKK-\d{8}-\d{2,}$/);
  });
});
