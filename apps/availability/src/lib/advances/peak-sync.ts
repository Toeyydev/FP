import { Prisma, type PrismaClient } from "@prisma/client";
import { logSync, markPosted } from "@/lib/advances/peak-sync-record";
import { createDailyJournal, sanitizePeakError } from "@/lib/peak-api";
import { advanceJournal, type AdvancePeakConfig, type JournalSource } from "./peak-journal";
import { advanceWritesFrozen, existingPeakLinksEnabled } from "./freeze";
import { localSwitches, readServiceReport, workerMayPost } from "@/lib/peak-switches";
import { amountsByAccount, expenseAccountsFrom, settlementLines } from "./expense-accounts";
import { overlappingSettlements } from "./settlement";

// Explicit configuration is shared by web and worker. Never infer bank IDs or journal
// type numbers from a label. Only the deployment owner can enable automatic posting.
export function advancePeakConfig(): AdvancePeakConfig {
  const raw = process.env.PEAK_ADVANCE_CONFIG;
  if (!raw) throw new Error("Configure the advance account, bank subaccount and journal books before syncing");
  return JSON.parse(raw) as AdvancePeakConfig;
}

/** The configuration a journal is built from: the deployment's accounts, plus each category's account from the saved chart. */
export async function advancePeakConfigWithChart(db: Pick<PrismaClient, "peakAccountMapping">): Promise<AdvancePeakConfig> {
  const config = advancePeakConfig();
  config.expenseAccounts = expenseAccountsFrom(await db.peakAccountMapping.findMany({ where: { isActive: true } }));
  return config;
}

/**
 * What a movement's journal is built from — and every reason it may not be posted, as a
 * thrown error. Reads only. The sender calls it after claiming an item; the account journal
 * preview (lib/advances/account-journal) calls it to say what WOULD be posted, and why not.
 */
export async function journalSourceFor(db: PrismaClient, kind: string, id: string, config: AdvancePeakConfig): Promise<JournalSource> {
  return sourceFor(db, kind, id, config);
}

async function sourceFor(db: PrismaClient, kind: string, id: string, config: AdvancePeakConfig): Promise<JournalSource> {
  let source: Omit<JournalSource, "guideContactId">;
  let guideId: string;
  if (kind === "ADVANCE") {
    const a = await db.guideAdvance.findUniqueOrThrow({ where: { id } });
    if (a.reversedAt) throw new Error("Advance was reversed");
    if (a.peakRef || a.peakDocumentNo) throw new Error("An existing PEAK reference needs reconciliation; do not post again");
    if (!a.txRef) throw new Error("Add the bank transaction reference before syncing");
    if (await db.guideAdvance.count({ where: { txRef: a.txRef } }) !== 1) throw new Error("Duplicate advance bank reference; reconcile before syncing");
    if (a.bankAccount !== config.bankAccountSubId) throw new Error("Confirm the advance bank account before syncing");
    if (a.method !== "bank") throw new Error("Only bank transfers are configured for automatic sync");
    guideId = a.guideId;
    source = { kind, amountSatang: a.amountSatang, date: a.advanceDate, reference: a.advanceNo, jobNo: a.jobNo ?? "", slipUrl: a.slipUrl };
  } else if (kind === "RETURN") {
    const r = await db.guideAdvanceReceipt.findUniqueOrThrow({ where: { id }, include: { entries: { where: { type: "RETURN_ALLOCATION", reversedByEntryId: null }, include: { advance: true } } } });
    if (r.peakDocumentNo) throw new Error("An existing PEAK reference needs reconciliation; do not post again");
    if (r.status !== "VERIFIED" || r.method !== "bank") throw new Error("Confirm the bank return before syncing");
    if ((r.refundedSatang ?? 0) > 0) throw new Error("Part of this return was refunded to the guide — how that is booked is an accountant decision; link the PEAK document by hand");
    if (r.allocatedSatang !== r.amountSatang) throw new Error("Allocate this return to its Job No. before syncing");
    if (!r.bankRef || await db.guideAdvanceReceipt.count({ where: { bankRef: r.bankRef } }) !== 1) throw new Error("Missing or duplicate return bank reference");
    if (r.entries.some(e => !e.advance.peakDocumentNo && !e.advance.peakRef)) throw new Error("Sync or reconcile the original advances first");
    const jobs = [...new Set(r.entries.map(e => e.advance.jobNo).filter((x): x is string => !!x))];
    if (!jobs.length || r.entries.some(e => !e.advance.jobNo)) throw new Error("Return allocations need a Job No.");
    // A single configured bank must be stated on receipts; ambiguous accounts block.
    if (r.bankAccount !== config.bankAccountSubId) throw new Error("Confirm the return's PEAK bank subaccount before syncing");
    guideId = r.guideId;
    source = { kind, amountSatang: r.amountSatang, date: r.receivedDate, reference: r.receiptNo, jobNo: jobs.join(", "), slipUrl: r.slipUrl };
  } else if (kind === "EXPENSE") {
    const e = await db.guideAdvanceEntry.findUniqueOrThrow({ where: { id }, include: { advance: true } });
    if (e.type !== "EXPENSE_SETTLEMENT" || e.reversedByEntryId || e.peakDocumentNo) throw new Error("Expense settlement is reversed or already has a PEAK reference");
    const issued = await db.advancePeakSync.findUnique({ where: { id: `ADVANCE:${e.advanceId}` } });
    if (issued?.status !== "POSTED" && !e.advance.peakDocumentNo && !e.advance.peakRef) throw new Error("Sync or reconcile the original advance first");
    const sheet = await db.jobSheet.findUniqueOrThrow({ where: { id: e.sourceId } });
    if (sheet.approvalStatus !== "APPROVED") throw new Error("Job sheet must remain approved before posting");
    // A job settled by several advances (its transfers as one pot), or by one advance more than
    // once, posts one journal per settlement — so long as no row is claimed twice across them.
    const siblings = await db.guideAdvanceEntry.findMany({ where: { sourceType: e.sourceType, sourceId: e.sourceId, type: "EXPENSE_SETTLEMENT", reversedByEntryId: null }, select: { id: true, snapshot: true } });
    const overlap = overlappingSettlements(siblings);
    if (overlap) throw new Error(overlap);
    // The settlement's explicit lines are the only amounts (lib/advances/expense-accounts);
    // the older `rows` copy is never posted, and each line books to its category's mapped account.
    const lines = settlementLines(e, e.advance);
    if (!lines.ok) throw new Error(lines.reasons.join("; "));
    const mapped = amountsByAccount(lines.lines, config.expenseAccounts);
    if (!mapped.ok) throw new Error(mapped.reasons.join("; "));
    guideId = e.advance.guideId;
    source = { kind, amountSatang: e.amountSatang, date: e.effectiveDate, reference: `FOLK-SET-${e.id}`, jobNo: e.jobNo ?? "",
      expenses: lines.lines.map((l) => ({ description: l.description, amount: l.amountSatang / 100, category: l.category, peakAccountCode: config.expenseAccounts[l.category] })) };
  } else throw new Error("Unsupported advance event");
  const guide = await db.user.findUnique({ where: { guideId }, select: { peakContactId: true } });
  return { ...source, guideId, guideContactId: guide?.peakContactId ?? "" };
}

/** How long a locally blocked item waits before it is looked at again: 5, 10, 20, 40, then 60 minutes. */
export function blockedRetryDelayMs(attempt: number): number {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  return Math.min(60, 5 * 2 ** Math.min(n - 1, 4)) * 60_000;
}

/** Atomic claims plus an immutable payload. A timeout or process death never retries a POST. */
export async function syncAdvanceBatch(db: PrismaClient, post = createDailyJournal): Promise<number> {
  // Three ways to be off, and reconciliation is one of them: while an admin is
  // matching old movements to documents PEAK already holds, nothing may be sent.
  if (process.env.PEAK_ADVANCE_AUTO_SYNC !== "1" || advanceWritesFrozen() || existingPeakLinksEnabled()) return 0;
  // And across services (lib/peak-switches): an FP that is linking, or that holds other
  // switches, stops this sender — its own environment is only half the picture.
  const may = workerMayPost(localSwitches(), await readServiceReport(db, "FP"), Date.now());
  if (!may.ok) return 0;
  let config: AdvancePeakConfig;
  try { config = advancePeakConfig(); } catch { return 0; }
  // An advance may fund entrance / meal / transport / other (owner 2026-10-01). Each
  // category books to its account in the saved chart; an unmapped one blocks the item.
  config.expenseAccounts = expenseAccountsFrom(await db.peakAccountMapping.findMany({ where: { isActive: true } }));
  // A crashed sender may have created a document. Human reconciliation is mandatory.
  const stale = await db.advancePeakSync.findMany({ where: { status: "SENDING", updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } }, select: { id: true } });
  for (const s of stale) {
    const moved = await db.advancePeakSync.updateMany({ where: { id: s.id, status: "SENDING" }, data: { status: "UNCERTAIN", error: "Sender interrupted; check PEAK before any further action" } });
    if (moved.count) await logSync(db, s.id, "advance.peak.attempt", { to: "UNCERTAIN", error: "Sender interrupted" });
  }
  const queue = await db.advancePeakSync.findMany({ where: { status: { in: ["PENDING", "BLOCKED"] }, nextAttemptAt: { lte: new Date() } }, orderBy: { createdAt: "asc" }, take: 10 });
  let done = 0;
  for (const row of queue) {
    // Claim BEFORE reading the source: the DB reversal trigger sees SENDING and refuses.
    const claim = await db.advancePeakSync.updateMany({ where: { id: row.id, status: row.status, updatedAt: row.updatedAt }, data: { status: "SENDING", attempts: { increment: 1 }, error: null } });
    if (!claim.count) continue;
    // Someone recorded an existing PEAK document for this event. Close the item
    // against that document instead of creating a second one. Checked after the
    // claim, so a link written while this row was being claimed still wins.
    const linked = await db.advancePeakDocumentLink?.findUnique?.({ where: { kind_sourceId: { kind: row.kind, sourceId: row.sourceId } } });
    if (linked) {
      await db.advancePeakSync.update({ where: { id: row.id }, data: { status: "POSTED", documentNo: linked.documentNo, documentId: linked.documentId, error: null } });
      await logSync(db, row.id, "advance.peak.attempt", { to: "POSTED", documentNo: linked.documentNo, via: "existing link" });
      continue;
    }
    let payload;
    try {
      payload = advanceJournal(await sourceFor(db, row.kind, row.sourceId, config), config);
      await db.advancePeakSync.update({ where: { id: row.id }, data: { payload: payload as unknown as Prisma.InputJsonValue } });
    } catch (e) {
      // Nothing was sent: the item waits for a PERSON (allocate the return, map the contact…).
      // Asking again every five minutes forever fixes nothing and buries the history — one
      // stuck return wrote ~4,900 identical entries in a month. So the wait grows to an hour,
      // and the history gets an entry only when the reason changes. Retry on Payments →
      // Advances still sends at once.
      const error = sanitizePeakError(e);
      await db.advancePeakSync.update({ where: { id: row.id }, data: { status: "BLOCKED", error, nextAttemptAt: new Date(Date.now() + blockedRetryDelayMs(row.attempts + 1)) } });
      if (error !== (row.error ?? null)) await logSync(db, row.id, "advance.peak.attempt", { to: "BLOCKED", error, attempt: row.attempts + 1 });
      continue;
    }
    try {
      const result = await post(payload);
      if (!result.ok || !result.id || !result.code) {
        const to = result.uncertain || result.ok ? "UNCERTAIN" : "BLOCKED", error = result.desc ?? "No confirmed document returned";
        await db.advancePeakSync.update({ where: { id: row.id }, data: { status: to, error, nextAttemptAt: new Date(Date.now() + 5 * 60_000) } });
        await logSync(db, row.id, "advance.peak.attempt", { to, error, attempt: row.attempts + 1 });
        continue;
      }
      // Shared with "Found in PEAK" (lib/advances/peak-sync-record), so both stamp the same.
      const posted = await db.$transaction((tx) => markPosted(tx, row, "SENDING", { id: result.id!, code: result.code!, reference: payload.reference }));
      if (!posted) throw new Error("Item left SENDING while PEAK answered");
      await logSync(db, row.id, "advance.peak.attempt", { to: "POSTED", documentNo: result.code, attempt: row.attempts + 1 });
      done++;
    } catch {
      // Includes a successful PEAK POST followed by a failed local save.
      await db.advancePeakSync.update({ where: { id: row.id }, data: { status: "UNCERTAIN", error: "PEAK outcome needs reconciliation; automatic resend stopped" } }).catch(() => {});
      await logSync(db, row.id, "advance.peak.attempt", { to: "UNCERTAIN", error: "PEAK outcome needs reconciliation", attempt: row.attempts + 1 });
    }
  }
  return done;
}

export async function advanceSyncStates(db: PrismaClient, ids: string[]) {
  // Some read-only renderers and tests use a deliberately small Prisma facade.
  // Missing sync metadata must not stop the underlying ledger from rendering.
  if (!ids.length || !db.advancePeakSync?.findMany) return new Map<string, { status: string; documentNo: string | null; error: string | null }>();
  const rows = await db.advancePeakSync.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, documentNo: true, error: true } });
  return new Map(rows.map(r => [r.id, { status: r.status, documentNo: r.documentNo, error: r.error }]));
}
