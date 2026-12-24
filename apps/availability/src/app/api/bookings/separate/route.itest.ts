import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// แยกไกด์: a private party and a join-in group at the same time, each with their own guide and
// job sheet (owner, 24 Dec 2026). Real database; notifications mocked. All data invented.
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false, linePush: vi.fn(async () => true) }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { toSheetBooking, type SheetBooking } from "@/lib/sheet-bookings";
import { reconcileDeparture } from "@/lib/booking-reconcile";
import { directAssignBlockers } from "@/lib/direct-assign";
import { roundGuides } from "@/lib/round-guides";
import { POST as separate } from "./route";
import { POST as place } from "@/app/api/bookings/place/route";
import { POST as split } from "@/app/api/bookings/split/route";
import { POST as move } from "@/app/api/departures/move/route";
import { POST as offer } from "@/app/api/offers/route";
import { GET as inbox, POST as bookingsPost } from "@/app/api/bookings/route";
import { GET as sheetGet, PUT as sheetPut } from "@/app/api/jobsheet/route";

const DATE = new Date(Date.now() + 5 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const A = "G-971", B = "G-972", C = "G-973";
const AT = { date: DATE, slotIdx: 2 };
const key = (g: string) => ({ guideId_date_slotIdx: { guideId: g, ...AT } });
const post = async (h: (r: NextRequest) => Promise<Response>, body: unknown) => { const r = await h(new NextRequest("http://test.local/x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })); return { status: r.status, body: await r.json() }; };
const mk = (ref: string, pax: number, extra: object = {}) => prisma.booking.create({ data: { source: "GYG", externalId: ref, externalRef: ref, customerName: `Guest ${ref}`, tourId: "T-900", ...AT, pax, status: "PENDING", ...extra } });
const sheetOf = (g: string) => prisma.jobSheet.findUniqueOrThrow({ where: key(g) });
const refsOf = async (g: string) => ((await sheetOf(g)).bookings as unknown as SheetBooking[]).map((r) => r.bookingNo).sort();
const paxOf = async (g: string) => (await prisma.assignment.findUniqueOrThrow({ where: key(g) })).pax;
const bk = (ref: string) => prisma.booking.findFirstOrThrow({ where: { externalRef: ref } });
const go = (refs: string[], toGuideId = B, isPrivate = true) => post(separate, { guideId: A, ...AT, refs, toGuideId, isPrivate });

/** One guide, everything on one sheet and nothing tagged: 5 + 2 joint and 2 private. */
async function together() {
  const bs = [await mk("J5", 5, { status: "OFFERED" }), await mk("J2", 2, { status: "OFFERED" }), await mk("P2", 2, { status: "OFFERED" })];
  await prisma.assignment.create({ data: { guideId: A, ...AT, tourId: "T-900", pax: 9 } });
  await prisma.jobSheet.create({ data: { ref: "FOLK-TEST-A", guideId: A, ...AT, tourId: "T-900", status: "Confirmed",
    bookings: bs.map(toSheetBooking).map((r) => (r.bookingNo === "P2" ? { ...r, tickets: "included" } : r)) as never,
    expenses: [{ description: "Water", price: 10, pax: 9 }, { description: "Boat (inc. guide)", price: 5, pax: 10 }, { description: "Tip", price: 100, pax: 1 }] as never, guideFee: { price: 1000, time: 1, whtPct: 3 } } });
}

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  for (const [g, n] of [[A, "Fon Example"], [B, "Mai Example"], [C, "Dao Example"]]) await seedGuide(g, { displayName: n });
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
});

describe("แยกไกด์", () => {
  it("the private guide's sheet is called \"Private · <tour>\"; the joint guide's keeps the tour's own name", async () => {
    await together();
    expect((await go(["P2"])).status).toBe(200);
    const name = async (g: string) => (await (await sheetGet(new NextRequest(`http://test.local/api/jobsheet?guideId=${g}&date=${DATE}&slotIdx=2`))).json()).tour?.name;
    expect(await name(B)).toBe("Private · Riverside Temples");
    expect(await name(A)).toBe("Riverside Temples");
    // Unticking ส่วนตัว renames it back — the name is read from the bookings, never stored.
    await prisma.booking.updateMany({ where: { externalRef: "P2" }, data: { isPrivate: false } });
    expect(await name(B)).toBe("Riverside Temples");
  });

  it("the private guests get their own guide, sheet and number; the joint group stays whole", async () => {
    await together();
    const r = await go(["P2"]);
    expect(r).toMatchObject({ status: 200, body: { ok: true, toGuideId: B, pax: 2 } });
    expect(await refsOf(A)).toEqual(["J2", "J5"]);
    expect(await refsOf(B)).toEqual(["P2"]);
    expect([await paxOf(A), await paxOf(B)]).toEqual([7, 2]);
    expect(await bk("P2")).toMatchObject({ assignedGuideId: B, isPrivate: true });
    expect((await bk("J5")).assignedGuideId).toBe(A);
    const [a, b] = [await sheetOf(A), await sheetOf(B)];
    expect(b.ref).toMatch(/^FOLK-BKK-/);
    expect(b.ref).not.toBe(a.ref);
    expect((b.bookings as unknown as SheetBooking[])[0].tickets).toBe("included");
    expect((a.expenses as { pax: number }[]).map((e) => e.pax)).toEqual([7, 8, 1]);
    expect(a.operatorNote).toContain("แยกไกด์ (ส่วนตัว) → Mai Example");
    expect((await roundGuides(DATE, 2)).map((g) => [g.guideId, g.kind, g.pax])).toEqual([[A, "joint", 7], [B, "private", 2]]);
    // Both were told, once each.
    for (const g of [A, B]) { const u = await prisma.user.findFirstOrThrow({ where: { guideId: g } }); expect(await prisma.notification.count({ where: { userId: u.id } })).toBe(1); }
    // The next sync changes nothing.
    await reconcileDeparture(AT, { source: "sweep" });
    expect(await refsOf(A)).toEqual(["J2", "J5"]);
    expect(await refsOf(B)).toEqual(["P2"]);
    // And the pages agree.
    for (const [g, n] of [[A, 2], [B, 1]] as const) {
      const d = await (await sheetGet(new NextRequest(`http://test.local/api/jobsheet?guideId=${g}&date=${DATE}&slotIdx=2`))).json();
      expect(d.sheet.bookings).toHaveLength(n);
      expect(d.privateRefs).toEqual(["P2"]);
      expect(d.round).toHaveLength(2);
    }
  });

  it("refuses, and changes nothing: no guest left, same guide, approved sheet, unknown booking, a guide calling", async () => {
    await together();
    expect((await go(["J5", "J2", "P2"])).status).toBe(409);
    expect((await go(["P2"], A)).status).toBe(409);
    expect((await go(["NOPE"])).status).toBe(409);
    await prisma.jobSheet.update({ where: key(A), data: { approvalStatus: "APPROVED" } });
    expect((await go(["P2"])).body.reasons.join()).toContain("approved");
    authMock.auth.mockResolvedValue({ user: { id: "x", role: "GUIDE", guideId: A } });
    expect((await go(["P2"])).status).toBe(403);
    expect(await refsOf(A)).toEqual(["J2", "J5", "P2"]);
    expect(await prisma.assignment.count()).toBe(1);
    expect(await prisma.booking.count({ where: { assignedGuideId: { not: null } } })).toBe(0);
  });

  it("a guide already on the round can take more joint guests, never the private ones with them", async () => {
    await together();
    await go(["P2"]);
    expect((await go(["J2"], B, false)).body.reasons.join()).toContain("locked");
    expect((await go(["J2"], C, false)).status).toBe(200);
    expect(await refsOf(C)).toEqual(["J2"]);
    expect(await refsOf(A)).toEqual(["J5"]);
  });

  it("a private booking with a tour of its own keeps that tour", async () => {
    await prisma.tour.create({ data: { id: "T-901", name: "Private Temples", time: "09:30" } });
    await together();
    await prisma.booking.updateMany({ where: { externalRef: "P2" }, data: { tourId: "T-901" } });
    expect((await go(["P2"])).status).toBe(200);
    expect((await sheetOf(B)).tourId).toBe("T-901");
    await reconcileDeparture(AT, { source: "sweep" });
    expect(await refsOf(B)).toEqual(["P2"]);
  });
});

describe("private and joint guests are never put together", () => {
  const privateJob = async () => {
    const p = await mk("P2", 2, { status: "OFFERED", isPrivate: true });
    await prisma.assignment.create({ data: { guideId: A, ...AT, tourId: "T-900", pax: 2 } });
    await prisma.jobSheet.create({ data: { ref: "FOLK-TEST-P", guideId: A, ...AT, tourId: "T-900", bookings: [toSheetBooking(p)] as never } });
  };

  it("a new joint booking does not join the private tour; it waits, and adding a guide places it", async () => {
    await privateJob();
    const j = await mk("J3", 3);
    await reconcileDeparture(AT, { source: "webhook" });
    expect(await refsOf(A)).toEqual(["P2"]);
    expect((await bk("J3")).status).toBe("PENDING");
    const rows = (await (await inbox(new NextRequest("http://test.local/api/bookings"))).json()).bookings;
    const row = rows.find((x: { externalRef: string }) => x.externalRef === "J3");
    expect(row.guideId).toBeNull();
    expect(row.needsGuide).toMatchObject([{ guideId: A, isPrivate: true }]);
    expect((await post(place, { bookingIds: [j.id], guideId: A })).body.error).toBe("private-mix");
    expect((await post(place, { bookingIds: [j.id], guideId: B, addGuide: true })).status).toBe(200);
    expect(await refsOf(A)).toEqual(["P2"]);
    expect(await refsOf(B)).toEqual(["J3"]);
    expect((await bk("P2")).assignedGuideId).toBe(A);
  });

  it("a new private booking does not join the joint tour; more joint guests still do", async () => {
    await together();
    await mk("P9", 2, { isPrivate: true });
    await mk("J1", 1);
    await prisma.booking.updateMany({ where: { externalRef: "P2" }, data: { status: "CANCELLED" } });
    await reconcileDeparture(AT, { source: "webhook" });
    expect((await bk("P9")).status).toBe("PENDING");
    expect(await refsOf(A)).not.toContain("P9");
    expect(await refsOf(A)).toContain("J5");
  });

  it("offering, assigning or splitting both waiting kinds to one guide is refused; split works", async () => {
    const [p, j] = [await mk("P2", 2, { isPrivate: true }), await mk("J3", 3)];
    expect((await post(offer, { tourId: "T-900", ...AT, pax: 5 })).body.error).toBe("private-mix");
    expect((await directAssignBlockers({ guideId: A, ...AT, tourId: "T-900" })).join()).toContain("cannot share");
    expect((await post(split, { ...AT, tourId: "T-900", groups: [{ guideId: A, bookingIds: [p.id, j.id] }] })).body.error).toBe("private-mix");
    expect((await post(split, { ...AT, tourId: "T-900", groups: [{ guideId: A, bookingIds: [p.id] }, { guideId: B, bookingIds: [j.id] }] })).status).toBe(200);
    expect(await refsOf(A)).toEqual(["P2"]);
    expect(await refsOf(B)).toEqual(["J3"]);
  });

  it("รวมรอบ onto a private tour is refused", async () => {
    await privateJob();
    const j = await mk("J3", 3, { slotIdx: 3 });
    const r = await post(move, { guideId: null, date: DATE, slotIdx: 3, bookingIds: [j.id], to: AT, reason: "other", reasonText: "รวมรอบ", keepGuide: false, join: { guideId: A } });
    expect(r.status).toBe(409);
    expect(r.body.reasons.join()).toContain("locked");
  });

  const pageRefs = async (g: string) => (await (await sheetGet(new NextRequest(`http://test.local/api/jobsheet?guideId=${g}&date=${DATE}&slotIdx=2`))).json()).sheet.bookings.map((r: SheetBooking) => r.bookingNo);

  it("a private job is locked: another private booking stays out too, and neither shows on the sheet", async () => {
    await privateJob();
    const q = await mk("Q2", 2, { isPrivate: true });
    await mk("J3", 3);
    await reconcileDeparture(AT, { source: "webhook" });
    expect(await pageRefs(A)).toEqual(["P2"]);
    expect(await paxOf(A)).toBe(2);
    expect((await post(place, { bookingIds: [q.id], guideId: A })).body.error).toBe("private-mix");
    expect((await post(place, { bookingIds: [q.id], guideId: B, addGuide: true })).status).toBe(200);
    expect(await refsOf(A)).toEqual(["P2"]);
    expect(await refsOf(B)).toEqual(["Q2"]);
  });

  it("marking a booking private locks its job at once", async () => {
    await privateJob();
    await prisma.booking.updateMany({ data: { isPrivate: false } });
    const p = await bk("P2");
    expect((await post(bookingsPost, { action: "update", id: p.id, isPrivate: true })).status).toBe(200);
    expect((await bk("P2")).assignedGuideId).toBe(A);
    await mk("J3", 3);
    await reconcileDeparture(AT, { source: "webhook" });
    expect(await pageRefs(A)).toEqual(["P2"]);
  });

  it("a booking that comes back tagged to the private guide is not placed", async () => {
    await privateJob();
    await mk("J3", 3, { assignedGuideId: A });
    await reconcileDeparture(AT, { source: "webhook" });
    expect(await refsOf(A)).toEqual(["P2"]);
    expect((await bk("J3")).status).toBe("PENDING");
  });

  it("a save cannot add another booking to a private sheet, but still saves its own", async () => {
    await privateJob();
    await reconcileDeparture(AT, { source: "sweep" });
    const row = toSheetBooking(await bk("P2"));
    const put = async (bookings: unknown[]) => { const r = await sheetPut(new NextRequest("http://test.local/x", { method: "PUT", body: JSON.stringify({ guideId: A, ...AT, tourId: "T-900", bookings, expenses: [], guideFee: { price: 1000, time: 1, whtPct: 3 } }), headers: { "content-type": "application/json" } })); return { status: r.status, body: await r.json() }; };
    expect((await put([row, { ...row, name: "Someone", bookingNo: "NEW1" }])).body.error).toBe("private-locked");
    expect((await put([row, { ...row, name: "Someone", bookingNo: "" }])).body.error).toBe("private-locked");
    expect((await put([{ ...row, tickets: "included" }])).status).toBe(200);
  });

  it("a private booking waiting beside a joint guide is not on the joint sheet", async () => {
    await together();
    await prisma.booking.deleteMany({ where: { externalRef: "P2" } });
    await prisma.jobSheet.update({ where: key(A), data: { bookings: [toSheetBooking(await bk("J5")), toSheetBooking(await bk("J2"))] as never } });
    await mk("P9", 2, { isPrivate: true });
    await reconcileDeparture(AT, { source: "webhook" });
    expect((await pageRefs(A)).sort()).toEqual(["J2", "J5"]);
  });
});
