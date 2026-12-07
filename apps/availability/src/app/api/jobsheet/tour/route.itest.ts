import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// Change tour through the real route and a real database: admin only (session AND database),
// the job, the guide's assignment, its bookings and records move together, and an approved
// job is refused with nothing changed. All data invented — this repo is public.
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
vi.mock("@/lib/tour-calendar-sync", () => ({ syncDepartureCalendar: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { GET, POST } from "./route";

const G = "G-931";
const DATE = "2099-05-06";
const SLOT = 4;
const key = { guideId_date_slotIdx: { guideId: G, date: DATE, slotIdx: SLOT } };
let adminId = "";

const post = async (body: Record<string, unknown>) => {
  const r = await POST(new NextRequest("http://test.local/api/jobsheet/tour", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: G, date: DATE, slotIdx: SLOT, ...body }) }));
  return { status: r.status, body: await r.json() };
};
const plan = async () => {
  const r = await GET(new NextRequest(`http://test.local/api/jobsheet/tour?guideId=${G}&date=${DATE}&slotIdx=${SLOT}`));
  return { status: r.status, body: await r.json() };
};

beforeAll(requireTestDatabase);
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await seedGuide(G);
  for (const [id, name, time] of [["T-931", "Example Palace Tour", "08.30 AM"], ["T-932", "Example Temple Walk", "15.00 PM"]]) {
    await prisma.tour.upsert({ where: { id }, create: { id, name, time }, update: { name, time } });
  }
  const admin = await prisma.user.create({ data: { email: "admin@example.test", displayName: "Admin Example", role: "ADMIN", state: "ACTIVE" } });
  adminId = admin.id;
  authMock.auth.mockResolvedValue({ user: { id: adminId, role: "ADMIN" } });
  await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: SLOT, tourId: "T-931", pax: 2 } });
  await prisma.jobSheet.create({ data: { ref: "FOLK-TEST-CT-01", guideId: G, date: DATE, slotIdx: SLOT, tourId: "T-931", status: "Confirmed",
    bookings: [{ name: "Guest Example", bookingNo: "GYGTESTCT01", bookedPax: 2, actualPax: 2 }] as never, expenses: [] as never } });
  await prisma.booking.create({ data: { source: "GetYourGuide", externalRef: "GYGTESTCT01", confirmationCode: "CODE-CT01", customerName: "Guest Example", date: DATE, slotIdx: SLOT, tourId: "T-931", pax: 2, status: "ASSIGNED" } as never });
});

describe("changing a job's tour", () => {
  it("plans without writing: the other tours, at this time first, and the job's bookings", async () => {
    const r = await plan();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.choices.map((c: { id: string }) => c.id)[0]).toBe("T-932");
    expect(r.body.bookings).toEqual([{ ref: "GYGTESTCT01", name: "Guest Example", pax: 2 }]);
    expect(r.body.blockers).toEqual([]);
    expect((await prisma.jobSheet.findUniqueOrThrow({ where: key })).tourId).toBe("T-931");
  });

  it("moves the sheet, the assignment and the booking together, pinned, with the history", async () => {
    const r = await post({ tourId: "T-932", reason: "Booked as the temple walk" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sheet = await prisma.jobSheet.findUniqueOrThrow({ where: key });
    expect(sheet.tourId).toBe("T-932");
    expect(sheet.operatorNote).toContain("เปลี่ยนทัวร์ Example Palace Tour → Example Temple Walk · Booked as the temple walk");
    expect((await prisma.assignment.findUniqueOrThrow({ where: key })).tourId).toBe("T-932");
    const b = await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYGTESTCT01" } });
    expect([b.tourId, b.datePinned]).toEqual(["T-932", true]);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "jobsheet.tour_changed" } });
    expect(log.actorId).toBe(adminId);
    expect(log.detail).toMatchObject({ before: { tourId: "T-931" }, after: { tourId: "T-932" }, reason: "Booked as the temple walk", actorName: "Admin Example" });
  });

  it("refuses an approved job and changes nothing", async () => {
    await prisma.jobSheet.update({ where: key, data: { approvalStatus: "APPROVED" } });
    const r = await post({ tourId: "T-932", reason: "Booked as the temple walk" });
    expect(r.status).toBe(409);
    expect(r.body.reasons).toContain("Approved — undo the approval to change the tour");
    expect((await prisma.jobSheet.findUniqueOrThrow({ where: key })).tourId).toBe("T-931");
  });

  it("refuses an operator, and an admin session whose user is no longer ADMIN in the database", async () => {
    authMock.auth.mockResolvedValue({ user: { id: adminId, role: "OPERATOR" } });
    expect((await post({ tourId: "T-932", reason: "Booked as the temple walk" })).status).toBe(403);
    await prisma.user.update({ where: { id: adminId }, data: { role: "OPERATOR" } });
    authMock.auth.mockResolvedValue({ user: { id: adminId, role: "ADMIN" } });
    expect((await post({ tourId: "T-932", reason: "Booked as the temple walk" })).status).toBe(403);
    expect((await prisma.jobSheet.findUniqueOrThrow({ where: key })).tourId).toBe("T-931");
  });
});
