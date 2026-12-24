import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// The palace-only tour runs only at 14:00 (owner, 2026-10-25). A booking filed under it at
// 13:30 is the combined tour that departs then — and while it is filed wrong, the inbox must
// not badge it as handled by the 13:30 guide, who runs another tour (GYG, 27 Oct 2026).
// Real database, the real route; push/LINE/email/calendar mocked. All data invented.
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
import { SLOT_TIMES } from "@/lib/slots";
import { importParsed, reconcileAssignedBookings } from "@/lib/booking-import";
import { removeTourEvents } from "@/lib/tour-calendar-sync";
import { productKey } from "@/lib/bookings";

const DATE = new Date(Date.now() + 5 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const S1330 = SLOT_TIMES.indexOf("13:30"), S1400 = SLOT_TIMES.indexOf("14:00");
const G = "G-986";

const post = async (body: Record<string, unknown>) => {
  const r = await POST(new NextRequest("http://test.local/api/bookings", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
  return { status: r.status, body: await r.json() };
};
const inbox = async () => (await (await GET(new NextRequest("http://test.local/api/bookings"))).json()).bookings as { externalRef: string; guideId: string | null; otherTourGuide: { guideId: string; tourId: string } | null }[];
const mk = (ref: string, slotIdx: number, tourId: string) => prisma.booking.create({ data: {
  source: "GetYourGuide", externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, slotIdx, tourId, pax: 1, status: "PENDING",
} as never });

beforeAll(requireTestDatabase);
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await seedGuide(G, { displayName: "Mike Example" });
  for (const [id, name, time] of [["T-001", "Grand Palace, Wat Pho & Wat Arun (example, morning)", "08:30"], ["T-002", "Grand Palace, Wat Pho & Wat Arun (example)", "13:30"], ["T-005", "Wat Phrakaew & Grand Palace (example)", "14:00"]]) {
    await prisma.tour.create({ data: { id, name, time, durationMin: 240 } });
  }
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
});

describe("a booking moved off 14:00", () => {
  it("to 13:30 takes the combined tour that departs then", async () => {
    const b = await mk("GYG-SLOT-1", S1400, "T-005");
    const r = await post({ action: "update", id: b.id, slotIdx: S1330 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ slotIdx: S1330, tourId: "T-002", datePinned: true });
  });
  it("keeps the tour the operator chose in the same edit", async () => {
    const b = await mk("GYG-SLOT-2", S1400, "T-005");
    await post({ action: "update", id: b.id, slotIdx: S1330, tourId: "T-005" });
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).tourId).toBe("T-005");
  });
});

describe("the inbox names the guide of the booking's own tour", () => {
  it("a guide on another tour at 13:30 is not this booking's guide", async () => {
    await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: S1330, tourId: "T-002", pax: 3 } });
    await mk("GYG-WRONG", S1330, "T-005"); // filed wrong before this fix
    const row = (await inbox()).find((b) => b.externalRef === "GYG-WRONG")!;
    expect(row.guideId).toBeNull();
    expect(row.otherTourGuide).toMatchObject({ guideId: G, tourId: "T-002" });
  });
  it("the guide of the same tour is", async () => {
    await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: S1330, tourId: "T-002", pax: 3 } });
    await mk("GYG-RIGHT", S1330, "T-002");
    expect((await inbox()).find((b) => b.externalRef === "GYG-RIGHT")).toMatchObject({ guideId: G, otherTourGuide: null });
  });
});

describe("a combined-tour booking arriving at 13:30 under a name mapped to the morning tour", () => {
  const NAME = "Example : Half-Day Guided : Palace, Temples & River";
  const arrive = (ref: string) => importParsed({ externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, slotIdx: S1330, startTime: "13:30", pax: 2, productName: NAME }, { source: "GetYourGuide", cancelled: false, via: "webhook" });
  beforeEach(async () => {
    await prisma.productMap.deleteMany({});
    await prisma.productMap.create({ data: { productKey: productKey(NAME), productName: NAME, tourId: "T-001" } });
  });
  it("is filed under the 13:30 tour", async () => {
    await arrive("GYG-COMB-1330");
    expect((await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYG-COMB-1330" } })).tourId).toBe("T-002");
  });
  it("one already filed under the morning tour is put right by the next sync", async () => {
    await mk("GYG-COMB-OLD", S1330, "T-001");
    await prisma.booking.updateMany({ where: { externalRef: "GYG-COMB-OLD" }, data: { productName: NAME } });
    await arrive("GYG-COMB-OLD");
    expect((await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYG-COMB-OLD" } })).tourId).toBe("T-002");
  });
});

describe("a 13:30 job made under the morning tour's id (before tours were filed by time)", () => {
  const NAME = "Example : Half-Day Guided : Palace, Temples & River";
  const arrive = (ref: string) => importParsed({ externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, slotIdx: S1330, startTime: "13:30", pax: 2, productName: NAME }, { source: "GetYourGuide", cancelled: false, via: "autosync" });
  beforeEach(async () => {
    await prisma.productMap.deleteMany({});
    await prisma.productMap.create({ data: { productKey: productKey(NAME), productName: NAME, tourId: "T-001" } });
    await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: S1330, tourId: "T-001", pax: 2 } });
  });
  it("the booking joins that job — the board shows the guide's guests, not a tour with no guide", async () => {
    await arrive("GYG-FAM-1");
    expect((await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYG-FAM-1" } })).tourId).toBe("T-001");
    const row = (await inbox()).find((b) => b.externalRef === "GYG-FAM-1")!;
    expect(row.guideId).toBe(G);
  });
  it("a guest moved to 13:30 by hand joins it too", async () => {
    const b = await mk("GYG-FAM-2", S1400, "T-005");
    const r = await post({ action: "update", id: b.id, slotIdx: S1330 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).tourId).toBe("T-001");
  });
  it("with no job there the booking keeps the tour of its time", async () => {
    await prisma.assignment.deleteMany({});
    await arrive("GYG-FAM-3");
    expect((await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYG-FAM-3" } })).tourId).toBe("T-002");
  });
});

// Already in the system under T-002 when the 13:30 job is under T-001: no import or move touches
// it, so the sweep has to (GYG, 23 and 31 Dec 2026). The badge must not hide a guest who is not
// on the guide's sheet, so the sheet is checked as well as the inbox.
describe("a booking already filed under the other id of the guide's tour", () => {
  const rows = async () => ((await prisma.jobSheet.findFirstOrThrow({ where: { guideId: G } })).bookings as unknown as { bookingNo: string }[]).map((r) => r.bookingNo);
  const job = async () => {
    await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: S1330, tourId: "T-001", pax: 0 } });
    await prisma.jobSheet.create({ data: { guideId: G, date: DATE, slotIdx: S1330, tourId: "T-001", ref: "JS-KIN-1", bookings: [], expenses: [] } as never });
  };
  it("the inbox names the guide even before the sweep has run", async () => {
    await reconcileAssignedBookings(true); // the inbox's own sweep is now throttled
    await job();
    await mk("GYG-KIN-1", S1330, "T-002");
    expect((await inbox()).find((b) => b.externalRef === "GYG-KIN-1")).toMatchObject({ guideId: G, otherTourGuide: null });
    expect((await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYG-KIN-1" } })).tourId).toBe("T-002");
  });
  it("the sweep puts it on the guide's job sheet, once, with a record of the change", async () => {
    await job();
    const b = await mk("GYG-KIN-2", S1330, "T-002");
    await reconcileAssignedBookings(true);
    await reconcileAssignedBookings(true);
    expect(await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ tourId: "T-001", status: "OFFERED" });
    expect(await rows()).toEqual(["GYG-KIN-2"]);
    expect((await prisma.assignment.findFirstOrThrow({ where: { guideId: G } })).pax).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "booking.tour_refiled", entityId: b.id } })).toBe(1);
  });
  it("so does one already tagged to that guide", async () => {
    await job();
    const b = await mk("GYG-KIN-3", S1330, "T-002");
    await prisma.booking.update({ where: { id: b.id }, data: { assignedGuideId: G } });
    await reconcileAssignedBookings(true);
    expect(await rows()).toEqual(["GYG-KIN-3"]);
  });
  // Every booking is joint unless an operator marked it private (owner, 24 Dec 2026).
  it("joins the joint guests already on that job", async () => {
    await job();
    await mk("GYG-KIN-J1", S1330, "T-001");
    await reconcileAssignedBookings(true);
    await mk("GYG-KIN-J2", S1330, "T-002");
    await reconcileAssignedBookings(true);
    expect((await rows()).sort()).toEqual(["GYG-KIN-J1", "GYG-KIN-J2"]);
    expect((await prisma.assignment.findFirstOrThrow({ where: { guideId: G } })).pax).toBe(2);
  });
  it("does not join when that job is a private tour", async () => {
    await job();
    const p = await mk("GYG-KIN-P1", S1330, "T-001");
    await prisma.booking.update({ where: { id: p.id }, data: { isPrivate: true } });
    await reconcileAssignedBookings(true);
    expect(await rows()).toEqual(["GYG-KIN-P1"]);
    await mk("GYG-KIN-J3", S1330, "T-002");
    await reconcileAssignedBookings(true);
    expect(await rows()).toEqual(["GYG-KIN-P1"]);
    expect((await inbox()).find((b) => b.externalRef === "GYG-KIN-J3")).toMatchObject({ guideId: null });
  });
  it("a private booking does not join the joint guests on that job", async () => {
    await job();
    await mk("GYG-KIN-J4", S1330, "T-001");
    await reconcileAssignedBookings(true);
    const p = await mk("GYG-KIN-P2", S1330, "T-002");
    await prisma.booking.update({ where: { id: p.id }, data: { isPrivate: true } });
    await reconcileAssignedBookings(true);
    expect(await rows()).toEqual(["GYG-KIN-J4"]);
    expect((await inbox()).find((b) => b.externalRef === "GYG-KIN-P2")).toMatchObject({ guideId: null });
  });
  it("another tour's booking is left alone, and still warned about", async () => {
    await job();
    const b = await mk("GYG-KIN-4", S1330, "T-005");
    await reconcileAssignedBookings(true);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).tourId).toBe("T-005");
    expect(await rows()).toEqual([]);
    expect((await inbox()).find((x) => x.externalRef === "GYG-KIN-4")).toMatchObject({ guideId: null, otherTourGuide: { guideId: G } });
  });
  it("a cancelled guest does not take the calendar event while this one is live", async () => {
    await job();
    const gone = await mk("GYG-KIN-5", S1330, "T-001");
    await prisma.booking.update({ where: { id: gone.id }, data: { status: "CANCELLED" } });
    await mk("GYG-KIN-6", S1330, "T-002");
    await reconcileAssignedBookings(true);
    expect(removeTourEvents).not.toHaveBeenCalled();
  });
  it("cancelling the job's other guest does not delete the job while this one is live", async () => {
    await job();
    await mk("GYG-KIN-7", S1330, "T-001");
    await mk("GYG-KIN-8", S1330, "T-002");
    await importParsed({ externalRef: "GYG-KIN-7", confirmationCode: "CODE-GYG-KIN-7", customerName: "Guest GYG-KIN-7", date: DATE, slotIdx: S1330, startTime: "13:30", pax: 1, productName: "GetYourGuide" }, { source: "GetYourGuide", cancelled: true, via: "webhook" });
    expect((await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYG-KIN-7" } })).status).toBe("CANCELLED");
    expect(await prisma.assignment.count({ where: { guideId: G } })).toBe(1);
    expect(await rows()).toEqual(["GYG-KIN-8"]);
  });
});

describe("a booking sold on the Folkpaths website", () => {
  it("is in the inbox, so the dashboard's Assign has a tour to assign", async () => {
    await prisma.booking.create({ data: {
      source: "Folkpaths.com", externalRef: "FOLK-T900000101", confirmationCode: "FOLK-T900000101", customerName: "Guest Web", date: DATE, slotIdx: S1330, tourId: "T-002", pax: 1, status: "PENDING",
    } as never });
    expect((await inbox()).find((b) => b.externalRef === "FOLK-T900000101")).toMatchObject({ guideId: null });
  });
});
