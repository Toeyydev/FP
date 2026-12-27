import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/db", () => ({ prisma: {} }));
import { jobNamer } from "@/lib/private-job";
import { groupDepartures } from "@/lib/upcoming-assigned";

// All data invented.
const D = "2099-01-05";
const bk = (assignedGuideId: string, isPrivate: boolean, slotIdx = 2) => ({ date: D, slotIdx, tourId: "T-1", pax: 2, status: "OFFERED", assignedGuideId, isPrivate });

describe("a private job's name in the office lists", () => {
  const name = jobNamer([bk("G-1", false), bk("G-2", true)]);
  it("starts with Private for the private guide only", () => {
    expect(name({ guideId: "G-2", date: D, slotIdx: 2 }, "Temples")).toBe("Private · Temples");
    expect(name({ guideId: "G-1", date: D, slotIdx: 2 }, "Temples")).toBe("Temples");
    expect(name({ guideId: "G-2", date: D, slotIdx: 2 }, "Private · Temples")).toBe("Private · Temples");
    expect(name({ guideId: "G-3", date: "2099-01-06", slotIdx: 2 }, "Temples")).toBe("Temples");
  });
  it("lists the private job beside the join-in one as its own tour", () => {
    const rows = [{ date: D, slotIdx: 2, tourId: "T-1", guideId: "G-1" }, { date: D, slotIdx: 2, tourId: "T-1", guideId: "G-2" }];
    const d = groupDepartures(rows, new Map(), new Map([["T-1", "Temples"]]), ["", "", "13:30"], name);
    expect(d.map((x) => [x.tourName, x.guides.map((g) => g.guideId)])).toEqual([["Private · Temples", ["G-2"]], ["Temples", ["G-1"]]]);
  });
});
