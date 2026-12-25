// Food tours: the food is paid from the company advance (owner, 2026-09-23 and 2026-10-27;
// on approval since 2026-12-04).
//
// The company advances a food-tour guide the food money; after the tour the guide reports what
// the food cost and returns what is left. The operator's approval of the job sheet is the
// person's decision that the food rows are right — so, on that approval, the food rows the
// operator has not given a payer yet are recorded as paid from the job's advance, and the
// advance is allowed to pay for meals (an advance is recorded as "tickets" unless someone ticks
// Meal, which is easy to miss on a food tour). The automatic settlement that follows approval
// (lib/advances/auto) then clears them, and the advance shows what the guide still has to
// return. Nothing is deducted from the guide's pay (owner, 2026-12-04): the guide transfers
// the rest back and it is recorded on Payments › Advances, as before.
//
// China Town food tour — the food cost is ALWAYS from the company advance (owner, 2026-12-25).
// So two things no longer wait for a person:
//   * the guide's own "ค่าอาหาร Food Tour" row reported as their own money — it says that only
//     because no advance was on record yet when they reported — is recorded from the advance too;
//   * recording an advance on the job (trigger "advance.issued") allows meals on it and records
//     the food rows at once, before approval, so the sheet never shows the food as owed to the guide.
// A payer an OPERATOR chose, and the guide's over-the-advance row, are still left alone.
//
// Left for a person, with the reason reported, never forced:
//   * a job with more than one live advance — which one paid is a choice;
//   * food rows that add up to more than the advance still holds — the overspend is the
//     guide's own money and the row has to be split;
//   * a row whose payer someone already chose, a protected row, a fixed guide expense
//     (Water / Bus / Ferry), a review row, or a row in another category.

import type { PrismaClient } from "@prisma/client";
import { isFoodTourId } from "@/lib/bookings";
import { expenseAmount, expenseCategory, FOOD_COST_DESCRIPTION, isApproved, isReviewExpense, type Expense } from "@/lib/jobsheet";
import { effectivePayer } from "@/lib/payer-rules";
import { isProtected, type ProtectedRow } from "@/lib/protected-expense-fields";
import { fixedItemOf } from "@/lib/guide-fixed-expenses";
import { normaliseAllowed } from "./categories";
import { updateAdvanceCategories, type Actor } from "./service";
import { summariesFor } from "./summaries";

export const FOOD_ADVANCE_PURPOSE = "Food advance";
export type FoodTourPrepared = { advanceNo: string | null; rows: number; amount: number; mealAllowed: boolean; reasons: string[] };

type Row = Expense & ProtectedRow & { advanceId?: string | null; paidBySource?: string | null };

/** The rows of a food-tour sheet that approval records as paid from the advance. Pure. */
export function foodRowsToRecord(rows: readonly Row[]): number[] {
  const out: number[] = [];
  rows.forEach((row, i) => {
    if (isReviewExpense(row) || isProtected(row) || fixedItemOf(row)) return;
    if (!(expenseAmount(row) > 0)) return;
    const cat = expenseCategory(row);
    if (cat && cat !== "meal") return;
    const stored = (row.paidBy ?? "").trim().toLowerCase();
    // The guide's one food figure, reported as own money before any advance was on record.
    const guideFoodCost = (row.description ?? "").trim() === FOOD_COST_DESCRIPTION && stored === "guide" && (row.paidBySource ?? "").trim() === "guide";
    if (!guideFoodCost) {
      if (stored && stored !== "advance") return;
      const { basis } = effectivePayer(row);
      if (basis === "OPERATOR" || basis === "GUIDE") return;
    }
    out.push(i);
  });
  return out;
}

/**
 * Called right after a job sheet is first approved, before the advance is settled. Never
 * throws: a failure here must not undo the approval — it is reported and left for a person.
 */
export async function prepareFoodTourAdvance(prisma: PrismaClient, job: { guideId: string; date: string; slotIdx: number }, actor: Actor, trigger: "jobsheet.approve" | "advance.issued" = "jobsheet.approve"): Promise<FoodTourPrepared | null> {
  try {
    const key = { guideId_date_slotIdx: job };
    const sheet = await prisma.jobSheet.findUnique({ where: key, select: { id: true, ref: true, tourId: true, expenses: true, approvalStatus: true, updatedAt: true } });
    if (!sheet || !isFoodTourId(sheet.tourId)) return null;
    // On approval: the sheet just approved. On a new advance: only a sheet not approved yet —
    // an approved one is never rewritten behind the approver's back.
    if (trigger === "jobsheet.approve" ? !isApproved(sheet.approvalStatus) : isApproved(sheet.approvalStatus)) return null;
    const advances = await prisma.guideAdvance.findMany({ where: { guideId: job.guideId, date: job.date, slotIdx: job.slotIdx, reversedAt: null } });
    if (!advances.length) return null;
    // A food tour's advance is food money: with one advance on the job, meals are allowed on it
    // as soon as it is recorded, whatever was ticked.
    if (trigger === "advance.issued" && advances.length === 1 && !normaliseAllowed(advances[0].allowedCategories).includes("meal")) {
      const r = await updateAdvanceCategories(prisma, { advanceId: advances[0].id, allowedCategories: [...normaliseAllowed(advances[0].allowedCategories), "meal"], actor });
      if (r.ok) advances[0] = { ...advances[0], allowedCategories: r.allowedCategories };
    }
    // …and it is not a "Ticket advance" (the label an entrance-only advance gets by default):
    // the voucher and the guide's notice that follow read the purpose.
    if (trigger === "advance.issued" && advances.length === 1 && advances[0].purpose === "Ticket advance") {
      await prisma.guideAdvance.updateMany({ where: { id: advances[0].id, purpose: "Ticket advance" }, data: { purpose: FOOD_ADVANCE_PURPOSE } });
      advances[0] = { ...advances[0], purpose: FOOD_ADVANCE_PURPOSE };
    }
    const rows = ((sheet.expenses as unknown as Row[]) ?? []).map((r) => ({ ...r }));
    const picked = foodRowsToRecord(rows);
    if (!picked.length) return null;
    const result: FoodTourPrepared = { advanceNo: null, rows: 0, amount: 0, mealAllowed: false, reasons: [] };
    if (advances.length > 1) {
      result.reasons.push(`This food tour has ${advances.length} advances — choose which one paid each food row`);
      return result;
    }
    const advance = advances[0];
    result.advanceNo = advance.advanceNo;
    const s = (await summariesFor(prisma, [advance])).get(advance.id);
    const amountSatang = picked.reduce((n, i) => n + Math.round(expenseAmount(rows[i]) * 100), 0);
    if (!s || s.status === null || s.driftSatang !== 0) {
      result.reasons.push(`${advance.advanceNo}'s ledger needs checking first — the food rows were left as they are`);
      return result;
    }
    if (amountSatang > s.outstanding) {
      result.reasons.push(`The food rows come to ฿${(amountSatang / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} but ${advance.advanceNo} holds ฿${(s.outstanding / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} — split the food into the part paid from the advance and the guide's own money`);
      return result;
    }
    // The advance may pay for meals: a food tour's advance is food money.
    if (!normaliseAllowed(advance.allowedCategories).includes("meal")) {
      const r = await updateAdvanceCategories(prisma, { advanceId: advance.id, allowedCategories: [...normaliseAllowed(advance.allowedCategories), "meal"], actor });
      if (!r.ok) { result.reasons.push(...r.reasons); return result; }
      result.mealAllowed = true;
    }
    const at = new Date().toISOString();
    for (const i of picked) {
      rows[i] = { ...rows[i], ...(expenseCategory(rows[i]) ? {} : { expenseType: "meal" }), paidBy: "advance", paidBySource: "operator",
        paidByBy: actor.actorId ?? undefined, paidByAt: at, advanceId: advance.id } as Row;
    }
    // Only over the version just read: a save in between wins, and this is left undone.
    const moved = await prisma.jobSheet.updateMany({ where: { id: sheet.id, updatedAt: sheet.updatedAt }, data: { expenses: rows as object } });
    if (!moved.count) { result.reasons.push("The job sheet changed meanwhile — set the food rows' payer on the sheet"); return result; }
    result.rows = picked.length;
    result.amount = amountSatang / 100;
    await prisma.auditLog.create({ data: { actorId: actor.actorId, actorRole: actor.actorRole, action: "jobsheet.food_rows_from_advance", entityType: "JobSheet", entityId: sheet.id,
      detail: { ref: sheet.ref, advanceNo: advance.advanceNo, trigger, mealAllowed: result.mealAllowed,
        rows: picked.map((i) => ({ rowId: rows[i].rowId ?? null, description: rows[i].description ?? "", amount: expenseAmount(rows[i]) })), amount: result.amount } } });
    return result;
  } catch (e) {
    return { advanceNo: null, rows: 0, amount: 0, mealAllowed: false, reasons: [`Recording the food rows from the advance failed: ${String((e as Error).message).slice(0, 200)}`] };
  }
}

/** After an advance is recorded: if its job is a food tour, the food is paid from it. Never throws. */
export async function foodTourAdvanceIssued(prisma: PrismaClient, advanceId: string, actor: Actor): Promise<FoodTourPrepared | null> {
  try {
    const a = await prisma.guideAdvance.findUnique({ where: { id: advanceId }, select: { guideId: true, date: true, slotIdx: true } });
    if (!a || !a.date || a.slotIdx == null) return null;
    return await prepareFoodTourAdvance(prisma, { guideId: a.guideId, date: a.date, slotIdx: a.slotIdx }, actor, "advance.issued");
  } catch { return null; }
}
