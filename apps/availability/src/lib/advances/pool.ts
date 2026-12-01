// One job's advances as one pot, for the rows they may all pay for (owner, 1–2 Dec 2026).
//
// A job can get its ticket money in several transfers — a booking with tickets included lands
// after the first transfer, and a second (or third) is sent. Each transfer stays its own advance:
// its own slip, number, PEAK document (owner rule: one transfer = one PEAK document). What
// changes is what a row is paid FROM: on a job where two or more live advances may pay for a
// row's category, the row is not tied to one of them. It is paid from the pot, and settlement
// takes it from the advances in the order they were sent — a ฿2,000 Grand Palace row can be
// ฿1,000 from the first transfer and ฿1,000 from the second.
//
//   * A row joins the pot only when the server says so on a save (`advancePool`, server-owned,
//     lib/advances/link). An old row nobody touched is never swept in.
//   * Only advances that may pay for the row's category are in its pot. Meal money never
//     covers tickets: the ceiling is still each advance's own, across the rows it may pay for.
//   * Each part of a settled row is recorded (`advanceSettlementParts`: which settlement, which
//     advance, how much), and the ledger entry of each advance lists its part of the row.
//
// Pure: no database, no Node-only modules (the job sheet uses it to show the pot).
import { expenseAmount, expenseCategory, isReviewExpense, type Expense } from "@/lib/jobsheet";
import { effectivePayer, type PayerRow } from "@/lib/payer-rules";
import { categoryAllowed } from "@/lib/advances/categories";

export type SettledMarker = { entryId: string; advanceId: string; advanceNo: string };
/** One advance's share of a pooled row: the settlement that took it, and how much. */
export type SettledPart = SettledMarker & { amountSatang: number };
export type PoolRow = Expense & PayerRow & {
  advanceId?: string | null;
  advancePool?: boolean | null;
  advanceSettlement?: SettledMarker | null;
  advanceSettlementParts?: SettledPart[] | null;
};

const satang = (baht: number) => Math.round(baht * 100);

/** A person confirmed the row was paid from the company advance. */
export const confirmedAdvanceRow = (r: PoolRow) => {
  const { payer, basis } = effectivePayer(r);
  return payer === "GUIDE_ADVANCE" && (basis === "OPERATOR" || basis === "GUIDE");
};

/** The row is paid from the job's pot of advances (not from one advance). */
export const isPooledRow = (r: PoolRow) => r.advancePool === true && !r.advanceId && confirmedAdvanceRow(r) && !isReviewExpense(r);

export const partsOf = (r: PoolRow): SettledPart[] => (Array.isArray(r.advanceSettlementParts) ? r.advanceSettlementParts : []);
export const settledPartsSatang = (r: PoolRow) => partsOf(r).reduce((s, p) => s + (Number.isSafeInteger(p.amountSatang) ? p.amountSatang : 0), 0);

/** What of the row is still to be settled, in satang. A row settled whole (not in parts) has nothing left. */
export function remainingSatang(r: PoolRow): number {
  const amount = satang(expenseAmount(r));
  if (partsOf(r).length) return Math.max(0, amount - settledPartsSatang(r));
  return r.advanceSettlement ? 0 : amount;
}

export type PoolAdvance = { id: string; advanceNo: string; allowedCategories?: readonly string[] | null; availableSatang: number };
export type PoolPlan = {
  /** Per advance, the rows (and how much of each) it settles — in the order the advances were sent. */
  byAdvance: Map<string, { index: number; amountSatang: number }[]>;
  /** Pooled rows (or parts of them) no advance in their pot has room for. */
  uncovered: { index: number; amountSatang: number }[];
};

/**
 * Which advance pays for which pooled row, and how much. The advances are taken in the order
 * they were sent (advance number), the narrowest first where several may pay for a row — a
 * ticket-only advance before one that may also pay for meals — so money that can pay for less
 * is used up before money that can pay for more.
 */
export function planPool(rows: readonly PoolRow[], advances: readonly PoolAdvance[]): PoolPlan {
  const left = new Map(advances.map((a) => [a.id, Math.max(0, a.availableSatang)]));
  const byAdvance = new Map<string, { index: number; amountSatang: number }[]>();
  const uncovered: PoolPlan["uncovered"] = [];
  const order = [...advances].sort((a, b) => (a.allowedCategories?.length ?? 1) - (b.allowedCategories?.length ?? 1) || a.advanceNo.localeCompare(b.advanceNo));
  rows.forEach((row, index) => {
    if (!isPooledRow(row)) return;
    let need = remainingSatang(row);
    if (!(need > 0) || !expenseCategory(row)) return;
    const done = new Set(partsOf(row).map((p) => p.advanceId));
    for (const a of order) {
      if (!(need > 0)) break;
      if (done.has(a.id) || !categoryAllowed(a, row)) continue;
      const take = Math.min(need, left.get(a.id) ?? 0);
      if (!(take > 0)) continue;
      left.set(a.id, (left.get(a.id) ?? 0) - take);
      need -= take;
      byAdvance.set(a.id, [...(byAdvance.get(a.id) ?? []), { index, amountSatang: take }]);
    }
    if (need > 0) uncovered.push({ index, amountSatang: need });
  });
  return { byAdvance, uncovered };
}
