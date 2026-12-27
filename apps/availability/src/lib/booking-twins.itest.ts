import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// One booking, one guide (owner, 27 Dec 2026). Bókun delivers a booking twice; both copies were
// live at two times and a private party of four was given to two guides. Real database, real
// routes; every message channel mocked. All data invented — this repo is public.
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { POST as PLACE } from "@/app/api/bookings/place/route";
import { POST as OFFER } from "@/app/api/offers/route";
import { POST as ASSIGN, DELETE as UNASSIGN } from "@/app/api/assignments/route";
import { importParsed, reconcileAssignedBookings } from "@/lib/booking-import";
import { bokunNumber } from "@/lib/booking-twins";
import { SLOT_TIMES } from "@/lib/slots";

const DATE = new Date(Date.now() + 6 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const at = (t: string) => SLOT_TIMES.indexOf(t);
const REF = "GYGTWIN00001", NUM = "900000001";
const req = (body: unknown, method = "POST") => new NextRequest("http://test.local/api/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const base = { source: "GetYourGuide", externalRef: REF, date: DATE, pax: 4, customerName: "Guest Twin", isPrivate: true };
const byCode = (confirmationCode: string) => prisma.booking.findFirstOrThrow({ where: { confirmationCode } });

/** The 27 Dec state: Nok has the 12:30 copy; the webhook's copy waits at 13:30. */
async function twoCopies() {
  await prisma.assignment.create({ data: { guideId: "G-961", date: DATE, slotIdx: at("12:30"), tourId: "T-012", pax: 4 } });
  await prisma.booking.create({ data: { ...base, confirmationCode: `GET-${NUM}`, slotIdx: at("12:30"), tourId: "T-012", status: "OFFERED", assignedGuideId: "G-961" } });
  return prisma.booking.create({ data: { ...base, confirmationCode: "FOLK-T9001", externalId: NUM, slotIdx: at("13:30"), tourId: "T-002", status: "PENDING" } });
}

beforeAll(requireTestDatabase);
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await seedGuide("G-961", { displayName: "Nok Example" });
  await seedGuide("G-962", { displayName: "Lek Example" });
  for (const id of ["T-001", "T-002", "T-005", "T-010", "T-011", "T-012", "T-013"]) await prisma.tour.create({ data: { id, name: `Example ${id}`, time: "", durationMin: 240 } });
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
});

describe("a booking a guide has is refused to a second guide", () => {
  const refused = async (r: Response) => {
    expect(r.status).toBe(409);
    expect(JSON.stringify(await r.json())).toMatch(/GYGTWIN00001.*G-961 Nok Example.*12:30/);
    expect(await prisma.assignment.count({ where: { guideId: "G-962" } })).toBe(0);
  };
  it("by Add a guide, by Assign directly and by an offer", async () => {
    const waiting = await twoCopies();
    const offersBefore = await prisma.jobOffer.count();
    await refused(await PLACE(req({ bookingIds: [waiting.id], guideId: "G-962", addGuide: true })));
    await refused(await ASSIGN(req({ guideId: "G-962", date: DATE, slotIdx: at("13:30"), tourId: "T-002", direct: true })));
    await refused(await OFFER(req({ guideId: "G-962", date: DATE, slotIdx: at("13:30"), tourId: "T-002" })));
    expect(await prisma.jobOffer.count()).toBe(offersBefore);
    expect((await byCode("FOLK-T9001")).status).toBe("PENDING");
  });
  it("other bookings are not stopped, nor is a number that ran on a past day", async () => {
    await twoCopies();
    const other = await prisma.booking.create({ data: { ...base, externalRef: "GYGOTHER0001", isPrivate: false, slotIdx: at("08:30"), tourId: "T-001", status: "PENDING" } });
    await prisma.assignment.create({ data: { guideId: "G-961", date: "2025-01-05", slotIdx: 0, tourId: "T-001", pax: 4 } });
    await prisma.booking.create({ data: { ...base, externalRef: "GYGOTHER0001", date: "2025-01-05", slotIdx: 0, tourId: "T-001", status: "ASSIGNED", assignedGuideId: "G-961" } });
    expect((await ASSIGN(req({ guideId: "G-962", date: DATE, slotIdx: at("08:30"), tourId: "T-001", direct: true }))).status).toBe(200);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("OFFERED");
  });
});

describe("the copy still waiting is hidden once a guide has the other", () => {
  it("the sweep hides it, keeps the guide's, and says so in the history", async () => {
    await twoCopies();
    await reconcileAssignedBookings(true);
    expect((await byCode("FOLK-T9001")).status).toBe("IGNORED");
    expect(await byCode(`GET-${NUM}`)).toMatchObject({ status: "OFFERED", assignedGuideId: "G-961", slotIdx: at("12:30") });
    expect(await prisma.auditLog.count({ where: { action: "booking.twin_hidden" } })).toBe(1);
  });
  it("already given to two guides: taking one off hides that copy by itself", async () => {
    const second = await twoCopies();
    await prisma.assignment.create({ data: { guideId: "G-962", date: DATE, slotIdx: at("13:30"), tourId: "T-002", pax: 4 } });
    await prisma.booking.update({ where: { id: second.id }, data: { status: "OFFERED", assignedGuideId: "G-962" } });
    await reconcileAssignedBookings(true);
    await reconcileAssignedBookings(true);
    expect((await byCode("FOLK-T9001")).status).toBe("OFFERED"); // a guide has it: a person decides,
    const told = await prisma.notification.findMany({ where: { message: { contains: REF } } }); // and is told, once
    expect(told.map((n) => n.message)).toEqual([expect.stringMatching(/เลขบุ๊คกิ้งซ้ำในวันเดียว.*12:30 และ 13:30/)]);
    expect((await UNASSIGN(req({ guideId: "G-962", date: DATE, slotIdx: at("13:30"), release: true }, "DELETE"))).status).toBe(200);
    await reconcileAssignedBookings(true);
    expect((await byCode("FOLK-T9001")).status).toBe("IGNORED");
    expect((await byCode(`GET-${NUM}`)).assignedGuideId).toBe("G-961");
  });
  it("two copies waiting at two times become one: the one a person moved, else the webhook's; another Bókun booking is never hidden", async () => {
    const get = await prisma.booking.create({ data: { ...base, confirmationCode: `GET-${NUM}`, slotIdx: at("12:30"), tourId: "T-012", status: "PENDING", datePinned: true } });
    await prisma.booking.create({ data: { ...base, confirmationCode: "FOLK-T9001", externalId: NUM, slotIdx: at("13:30"), tourId: "T-002", status: "PENDING" } });
    await prisma.booking.create({ data: { ...base, confirmationCode: "FOLK-T9002", externalId: "900000002", slotIdx: at("13:30"), tourId: "T-002", status: "PENDING" } });
    await reconcileAssignedBookings(true);
    expect((await byCode("FOLK-T9001")).status).toBe("IGNORED");
    expect((await byCode(`GET-${NUM}`)).status).toBe("PENDING");
    expect((await byCode("FOLK-T9002")).status).toBe("PENDING");
    await prisma.booking.update({ where: { id: get.id }, data: { datePinned: false } });
    await prisma.booking.updateMany({ where: { confirmationCode: "FOLK-T9001" }, data: { status: "PENDING" } });
    await reconcileAssignedBookings(true);
    expect((await byCode(`GET-${NUM}`)).status).toBe("IGNORED");
    expect((await byCode("FOLK-T9001")).status).toBe("PENDING");
  });
});

describe("a second copy is hidden as it arrives, whatever its time", () => {
  const arrive = (code: string, externalId: string | undefined, t: string) => importParsed({ externalId, confirmationCode: code, externalRef: REF, customerName: "Guest Twin", date: DATE, pax: 2, productName: "Example", startTime: t, slotIdx: at(t) }, { source: "GetYourGuide", cancelled: false, via: "webhook" });
  it("the live copy was moved to 12:30; the other copy arrives at 13:30 where a guide has room — it joins nobody", async () => {
    for (const [code, ext, first, second] of [["GET-900000001", undefined, "FOLK-T9001", NUM], ["FOLK-T9001", NUM, "GET-900000001", undefined]] as const) {
      await prisma.booking.deleteMany({});
      await prisma.assignment.deleteMany({});
      await prisma.assignment.create({ data: { guideId: "G-962", date: DATE, slotIdx: at("13:30"), tourId: "T-002", pax: 0 } });
      await prisma.booking.create({ data: { ...base, isPrivate: false, pax: 2, confirmationCode: code, externalId: ext, slotIdx: at("12:30"), tourId: "T-012", status: "PENDING", datePinned: true } });
      await arrive(first, second, "13:30");
      expect((await byCode(first)).status).toBe("IGNORED");
      expect(await byCode(code)).toMatchObject({ status: "PENDING", slotIdx: at("12:30") });
      expect((await prisma.assignment.findFirstOrThrow({ where: { guideId: "G-962" } })).pax).toBe(0);
    }
  });
  it("a rebooking under the same number with a new Bókun booking is not hidden", async () => {
    await prisma.booking.create({ data: { ...base, confirmationCode: "FOLK-T9001", externalId: NUM, slotIdx: at("08:30"), tourId: "T-001", status: "PENDING" } });
    await arrive("FOLK-T9009", "900000009", "13:30");
    expect((await byCode("FOLK-T9009")).status).toBe("PENDING");
  });
});

describe("a time changed in Bókun reaches the copy on the boards", () => {
  const search = (t: string) => importParsed({ confirmationCode: `GET-${NUM}`, externalRef: REF, customerName: "Guest Twin", date: DATE, pax: 4, productName: "GetYourGuide", startTime: t, slotIdx: at(t) }, { source: "GetYourGuide", cancelled: false, via: "autosync" });
  const seed = async (datePinned: boolean) => {
    await prisma.booking.create({ data: { ...base, isPrivate: false, confirmationCode: "FOLK-T9001", externalId: NUM, slotIdx: at("08:30"), startTime: "08:30", tourId: "T-001", status: "PENDING", datePinned } });
    await prisma.booking.create({ data: { ...base, isPrivate: false, confirmationCode: `GET-${NUM}`, slotIdx: at("08:30"), startTime: "08:30", status: "IGNORED" } });
  };
  it("moves the live copy, with the tour of that time", async () => {
    await seed(false);
    await search("13:30");
    expect(await byCode("FOLK-T9001")).toMatchObject({ slotIdx: at("13:30"), startTime: "13:30", tourId: "T-002", status: "PENDING" });
    expect((await byCode(`GET-${NUM}`)).status).toBe("IGNORED");
    expect(await prisma.auditLog.count({ where: { action: "booking.time_from_bokun" } })).toBe(1);
    await search("13:30"); // nothing more to do
    expect(await prisma.auditLog.count({ where: { action: "booking.time_from_bokun" } })).toBe(1);
  });
  it("never moves one a person moved here", async () => {
    await seed(true);
    await search("13:30");
    expect((await byCode("FOLK-T9001")).slotIdx).toBe(at("08:30"));
  });
});

it("Bókun's number is read from either copy, and from nothing else", () => {
  expect(bokunNumber({ confirmationCode: "GET-123" })).toBe("123");
  expect(bokunNumber({ confirmationCode: "FOLK-T9", externalId: "123" })).toBe("123");
  expect(bokunNumber({ confirmationCode: "FOLK-T9" })).toBeNull();
  expect(bokunNumber({ confirmationCode: "HAND-1", externalId: "abc" })).toBeNull();
});
