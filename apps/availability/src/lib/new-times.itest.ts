import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Bókun's private times, 26 Dec 2026: a 12:30 booking filed at 13:30 before the time existed
// moves to its real time at the next sync, and a guide's older availability still counts.
// Every name, reference and date below is invented — this repo is public.
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false, linePush: vi.fn(async () => true), linePushFlex: vi.fn(async () => true) }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));

import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { importParsed } from "@/lib/booking-import";
import { productKey, type ParsedBooking } from "@/lib/bookings";
import { availableGuides } from "@/lib/offers";
import { guideMonthAvailability, setGuideAvailability } from "@/lib/guide-availability";
import { SLOT_TIMES } from "@/lib/slots";

const DATE = new Date(Date.now() + 9 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const at = (t: string) => SLOT_TIMES.indexOf(t);
const NAME = "Example : Grand Palace , Wat Pho & Wat Arun";

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide("G-951");
  for (const id of ["T-001", "T-002", "T-005", "T-010", "T-011", "T-012", "T-013"]) await prisma.tour.create({ data: { id, name: `Example ${id}`, time: "08:30", durationMin: 240 } });
  await prisma.productMap.deleteMany({});
  await prisma.productMap.create({ data: { productKey: productKey(NAME), productName: NAME, tourId: "T-001" } });
});

describe("a booking filed at the nearest old time", () => {
  const sync = (t: string, over: Partial<ParsedBooking> = {}) => importParsed(
    { externalId: "EX-1", externalRef: "GYGEXAMPLETIME1", confirmationCode: "FOLK-TEXAMPLE1", customerName: "Guest Example", date: DATE, pax: 4, productName: NAME, rateTitle: "Private only your group - excluded entrance tickets", startTime: t, slotIdx: at(t), ...over },
    { source: "GetYourGuide", cancelled: false, via: "autosync" });
  const row = async () => { const b = await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYGEXAMPLETIME1" } }); return [b.startTime, SLOT_TIMES[b.slotIdx!], b.tourId, b.isPrivate]; };

  it("takes its real time at the next sync, still private", async () => {
    await sync("13:30");
    expect(await row()).toEqual(["13:30", "13:30", "T-002", true]);
    await sync("12:30");
    expect(await row()).toEqual(["12:30", "12:30", "T-012", true]);
  });
  it("keeps the place an operator pinned it to", async () => {
    await sync("13:30");
    await prisma.booking.updateMany({ data: { datePinned: true } });
    await sync("12:30");
    expect((await row())[1]).toBe("13:30");
  });
});

describe("who can be offered an added time", () => {
  const free = async (t: string) => (await availableGuides(DATE, at(t))).some((g) => g.guideId === "G-951");
  it("not a guide who took the whole day off before the time existed", async () => {
    await prisma.availability.create({ data: { guideId: "G-951", date: DATE, slots: Array(8).fill(true) } });
    for (const t of ["07:00", "09:30", "10:30", "12:30"]) expect(await free(t)).toBe(false);
  });
  it("not a guide whose job that day overlaps it", async () => {
    expect(await free("12:30")).toBe(true);
    await prisma.assignment.create({ data: { guideId: "G-951", date: DATE, slotIdx: at("13:30"), tourId: "T-002" } });
    expect(await free("12:30")).toBe(false);
    expect(await free("09:30")).toBe(true);
  });
  it("the mobile app can still save a day that carries a job at an added time", async () => {
    await prisma.assignment.create({ data: { guideId: "G-951", date: DATE, slotIdx: at("09:30"), tourId: "T-001" } });
    expect(await setGuideAvailability({ guideId: "G-951", userId: null, date: DATE, slots: Array(8).fill(true) })).toEqual({ ok: true });
    const saved = (await guideMonthAvailability("G-951", DATE.slice(0, 7)))[Number(DATE.slice(8))];
    expect([saved.length, saved[at("09:30")], saved[at("12:30")]]).toEqual([SLOT_TIMES.length, false, true]);
  });
});
