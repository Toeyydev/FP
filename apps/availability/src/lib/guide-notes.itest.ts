import { describe, it, expect, beforeAll, beforeEach } from "vitest";

// Everything a guide wrote about one job, gathered for the office (lib/guide-notes), on a real
// database. All data invented.
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { GUIDE_NOTE_READ, guideNotesFor } from "@/lib/guide-notes";

const G = "G-983";
const JOB = { guideId: G, date: "2099-11-30", slotIdx: 2 };
let sheetId = "";

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide(G, { displayName: "Guide Example" });
  const s = await prisma.jobSheet.create({ data: { ref: "FOLK-BKK-20991130-02", ...JOB, tourId: "T-900", status: "Confirmed", bookings: [] as never,
    guideExpensesNote: "Ferry fare went up to 6 (example)", guideExpensesAt: new Date("2099-11-30T11:02:00Z"),
    expenses: [
      { rowId: "r_wa", description: "Wat Arun", price: 200, pax: 2, paidBy: "advance", noReceipt: { reason: "วัดรับเงินสด ไกด์ไม่ได้เก็บตั๋ว", by: "u-guide", role: "GUIDE", at: "2099-11-30T11:03:00Z" } },
      { rowId: "r_wp", description: "Wat Pho", price: 300, pax: 2, paidBy: "advance", noReceipt: { reason: "office reason (example)", by: "u-op", role: "OPERATOR", at: "2099-11-30T12:00:00Z" } },
    ] as never } });
  sheetId = s.id;
  await prisma.tourReport.create({ data: { ...JOB, tourId: "T-900", comments: "2 guests booked the palace only and added the three temples, +200 each in cash (example)", submittedAt: new Date("2099-11-30T10:10:00Z") } });
  await prisma.auditLog.create({ data: { action: "tour.cancel_requested", entityType: "Assignment", entityId: "a1", detail: { ...JOB, reason: "fever (example)" }, createdAt: new Date("2099-11-29T01:00:00Z") } });
  // Another job's cancel request is not this job's note.
  await prisma.auditLog.create({ data: { action: "tour.cancel_requested", entityType: "Assignment", entityId: "a2", detail: { ...JOB, date: "2099-12-01", reason: "other job (example)" } } });
});

describe("guideNotesFor", () => {
  it("gathers the guide's notes from every place, oldest first — and nothing the office wrote", async () => {
    const notes = await guideNotesFor(prisma, JOB);
    expect(notes.map((n) => [n.source, n.text])).toEqual([
      ["CANCEL_REQUEST", "fever (example)"],
      ["TOUR_REPORT", "2 guests booked the palace only and added the three temples, +200 each in cash (example)"],
      ["EXPENSE_REPORT", "Ferry fare went up to 6 (example)"],
      ["NO_RECEIPT", "วัดรับเงินสด ไกด์ไม่ได้เก็บตั๋ว"],
    ]);
    expect(notes.every((n) => n.read === null)).toBe(true);
  });
  it("a tick is kept with who and when; a note the guide changes reads as new again", async () => {
    const [first] = await guideNotesFor(prisma, JOB);
    await prisma.auditLog.create({ data: { action: GUIDE_NOTE_READ, actorId: "u-op", entityType: "JobSheet", entityId: sheetId, detail: { key: first.key } } });
    expect((await guideNotesFor(prisma, JOB))[0].read).toMatchObject({ by: "u-op" });
    const report = (await guideNotesFor(prisma, JOB)).find((n) => n.source === "TOUR_REPORT")!;
    await prisma.auditLog.create({ data: { action: GUIDE_NOTE_READ, actorId: "u-op", entityType: "JobSheet", entityId: sheetId, detail: { key: report.key } } });
    await prisma.tourReport.updateMany({ data: { comments: "changed by the guide (example)" } });
    expect((await guideNotesFor(prisma, JOB)).find((n) => n.source === "TOUR_REPORT")).toMatchObject({ text: "changed by the guide (example)", read: null });
  });
  it("a job the guide wrote nothing about has no notes", async () => {
    expect(await guideNotesFor(prisma, { ...JOB, slotIdx: 0 })).toEqual([]);
  });
});
