import { describe, expect, it } from "vitest";
import { planPool, remainingSatang, type PoolRow } from "./pool";
import { checkSettlementLines, markSettled, overlappingSettlements, unmarkSettled, type SheetRow } from "./settlement";
import { advanceGap } from "./coverage";
import { financialIdentity } from "@/lib/protected-expense-fields";

// One job's advances as one pot (owner, 1–2 Dec 2026). Invented data.
const row = (description: string, price: number, pax: number, over: Partial<PoolRow> = {}) =>
  ({ description, expenseType: "entrance", price, pax, paidBy: "advance", paidBySource: "operator", advancePool: true, ...over }) as SheetRow;
const adv = (id: string, no: string, satang: number, cats = ["entrance"]) => ({ id, advanceNo: no, allowedCategories: cats, availableSatang: satang });
// Three transfers ฿1,000 + ฿1,000 + ฿2,000; tickets ฿2,000 + ฿1,200 + ฿800.
const rows = [row("Grand Palace", 500, 4), row("Wat Pho", 300, 4), row("Wat Arun", 200, 4)];
const A = adv("a1", "FOLK-ADV-209912-001", 100000), B = adv("a2", "FOLK-ADV-209912-002", 100000), C = adv("a3", "FOLK-ADV-209912-003", 200000);

describe("planPool", () => {
  it("takes from the transfers in the order they were sent, splitting a row across two", () => {
    const p = planPool(rows, [C, B, A]);
    expect(p.byAdvance.get("a1")).toEqual([{ index: 0, amountSatang: 100000 }]);
    expect(p.byAdvance.get("a2")).toEqual([{ index: 0, amountSatang: 100000 }]);
    expect(p.byAdvance.get("a3")).toEqual([{ index: 1, amountSatang: 120000 }, { index: 2, amountSatang: 80000 }]);
    expect(p.uncovered).toEqual([]);
  });
  it("what no transfer has room for is uncovered — never taken from nowhere", () => {
    const p = planPool(rows, [A, B]);
    expect(p.uncovered).toEqual([{ index: 1, amountSatang: 120000 }, { index: 2, amountSatang: 80000 }]);
  });
  it("meal money never pays for tickets; a narrower advance is used before a wider one", () => {
    const meal = adv("m", "FOLK-ADV-209912-000", 500000, ["meal"]);
    const wide = adv("w", "FOLK-ADV-209912-001", 500000, ["entrance", "meal"]);
    const narrow = adv("n", "FOLK-ADV-209912-002", 100000, ["entrance"]);
    const p = planPool([row("Grand Palace", 500, 2)], [meal, wide, narrow]);
    expect(p.byAdvance.get("m")).toBeUndefined();
    expect(p.byAdvance.get("n")).toEqual([{ index: 0, amountSatang: 100000 }]);
    expect(p.byAdvance.get("w")).toBeUndefined();
  });
  it("rows not in the pot (linked, untouched, other payer) are left alone", () => {
    const p = planPool([row("Grand Palace", 500, 1, { advancePool: false }), row("Wat Pho", 300, 1, { advanceId: "a1" }), row("Wat Arun", 200, 1, { paidBy: "guide" })], [A, B]);
    expect(p.byAdvance.size).toBe(0);
    expect(p.uncovered).toEqual([]);
  });
});

describe("settling a pooled row in parts", () => {
  const advance = (id: string, no: string) => ({ id, advanceNo: no, guideId: "G-1", date: "2099-12-01", slotIdx: 0, reversedAt: null, allowedCategories: ["entrance"] });
  it("each advance takes its part; the row is protected after the first and done after the last", () => {
    const gp = [row("Grand Palace", 500, 4)];
    const id = financialIdentity(gp[0]);
    const first = checkSettlementLines(gp, [{ index: 0, identity: id, amountSatang: 100000 }], advance("a1", "ADV-1"));
    expect(first).toMatchObject({ ok: true, amountSatang: 100000 });
    if (!first.ok) return;
    const after1 = markSettled(gp, first.lines, { entryId: "e1", advanceId: "a1", advanceNo: "ADV-1" });
    expect(after1[0].advanceSettlement).toEqual({ entryId: "e1", advanceId: "a1", advanceNo: "ADV-1" });
    expect(remainingSatang(after1[0])).toBe(100000);
    // The same advance cannot take a second part; more than what is left is refused.
    expect(checkSettlementLines(after1, [{ index: 0, identity: id, amountSatang: 50000 }], advance("a1", "ADV-1")).ok).toBe(false);
    expect(checkSettlementLines(after1, [{ index: 0, identity: id, amountSatang: 100001 }], advance("a2", "ADV-2")).ok).toBe(false);
    const second = checkSettlementLines(after1, [{ index: 0, identity: id, amountSatang: 100000 }], advance("a2", "ADV-2"));
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const after2 = markSettled(after1, second.lines, { entryId: "e2", advanceId: "a2", advanceNo: "ADV-2" });
    expect(after2[0].advanceSettlementParts?.map((p) => [p.advanceNo, p.amountSatang])).toEqual([["ADV-1", 100000], ["ADV-2", 100000]]);
    expect(remainingSatang(after2[0])).toBe(0);
    // Reversing the first part: the second stays, and becomes the row's marker.
    const back = unmarkSettled(after2, "e1");
    expect(back.unmarked).toBe(1);
    expect(back.rows[0].advanceSettlementParts?.map((p) => p.entryId)).toEqual(["e2"]);
    expect(back.rows[0].advanceSettlement?.entryId).toBe("e2");
    // …and reversing the last leaves the row as it was before any settlement.
    const none = unmarkSettled(back.rows, "e2").rows[0];
    expect(none.advanceSettlement).toBeUndefined();
    expect(none.advanceSettlementParts).toBeUndefined();
    expect(none.advancePool).toBe(true);
  });
  it("a part of a row that is not pooled is refused — a linked row is settled whole", () => {
    const linked = [row("Grand Palace", 500, 4, { advancePool: false, advanceId: "a1" })];
    const r = checkSettlementLines(linked, [{ index: 0, identity: financialIdentity(linked[0]), amountSatang: 100000 }], advance("a1", "ADV-1"));
    expect(r.ok).toBe(false);
  });
});

describe("coverage of pooled rows (the payment hold)", () => {
  const live = [{ id: "a1", amount: 1000, allowedCategories: ["entrance"] }, { id: "a2", amount: 1000, allowedCategories: ["entrance"] }, { id: "a3", amount: 2000, allowedCategories: ["entrance"] }];
  it("three transfers that add up to the tickets: covered, nothing held", () => {
    expect(advanceGap(rows, live)).toBeNull();
  });
  it("transfers short of the tickets: the shortfall is held, as excess", () => {
    expect(advanceGap(rows, live.slice(0, 2))).toMatchObject({ excess: 2000 });
  });
  it("a meal advance does not cover pooled tickets", () => {
    const gap = advanceGap(rows, [...live.slice(0, 2), { id: "m", amount: 5000, allowedCategories: ["meal"] }]);
    expect(gap).toMatchObject({ excess: 2000 });
  });
});

describe("overlappingSettlements — a job's settlements, each posted as its own journal", () => {
  const whole = (identity: string, amountSatang: number) => ({ index: 0, identity, category: "entrance", amountSatang, advanceId: "a", description: identity });
  const part = (identity: string, amountSatang: number, rowAmountSatang: number) => ({ ...whole(identity, amountSatang), pooled: true as const, rowAmountSatang });
  const entry = (id: string, lines: unknown[]) => ({ id, snapshot: { lines } });
  it("several settlements that claim every row once are fine", () => {
    expect(overlappingSettlements([entry("e1", [part("Palace|x", 100000, 200000)]), entry("e2", [part("Palace|x", 100000, 200000)]), entry("e3", [whole("Arun|x", 80000)]), entry("e4", [part("Pho|x", 120000, 120000)])])).toBeNull();
  });
  it("a row settled whole twice, whole and in parts, or parts over the row: refused", () => {
    expect(overlappingSettlements([entry("e1", [whole("Arun|x", 80000)]), entry("e2", [whole("Arun|x", 80000)])])).toMatch(/settled whole by 2/);
    expect(overlappingSettlements([entry("e1", [whole("Arun|x", 80000)]), entry("e2", [part("Arun|x", 80000, 80000)])])).toMatch(/whole and in parts/);
    expect(overlappingSettlements([entry("e1", [part("Pho|x", 100000, 120000)]), entry("e2", [part("Pho|x", 100000, 120000)])])).toMatch(/more than the row/);
  });
  it("an old settlement without its lines is left for an accounting review", () => {
    expect(overlappingSettlements([{ id: "e1", snapshot: { rows: [{ amount: 100 }] } }])).toMatch(/accounting review/);
  });
});
