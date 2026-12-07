import { describe, it, expect } from "vitest";
import { jobBookings, tourChangeBlockers, tourChangeNote, tourChoices } from "@/lib/job-tour-change";
import { SLOT_TIMES } from "@/lib/slots";

// All data invented — this repo is public.
const tours = [
  { id: "T-901", name: "Example Palace Tour", time: "08.30 AM" },
  { id: "T-902", name: "Example Temple Walk", time: "15.00 PM" },
  { id: "T-903", name: "Example Canal Ride", time: "10.00 AM" },
];
const open = { approved: false, paid: false, inPayment: false, inBatch: false, peakDocumentNo: null, handover: false };
const facts = (over: Partial<Parameters<typeof tourChangeBlockers>[0]> = {}) => ({ fromTourId: "T-901", toTourId: "T-902", tours, reason: "Booked as the temple walk", sheet: open, ...over });

describe("tourChangeBlockers", () => {
  it("allows a change with a new tour and a reason on an open job", () => {
    expect(tourChangeBlockers(facts())).toEqual([]);
  });
  it("refuses the same tour, an unknown tour, and no reason", () => {
    expect(tourChangeBlockers(facts({ toTourId: "T-901" }))).toContain("Choose a different tour");
    expect(tourChangeBlockers(facts({ toTourId: "T-999" }))).toContain("That tour does not exist — reload and choose again");
    expect(tourChangeBlockers(facts({ reason: "  " }))).toContain("Write the reason");
  });
  it("refuses an approved, paid, in-PEAK or handed-over job — all reasons at once", () => {
    const r = tourChangeBlockers(facts({ sheet: { approved: true, paid: true, inPayment: false, inBatch: false, peakDocumentNo: "EXP-TEST-1", handover: true } }));
    expect(r).toEqual([
      "Approved — undo the approval to change the tour",
      "This job is already in a guide payment — its tour cannot change",
      "This job is in PEAK (EXP-TEST-1) — its tour cannot change",
      "A handover is recorded on this job — undo it first",
    ]);
  });
});

describe("tourChoices", () => {
  it("puts the tours that depart at the job's time first and leaves out the current one", () => {
    expect(tourChoices(tours, SLOT_TIMES.indexOf("15:00"), "T-901").map((t) => t.id)).toEqual(["T-902", "T-903"]);
    expect(tourChoices(tours, SLOT_TIMES.indexOf("10:00"), "T-901").map((t) => t.id)).toEqual(["T-903", "T-902"]);
  });
});

describe("jobBookings", () => {
  const b = (id: string, over: Record<string, unknown> = {}) => ({ id, tourId: "T-901", assignedGuideId: null as string | null, externalRef: `REF-${id}`, confirmationCode: null as string | null, ...over });
  it("takes the sheet's bookings and the guide's tagged ones, not another guide's", () => {
    const all = [b("1"), b("2", { assignedGuideId: "G-901" }), b("3", { assignedGuideId: "G-902" }), b("4")];
    expect(jobBookings(all, { guideId: "G-901", tourId: "T-901", sheetRefs: ["ref-1"], otherGuidesOnTour: true }).map((x) => x.id)).toEqual(["1", "2"]);
  });
  it("takes untagged bookings of the tour when no other guide runs it here", () => {
    const all = [b("1"), b("2", { tourId: "T-903" })];
    expect(jobBookings(all, { guideId: "G-901", tourId: "T-901", sheetRefs: [], otherGuidesOnTour: false }).map((x) => x.id)).toEqual(["1"]);
  });
});

describe("tourChangeNote", () => {
  it("adds one line under the existing note", () => {
    expect(tourChangeNote("earlier", { from: "A", to: "B", reason: " why " })).toBe("earlier\nเปลี่ยนทัวร์ A → B · why");
  });
});
