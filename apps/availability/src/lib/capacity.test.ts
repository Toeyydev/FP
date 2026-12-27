import { describe, it, expect } from "vitest";
import { PAX_PER_GUIDE, SPLIT_AT, guidesNeeded } from "@/lib/capacity";

describe("capacity — 13-seat cap", () => {
  it("uses the agreed 13/14 thresholds", () => {
    expect(PAX_PER_GUIDE).toBe(13);
    expect(SPLIT_AT).toBe(14);
  });

  it("needs one guide up to 13 pax", () => {
    expect(guidesNeeded(0)).toBe(1);
    expect(guidesNeeded(1)).toBe(1);
    expect(guidesNeeded(13)).toBe(1);
  });

  it("needs a second guide past 13", () => {
    expect(guidesNeeded(14)).toBe(2);
    expect(guidesNeeded(26)).toBe(2);
    expect(guidesNeeded(27)).toBe(3);
  });
});
