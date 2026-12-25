import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";
const cal = vi.hoisted(() => ({ pushTourToCalendars: vi.fn(async () => {}) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), ...cal }));
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase } from "@/test/db";
import { fillTourDurationsFromBokun } from "@/lib/tour-duration-bokun";

// A tour with no duration takes the one its Bókun bookings agree on; a duration set on the
// Tours page is never replaced. Real database. All data invented.
const raw = (h: number, m: number) => ({ activityBookings: [{ activity: { durationHours: h, durationMinutes: m, durationDays: 0 } }] });
let seq = 0;
const book = (tourId: string, h: number, m: number, n: number) => Promise.all(Array.from({ length: n }, () =>
  prisma.booking.create({ data: { source: "GetYourGuide", externalId: `dur-${++seq}`, tourId, date: "2099-03-01", slotIdx: 0, pax: 2, status: "PENDING", raw: raw(h, m) as never } })));
const dur = async (id: string) => (await prisma.tour.findUniqueOrThrow({ where: { id } })).durationMin;

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await prisma.tour.deleteMany({ where: { id: { in: ["T-951", "T-952", "T-953", "T-954"] } } });
  await prisma.tour.createMany({ data: [
    { id: "T-951", name: "Long Temples", time: "08.30 AM" },
    { id: "T-952", name: "Short Palace", time: "14.00 PM" },
    { id: "T-953", name: "Rare Walk", time: "10.00 AM" },
    { id: "T-954", name: "Set By Office", time: "13.30 PM", durationMin: 200 },
  ] });
});

describe("tour durations from Bókun", () => {
  it("fills an empty duration the bookings agree on, once, with an audit entry", async () => {
    await book("T-951", 4, 0, 6);
    await book("T-951", 1, 30, 1); // one booking filed under the wrong tour
    await book("T-952", 1, 30, 4);
    await book("T-953", 3, 0, 1); // too few to trust
    await book("T-954", 4, 0, 5); // the office already set 200
    const ev = (id: string, tourId: string, date: string, createdInGoogle = true) => prisma.tourCalendarEvent.create({ data: { id, date, slotIdx: 0, tourId, attendeeGuideId: `G-${id}`, googleEventId: `g${id.replace(/-/g, "")}`, calendarId: "primary", state: "ACTIVE", syncStatus: "OK", createdInGoogle } });
    await ev("tce-up-951", "T-951", "2099-03-01");
    await ev("tce-past-951", "T-951", "2000-01-01");
    await ev("tce-up-953", "T-953", "2099-03-01");
    await ev("tce-new-951", "T-951", "2099-03-02", false); // not in Google yet: its own first push sends it
    const filled = await fillTourDurationsFromBokun(true);
    expect(filled.map((f) => `${f.tourId}:${f.minutes}`).sort()).toEqual(["T-951:240", "T-952:90"]);
    expect(await dur("T-951")).toBe(240);
    expect(await dur("T-952")).toBe(90);
    expect(await dur("T-953")).toBeNull();
    expect(await dur("T-954")).toBe(200);
    const a = await prisma.auditLog.findMany({ where: { action: "tour.duration_from_bokun" } });
    expect(a).toHaveLength(2);
    // Upcoming events of a filled tour are handed to the calendar beat, never pushed from here.
    expect(cal.pushTourToCalendars).not.toHaveBeenCalled();
    const evs = Object.fromEntries((await prisma.tourCalendarEvent.findMany()).map((e) => [e.id, e.syncStatus]));
    expect(evs).toEqual({ "tce-up-951": "PENDING", "tce-past-951": "OK", "tce-up-953": "OK", "tce-new-951": "OK" });
    expect(await fillTourDurationsFromBokun(true)).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: "tour.duration_from_bokun" } })).toBe(2);
  });
});
