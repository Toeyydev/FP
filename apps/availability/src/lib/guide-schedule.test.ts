import { vi, describe, it, expect, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
  assignment: { findMany: vi.fn(), findUnique: vi.fn() },
  booking: { findMany: vi.fn() },
  checkin: { findMany: vi.fn(), findFirst: vi.fn() },
  tourReport: { findMany: vi.fn() },
  jobSheet: { findUnique: vi.fn() },
  tourPayment: { findUnique: vi.fn() },
  tour: { findUnique: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));

import { bangkokToday, guideSchedule, guestPhoneVisibleUntilMs, guideTourDetails } from "./guide-schedule";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.assignment.findMany.mockResolvedValue([]);
  prismaMock.booking.findMany.mockResolvedValue([]);
  prismaMock.checkin.findMany.mockResolvedValue([]);
  prismaMock.checkin.findFirst.mockResolvedValue(null);
  prismaMock.tourReport.findMany.mockResolvedValue([]);
  prismaMock.jobSheet.findUnique.mockResolvedValue(null);
  prismaMock.tourPayment.findUnique.mockResolvedValue(null);
});

describe("bangkokToday", () => {
  it("rolls over at midnight Bangkok time, not UTC", () => {
    expect(bangkokToday(Date.UTC(2026, 8, 10, 16, 59, 59))).toBe("2026-09-10");
    expect(bangkokToday(Date.UTC(2026, 8, 10, 17, 0, 0))).toBe("2026-09-11");
  });
});

describe("guideSchedule", () => {
  it("lists the guide's own tours from Bangkok's today onward", async () => {
    await guideSchedule("G-001", Date.UTC(2026, 8, 10, 18));
    const where = prismaMock.assignment.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ guideId: "G-001", date: { gte: "2026-09-11" } });
  });

  it("reaches back only when asked, and only as far as asked", async () => {
    await guideSchedule("G-001", Date.UTC(2026, 8, 10, 18), { unreportedDays: 7 });
    expect(prismaMock.assignment.findMany.mock.calls[0][0].where).toEqual({ guideId: "G-001", date: { gte: "2026-09-04" } });
    // Across a month boundary, too.
    await guideSchedule("G-001", Date.UTC(2026, 9, 2, 3), { unreportedDays: 7 });
    expect(prismaMock.assignment.findMany.mock.calls[1][0].where.date).toEqual({ gte: "2026-09-25" });
  });

  it("keeps a past tour still owing its report, and lets a reported one go", async () => {
    prismaMock.assignment.findMany.mockResolvedValue([
      { date: "2026-09-09", slotIdx: 0, tourId: "T-001", pax: 2, note: null, tour: null },
      { date: "2026-09-10", slotIdx: 7, tourId: "T-002", pax: 2, note: null, tour: null },
      { date: "2026-09-11", slotIdx: 0, tourId: "T-003", pax: 2, note: null, tour: null },
    ]);
    // Reported: the 9th (past) and the 11th (today). Only the past one drops out.
    prismaMock.tourReport.findMany.mockResolvedValue([{ date: "2026-09-09", slotIdx: 0 }, { date: "2026-09-11", slotIdx: 0 }]);
    const items = await guideSchedule("G-001", Date.UTC(2026, 8, 10, 18), { unreportedDays: 7 });
    expect(items.map((i) => [i.date, i.reported])).toEqual([["2026-09-10", false], ["2026-09-11", true]]);
  });

  it("skips the booking and check-in lookups when nothing is assigned", async () => {
    expect(await guideSchedule("G-001")).toEqual([]);
    expect(prismaMock.booking.findMany).not.toHaveBeenCalled();
    expect(prismaMock.checkin.findMany).not.toHaveBeenCalled();
    expect(prismaMock.tourReport.findMany).not.toHaveBeenCalled();
  });

  it("counts pax from live bookings, falls back to the offer's number, and takes the last check-in", async () => {
    prismaMock.assignment.findMany.mockResolvedValue([
      { date: "2026-09-11", slotIdx: 0, tourId: "T-001", pax: 5, note: null, tour: { name: "Grand Palace", meetingPoint: "MRT Sanam Chai Exit 1", durationMin: 240 } },
      { date: "2026-09-12", slotIdx: 2, tourId: "T-003", pax: 3, note: "VIP", tour: null },
    ]);
    prismaMock.booking.findMany.mockResolvedValue([
      { tourId: "T-001", date: "2026-09-11", slotIdx: 0, pax: 6, assignedGuideId: null },
      { tourId: "T-001", date: "2026-09-11", slotIdx: 0, pax: 2, assignedGuideId: null },
    ]);
    prismaMock.checkin.findMany.mockResolvedValue([
      { date: "2026-09-11", slotIdx: 0, type: "ARRIVE" },
      { date: "2026-09-11", slotIdx: 0, type: "START" },
    ]);

    expect(await guideSchedule("G-001")).toEqual([
      { date: "2026-09-11", slotIdx: 0, time: "08:30", tourId: "T-001", tourName: "Grand Palace", pax: 8, note: null, meetingPoint: "MRT Sanam Chai Exit 1", durationMin: 240, checkinState: "START", reported: false },
      { date: "2026-09-12", slotIdx: 2, time: "13:30", tourId: "T-003", tourName: "T-003", pax: 3, note: "VIP", meetingPoint: null, durationMin: null, checkinState: null, reported: false },
    ]);
  });

  it("marks the departures whose end-of-tour report is already in", async () => {
    prismaMock.assignment.findMany.mockResolvedValue([
      { date: "2026-09-11", slotIdx: 0, tourId: "T-001", pax: 5, note: null, tour: null },
      { date: "2026-09-11", slotIdx: 2, tourId: "T-003", pax: 3, note: null, tour: null },
    ]);
    prismaMock.tourReport.findMany.mockResolvedValue([{ date: "2026-09-11", slotIdx: 0 }]);

    expect((await guideSchedule("G-001")).map((i) => i.reported)).toEqual([true, false]);
    expect(prismaMock.tourReport.findMany.mock.calls[0][0].where).toEqual({
      guideId: "G-001",
      OR: [{ date: "2026-09-11", slotIdx: 0 }, { date: "2026-09-11", slotIdx: 2 }],
    });
  });

  it("gives a guide on a split departure only their own share", async () => {
    prismaMock.assignment.findMany.mockResolvedValue([
      { date: "2026-09-11", slotIdx: 0, tourId: "T-001", pax: 9, note: null, tour: null },
    ]);
    prismaMock.booking.findMany.mockResolvedValue([
      { tourId: "T-001", date: "2026-09-11", slotIdx: 0, pax: 4, assignedGuideId: "G-001" },
      { tourId: "T-001", date: "2026-09-11", slotIdx: 0, pax: 5, assignedGuideId: "G-002" },
    ]);
    const [item] = await guideSchedule("G-001");
    expect(item.pax).toBe(4);
  });
});

describe("guideTourDetails", () => {
  it("is null when the guide is not assigned to that departure", async () => {
    prismaMock.assignment.findUnique.mockResolvedValue(null);
    expect(await guideTourDetails("G-001", "2026-09-11", 0)).toBeNull();
    expect(prismaMock.assignment.findUnique.mock.calls[0][0].where).toEqual({ guideId_date_slotIdx: { guideId: "G-001", date: "2026-09-11", slotIdx: 0 } });
    expect(prismaMock.booking.findMany).not.toHaveBeenCalled();
    expect(prismaMock.checkin.findFirst).not.toHaveBeenCalled();
  });

  it("returns the tour info, the bookings with their no-shows and phone, and the latest check-in", async () => {
    prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 8, note: "Meet 15 min early" });
    prismaMock.tour.findUnique.mockResolvedValue({ id: "T-001", name: "Grand Palace", time: "08:30", meetingPoint: "MRT Sanam Chai Exit 1", itinerary: "Palace → Wat Pho", included: "Tickets", bring: "Water", meetingLat: 13.74 });
    prismaMock.booking.findMany.mockResolvedValue([{ id: "bk_1", customerName: "Emily Carter", confirmationCode: "FP-1", externalRef: "GYG1", pax: 2, source: "gyg", noShowPax: 1, phone: "+39333111222" }]);
    prismaMock.checkin.findFirst.mockResolvedValue({ type: "ARRIVE" });

    const details = await guideTourDetails("G-001", "2026-09-11", 0, { nowMs: Date.UTC(2026, 8, 11, 1, 0) });
    // The job's own costs ride along; they have their own tests below.
    expect(Array.isArray(details?.expenses)).toBe(true);
    expect({ ...details, expenses: undefined }).toEqual({
      expenses: undefined,
      // 08:30 Bangkok + a full day out (no length set) + 24 hours.
      phoneVisibleUntil: "2026-09-12T09:30:00.000Z",
      date: "2026-09-11", slotIdx: 0, time: "08:30", pax: 8, note: "Meet 15 min early", checkinState: "ARRIVE",
      tour: { id: "T-001", name: "Grand Palace", time: "08:30", meetingPoint: "MRT Sanam Chai Exit 1", itinerary: "Palace → Wat Pho", included: "Tickets", bring: "Water", meetingLat: 13.74, meetingLng: null, meetingRadiusM: null },
      // `id` is sent so the app can report this booking's no-shows precisely.
      bookings: [{ id: "bk_1", customerName: "Emily Carter", confirmationCode: "FP-1", externalRef: "GYG1", pax: 2, source: "gyg", noShowPax: 1, arrivedAt: null, phone: "+39333111222", tickets: "" }],
    });
    // assignedGuideId is read to work out a split guide's share, and never sent.
    const select = prismaMock.booking.findMany.mock.calls[0][0].select;
    // phone is now selected and sent; the OTA relay email still is not, and never should be.
    expect(Object.keys(select).sort()).toEqual(["arrivedAt", "assignedGuideId", "confirmationCode", "customerName", "externalRef", "id", "isPrivate", "noShowPax", "pax", "phone", "rateTitle", "source", "status"]);
    expect(Object.keys(select)).not.toContain("email");
    expect(prismaMock.checkin.findFirst.mock.calls[0][0]).toEqual({ where: { guideId: "G-001", date: "2026-09-11", slotIdx: 0 }, orderBy: { at: "desc" }, select: { type: true } });
  });

  it("carries the operator's ticket tag from the job sheet, matched by booking reference", async () => {
    prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 6, note: null });
    prismaMock.tour.findUnique.mockResolvedValue(null);
    prismaMock.booking.findMany.mockResolvedValue([
      { id: "b1", customerName: "Emily", confirmationCode: "FP-1", externalRef: "GYG1", pax: 2, source: "gyg", noShowPax: 0 },
      { id: "b2", customerName: "Daniel", confirmationCode: "FP-2", externalRef: null, pax: 1, source: "bokun", noShowPax: 0 },
      { id: "b3", customerName: "Mai", confirmationCode: null, externalRef: "GYG9", pax: 3, source: "gyg", noShowPax: 0 },
    ]);
    // The sheet writes its rows under the OTA reference, or the Bokun code when
    // there is no OTA one. The third booking has no row on the sheet at all.
    prismaMock.jobSheet.findUnique.mockResolvedValue({
      bookings: [
        { name: "Emily", bookingNo: "GYG1", bookedPax: 2, actualPax: 2, tickets: "included", status: "" },
        { name: "Daniel", bookingNo: "FP-2", bookedPax: 1, actualPax: 1, tickets: "not", status: "" },
      ],
    });

    const details = await guideTourDetails("G-001", "2026-09-11", 0);
    expect(details?.bookings.map((b) => b.tickets)).toEqual(["included", "not", ""]);
    expect(prismaMock.jobSheet.findUnique.mock.calls[0][0]).toEqual({
      where: { guideId_date_slotIdx: { guideId: "G-001", date: "2026-09-11", slotIdx: 0 } },
      select: { bookings: true, expenses: true, approvalStatus: true },
    });
  });

  it("says nothing about tickets when the departure has no job sheet", async () => {
    prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 2, note: null });
    prismaMock.tour.findUnique.mockResolvedValue(null);
    prismaMock.booking.findMany.mockResolvedValue([{ id: "b1", customerName: "Emily", confirmationCode: "FP-1", externalRef: "GYG1", pax: 2, source: "gyg", noShowPax: 0 }]);
    expect((await guideTourDetails("G-001", "2026-09-11", 0))?.bookings[0].tickets).toBe("");
  });

  it("shows Included from an unambiguous booking rate when there is no saved sheet row", async () => {
    prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 2, note: null });
    prismaMock.tour.findUnique.mockResolvedValue(null);
    prismaMock.booking.findMany.mockResolvedValue([{ id: "b1", customerName: "Guest", confirmationCode: "FP-1", externalRef: "OTA-1", pax: 2, source: "viator", noShowPax: 0, rateTitle: "Tour with all entrance tickets" }]);
    expect((await guideTourDetails("G-001", "2026-09-11", 0))?.bookings[0].tickets).toBe("included");
  });

  describe("a saved blank ticket tag — the same rule the job sheet shows", () => {
    const blankRow = (over: Record<string, unknown> = {}) => ({ bookings: [{ name: "Guest", bookingNo: "OTA-1", bookedPax: 2, actualPax: null, tickets: "", status: "" }], ...over });
    beforeEach(() => {
      prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 2, note: null });
      prismaMock.tour.findUnique.mockResolvedValue(null);
      prismaMock.booking.findMany.mockResolvedValue([{ id: "b1", customerName: "Guest", confirmationCode: "FP-1", externalRef: "OTA-1", pax: 2, source: "viator", noShowPax: 0, rateTitle: "Tour with all entrance tickets" }]);
    });
    it("is filled from an unambiguous rate while the sheet is open", async () => {
      prismaMock.jobSheet.findUnique.mockResolvedValue(blankRow());
      expect((await guideTourDetails("G-001", "2026-09-11", 0))?.bookings[0].tickets).toBe("included");
    });
    it("stays blank on an approved sheet", async () => {
      prismaMock.jobSheet.findUnique.mockResolvedValue(blankRow({ approvalStatus: "APPROVED" }));
      expect((await guideTourDetails("G-001", "2026-09-11", 0))?.bookings[0].tickets).toBe("");
    });
    it("stays blank once the job is paid", async () => {
      prismaMock.jobSheet.findUnique.mockResolvedValue(blankRow());
      prismaMock.tourPayment.findUnique.mockResolvedValue({ status: "PAID" });
      expect((await guideTourDetails("G-001", "2026-09-11", 0))?.bookings[0].tickets).toBe("");
    });
    it("never replaces a value someone chose", async () => {
      prismaMock.jobSheet.findUnique.mockResolvedValue({ bookings: [{ name: "Guest", bookingNo: "OTA-1", bookedPax: 2, actualPax: null, tickets: "not", status: "" }] });
      expect((await guideTourDetails("G-001", "2026-09-11", 0))?.bookings[0].tickets).toBe("not");
    });
  });

  describe("the job's expense lines", () => {
    beforeEach(() => {
      prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 4, note: null });
      prismaMock.booking.findMany.mockResolvedValue([]);
    });

    it("uses the operator's own set when the sheet has one", async () => {
      prismaMock.tour.findUnique.mockResolvedValue({ id: "T-001", name: "Wat Pho Evening", time: "17:30" });
      prismaMock.jobSheet.findUnique.mockResolvedValue({
        bookings: [],
        expenses: [
          { description: "Wat Pho ticket", price: 300, pax: 2, expenseType: "entrance", paidBy: "advance" },
          { description: "Water (Inc. Guide)", price: 10, pax: 3, expenseType: "meal", paidBy: "guide" },
        ],
      });
      const details = await guideTourDetails("G-001", "2026-09-11", 0);
      expect(details?.expenses).toEqual([
        { description: "Wat Pho ticket", price: 300, pax: 2, unit: null, expenseType: "entrance", paidBy: "advance" },
        { description: "Water (Inc. Guide)", price: 10, pax: 3, unit: null, expenseType: "meal", paidBy: "guide" },
      ]);
    });

    it("falls back to the standard set for the tour when no sheet exists yet", async () => {
      prismaMock.tour.findUnique.mockResolvedValue({ id: "T-001", name: "Grand Palace", time: "08:30" });
      const details = await guideTourDetails("G-001", "2026-09-11", 0);
      expect(details?.expenses.length).toBeGreaterThan(0);
      expect(details?.expenses.every((e) => typeof e.description === "string")).toBe(true);
    });

    it("leaves out review rewards, which are the guide's pay and not a tour cost", async () => {
      prismaMock.tour.findUnique.mockResolvedValue({ id: "T-001", name: "Grand Palace", time: "08:30" });
      prismaMock.jobSheet.findUnique.mockResolvedValue({
        bookings: [],
        expenses: [
          { description: "Wat Pho ticket", price: 300, pax: 2 },
          { description: "Review Reward", price: 100, pax: 1, expenseType: "review_reward" },
        ],
      });
      const details = await guideTourDetails("G-001", "2026-09-11", 0);
      expect(details?.expenses.map((e) => e.description)).toEqual(["Wat Pho ticket"]);
    });
  });

  describe("a split departure", () => {
    const row = (ref: string, assignedGuideId: string | null) => ({ customerName: ref, confirmationCode: null, externalRef: ref, pax: 2, source: "gyg", noShowPax: 0, assignedGuideId });
    const refs = (details: Awaited<ReturnType<typeof guideTourDetails>>) => details?.bookings.map((b) => b.externalRef);

    beforeEach(() => {
      prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 4, note: null });
      prismaMock.tour.findUnique.mockResolvedValue(null);
    });

    it("gives FolkOPS Mobile only the guide's own share — not the co-guide's, nor a booking not yet handed out", async () => {
      prismaMock.booking.findMany.mockResolvedValue([row("MINE", "G-001"), row("THEIRS", "G-002"), row("UNPLACED", null)]);
      const details = await guideTourDetails("G-001", "2026-09-11", 0, { ownShareOnly: true });
      expect(refs(details)).toEqual(["MINE"]);
      expect(details?.bookings[0]).not.toHaveProperty("assignedGuideId");
    });

    it("gives the only guide of an untagged departure every booking", async () => {
      prismaMock.booking.findMany.mockResolvedValue([row("A", null), row("B", null)]);
      expect(refs(await guideTourDetails("G-001", "2026-09-11", 0, { ownShareOnly: true }))).toEqual(["A", "B"]);
    });

    it("leaves the web view as it was: the whole departure", async () => {
      prismaMock.booking.findMany.mockResolvedValue([row("MINE", "G-001"), row("THEIRS", "G-002"), row("UNPLACED", null)]);
      const details = await guideTourDetails("G-001", "2026-09-11", 0);
      expect(refs(details)).toEqual(["MINE", "THEIRS", "UNPLACED"]);
      expect(details?.bookings.every((b) => !("assignedGuideId" in b))).toBe(true);
    });
  });

  it("has no check-in state before the guide checks in", async () => {
    prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 8, note: null });
    prismaMock.tour.findUnique.mockResolvedValue(null);
    expect(await guideTourDetails("G-001", "2026-09-11", 0)).toMatchObject({ checkinState: null, tour: null, bookings: [] });
  });
});

describe("how long a guide keeps a guest's phone", () => {
  it("lapses 24 hours after the tour ends", () => {
    // 08:30 Bangkok = 01:30 UTC; a 4-hour tour ends 05:30 UTC; plus 24 hours.
    expect(new Date(guestPhoneVisibleUntilMs("2026-09-11", 0, 240)).toISOString()).toBe("2026-09-12T05:30:00.000Z");
    expect(guestPhoneVisibleUntilMs("2026-09-11", 0, null)).toBe(guestPhoneVisibleUntilMs("2026-09-11", 0, 8 * 60));
  });

  it("stops sending a guide the numbers after that, but never the operator", async () => {
    const setup = () => {
      prismaMock.assignment.findUnique.mockResolvedValue({ tourId: "T-001", pax: 2, note: null });
      prismaMock.tour.findUnique.mockResolvedValue({ id: "T-001", name: "Grand Palace", time: "08:30", durationMin: 240 });
      prismaMock.booking.findMany.mockResolvedValue([{ id: "bk_1", customerName: "Emily Carter", confirmationCode: "FP-1", externalRef: "GYG1", pax: 2, source: "gyg", noShowPax: 0, phone: "+39333111222", assignedGuideId: null }]);
      prismaMock.checkin.findFirst.mockResolvedValue(null);
    };
    const until = guestPhoneVisibleUntilMs("2026-09-11", 0, 240);
    setup();
    expect((await guideTourDetails("G-001", "2026-09-11", 0, { ownShareOnly: true, nowMs: until }))?.bookings[0].phone).toBe("+39333111222");
    setup();
    expect((await guideTourDetails("G-001", "2026-09-11", 0, { ownShareOnly: true, nowMs: until + 1 }))?.bookings[0].phone).toBeNull();
    setup();
    const ops = await guideTourDetails("G-001", "2026-09-11", 0, { everyPhone: true, nowMs: until + 1 });
    expect(ops?.bookings[0].phone).toBe("+39333111222");
    expect(ops?.phoneVisibleUntil).toBeNull();
  });
});
