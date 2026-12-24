import { describe, it, expect } from "vitest";
import { overRoom, waitingForRoom } from "@/lib/group-room";
import { guideSlotBookings } from "@/lib/sheet-bookings";
import { paxIndex } from "@/lib/assigned-pax";
import { planDeparture, type PlanBooking } from "@/lib/booking-reconcile";

const bk = (id: string, pax: number | null, status: string, over: Partial<PlanBooking> = {}): PlanBooking =>
  ({ id, status, tourId: "T-1", assignedGuideId: null, externalRef: id, confirmationCode: null, pax, ...over });
const row = (bookingNo: string, bookedPax: number, name = "Guest") => ({ name, bookingNo, bookedPax, actualPax: null, tickets: "", status: "" });
const G = [{ guideId: "G-1", tourId: "T-1" }];

describe("overRoom", () => {
  it("fills to exactly 12, then stops", () => {
    const a = { pax: 2 }, b = { pax: 1 };
    expect([...overRoom(10, [a, b])]).toEqual([b]);
  });
  it("a party too big does not stop a smaller one behind it", () => {
    const big = { pax: 4 }, small = { pax: 2 };
    expect([...overRoom(10, [big, small])]).toEqual([big]);
  });
});

describe("planDeparture — a booking joins only while the group stays within 12", () => {
  const plan = (b: PlanBooking[], rows = [row("A", 10)]) => planDeparture(G, b, [{ guideId: "G-1", rows }]);
  it("joins at exactly 12", () => {
    expect(plan([bk("A", 10, "OFFERED"), bk("N", 2, "PENDING")]).owner.get("N")).toBe("G-1");
  });
  it("waits at 13, and the guide's job is not frozen by it", () => {
    const p = plan([bk("A", 10, "OFFERED"), bk("N", 3, "PENDING")]);
    expect(p.owner.get("N")).toBeUndefined();
    expect(p.review.get("N")).toMatchObject({ code: "GUIDE_GROUP_FULL_REVIEW_REQUIRED", guides: [] });
    expect(p.frozen.size).toBe(0);
    expect(p.owner.get("A")).toBe("G-1");
  });
  it("counts a guest typed on the sheet with no booking of its own, but not a cancelled row", () => {
    const typed = [row("A", 6), row("", 5, "Walk-in Example")];
    expect(plan([bk("A", 6, "OFFERED"), bk("N", 2, "PENDING")], typed).review.has("N")).toBe(true);
    const gone = [row("A", 6), row("C", 5)];
    expect(plan([bk("A", 6, "OFFERED"), bk("C", 5, "CANCELLED"), bk("N", 2, "PENDING")], gone).owner.get("N")).toBe("G-1");
  });
  it("leaves alone a group an operator already made bigger than 12", () => {
    const p = plan([bk("A", 10, "OFFERED"), bk("B", 4, "OFFERED")], [row("A", 10), row("B", 4)]);
    expect(p.owner.size).toBe(2);
    expect(p.review.size).toBe(0);
  });
  it("an operator's own choice of guide is not stopped", () => {
    expect(plan([bk("A", 10, "OFFERED"), bk("N", 3, "PENDING", { assignedGuideId: "G-1" })]).owner.get("N")).toBe("G-1");
  });
});

describe("a waiting booking is not shown as the guide's guest", () => {
  const at = { date: "2030-01-05", slotIdx: 2 };
  const a = { ...bk("A", 10, "OFFERED"), ...at }, n = { ...bk("N", 3, "PENDING"), ...at }, fits = { ...bk("F", 2, "PENDING"), ...at };
  it("on the sheet, or in the pax count", () => {
    expect(guideSlotBookings([a, n], "G-1")).toEqual([a]);
    expect(paxIndex([a, n]).for("T-1", at.date, at.slotIdx, "G-1")).toBe(10);
  });
  it("one with room still is", () => {
    expect(guideSlotBookings([a, fits], "G-1")).toEqual([a, fits]);
    expect(paxIndex([a, fits]).for("T-1", at.date, at.slotIdx, "G-1")).toBe(12);
  });
  it("before anybody is placed, nothing is waiting for room", () => {
    expect(waitingForRoom([bk("X", 9, "PENDING"), bk("Y", 9, "PENDING")]).size).toBe(0);
  });
});
