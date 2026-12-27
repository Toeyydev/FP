import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// A departure several guides share. A booking arriving later goes by itself to a guide with
// room — the one with the fewest guests (owner, 27 Dec 2026, replacing "an operator picks" of
// 22 Nov). When nobody has room it waits: the Bookings inbox says it needs a guide, and an
// operator gives it to one (POST /api/bookings/place). Real database; notifications mocked.
// All data invented.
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
import { toSheetBooking, type SheetBooking } from "@/lib/sheet-bookings";
import { productKey, type ParsedBooking } from "@/lib/bookings";
import { POST as place } from "@/app/api/bookings/place/route";
import { POST as separate } from "@/app/api/bookings/separate/route";
import { GET as inbox } from "@/app/api/bookings/route";

const DATE = new Date(Date.now() + 5 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const A = "G-971", B = "G-972", C = "G-973";
const booking = (ref: string, pax: number): ParsedBooking => ({ externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, slotIdx: 2, pax, productName: "Riverside Temples" });
const importIt = (p: ParsedBooking) => importParsed(p, { source: "GetYourGuide", cancelled: false, via: "webhook" });
const rowsOf = async (g: string) => ((await prisma.jobSheet.findUniqueOrThrow({ where: { guideId_date_slotIdx: { guideId: g, date: DATE, slotIdx: 2 } } })).bookings as unknown as SheetBooking[]).map((r) => r.bookingNo);
const live = (ref: string) => prisma.booking.findFirstOrThrow({ where: { externalRef: ref, status: { in: ["PENDING", "OFFERED", "ASSIGNED"] } } });
const paxOf = async (g: string) => (await prisma.assignment.findFirstOrThrow({ where: { guideId: g, date: DATE, slotIdx: 2 } })).pax;
const give = async (refs: string[], guideId: string, addGuide = false, overCap = false) => {
  const ids = await Promise.all(refs.map(async (r) => (await live(r)).id));
  const r = await place(new NextRequest("http://test.local/api/bookings/place", { method: "POST", body: JSON.stringify({ bookingIds: ids, guideId, ...(addGuide ? { addGuide: true } : {}), ...(overCap ? { overCap: true } : {}) }), headers: { "content-type": "application/json" } }));
  return { status: r.status, body: await r.json() };
};
/** A booking nobody has placed yet, as it stands before the reconciliation runs. */
const waiting = (ref: string, pax: number) => prisma.booking.create({ data: { source: "GetYourGuide", tourId: "T-900", date: DATE, slotIdx: 2, startTime: "13:30", pax, customerName: `Guest ${ref}`, externalRef: ref, status: "PENDING" } });
type InboxRow = { externalRef: string; guideId: string | null; needsGuide: { guideId: string; pax: number }[] | null };
const inboxRows = async () => (await (await inbox(new NextRequest("http://test.local/api/bookings"))).json()).bookings as InboxRow[];

/** Split: A has 6, B has 3 — like the 13:30 on 7 Nov. `takes` sets the old flag. */
async function split(takes: string | null) {
  await importIt(booking("GYGSPLITA6", 6));
  await importIt(booking("GYGSPLITB3", 3));
  await prisma.booking.updateMany({ where: { date: DATE, slotIdx: 2, tourId: null }, data: { tourId: "T-900" } });
  for (const [g, ref, pax] of [[A, "GYGSPLITA6", 6], [B, "GYGSPLITB3", 3]] as const) {
    await prisma.booking.updateMany({ where: { externalRef: ref }, data: { assignedGuideId: g, status: "OFFERED" } });
    await prisma.assignment.create({ data: { guideId: g, date: DATE, slotIdx: 2, tourId: "T-900", pax, takesNewBookings: takes === g } });
    const b = await live(ref);
    await prisma.jobSheet.create({ data: { ref: `FOLK-TEST-SPLIT-${g}`, guideId: g, date: DATE, slotIdx: 2, tourId: "T-900", status: "Confirmed", bookings: [toSheetBooking(b)] as never, expenses: [] as never } });
  }
}

let op: { id: string };
beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide(A, { displayName: "Fon Example" });
  await seedGuide(B, { displayName: "Mai Example", email: "g972@example.test" });
  await seedGuide(C, { displayName: "Dao Example", email: "g973@example.test" });
  op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
  await prisma.productMap.deleteMany({});
  await prisma.productMap.create({ data: { productKey: productKey("Riverside Temples"), productName: "Riverside Temples", tourId: "T-900" } });
});

describe("a new booking on a tour two guides share", () => {
  // Owner, 25 Dec 2026: two guides at 08:30, one of them on a private tour. A join-in
  // booking made 1h40 before the tour had only one guide it could go to, and waited anyway.
  it("goes straight to the only join-in guide when the other guide runs a private tour", async () => {
    await split(null);
    await prisma.booking.updateMany({ where: { externalRef: "GYGSPLITA6" }, data: { isPrivate: true } });
    await importIt(booking("GYGLATE2", 2));
    expect(await rowsOf(B)).toEqual(expect.arrayContaining(["GYGSPLITB3", "GYGLATE2"]));
    expect(await rowsOf(A)).toEqual(["GYGSPLITA6"]);
    expect(await paxOf(B)).toBe(5);
    expect(await paxOf(A)).toBe(6);
  });

  it("two join-in guides beside a private one: the join-in guide with fewer guests", async () => {
    await split(null);
    await waiting("GYGPRIVC2", 2);
    await prisma.booking.updateMany({ where: { externalRef: "GYGPRIVC2" }, data: { isPrivate: true, assignedGuideId: C, status: "OFFERED" } });
    await prisma.assignment.create({ data: { guideId: C, date: DATE, slotIdx: 2, tourId: "T-900", pax: 2 } });
    await prisma.jobSheet.create({ data: { ref: `FOLK-TEST-SPLIT-${C}`, guideId: C, date: DATE, slotIdx: 2, tourId: "T-900", status: "Confirmed", bookings: [toSheetBooking(await live("GYGPRIVC2"))] as never, expenses: [] as never } });
    await importIt(booking("GYGLATE2", 2));
    expect((await live("GYGLATE2")).assignedGuideId).toBe(B);
    expect(await rowsOf(B)).toContain("GYGLATE2");
    for (const g of [A, C]) expect(await rowsOf(g)).not.toContain("GYGLATE2");
  });

  it("a private booking arriving late joins nobody", async () => {
    await split(null);
    await prisma.booking.updateMany({ where: { externalRef: "GYGSPLITA6" }, data: { isPrivate: true } });
    await importIt({ ...booking("GYGLATEP2", 2), rateTitle: "Private only your group" });
    expect((await live("GYGLATEP2")).isPrivate).toBe(true);
    for (const g of [A, B]) expect(await rowsOf(g)).not.toContain("GYGLATEP2");
  });

  it("goes to the guide with fewer guests: tagged, on their sheet and pax; the other untouched; ops told by the usual notice", async () => {
    await split(A); // the old "New bookings go to" flag is not read
    await importIt(booking("GYGLATE2", 2));
    expect(await live("GYGLATE2")).toMatchObject({ assignedGuideId: B, status: "OFFERED" });
    expect(await rowsOf(B)).toEqual(["GYGSPLITB3", "GYGLATE2"]);
    expect(await rowsOf(A)).toEqual(["GYGSPLITA6"]);
    expect([await paxOf(A), await paxOf(B)]).toEqual([6, 5]);
    expect((await inboxRows()).find((x) => x.externalRef === "GYGLATE2")).toMatchObject({ guideId: B, needsGuide: null });
    expect(await prisma.auditLog.count({ where: { action: "booking.reconciliation_required" } })).toBe(0);
  });

  // 27 Dec 2026: booked at 06:37 for 08:30; one guide at 12, the other at 10 — it waited until 08:20.
  it("one guide full, the other with room: straight to the one with room", async () => {
    await split(null);
    await waiting("GYGA6", 6); await give(["GYGA6"], A); // A: 12
    await waiting("GYGB7", 7); await give(["GYGB7"], B); // B: 10
    await importIt(booking("GYGLATE2", 2));
    expect((await live("GYGLATE2")).assignedGuideId).toBe(B);
    expect([await paxOf(A), await paxOf(B)]).toEqual([12, 12]);
    // A party of 2 more fits nobody (14 and 14): it waits, and says why.
    await importIt(booking("GYGLATE3", 2));
    expect(await live("GYGLATE3")).toMatchObject({ assignedGuideId: null, status: "PENDING" });
    expect((await inboxRows()).find((x) => x.externalRef === "GYGLATE3")).toMatchObject({ guideId: null, groupFull: true });
    // One more seat each: a single guest still goes in, up to 13.
    await importIt(booking("GYGLATE4", 1));
    expect((await live("GYGLATE4")).assignedGuideId).toBe(A);
    expect(await paxOf(A)).toBe(13);
  });

  it("guests never tagged before stay with their guide when a newcomer is tagged beside them", async () => {
    await split(null);
    await prisma.booking.updateMany({ where: { externalRef: { in: ["GYGSPLITA6", "GYGSPLITB3"] } }, data: { assignedGuideId: null } });
    await importIt(booking("GYGLATE2", 2));
    expect((await live("GYGSPLITA6")).assignedGuideId).toBe(A);
    expect((await live("GYGSPLITB3")).assignedGuideId).toBe(B);
    expect((await live("GYGLATE2")).assignedGuideId).toBe(B);
  });

  it("the inbox says it needs a guide, with both guides and their pax — never the first guide's name", async () => {
    await split(null);
    await waiting("GYGLATE2", 2);
    const b = (await inboxRows()).find((x) => x.externalRef === "GYGLATE2");
    expect(b?.guideId).toBeNull();
    expect(b?.needsGuide?.map((g) => `${g.guideId}:${g.pax}`).sort()).toEqual([`${A}:6`, `${B}:3`]);
  });

  it("Give to: onto that guide's sheet and pax only; the other guide is untouched; audited", async () => {
    await split(null);
    await waiting("GYGLATE2", 2);
    await waiting("GYGLATE1", 1);
    const r = await give(["GYGLATE2", "GYGLATE1"], B);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, guideId: B, pax: 6, onSheet: true });
    expect((await live("GYGLATE2")).assignedGuideId).toBe(B);
    expect(await rowsOf(B)).toEqual(expect.arrayContaining(["GYGSPLITB3", "GYGLATE2", "GYGLATE1"]));
    expect(await rowsOf(A)).toEqual(["GYGSPLITA6"]);
    expect(await paxOf(B)).toBe(6);
    expect(await paxOf(A)).toBe(6);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "bookings.placed" } });
    expect(a.actorId).toBe(op.id);
    expect(a.detail).toMatchObject({ guideId: B, pax: 3, guidePaxBefore: 3 });
    // The inbox now names the guide.
    expect((await inboxRows()).find((x) => x.externalRef === "GYGLATE2")).toMatchObject({ guideId: B, needsGuide: null });
  });

  // Owner, 25 Dec 2026: the office may give a guide more than 13 on purpose. Never automatic.
  it("over the seat cap when the operator confirms it: on the sheet, counted, audited — and stays there", async () => {
    await split(null);
    await waiting("GYGBIG8", 8);
    expect((await give(["GYGBIG8"], A)).body.error).toBe("over-cap");
    const r = await give(["GYGBIG8"], A, false, true);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, guideId: A, pax: 14, onSheet: true });
    expect(await paxOf(A)).toBe(14);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "bookings.placed" } });
    expect(a.detail).toMatchObject({ guideId: A, pax: 8, guidePaxBefore: 6, overCap: true, cap: 13 });
    await reconcileAssignedBookings(true);
    expect(await rowsOf(A)).toEqual(expect.arrayContaining(["GYGSPLITA6", "GYGBIG8"]));
    expect(await paxOf(A)).toBe(14);
    // The next booking is still not placed over the cap by itself.
    await importIt(booking("GYGNEXT1", 1));
    expect((await live("GYGNEXT1")).assignedGuideId).toBe(B);
  });

  it("แยกไกด์ over the seat cap: refused as before, done when the operator confirms it", async () => {
    await split(null);
    await waiting("GYGBIG8", 8);
    expect((await give(["GYGBIG8"], B)).status).toBe(200); // B: 3 + 8
    const sep = async (overCap: boolean) => {
      const r = await separate(new NextRequest("http://test.local/api/bookings/separate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: B, date: DATE, slotIdx: 2, refs: ["GYGBIG8"], toGuideId: A, isPrivate: false, ...(overCap ? { overCap: true } : {}) }) }));
      return { status: r.status, body: await r.json() };
    };
    const no = await sep(false);
    expect(no.status).toBe(409);
    expect(no.body.reasons).toEqual(["14 guests is over 13 for one guide"]);
    expect(await rowsOf(B)).toContain("GYGBIG8");
    const yes = await sep(true);
    expect(yes.status).toBe(200);
    expect(await rowsOf(A)).toEqual(expect.arrayContaining(["GYGSPLITA6", "GYGBIG8"]));
    expect(await rowsOf(B)).toEqual(["GYGSPLITB3"]);
    expect(await paxOf(A)).toBe(14);
    expect(await paxOf(B)).toBe(3);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "bookings.separated" } });
    expect(a.detail).toMatchObject({ guideId: B, toGuideId: A, overCap: true, cap: 13, toGuidePax: 14 });
  });

  it("refuses: over the seat cap, a guide not on the tour, a booking already placed, a guide calling", async () => {
    await split(null);
    await waiting("GYGBIG8", 8);
    expect((await give(["GYGBIG8"], A)).body.error).toBe("over-cap"); // 6 + 8 > 13
    expect((await live("GYGBIG8")).assignedGuideId).toBeNull();
    expect((await give(["GYGBIG8"], C)).body.error).toBe("guide-not-on-tour");
    expect((await give(["GYGBIG8"], B)).status).toBe(200); // 3 + 8 = 11
    expect((await give(["GYGBIG8"], A)).body.error).toBe("already-placed");
    authMock.auth.mockResolvedValue({ user: { id: "x", role: "GUIDE" } });
    expect((await give(["GYGSPLITA6"], B)).status).toBe(403);
  });
});

describe("every guide on the shared tour is nearly full (1 Jan 2027: two guides at 11/12, a party of 2)", () => {
  it("the inbox shows each guide's live pax, not the number frozen at the offer", async () => {
    await split(null);
    await prisma.assignment.updateMany({ where: { guideId: A, date: DATE, slotIdx: 2 }, data: { pax: 11 } });
    await waiting("GYGLATE2", 2);
    const b = (await inboxRows()).find((x) => x.externalRef === "GYGLATE2");
    expect(b?.needsGuide?.map((g) => `${g.guideId}:${g.pax}`).sort()).toEqual([`${A}:6`, `${B}:3`]);
  });

  it("Add a guide: a third guide joins the tour with those bookings; the others are untouched; audited", async () => {
    await split(null);
    await waiting("GYGLATE2", 2);
    const r = await give(["GYGLATE2"], C, true);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, guideId: C, pax: 2, onSheet: true });
    expect(await prisma.assignment.findFirstOrThrow({ where: { guideId: C, date: DATE, slotIdx: 2 } })).toMatchObject({ tourId: "T-900", pax: 2 });
    expect((await live("GYGLATE2")).assignedGuideId).toBe(C);
    expect(await rowsOf(C)).toEqual(["GYGLATE2"]);
    expect(await rowsOf(A)).toEqual(["GYGSPLITA6"]);
    expect(await rowsOf(B)).toEqual(["GYGSPLITB3"]);
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "bookings.placed" } })).detail).toMatchObject({ guideId: C, guideAdded: true });
    expect((await inboxRows()).find((x) => x.externalRef === "GYGLATE2")).toMatchObject({ guideId: C, needsGuide: null });
  });

  it("refuses a sixth guide, and without addGuide a guide not on the tour — nothing changes", async () => {
    await split(null);
    for (const g of ["G-974", "G-975", "G-976"]) {
      await seedGuide(g, { displayName: `Guide ${g}`, email: `${g.toLowerCase()}@example.test` });
      await prisma.assignment.create({ data: { guideId: g, date: DATE, slotIdx: 2, tourId: "T-900", pax: 0 } });
    }
    await waiting("GYGLATE2", 2);
    const r = await give(["GYGLATE2"], C, true);
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/5 guides/);
    expect((await give(["GYGLATE2"], C)).body.error).toBe("guide-not-on-tour");
    expect((await live("GYGLATE2")).assignedGuideId).toBeNull();
    expect(await prisma.assignment.count({ where: { guideId: C } })).toBe(0);
  });
});

// One guide, group nearly full (owner, 24 Dec 2026): a booking joins by itself up to 13 guests.
describe("a new booking on a one-guide tour with little room left", () => {
  async function one(pax: number) {
    await importIt(booking("GYGFULLA", pax));
    await prisma.booking.updateMany({ where: { externalRef: "GYGFULLA" }, data: { tourId: "T-900", status: "OFFERED" } });
    await prisma.assignment.create({ data: { guideId: A, date: DATE, slotIdx: 2, tourId: "T-900", pax } });
    await prisma.jobSheet.create({ data: { ref: "FOLK-TEST-FULL", guideId: A, date: DATE, slotIdx: 2, tourId: "T-900", status: "Confirmed", bookings: [toSheetBooking(await live("GYGFULLA"))] as never, expenses: [] as never } });
  }
  it("joins when it makes exactly 13", async () => {
    await one(10);
    await importIt(booking("GYGROOM2", 3));
    expect(await rowsOf(A)).toEqual(["GYGFULLA", "GYGROOM2"]);
    expect(await paxOf(A)).toBe(13);
  });
  it("waits when it would make 14: not on the sheet, not in the pax, and the inbox and an alert say so", async () => {
    await one(10);
    await importIt(booking("GYGOVER3", 4));
    expect(await live("GYGOVER3")).toMatchObject({ status: "PENDING", assignedGuideId: null });
    expect(await rowsOf(A)).toEqual(["GYGFULLA"]);
    expect(await paxOf(A)).toBe(10);
    expect((await inboxRows()).find((x) => x.externalRef === "GYGOVER3")).toMatchObject({ guideId: null, groupFull: true, needsGuide: [{ guideId: A, pax: 10 }] });
    const log = await prisma.auditLog.findMany({ where: { action: "booking.reconciliation_required" } });
    expect(log.map((l) => (l.detail as { code?: string }).code)).toContain("GUIDE_GROUP_FULL_REVIEW_REQUIRED");
  });
  it("cannot be given to the full guide, but can be given to one more guide — the first keeps their guests", async () => {
    await one(10);
    await importIt(booking("GYGOVER3", 4));
    expect((await give(["GYGOVER3"], A)).body.error).toBe("over-cap");
    const r = await give(["GYGOVER3"], C, true);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await rowsOf(A)).toEqual(["GYGFULLA"]);
    expect(await rowsOf(C)).toEqual(["GYGOVER3"]);
    expect(await paxOf(A)).toBe(10);
  });
  it("joins by itself once a cancellation makes room", async () => {
    await one(7);
    await importIt(booking("GYGFULLB", 4));
    await importIt(booking("GYGOVER3", 3));
    expect(await rowsOf(A)).toEqual(["GYGFULLA", "GYGFULLB"]);
    await importParsed(booking("GYGFULLB", 4), { source: "GetYourGuide", cancelled: true, via: "webhook" });
    await reconcileAssignedBookings(true);
    expect((await rowsOf(A)).sort()).toEqual(["GYGFULLA", "GYGOVER3"]);
    expect(await paxOf(A)).toBe(10);
  });
});
