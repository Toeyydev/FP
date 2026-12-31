import { describe, it, expect } from "vitest";
import { tourPickLabel, isPrivateTour } from "./tour-label";

describe("a tour in a picker", () => {
  it("says its code, time, PRIVATE where it is one, and its name", () => {
    expect(tourPickLabel({ id: "T-017", name: "Private · Eat Like a Local — China Town", time: "16:00" })).toBe("T-017 · 16:00 · PRIVATE · Eat Like a Local — China Town");
    expect(tourPickLabel({ id: "T-014", name: "Eat Like a Local — China Town", time: "16:00" })).toBe("T-014 · 16:00 · Eat Like a Local — China Town");
    expect(tourPickLabel({ id: "T-010", name: "Private · Example Temples", time: "08:30" })).toBe("T-010 · 08:30 · PRIVATE · Example Temples");
  });
  it("reads the old way of writing a time", () => {
    expect(tourPickLabel({ id: "T-007", name: "Eat Like a Local — China Town", time: "16.30 PM" })).toBe("T-007 · 16:30 · Eat Like a Local — China Town");
    expect(tourPickLabel({ id: "T-001", name: "Example Temples", time: "08.30 AM" })).toBe("T-001 · 08:30 · Example Temples");
  });
  it("a tour with no time, or renamed by the office, still reads right", () => {
    expect(tourPickLabel({ id: "T-900", name: "Riverside Temples", time: "" })).toBe("T-900 · Riverside Temples");
    expect(tourPickLabel({ id: "T-020", name: "Chinatown by night", time: "17:30" })).toBe("T-020 · 17:30 · PRIVATE · Chinatown by night");
    expect(isPrivateTour({ id: "T-950", name: "Private walk" })).toBe(true);
    expect(isPrivateTour({ id: "T-008", name: "Eat Like a Local — China Town" })).toBe(false);
  });
});
