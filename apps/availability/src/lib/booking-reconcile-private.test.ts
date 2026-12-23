import { describe, it, expect } from "vitest";
import { planDeparture, type PlanBooking, type PlanSheet } from "@/lib/booking-reconcile";
import type { SheetBooking } from "@/lib/sheet-bookings";

// A Private tour is one group (owner, 2026-12-23): its job never takes a second booking.
// All data invented.
const bk = (id: string, tourId: string, extra: Partial<PlanBooking> = {}): PlanBooking =>
  ({ id, status: "PENDING", tourId, assignedGuideId: null, externalRef: null, confirmationCode: `EX-${id}`, pax: 2, ...extra });
const row = (code: string) => ({ name: "Guest Example", bookingNo: code, bookedPax: 2, actualPax: null, tickets: "", status: "" }) as unknown as SheetBooking;

describe("planDeparture — Private tour", () => {
  it("the first Private booking goes to the one Private guide", () => {
    const plan = planDeparture([{ guideId: "G-901", tourId: "T-010" }], [bk("a", "T-010")], []);
    expect(plan.owner.get("a")).toBe("G-901");
  });

  it("a second Private booking is not put on a Private job that already has a group", () => {
    const sheets: PlanSheet[] = [{ guideId: "G-901", rows: [row("EX-a")] }];
    const plan = planDeparture([{ guideId: "G-901", tourId: "T-010" }], [bk("a", "T-010"), bk("b", "T-010")], sheets);
    expect(plan.owner.get("a")).toBe("G-901");
    expect(plan.owner.has("b")).toBe(false);
    expect(plan.review.get("b")?.why).toMatch(/Private booking needs its own guide/);
  });

  it("two new Private bookings with one Private guide: only the first is placed", () => {
    const plan = planDeparture([{ guideId: "G-901", tourId: "T-010" }], [bk("a", "T-010"), bk("b", "T-010")], []);
    expect([...plan.owner.keys()]).toEqual(["a"]);
    expect(plan.review.has("b")).toBe(true);
  });

  it("two Private bookings tagged to one guide: neither is placed, both go to review", () => {
    const plan = planDeparture(
      [{ guideId: "G-901", tourId: "T-010" }, { guideId: "G-902", tourId: "T-010" }],
      [bk("a", "T-010", { assignedGuideId: "G-901" }), bk("b", "T-010", { assignedGuideId: "G-901" })], []);
    expect(plan.owner.size).toBe(0);
    expect(plan.review.has("a") && plan.review.has("b")).toBe(true);
  });

  it("each Private booking tagged to its own guide is placed with that guide", () => {
    const plan = planDeparture(
      [{ guideId: "G-901", tourId: "T-010" }, { guideId: "G-902", tourId: "T-010" }],
      [bk("a", "T-010", { assignedGuideId: "G-901" }), bk("b", "T-010", { assignedGuideId: "G-902" })], []);
    expect(plan.owner.get("a")).toBe("G-901");
    expect(plan.owner.get("b")).toBe("G-902");
  });

  it("the shared tour at the same time is unaffected: its guide takes every shared booking", () => {
    const plan = planDeparture([{ guideId: "G-903", tourId: "T-001" }, { guideId: "G-901", tourId: "T-010" }],
      [bk("s1", "T-001"), bk("s2", "T-001"), bk("p", "T-010")], []);
    expect(plan.owner.get("s1")).toBe("G-903");
    expect(plan.owner.get("s2")).toBe("G-903");
    expect(plan.owner.get("p")).toBe("G-901");
  });
});
