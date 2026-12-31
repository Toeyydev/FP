import { describe, expect, it } from "vitest";
import { SLOT_TIMES, SLOTS_BY_TIME, busyNearIdxs, bySlot, clashingSlotIdxs, fullSlots, inTimeOrder, mergeSlots, slotsClash } from "@/lib/slots";

const at = (t: string) => SLOT_TIMES.indexOf(t);
const times = (idxs: number[]) => idxs.map((i) => SLOT_TIMES[i]).sort();

describe("the departure times", () => {
  it("never move: every table stores a time by its position", () => {
    expect(SLOT_TIMES.slice(0, 8)).toEqual(["08:30", "10:00", "13:30", "14:00", "15:00", "16:30", "17:30", "18:30"]);
    expect(SLOT_TIMES.slice(8)).toEqual(["07:00", "09:30", "10:30", "12:30", "14:30", "16:00", "17:00", "18:00"]);
  });
  it("are listed and sorted in the order of the day", () => {
    const day = SLOTS_BY_TIME.map((s) => s.start);
    expect(day).toEqual([...SLOT_TIMES].sort());
    expect([at("13:30"), at("07:00"), at("12:30"), at("08:30")].sort(bySlot).map((i) => SLOT_TIMES[i])).toEqual(["07:00", "08:30", "12:30", "13:30"]);
    const rows = [{ date: "2030-01-02", slotIdx: at("13:30") }, { date: "2030-01-02", slotIdx: at("12:30") }, { date: "2030-01-01", slotIdx: at("08:30") }, { date: "2030-01-01", slotIdx: at("07:00") }];
    expect(inTimeOrder(rows).map((r) => `${r.date} ${SLOT_TIMES[r.slotIdx]}`)).toEqual(["2030-01-02 12:30", "2030-01-02 13:30", "2030-01-01 07:00", "2030-01-01 08:30"]);
  });
});

describe("one guide, two tours on one day", () => {
  it("the older times keep their rule: only 30 minutes apart clash", () => {
    expect(slotsClash(at("13:30"), at("14:00"))).toBe(true);
    expect(slotsClash(at("08:30"), at("10:00"))).toBe(false);
    expect(slotsClash(at("16:30"), at("17:30"))).toBe(false);
  });
  it("an added time clashes with whatever its tour overlaps", () => {
    expect(times(clashingSlotIdxs(at("12:30")))).toEqual(["07:00", "09:30", "10:00", "10:30", "12:30", "13:30", "14:00", "14:30", "15:00", "16:00"]);
    expect(slotsClash(at("08:30"), at("09:30"))).toBe(true);
    // The food tour's rounds on the hour run three hours.
    expect(times(clashingSlotIdxs(at("17:00")))).toEqual(["13:30", "14:30", "15:00", "16:00", "16:30", "17:00", "17:30", "18:00", "18:30"]);
    expect(slotsClash(at("14:00"), at("16:00"))).toBe(false);
    expect(slotsClash(at("16:00"), at("18:30"))).toBe(true);
    expect(slotsClash(at("16:30"), at("18:30"))).toBe(false); // two old times keep their rule
    expect(fullSlots([false, false, false, false, false, true, false, false])[at("16:00")]).toBe(true); // 16:00 was filed under 16:30
    expect(slotsClash(at("08:30"), at("12:30"))).toBe(false);
    expect(slotsClash(at("09:30"), at("13:30"))).toBe(false);
    expect(slotsClash(at("07:00"), at("14:00"))).toBe(true);
    expect(slotsClash(at("07:00"), at("15:00"))).toBe(false);
  });
});

describe("a guide's busy times", () => {
  const eight = (...busy: string[]) => SLOT_TIMES.slice(0, 8).map((t) => busy.includes(t));
  it("saved before the times were added: each follows the time it was filed under", () => {
    expect(fullSlots(Array(8).fill(true)).every(Boolean)).toBe(true);
    expect(fullSlots(null).some(Boolean)).toBe(false);
    expect(SLOT_TIMES.filter((_, i) => fullSlots(eight("10:00"))[i])).toEqual(["10:00", "09:30", "10:30"]);
    expect(SLOT_TIMES.filter((_, i) => fullSlots(eight("13:30"))[i])).toEqual(["13:30", "12:30"]);
  });
  it("a blocked time rules out only itself and what starts within 30 minutes", () => {
    expect(times(busyNearIdxs(at("08:30")))).toEqual(["08:30"]);
    expect(times(busyNearIdxs(at("12:30")))).toEqual(["12:30"]);
  });
  it("the mobile app's eight times keep what the web saved for the others", () => {
    const web = fullSlots(null); web[at("12:30")] = true;
    expect(mergeSlots(eight("08:30"), web)[at("12:30")]).toBe(true);
    expect(mergeSlots(Array(8).fill(true), web).every(Boolean)).toBe(true);
    expect(mergeSlots(Array(8).fill(true), null, [at("09:30")])[at("09:30")]).toBe(false);
  });
});
