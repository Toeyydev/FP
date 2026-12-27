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
  it("fills to exactly 13, then stops", () => {
    const a = { pax: 3 }, b = { pax: 1 };
    expect([...overRoom(10, [a, b])]).toEqual([b]);
  });
  it("a party too big does not stop a smaller one behind it", () => {
    const big = { pax: 4 }, small = { pax: 2 };
    expect([...overRoom(10, [big, small])]).toEqual([big]);
  });
});

describe("planDeparture — a booking joins only while the group stays within 13", () => {
  const plan = (b: PlanBooking[], rows = [row("A", 10)]) => planDeparture(G, b, [{ guideId: "G-1", rows }]);
  it("joins at exactly 13", () => {
    expect(plan([bk("A", 10, "OFFERED"), bk("N", 3, "PENDING")]).owner.get("N")).toBe("G-1");
  });
  it("waits at 14, and the guide's job is not frozen by it", () => {
    const p = plan([bk("A", 10, "OFFERED"), bk("N", 4, "PENDING")]);
    expect(p.owner.get("N")).toBeUndefined();
    expect(p.review.get("N")).toMatchObject({ code: "GUIDE_GROUP_FULL_REVIEW_REQUIRED", guides: [] });
    expect(p.frozen.size).toBe(0);
    expect(p.owner.get("A")).toBe("G-1");
  });
  it("counts a guest typed on the sheet with no booking of its own, but not a cancelled row", () => {
    const typed = [row("A", 6), row("", 6, "Walk-in Example")];
    expect(plan([bk("A", 6, "OFFERED"), bk("N", 2, "PENDING")], typed).review.has("N")).toBe(true);
    const gone = [row("A", 6), row("C", 5)];
    expect(plan([bk("A", 6, "OFFERED"), bk("C", 5, "CANCELLED"), bk("N", 2, "PENDING")], gone).owner.get("N")).toBe("G-1");
  });
  it("leaves alone a group an operator already made bigger than 13", () => {
    const p = plan([bk("A", 10, "OFFERED"), bk("B", 4, "OFFERED")], [row("A", 10), row("B", 4)]);
    expect(p.owner.size).toBe(2);
    expect(p.review.size).toBe(0);
  });
  it("an operator's own choice of guide is not stopped", () => {
    expect(plan([bk("A", 10, "OFFERED"), bk("N", 4, "PENDING", { assignedGuideId: "G-1" })]).owner.get("N")).toBe("G-1");
  });
});

// Owner, 27 Dec 2026: "two guides, 13 each — the booking flows to the one who is not full".
describe("planDeparture — several guides on one tour", () => {
  const two = [{ guideId: "G-1", tourId: "T-1" }, { guideId: "G-2", tourId: "T-1" }];
  const plan = (a: number, b: number, newcomers: PlanBooking[], assigns: { guideId: string; tourId: string; pax?: number }[] = two) =>
    planDeparture(assigns, [bk("A", a, "OFFERED", { assignedGuideId: "G-1" }), bk("B", b, "OFFERED", { assignedGuideId: "G-2" }), ...newcomers],
      [{ guideId: "G-1", rows: [row("A", a)] }, { guideId: "G-2", rows: [row("B", b)] }]);
  it("goes to the only guide with room (12 and 10, a party of 2)", () => {
    const p = plan(12, 10, [bk("N", 2, "PENDING")]);
    expect(p.owner.get("N")).toBe("G-2");
    expect(p.review.size).toBe(0);
    expect(p.frozen.size).toBe(0);
  });
  it("both have room: the one with fewer guests; the next one counts it", () => {
    const p = plan(5, 3, [bk("N", 3, "PENDING"), bk("M", 1, "PENDING")]);
    expect([p.owner.get("N"), p.owner.get("M")]).toEqual(["G-2", "G-1"]);
  });
  it("the emptier guide cannot take a party that fits nobody: it waits, and a smaller one behind it still goes", () => {
    const p = plan(12, 11, [bk("N", 3, "PENDING"), bk("M", 2, "PENDING")]);
    expect(p.review.get("N")).toMatchObject({ code: "GUIDE_GROUP_FULL_REVIEW_REQUIRED", guides: [] });
    expect(p.owner.get("M")).toBe("G-2");
    expect(p.frozen.size).toBe(0);
  });
  it("a private party joins nobody, and does not stop a join-in booking", () => {
    const p = plan(5, 3, [bk("P", 2, "PENDING", { isPrivate: true }), bk("N", 2, "PENDING")]);
    expect(p.owner.has("P")).toBe(false);
    expect(p.review.has("P")).toBe(true);
    expect(p.owner.get("N")).toBe("G-2");
  });
  it("a guide dispatched with a number and no guests listed is not guessed at", () => {
    const p = planDeparture([{ ...two[0], pax: 4 }, { ...two[1], pax: 2 }], [bk("N", 2, "PENDING")], []);
    expect(p.owner.has("N")).toBe(false);
    expect(p.review.has("N")).toBe(true);
  });
});

describe("a waiting booking is not shown as the guide's guest", () => {
  const at = { date: "2030-01-05", slotIdx: 2 };
  const a = { ...bk("A", 10, "OFFERED"), ...at }, n = { ...bk("N", 4, "PENDING"), ...at }, fits = { ...bk("F", 3, "PENDING"), ...at };
  it("on the sheet, or in the pax count", () => {
    expect(guideSlotBookings([a, n], "G-1")).toEqual([a]);
    expect(paxIndex([a, n]).for("T-1", at.date, at.slotIdx, "G-1")).toBe(10);
  });
  it("one with room still is", () => {
    expect(guideSlotBookings([a, fits], "G-1")).toEqual([a, fits]);
    expect(paxIndex([a, fits]).for("T-1", at.date, at.slotIdx, "G-1")).toBe(13);
  });
  it("before anybody is placed, nothing is waiting for room", () => {
    expect(waitingForRoom([bk("X", 9, "PENDING"), bk("Y", 9, "PENDING")]).size).toBe(0);
  });
});
