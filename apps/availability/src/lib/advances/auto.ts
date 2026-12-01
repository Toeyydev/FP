// The two steps of an advance's life that need no judgement, done without a click.
//
// A person still decides everything that is a decision: that an advance was issued (with
// its slip), who paid for each row, that the job sheet is right (approval), and that money
// a guide says they returned really reached the bank. What follows from those decisions is
// arithmetic, and was a button only because someone had to press it:
//
//   * a job sheet is approved   → the rows a person confirmed as paid from one of the job's
//                                 advances, and linked to it, are settled against it
//   * a return is confirmed     → if the guide said which advance it repays, it is put
//                                 against that advance, up to what the advance still holds
//
// Both go through the ordinary services (lib/advances/service), with every check those
// make — nothing here writes to the ledger by itself, and nothing is forced: whatever the
// service refuses stays undone and is reported, exactly as the button would have reported
// it. Anything left over (an excess return, a row no advance covers) waits for a person.
import { accountingWriteRefusal } from "@/lib/advances/write-guard";
import type { PrismaClient } from "@prisma/client";
import { expenseAmount, isApproved, isReviewExpense } from "@/lib/jobsheet";
import { effectivePayer } from "@/lib/payer-rules";
import { financialIdentity } from "@/lib/protected-expense-fields";
import { categoryAllowed } from "./categories";
import { advanceWritesFrozen } from "./freeze";
import { fromSatang } from "./rules";
import { allocateReceipt, settleFromExpenses, type Actor } from "./service";
import type { LineRequest, SheetRow } from "./settlement";
import { isPooledRow, planPool, type PoolAdvance } from "./pool";
import { summariesFor } from "./summaries";

export type AutoSettled = { advanceNo: string; ok: boolean; amount: number; rows: number; reasons: string[] };

/** The rows of a sheet that are ready to be settled against this advance — the ones the Settle button would offer. */
export function settleableRows(rows: readonly SheetRow[], advance: { id: string; allowedCategories?: readonly string[] | null }): { index: number; identity: string }[] {
  const counts = new Map<string, number>();
  for (const r of rows) { const id = financialIdentity(r); counts.set(id, (counts.get(id) ?? 0) + 1); }
  const out: { index: number; identity: string }[] = [];
  rows.forEach((row, index) => {
    if (isReviewExpense(row) || row.advanceSettlement) return;
    if ((row.advanceId ?? "") !== advance.id) return;
    if (!(expenseAmount(row) > 0)) return;
    const { payer, basis } = effectivePayer(row);
    if (payer !== "GUIDE_ADVANCE" || (basis !== "OPERATOR" && basis !== "GUIDE")) return;
    if (!categoryAllowed(advance, row)) return;
    const identity = financialIdentity(row);
    // Two rows that read the same cannot be told apart; the service refuses them, so a
    // person has to make them distinct. Left out here rather than failing the rest.
    if ((counts.get(identity) ?? 0) > 1) return;
    out.push({ index, identity });
  });
  return out;
}

/**
 * Settle an approved job sheet's advance rows. Called right after approval (and after a
 * save of a sheet that is already approved). Does nothing for a sheet that is not approved
 * or a job with no live advance. Never throws: a failure here must not undo the approval.
 */
export async function autoSettleSheet(prisma: PrismaClient, job: { guideId: string; date: string; slotIdx: number }, actor: Actor, trigger: "jobsheet.approve" | "jobsheet.save" = "jobsheet.approve"): Promise<AutoSettled[]> {
  if (advanceWritesFrozen()) return [];
  const out: AutoSettled[] = [];
  // Unsafe PEAK switches (lib/peak-switches): the approval stands, the settlement waits.
  const refused = await accountingWriteRefusal(prisma).catch(() => null);
  if (refused) return [{ advanceNo: "", ok: false, amount: 0, rows: 0, reasons: [String((refused.body as { hint?: string }).hint ?? "New accounting entries are paused")] }];
  try {
    const advances = await prisma.guideAdvance.findMany({ where: { guideId: job.guideId, date: job.date, slotIdx: job.slotIdx, reversedAt: null }, orderBy: { advanceNo: "asc" } });
    const first = await prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: job }, select: { id: true } });
    // An advance settles once per sheet (one live settlement each): its linked rows and its
    // share of the pooled rows go into that one settlement together.
    const settled = first ? await advancesSettledOn(prisma, advances.map((a) => a.id), first.id) : new Set<string>();
    for (const advance of advances) {
      // Re-read each time: settling one advance rewrites the sheet's rows and moves its version.
      const sheet = await prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: job }, select: { id: true, expenses: true, approvalStatus: true, updatedAt: true } });
      if (!sheet || !isApproved(sheet.approvalStatus)) return out;
      const rows = (sheet.expenses as unknown as SheetRow[]) ?? [];
      const linked = settleableRows(rows, advance);
      const pooled = await pooledShare(prisma, advances, settled, rows, advance.id);
      const lines = [...linked, ...pooled];
      if (!lines.length) continue;
      if (settled.has(advance.id)) {
        out.push({ advanceNo: advance.advanceNo, ok: false, amount: 0, rows: lines.length, reasons: [`${advance.advanceNo} is already settled with this job sheet — reverse that settlement, then approve again to settle these rows with it`] });
        continue;
      }
      const res = await settleFromExpenses(prisma, { advanceId: advance.id, jobSheetId: sheet.id, sheetVersion: sheet.updatedAt.toISOString(), lines, actor, automatic: trigger });
      if (res.ok) settled.add(advance.id);
      out.push(res.ok
        ? { advanceNo: advance.advanceNo, ok: true, amount: fromSatang(res.amountSatang), rows: lines.length, reasons: [] }
        : { advanceNo: advance.advanceNo, ok: false, amount: 0, rows: lines.length, reasons: res.reasons });
    }
  } catch (e) {
    out.push({ advanceNo: "", ok: false, amount: 0, rows: 0, reasons: [`Settling the advance automatically failed: ${String((e as Error).message).slice(0, 200)}`] });
  }
  return out;
}

/** The advances with a live (not reversed) expense settlement of this sheet. */
async function advancesSettledOn(prisma: PrismaClient, advanceIds: readonly string[], sheetId: string): Promise<Set<string>> {
  if (!advanceIds.length) return new Set();
  const entries = await prisma.guideAdvanceEntry.findMany({ where: { advanceId: { in: [...advanceIds] } }, select: { id: true, advanceId: true, type: true, sourceId: true, reversesEntryId: true } });
  const reversed = new Set(entries.map((e) => e.reversesEntryId).filter(Boolean));
  return new Set(entries.filter((e) => e.type === "EXPENSE_SETTLEMENT" && e.sourceId === sheetId && !reversed.has(e.id)).map((e) => e.advanceId));
}

/**
 * This advance's share of the sheet's pooled rows (lib/advances/pool), worked out from the
 * sheet as it stands now: the parts other advances already took are on the rows, and an
 * advance that already settled with this sheet has no room left for more. What each advance
 * may still give is what it holds, less the rows linked to it alone.
 */
async function pooledShare(prisma: PrismaClient, advances: readonly (Parameters<typeof summariesFor>[1][number] & { advanceNo: string; allowedCategories: string[] })[], settled: ReadonlySet<string>, rows: readonly SheetRow[], advanceId: string): Promise<LineRequest[]> {
  if (!rows.some(isPooledRow)) return [];
  const counts = new Map<string, number>();
  for (const r of rows) { const id = financialIdentity(r); counts.set(id, (counts.get(id) ?? 0) + 1); }
  // Two rows that read the same cannot be told apart: left for a person, as settleableRows does.
  const usable = rows.map((r) => ((counts.get(financialIdentity(r)) ?? 0) > 1 ? ({ ...r, advancePool: false } as SheetRow) : r));
  const sums = await summariesFor(prisma, advances);
  const pool: PoolAdvance[] = advances.map((a) => {
    const s = sums.get(a.id);
    const linkedLeft = settleableRows(usable, a).reduce((t, l) => t + Math.round(expenseAmount(usable[l.index]) * 100), 0);
    const ok = !settled.has(a.id) && !!s && s.status !== null && s.driftSatang === 0;
    return { id: a.id, advanceNo: a.advanceNo, allowedCategories: a.allowedCategories, availableSatang: ok ? Math.max(0, s!.outstanding - linkedLeft) : 0 };
  });
  const mine = planPool(usable, pool).byAdvance.get(advanceId) ?? [];
  return mine.map((p) => ({ index: p.index, identity: financialIdentity(rows[p.index]), amountSatang: p.amountSatang }));
}

export type AutoAllocated = { advanceNo: string; ok: boolean; amount: number; left: number; reasons: string[] } | null;

/**
 * Put a confirmed return against the advance the guide said it repays. Only when the return
 * names one — a return with no advance on it is left for a person to allocate. Allocates up
 * to what the advance still holds; anything beyond that is an excess, which is refunded to
 * the guide through its own two-step process and is never allocated away.
 */
export async function autoAllocateReturn(prisma: PrismaClient, receiptId: string, actor: Actor): Promise<AutoAllocated> {
  if (advanceWritesFrozen()) return null;
  if (await accountingWriteRefusal(prisma).catch(() => null)) return null; // unsafe PEAK switches: a person allocates later
  try {
    const receipt = await prisma.guideAdvanceReceipt.findUnique({ where: { id: receiptId } });
    if (!receipt || receipt.status !== "VERIFIED" || !receipt.advanceId) return null;
    const advance = await prisma.guideAdvance.findUnique({ where: { id: receipt.advanceId } });
    if (!advance || advance.reversedAt || advance.guideId !== receipt.guideId) return null;
    const free = receipt.amountSatang - receipt.allocatedSatang - (receipt.refundedSatang ?? 0);
    const summary = (await summariesFor(prisma, [advance])).get(advance.id);
    const outstanding = summary && summary.status !== null && summary.driftSatang === 0 ? summary.outstanding : 0;
    const amountSatang = Math.min(free, outstanding);
    if (!(amountSatang > 0)) return null;
    const res = await allocateReceipt(prisma, { receiptId, allocations: [{ advanceId: advance.id, amount: fromSatang(amountSatang) }], requestKey: `auto-allocate:${receiptId}`, actor, automatic: "return.verify" });
    return res.ok
      ? { advanceNo: advance.advanceNo, ok: true, amount: fromSatang(amountSatang), left: fromSatang(free - amountSatang), reasons: [] }
      : { advanceNo: advance.advanceNo, ok: false, amount: 0, left: fromSatang(free), reasons: res.reasons };
  } catch (e) {
    return { advanceNo: "", ok: false, amount: 0, left: 0, reasons: [`Allocating the return automatically failed: ${String((e as Error).message).slice(0, 200)}`] };
  }
}
