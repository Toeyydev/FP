import { describe, it, expect } from "vitest";
import { groupTours } from "@/lib/today-groups";
import type { TourCard } from "@/lib/tours-today";

const card = (o: Partial<TourCard>): TourCard => ({ date: "2099-11-06", slotIdx: 0, time: "08:30", tourId: "T-1", tourName: "Riverside Temples", guideId: "G-1", guideName: "Nok", pax: 2, checkedAt: null, state: null, arrived: null, overdue: false, ...o });

describe("the Today page's cards", () => {
  it("puts the guides of one departure on one card, and a private one apart", () => {
    const g = groupTours([card({}), card({ guideId: "G-2", pax: 5 }), card({ guideId: "G-3", tourName: "Private · Riverside Temples" })], true);
    expect(g.map((x) => [x.tourName, x.cards.length, x.pax])).toEqual([["Riverside Temples", 2, 7], ["Private · Riverside Temples", 1, 2]]);
  });
  it("shows what is running first, then what is to come, then what is over", () => {
    const g = groupTours([card({ state: "COMPLETE" }), card({ slotIdx: 1, time: "10:30", state: "START" }), card({ slotIdx: 2, time: "13:30" })], true);
    expect(g.map((x) => `${x.time} ${x.phase}`)).toEqual(["10:30 live", "13:30 next", "08:30 done"]);
  });
  it("is not over while one of its guides is still out", () => {
    expect(groupTours([card({ state: "COMPLETE" }), card({ guideId: "G-2", state: "START" })], true)[0].phase).toBe("live");
  });
  it("keeps tomorrow in time order and loses no card", () => {
    const g = groupTours([card({}), card({ slotIdx: 2, time: "13:30", guideId: null, guideName: null })], false);
    expect(g.map((x) => x.time)).toEqual(["08:30", "13:30"]);
    expect(g.flatMap((x) => x.cards)).toHaveLength(2);
  });
});

describe("the Overview's status in Thai", () => {
  it("leaves no English behind", async () => {
    const { chipThai } = await import("@/lib/today-list");
    for (const c of ["✓ Reported", "Report missing", "● On tour", "✓ Checked in 09:50", "⚠ Not checked in", "⚠ 1 h 5 late", "⚠ 12 min late", "Later"]) expect(chipThai(c), c).not.toMatch(/[A-Za-z]/);
  });
});
