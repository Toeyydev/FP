import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A food tour's food is paid from the company advance (lib/advances/food-tour): approving the job
// sheet records the unconfirmed food rows as paid from the job's advance, lets the advance pay
// for meals, and the automatic settlement leaves what the guide still has to return. Nothing is
// deducted from the guide's pay. Every guide, figure and number is invented.

const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
const fetchSpy = vi.hoisted(() => vi.fn(async () => { throw new Error("no network in this test"); }));
vi.stubGlobal("fetch", fetchSpy);
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false, linePush: vi.fn(async () => true), linePushFlex: vi.fn(async () => true) }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/google-drive", async (orig) => ({ ...(await orig<typeof import("@/lib/google-drive")>()), googleDriveEnabled: false }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { summariesFor } from "./summaries";
import { foodRowsToRecord, foodTourAdvanceIssued } from "./food-tour";
import { POST as APPROVE } from "@/app/api/jobsheet/approve/route";
import type { SheetRow } from "./settlement";

const G = "G-942", DATE = "2099-11-03", JOBNO = "FOLK-TEST-FOOD-01", FOOD_TOUR = "T-009";
const KEY = { guideId: G, date: DATE, slotIdx: 7 };
const sheetKey = { guideId_date_slotIdx: KEY };
let n = 0;

async function seedAdvance(amount: number, allowed = ["entrance"]) {
  n++;
  return prisma.guideAdvance.create({ data: {
    guideId: G, date: DATE, slotIdx: 7, amount, paidAt: new Date("2099-11-03T03:00:00Z"), method: "bank", txRef: `TX-FOOD-${n}`,
    advanceNo: `FOLK-ADV-209911-${String(n).padStart(3, "0")}`, advanceDate: "2099-11-03", amountSatang: amount * 100, accountingPeriod: "2099-11",
    jobNo: JOBNO, slipUrl: "https://example.test/slip", allowedCategories: allowed, bankAccount: "sub-bank",
  } });
}
async function seedSheet(rows: Record<string, unknown>[], tourId = FOOD_TOUR) {
  return prisma.jobSheet.create({ data: { ref: JOBNO, guideId: G, date: DATE, slotIdx: 7, tourId, status: "Confirmed", bookings: [], guideFee: { price: 1300, time: 1, whtPct: 3 }, expenses: rows as Prisma.InputJsonValue } });
}
const approve = async () => {
  const s = await prisma.jobSheet.findUniqueOrThrow({ where: sheetKey });
  const r = await APPROVE(new NextRequest("http://test.local/api/jobsheet/approve", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...KEY, approve: true, reviewedUpdatedAt: s.updatedAt.toISOString() }) }));
  return { status: r.status, body: await r.json() };
};
const rowsNow = async () => (await prisma.jobSheet.findUniqueOrThrow({ where: sheetKey })).expenses as unknown as SheetRow[];
const summaryOf = async (id: string) => (await summariesFor(prisma, [await prisma.guideAdvance.findUniqueOrThrow({ where: { id } })])).get(id)!;
// The rows a guide's food report leaves when nobody has said who paid: no category, no payer.
const FOOD = [{ rowId: "r_food", description: "Invented Food", price: 513, pax: 1 }, { rowId: "r_drink", description: "Invented Drink", price: 30, pax: 1 }];

beforeAll(requireTestDatabase);
beforeEach(async () => {
  vi.stubEnv("ADVANCE_WRITES_FROZEN", "0");
  vi.stubEnv("PEAK_ADVANCE_AUTO_SYNC", "0");
  await resetDatabase();
  await seedGuide(G);
  for (const [id, name] of [[FOOD_TOUR, "Invented Food Tour"], ["T-001", "Invented Temple Tour"]]) await prisma.tour.upsert({ where: { id }, update: {}, create: { id, name, time: "18:30" } });
  const a = await prisma.user.create({ data: { email: "admin-food@example.test", displayName: "Admin Example", role: "ADMIN", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: a.id, role: "ADMIN" } });
});
afterEach(() => vi.unstubAllEnvs());

describe("approving a food tour: the food is paid from the advance", () => {
  it("records the food rows from the advance, allows meals, settles — ฿720 advanced, ฿543 food → ฿177 to return; the fee is untouched", async () => {
    const adv = await seedAdvance(720); // recorded as tickets only, as it often is
    await seedSheet(FOOD);
    const r = await approve();
    expect(r.status).toBe(200);
    expect(r.body.foodTour).toMatchObject({ advanceNo: adv.advanceNo, rows: 2, amount: 543, mealAllowed: true, reasons: [] });
    expect(r.body.advanceSettled).toEqual([expect.objectContaining({ advanceNo: adv.advanceNo, ok: true, amount: 543 })]);
    const rows = await rowsNow();
    expect(rows.map((x) => [x.expenseType, x.paidBy, (x as { paidBySource?: string }).paidBySource, x.advanceSettlement?.advanceId])).toEqual([["meal", "advance", "operator", adv.id], ["meal", "advance", "operator", adv.id]]);
    expect((await prisma.guideAdvance.findUniqueOrThrow({ where: { id: adv.id } })).allowedCategories).toEqual(["entrance", "meal"]);
    const s = await summaryOf(adv.id);
    expect(s.outstanding).toBe(17700);
    expect(s.status).toBe("RETURN_DUE");
    expect(await prisma.guideAdvanceEntry.count({ where: { type: "PAYMENT_DEDUCTION" } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "jobsheet.food_rows_from_advance" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "advance.categories_changed" } })).toBe(1);
  });

  it("food that costs more than the advance holds: nothing is changed, and the operator is told to split it", async () => {
    const adv = await seedAdvance(500, ["entrance", "meal"]);
    await seedSheet(FOOD);
    const r = await approve();
    expect(r.body.foodTour.reasons[0]).toMatch(/split the food/);
    expect((await rowsNow()).every((x) => !x.paidBy && !x.advanceId)).toBe(true);
    expect((await summaryOf(adv.id)).outstanding).toBe(50000);
  });

  it("two advances on the job: which one paid is a person's choice", async () => {
    await seedAdvance(400); await seedAdvance(400);
    await seedSheet(FOOD);
    const r = await approve();
    expect(r.body.foodTour.reasons[0]).toMatch(/2 advances/);
    expect((await rowsNow()).every((x) => !x.paidBy)).toBe(true);
  });

  it("a temple tour is left alone, and so is a job with no advance", async () => {
    await seedAdvance(720);
    await seedSheet(FOOD, "T-001");
    const r = await approve();
    expect(r.body.foodTour).toBeUndefined();
    expect((await rowsNow()).every((x) => !x.paidBy)).toBe(true);
  });
});

// China Town food tour: the food cost is always from the company advance (owner, 2026-12-25).
describe("China Town food tour: the food cost is always from the advance", () => {
  // The guide reported before the advance was on record, so their one food row says own money.
  const REPORTED = [{ rowId: "r_cost", description: "ค่าอาหาร Food Tour", price: 1225, pax: 1, expenseType: "meal", paidBy: "guide", paidBySource: "guide" }];

  it("approval records the guide's food-cost row from the advance — ฿1,450 advanced, ฿1,225 food → ฿225 to return", async () => {
    const adv = await seedAdvance(1450);
    await seedSheet(REPORTED);
    const r = await approve();
    expect(r.status).toBe(200);
    expect(r.body.foodTour).toMatchObject({ advanceNo: adv.advanceNo, rows: 1, amount: 1225, mealAllowed: true, reasons: [] });
    const rows = await rowsNow();
    expect([rows[0].paidBy, (rows[0] as { paidBySource?: string }).paidBySource, rows[0].advanceSettlement?.advanceId]).toEqual(["advance", "operator", adv.id]);
    expect((await summaryOf(adv.id)).outstanding).toBe(22500);
  });

  it("recording the advance allows meals and moves the food row at once, before approval", async () => {
    await seedSheet(REPORTED);
    const adv = await seedAdvance(1450);
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    const out = await foodTourAdvanceIssued(prisma, adv.id, { actorId: admin.id, actorRole: "ADMIN" });
    expect(out).toMatchObject({ advanceNo: adv.advanceNo, rows: 1, amount: 1225, reasons: [] });
    expect((await prisma.guideAdvance.findUniqueOrThrow({ where: { id: adv.id } })).allowedCategories).toEqual(["entrance", "meal"]);
    const rows = await rowsNow();
    expect([rows[0].paidBy, (rows[0] as { advanceId?: string }).advanceId]).toEqual(["advance", adv.id]);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "jobsheet.food_rows_from_advance" } });
    expect((audit.detail as { trigger?: string }).trigger).toBe("advance.issued");
    // …and approval then settles it as usual.
    const r = await approve();
    expect(r.status).toBe(200);
    expect((await summaryOf(adv.id)).outstanding).toBe(22500);
  });

  it("an advance recorded with no food reported yet still allows meals; a temple tour's advance is untouched", async () => {
    await seedSheet([]);
    const adv = await seedAdvance(1000);
    await prisma.guideAdvance.update({ where: { id: adv.id }, data: { purpose: "Ticket advance" } }); // the default label of an entrance-only advance
    await foodTourAdvanceIssued(prisma, adv.id, { actorId: null, actorRole: "ADMIN" });
    expect(await prisma.guideAdvance.findUniqueOrThrow({ where: { id: adv.id } })).toMatchObject({ allowedCategories: ["entrance", "meal"], purpose: "Food advance" });
    await prisma.jobSheet.update({ where: sheetKey, data: { tourId: "T-001" } });
    const other = await seedAdvance(500);
    await prisma.guideAdvance.update({ where: { id: adv.id }, data: { reversedAt: new Date() } });
    await foodTourAdvanceIssued(prisma, other.id, { actorId: null, actorRole: "ADMIN" });
    expect((await prisma.guideAdvance.findUniqueOrThrow({ where: { id: other.id } })).allowedCategories).toEqual(["entrance"]);
  });

  it("a payer the operator chose, and the guide's over-the-advance row, are left alone", () => {
    const rows = [
      { description: "ค่าอาหาร Food Tour", price: 900, pax: 1, expenseType: "meal", paidBy: "guide", paidBySource: "guide" },
      { description: "ค่าอาหาร Food Tour (เกินเงินล่วงหน้า)", price: 100, pax: 1, expenseType: "meal", paidBy: "guide", paidBySource: "guide" },
      { description: "ค่าอาหาร Food Tour", price: 900, pax: 1, expenseType: "meal", paidBy: "guide", paidBySource: "operator" },
    ];
    expect(foodRowsToRecord(rows as never)).toEqual([0]);
  });
});

describe("foodRowsToRecord — which rows approval records from the advance", () => {
  it("unconfirmed meal or uncategorised rows only; never a fixed guide expense, a confirmed payer, a protected row or another category", () => {
    const rows = [
      { description: "Invented Food", price: 513, pax: 1 },
      { description: "Invented Dessert", price: 40, pax: 1, expenseType: "meal" },
      { description: "Water (Inc. Guide)", price: 10, pax: 1, expenseType: "meal" },
      { description: "Invented Snack", price: 20, pax: 1, expenseType: "meal", paidBy: "guide", paidBySource: "operator" },
      { description: "Invented Taxi", price: 80, pax: 1, expenseType: "transport" },
      { description: "Invented Meal", price: 50, pax: 1, expenseType: "meal", paidByBy: "someone" },
      { description: "Invented Zero", price: 0, pax: 1 },
    ];
    expect(foodRowsToRecord(rows as never)).toEqual([0, 1]);
  });
});
