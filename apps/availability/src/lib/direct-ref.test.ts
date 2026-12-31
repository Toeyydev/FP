import { describe, it, expect } from "vitest";
import { bookingRef, isDirectRef, makeDirectRef } from "./booking-ref";

describe("direct booking reference", () => {
  it("is FOLK-DIR, the tour date, and a number of at least three digits", () => {
    expect(makeDirectRef("2027-01-07", 1)).toBe("FOLK-DIR-20270107-001");
    expect(makeDirectRef("2027-01-07", 42)).toBe("FOLK-DIR-20270107-042");
  });
  it("goes past 999 without being cut", () => {
    expect(makeDirectRef("2027-01-07", 999)).toBe("FOLK-DIR-20270107-999");
    expect(makeDirectRef("2027-01-07", 1000)).toBe("FOLK-DIR-20270107-1000");
    expect(isDirectRef("FOLK-DIR-20270107-1000")).toBe(true);
  });
  it("is told apart from job numbers and channel codes", () => {
    for (const no of ["FOLK-BKK-20270107-01", "GYGEXAMPLE01", "VIA-100000001", "FOLK-DIR-20270107-01", "", null, undefined]) expect(isDirectRef(no)).toBe(false);
    expect(isDirectRef(" FOLK-DIR-20270107-001 ")).toBe(true);
  });
  it("is what every screen shows for a direct booking", () => {
    expect(bookingRef(null, "FOLK-DIR-20270107-001")).toBe("FOLK-DIR-20270107-001");
  });
});
