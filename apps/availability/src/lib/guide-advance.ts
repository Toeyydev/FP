import { prisma } from "@/lib/db";
import { evidenceName } from "@/lib/evidence-name";
import { audit } from "@/lib/audit";
import { recordReceipt } from "@/lib/advances/service";
import { notifyGuide, notifyOps } from "@/lib/booking-import";
import { type AdvanceStatus } from "@/lib/advance";
import { guideStatus, summariesFor } from "@/lib/advances/summaries";
import { uploadSlip, type SlipFile } from "@/lib/advance-slip";
import { thb } from "@/lib/jobsheet";
import { bangkokToday } from "@/lib/guide-schedule";
import type { Expense } from "@/lib/jobsheet";
import { autoAllocateReturn } from "@/lib/advances/auto";

/**
 * What a guide still owes on money the company advanced them for one job.
 *
 * The company pays customer tickets by handing the guide money up front;
 * afterwards the guide reports the ticket cost and returns the rest. Until
 * now only an operator could see that balance — the guide could record a return
 * (POST /api/jobsheet/advance) without being able to find out how much was left.
 *
 * The arithmetic is not repeated here: `advanceSummary` (via lib/advances/summaries) from
 * lib/advance are the same functions the operator's job sheet and the printed PDF
 * use, so the app can never quietly disagree with them about money.
 */

/** One cash movement, trimmed to what a guide needs to recognise it. */
export type AdvanceMovement = {
  id: string;
  amount: number;
  at: Date | null; // null for a guide: no transfer dates (lib/advances/guide-card)
  method: string;
  txRef: string | null;
  note: string | null;
  /** Drive link to the transfer slip, when one was attached. */
  slip: string | null;
};

export type GuideAdvanceSummary = {
  date: string;
  slotIdx: number;
  totalAdvancePaid: number;
  /** Ticket costs already settled against the advance ledger. */
  usedFromAdvance: number;
  /** Money the guide sent back: returns the ledger has counted, plus money still being checked (up to what is owed). */
  totalReturned: number;
  /** Returns the ledger has counted against this job's advances. */
  totalReturnedConfirmed: number;
  /** Settled by deductions from the guide's payments. */
  deductedFromPayments: number;
  /**
   * What the guide should STILL transfer. The phone app shows this field as "To return" and
   * offers it as "Send back", so it is net of money they already sent that is being checked:
   * a guide is never asked for the same money twice. Equals stillToReturn.
   */
  outstanding: number;
  /** The ledger balance on this job: advanced less everything the ledger has settled. */
  ledgerOutstanding: number;
  /**
   * Money the guide already sent back that is not counted yet (claims being checked, and
   * confirmed money not yet allocated). A receipt is a transfer, not a job, so this is the
   * guide's whole pending amount.
   */
  pendingReturns: number;
  /** ledgerOutstanding less pendingReturns, never below 0. */
  stillToReturn: number;
  status: AdvanceStatus;
  /** The expense categories the company's advances on this job may pay for (each
   *  advance's allowedCategories, together). The app marks those lines as paid from
   *  the advance to begin with; the guide can still change them. */
  categories: string[];
  advances: AdvanceMovement[];
  returns: AdvanceMovement[];
};

export async function guideAdvanceSummary(
  guideId: string,
  date: string,
  slotIdx: number,
  nowMs: number = Date.now(),
): Promise<GuideAdvanceSummary> {
  const where = { guideId, date, slotIdx };
  // Phase 3: the balance comes from the LEDGER, not from adding rows up again. An
  // expense tagged "from the advance" is a proposal until an operator settles it, and
  // money the guide sent back settles nothing until it is confirmed and allocated — so
  // the old formula (advances − tagged expenses − returns) would now overstate what has
  // been cleared. lib/advances is the single source for both numbers.
  const [advances, checkins] = await Promise.all([
    prisma.guideAdvance.findMany({
      where, orderBy: { advanceDate: "asc" },
      select: { id: true, advanceNo: true, guideId: true, date: true, slotIdx: true, amountSatang: true, settledSatang: true, advanceDate: true, paidAt: true, method: true, txRef: true, note: true, slipUrl: true, reversedAt: true, allowedCategories: true },
    }),
    prisma.checkin.count({ where }),
  ]);
  const live = advances.filter((a) => !a.reversedAt);
  const [entries, receipts] = await Promise.all([
    live.length ? prisma.guideAdvanceEntry.findMany({ where: { advanceId: { in: live.map((a) => a.id) }, reversedByEntryId: null, type: { not: "REVERSAL" } }, select: { type: true, amountSatang: true } }) : Promise.resolve([]),
    // This job's returns only (Phase 1C): linked to its job sheet or one of its advances.
    prisma.guideAdvanceReceipt.findMany({
      where: { guideId, status: { in: ["CLAIMED", "VERIFIED"] }, OR: [{ advanceId: { in: advances.map((a) => a.id) } }, { jobSheet: { guideId, date, slotIdx } }] },
      orderBy: { receivedDate: "asc" },
      select: { id: true, receiptNo: true, amountSatang: true, allocatedSatang: true, status: true, receivedDate: true, createdAt: true, method: true, bankRef: true, note: true, slipUrl: true },
    }),
  ]);

  void entries; // the figures below come from the ledger through advanceSummary (lib/advances/summaries)
  const summaries = [...(await summariesFor(prisma, live)).values()];
  const satang = (f: (s: (typeof summaries)[number]) => number) => summaries.reduce((t, s) => t + f(s), 0);
  const totals = {
    totalAdvancePaid: satang((s) => s.issued) / 100,
    usedFromAdvance: satang((s) => s.used) / 100,
    totalReturned: satang((s) => s.returned) / 100,
    outstanding: satang((s) => s.outstanding) / 100,
  };
  const tourCompleted = date < bangkokToday(nowMs) || checkins > 0;
  const pendingSatang = receipts.reduce((s, r) => s + (r.status === "CLAIMED" ? r.amountSatang : r.amountSatang - r.allocatedSatang), 0);
  const outstandingSatang = satang((s) => s.outstanding);
  const stillSatang = Math.max(0, outstandingSatang - pendingSatang);
  const returnedSatang = satang((s) => s.returned);

  return {
    date,
    slotIdx,
    totalAdvancePaid: totals.totalAdvancePaid,
    usedFromAdvance: totals.usedFromAdvance,
    totalReturned: (returnedSatang + Math.min(pendingSatang, outstandingSatang)) / 100,
    totalReturnedConfirmed: returnedSatang / 100,
    deductedFromPayments: satang((s) => s.deducted) / 100,
    outstanding: stillSatang / 100,
    ledgerOutstanding: outstandingSatang / 100,
    pendingReturns: pendingSatang / 100,
    stillToReturn: stillSatang / 100,
    // The status follows the LEDGER: a balance covered only by money still being checked is
    // not settled yet.
    status: guideStatus(summaries, tourCompleted, live.length > 0),
    categories: [...new Set(live.flatMap((a) => a.allowedCategories ?? []))],
    // Owner 2026-11-11: a guide sees the amount and that it was transferred, never the ADV
    // number, transfer date, bank reference, slip or note (lib/advances/guide-card). The keys
    // stay, empty, so the app's existing parser keeps working.
    advances: live.map((a) => ({ id: a.id, amount: a.amountSatang / 100, at: null, method: a.method, txRef: null, note: null, slip: null })),
    // Money the guide has sent back, whatever it has been put against yet. A CLAIMED one
    // is shown as waiting on purpose: it is a claim until someone checks the bank.
    returns: receipts.map((r) => ({
      id: r.id, amount: r.amountSatang / 100, at: null, method: r.method, txRef: null,
      note: r.status === "CLAIMED" ? "waiting to be checked" : "received",
      slip: null,
    })),
  };
}

export type ReturnResult =
  | { ok: true; id: string; slip: string | null }
  | { ok: false; status: number; error: string; hint?: string };

/**
 * The guide sends back what they didn't spend.
 *
 * A return is a cash movement, never a negative expense: it lands in its own table
 * and settles against the advance (see lib/advance). Both the web job sheet and
 * FolkOPS Mobile record one through here, so a return filed from a phone is the
 * same row, with its slip in the same Drive folder, as one typed by an operator.
 */
/** The Bangkok calendar date of a moment — when the money actually reached the bank. */
const bangkokDate = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

export async function recordAdvanceReturn(o: {
  bankAccount?: string | null;
  guideId: string;
  date: string;
  slotIdx: number;
  amount: number;
  at?: Date;
  method?: string;
  txRef?: string | null;
  note?: string | null;
  /** Settle against one particular advance, when the guide says which. */
  advanceId?: string | null;
  slipFile?: SlipFile | null;
  actorId: string | null;
  actorRole: string | null;
  /** False when an operator is recording it on the guide's behalf. */
  byGuide: boolean;
  /** The operator states they have seen the money in the company account. */
  confirmedArrived?: boolean;
}): Promise<ReturnResult> {
  const { guideId, date, slotIdx, amount } = o;
  const where = { guideId, date, slotIdx };
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, status: 400, error: "bad-amount", hint: "Enter a positive amount in baht." };

  const sheet = await prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: where }, select: { id: true, ref: true } });
  if (!sheet) return { ok: false, status: 404, error: "no-sheet", hint: "The operator has not saved this job sheet yet." };
  if (!sheet.ref) return { ok: false, status: 400, error: "no-job-no", hint: "Ask the operator to assign a Job No. before returning advance money." };

  // Accidental double-submit guard: the same amount on this job within the last
  // minute is almost certainly the same press twice.
  const dup = await prisma.guideAdvanceReceipt.findFirst({ where: { guideId, amountSatang: Math.round(amount * 100), createdAt: { gte: new Date(Date.now() - 60_000) } } });
  if (dup) return { ok: false, status: 409, error: "duplicate", hint: "That amount was just recorded — check before sending it again." };

  if (o.advanceId && !(await prisma.guideAdvance.findFirst({ where: { id: o.advanceId, ...where } }))) {
    return { ok: false, status: 400, error: "bad-advance" };
  }

  let slip: { url: string; fileId: string } | null = null;
  if (o.slipFile && typeof o.slipFile.arrayBuffer === "function" && (o.slipFile.size ?? 0) > 0) {
    const gUser = await prisma.user.findUnique({ where: { guideId }, select: { displayName: true, fullName: true } });
    const guideName = gUser?.fullName || gUser?.displayName || guideId;
    // Job No. first, the same as every other Drive file of this job (lib/evidence-name).
    const name = evidenceName({ jobs: [sheet.ref], what: "advance return slip", guide: guideName, date, amount, refs: [o.txRef, guideId] });
    const up = await uploadSlip(o.actorId ?? undefined, o.slipFile, name, date, { ref: sheet.ref, date });
    if ("error" in up) return { ok: false, status: up.status, error: up.error };
    slip = up;
  }

  // Phase 3: money coming back is a receipt on the guide's ledger, not a row keyed to
  // one job. It settles nothing until an operator confirms it arrived and allocates it
  // to an advance — so a return typed here can no longer quietly change a balance.
  const at = o.at ?? new Date();
  const receipt = await recordReceipt(prisma, {
    guideId, receivedDate: bangkokDate(at), amount, byGuide: o.byGuide, confirmedArrived: !o.byGuide && !!o.confirmedArrived, today: bangkokToday(Date.now()),
    bankAccount: o.bankAccount ?? null, bankRef: o.txRef ?? null, method: o.method || "bank",
    // What the money is for: this job, and the advance the guide named, or the job's only live
    // advance. A guide's claim allocates nothing; a confirmed return is allocated below.
    note: o.note?.trim() || null,
    jobSheetId: sheet.id,
    advanceId: o.advanceId ?? (await soleLiveAdvance(where)),
    slipUrl: slip?.url ?? null, slipFileId: slip?.fileId ?? null,
    actor: { actorId: o.actorId, actorRole: o.actorRole },
  });
  if (!receipt.ok) return { ok: false, status: receipt.status, error: "not-allowed", hint: receipt.reasons.join(" · ") };
  const row = { id: receipt.receipt.id };
  // Recorded by an operator as already in the bank, it is confirmed now and never passes
  // Verify — so it goes against the advance it names here, exactly as a verified return does
  // (lib/advances/auto: capped at what the advance holds; an excess stays for a person).
  // Left unallocated, its PEAK journal stayed blocked (FOLK-ADR-202611-002, 7 Dec 2026).
  if (receipt.receipt.status === "VERIFIED") {
    await autoAllocateReturn(prisma, row.id, { actorId: o.actorId, actorRole: o.actorRole }, "return.recorded");
  }

  // Close the loop: a guide-recorded return asks an operator to verify the transfer
  // arrived; an operator-recorded one tells the guide it was received.
  if (o.byGuide) {
    await notifyOps(`${guideId} recorded returning ${thb(amount)} of the ${date} tour advance${slip ? " (slip attached)" : ""}. Check the transfer arrived, then review the settlement on the job sheet.`, "Guide returned advance money", `${guideId} · ${date} · ${thb(amount)}`, { date });
  } else {
    await notifyGuide(guideId, `Your advance return of ${thb(amount)} for the ${date} tour was recorded and is being checked against the company bank account. Thank you!`, "Advance return recorded", `${date} · ${thb(amount)} returned`);
  }

  return { ok: true, id: row.id, slip: slip?.url ?? null };
}


/** The job's advance when there is exactly one live one — what a return on that job is plainly for. */
async function soleLiveAdvance(job: { guideId: string; date: string; slotIdx: number }): Promise<string | null> {
  const live = await prisma.guideAdvance.findMany({ where: { ...job, reversedAt: null }, select: { id: true }, take: 2 });
  return live.length === 1 ? live[0].id : null;
}
