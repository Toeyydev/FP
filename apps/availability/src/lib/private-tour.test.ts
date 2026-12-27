import { describe, it, expect } from "vitest";
import { currentOwners, isPrivateJob, jobTourName, looksPrivate, mixesPrivate, privateFromListing } from "@/lib/private-tour";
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
  it("a job whose guests are all private carries its own tour name (owner, 24 Dec 2026)", () => {
    expect(isPrivateJob([{ isPrivate: true }])).toBe(true);
    expect(isPrivateJob([{ isPrivate: true }, { isPrivate: false }])).toBe(false); // mixed: told to separate
    expect(isPrivateJob([])).toBe(false);
    expect(jobTourName("Example Temple Walk", true)).toBe("Private · Example Temple Walk");
    expect(jobTourName("Example Temple Walk", false)).toBe("Example Temple Walk");
    expect(jobTourName("Private Example Walk", true)).toBe("Private Example Walk"); // never twice
    expect(jobTourName(null, true)).toBe("");
  });
  it("the listing (Rate or product) saying Private locks the booking; a private guide or car does not", () => {
    expect(privateFromListing("Private only your group no entrance tickets", "Example Temples")).toBe(true);
    expect(privateFromListing("Private Tour – Your Group Only", null)).toBe(true);
    expect(privateFromListing("Full-Day Private Guide – Your Group Only", "Customized Full-Day Private Guide (8 Hours)")).toBe(true);
    expect(privateFromListing("Private only your group - excluded entrance tickets", null)).toBe(true);
    expect(privateFromListing("Standard rate", "Example Private Walk")).toBe(true);
    expect(privateFromListing("Only for you", "GetYourGuide")).toBe(true); // owner, 27 Dec 2026
    expect(privateFromListing("Standard rate", "Only for you")).toBe(false); // the Rate says it, not the product
    expect(privateFromListing("Tour with all entrance tickets", "Temples with a private guide")).toBe(false);
    expect(privateFromListing(null, null)).toBe(false);
  });
});
