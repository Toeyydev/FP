import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// The food tour leaves at six times and a private food tour has its own code at each (owner,
// 31 Dec 2026): join-in T-014 16:00, T-007 16:30, T-015 17:00, T-008 17:30, T-016 18:00,
// T-009 18:30; private T-017 … T-022. Real database, real routes; every message channel
// mocked. All data invented — this repo is public.
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { POST } from "@/app/api/bookings/route";
import { POST as ASSIGN } from "@/app/api/assignments/route";
import { SLOT_TIMES } from "@/lib/slots";
import { importParsed, reconcileAssignedBookings } from "@/lib/booking-import";
import { FOOD_ROUNDS, productKey } from "@/lib/bookings";

const DATE = new Date(Date.now() + 6 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const at = (t: string) => SLOT_TIMES.indexOf(t);
const NAME = "Example Chinatown Street Food Walk";
const json = (url: string, body: unknown) => new NextRequest(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const call = async (body: Record<string, unknown>) => { const r = await POST(json("http://test.local/api/bookings", body)); return { status: r.status, body: await r.json() }; };
const assign = async (body: Record<string, unknown>) => { const r = await ASSIGN(json("http://test.local/api/assignments", { date: DATE, direct: true, ...body })); return { status: r.status, body: await r.json() }; };
const arrive = (ref: string, t: string, rateTitle = "Standard rate") => importParsed(
  { externalId: `EX-${ref}`, externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, pax: 2, productName: NAME, rateTitle, startTime: t, slotIdx: at(t) },
  { source: "GetYourGuide", cancelled: false, via: "webhook" });
const row = (ref: string) => prisma.booking.findFirstOrThrow({ where: { externalRef: ref } });

beforeAll(requireTestDatabase);
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await seedGuide("G-961", { displayName: "Nok Example" });
  await seedGuide("G-962", { displayName: "Lek Example" });
  for (const [t, join, own] of FOOD_ROUNDS) for (const id of [join, own]) await prisma.tour.create({ data: { id, name: `Example food ${id}`, time: t, durationMin: 180 } });
  await prisma.productMap.deleteMany({});
  await prisma.productMap.create({ data: { productKey: productKey(NAME), productName: NAME, tourId: "T-008" } });
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
});

describe("the food tour's six rounds", () => {
  it("a booking from the channel is filed at its own time, under that round's code", async () => {
    for (const [t, join] of FOOD_ROUNDS) {
      await arrive(`EX${t}`, t); await arrive(`EX${t}`, t);
      expect(await row(`EX${t}`)).toMatchObject({ tourId: join, startTime: t, slotIdx: at(t), isPrivate: false });
    }
  });
  it("a private one from the channel takes the private code of its round and is locked", async () => {
    for (const [t, , own] of FOOD_ROUNDS) {
      await arrive(`EXP${t}`, t, "Private Tour – Your Group Only");
      expect(await row(`EXP${t}`)).toMatchObject({ tourId: own, isPrivate: true, startTime: t });
    }
  });
  it("one added by hand is filed by its time and kind, whichever food code was picked", async () => {
    const add = async (over: Record<string, unknown>) => (await call({ action: "add", source: "direct", tourId: "T-007", date: DATE, slotIdx: at("17:00"), pax: 2, customerName: "Guest Example", ...over })).body.booking;
    expect((await add({})).tourId).toBe("T-015");
    expect((await add({ isPrivate: true })).tourId).toBe("T-019");
    expect((await add({ isPrivate: true, tourId: "T-022", slotIdx: at("16:00") })).tourId).toBe("T-017");
  });
  it("ticking ส่วนตัว on a waiting booking moves it to the private code; moving its time keeps it private", async () => {
    await arrive("EXTICK", "18:00");
    const b = await row("EXTICK");
    expect((await call({ action: "update", id: b.id, isPrivate: true })).body.booking).toMatchObject({ tourId: "T-021", isPrivate: true });
    expect((await call({ action: "update", id: b.id, slotIdx: at("16:30") })).body.booking).toMatchObject({ tourId: "T-018", isPrivate: true, startTime: "16:30" });
    expect((await call({ action: "update", id: b.id, isPrivate: false })).body.booking).toMatchObject({ tourId: "T-007", isPrivate: false });
  });
  it("a waiting private booking still under a join-in code gets its code from the sweep", async () => {
    await prisma.booking.create({ data: { source: "GetYourGuide", externalRef: "EXWAIT", date: DATE, slotIdx: at("17:00"), tourId: "T-015", pax: 2, isPrivate: true, status: "PENDING" } });
    await reconcileAssignedBookings(true);
    expect((await row("EXWAIT")).tourId).toBe("T-019");
  });
  it("a guide takes a round on the hour, gets a job sheet with the food tour's rows, and cannot hold the next round too", async () => {
    await arrive("EXJOB", "16:00");
    const a = await assign({ guideId: "G-961", slotIdx: at("16:00"), tourId: "T-014", pax: 2 });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const sheet = await prisma.jobSheet.findFirstOrThrow({ where: { guideId: "G-961", date: DATE } });
    expect(sheet).toMatchObject({ tourId: "T-014", slotIdx: at("16:00") });
    expect((sheet.bookings as { bookingNo: string }[]).map((x) => x.bookingNo)).toEqual(["EXJOB"]);
    await arrive("EXNEXT", "17:00");
    expect((await assign({ guideId: "G-961", slotIdx: at("17:00"), tourId: "T-015", pax: 2 })).status).not.toBe(200);
    expect((await assign({ guideId: "G-962", slotIdx: at("17:00"), tourId: "T-015", pax: 2 })).status).toBe(200);
  });
});
