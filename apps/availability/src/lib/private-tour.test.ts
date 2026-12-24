import { describe, it, expect } from "vitest";
import { currentOwners, looksPrivate, mixesPrivate } from "@/lib/private-tour";
import { guideSlotBookings } from "@/lib/sheet-bookings";
import { paxIndex } from "@/lib/assigned-pax";

describe("private tours", () => {
  it("mixing", () => {
    expect(mixesPrivate([{ isPrivate: true }, { isPrivate: false }])).toBe(true);
    expect(mixesPrivate([{ isPrivate: true }])).toBe(false);
    expect(mixesPrivate([{}, { isPrivate: false }])).toBe(false);
  });
  it("suggests from the booking's words, not from 'private guide' in a listing's name", () => {
    expect(looksPrivate("PRIVATE TOUR - 2 pax only")).toBe(true);
    expect(looksPrivate(null, "ทัวร์ส่วนตัว")).toBe(true);
    expect(looksPrivate("Temples with a private guide", undefined)).toBe(false);
  });
  it("owners: tag, then sheet, then the only guide on the tour; a waiting booking has none", () => {
    const b = (id: string, o = {}) => ({ id, tourId: "T", assignedGuideId: null, externalRef: id, confirmationCode: null, status: "OFFERED", ...o });
    const m = currentOwners([b("a", { assignedGuideId: "2" }), b("b"), b("c"), b("d", { status: "PENDING" })], [{ guideId: "1", tourId: "T" }, { guideId: "2", tourId: "X" }], [{ guideId: "2", bookings: [{ bookingNo: "B" }] }]);
    expect(Object.fromEntries(m)).toEqual({ a: "2", b: "2", c: "1" });
  });
  it("an untagged guest beside a private tour is not the private guide's", () => {
    const rows = [{ assignedGuideId: "1", isPrivate: true, pax: 2 }, { assignedGuideId: null, isPrivate: false, pax: 3 }];
    expect(guideSlotBookings(rows, "1")).toHaveLength(1);
    expect(paxIndex(rows.map((r) => ({ ...r, tourId: "T", date: "d", slotIdx: 0 }))).for("T", "d", 0, "1")).toBe(2);
    expect(guideSlotBookings(rows.map((r) => ({ ...r, isPrivate: false })), "1")).toHaveLength(2);
  });
});
