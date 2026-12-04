// Settling a company advance with the expenses it paid for — the rules, pure.
//
// Phase 1B (owner policy 2026-10-01). A settlement names the exact job-sheet rows it covers,
// and the server works out the amount from those rows. Each row must be:
//   * on the advance's OWN job (guide, date and departure — not just the same guide)
//   * paid by Company Advance, confirmed by a person (lib/payer-rules effectivePayer)
//   * linked to THIS advance (the server-owned `advanceId`, lib/advances/categories)
//   * in a category the advance may pay for
//   * worth more than nothing, and not already in a live settlement
// A row is named by its index AND its financial identity (lib/protected-expense-fields): the
// index alone would follow the position if the sheet were reordered, and two rows that read
// the same cannot be told apart — that is refused (DUPLICATE_IDENTITY), never guessed.
//
// Once settled, each row carries `advanceSettlement` — a server-owned marker that makes it a
// protected row everywhere protected rows are honoured (the job-sheet save merge, the booking
// reconciliation, the historical-evidence admin path), so its amount, payer, category and
// link cannot change until the settlement is reversed.
import { createHash } from "node:crypto";
import { expenseAmount, expenseCategory, isReviewExpense, type Expense } from "@/lib/jobsheet";
import { effectivePayer, type PayerRow } from "@/lib/payer-rules";
import { financialIdentity, type ProtectedRow } from "@/lib/protected-expense-fields";
import { categoryAllowed, type LinkableAdvance } from "@/lib/advances/categories";
import { isPooledRow, partsOf, remainingSatang, type SettledMarker, type SettledPart } from "@/lib/advances/pool";

export type { SettledMarker, SettledPart };
export type SheetRow = Expense & PayerRow & ProtectedRow & {
  advanceId?: string | null; advanceSettlement?: SettledMarker | null;
  /** Paid from the job's pot of advances (lib/advances/pool), and the parts already settled. */
  advancePool?: boolean | null; advanceSettlementParts?: SettledPart[] | null;
};
/**
 * A row to settle. `amountSatang` is set for a pooled row only: this advance's part of it
 * (lib/advances/pool planPool). A linked row is always settled whole.
 */
export type LineRequest = { index: number; identity: string; amountSatang?: number };
/** One settled row — or one advance's part of a pooled row (`pooled`) — as the ledger entry's snapshot records it. */
export type SnapshotLine = { index: number; identity: string; category: string; amountSatang: number; advanceId: string; description: string; pooled?: true; rowAmountSatang?: number };

const satang = (baht: number) => Math.round(baht * 100);

/**
 * The idempotency key of a settlement: the same rows, of the same version of the same sheet,
 * against the same advance, are the same request — a double click, a second tab or a retry
 * after a timeout replays the first result instead of writing again. A different selection,
 * or a sheet that has moved on, is a different request.
 */
export function settlementRequestKey(advanceId: string, jobSheetId: string, sheetVersion: string, identities: readonly string[]): string {
  const hash = createHash("sha256").update([...identities].sort().join("\n")).digest("hex").slice(0, 32);
  return `settle:${advanceId}:${jobSheetId}:${new Date(sheetVersion).toISOString()}:${hash}`;
}

export type LineCheck =
  | { ok: true; lines: SnapshotLine[]; amountSatang: number }
  | { ok: false; reasons: string[]; duplicate: boolean };

/** Validate the requested rows against the sheet as it stands. All or nothing: one bad line refuses the lot. */
export function checkSettlementLines(rows: readonly SheetRow[], requested: readonly LineRequest[], advance: LinkableAdvance & { advanceNo: string }): LineCheck {
  const reasons: string[] = [];
  if (!requested.length) return { ok: false, reasons: ["Choose the expense rows this advance paid for"], duplicate: false };
  const seen = new Set<number>();
  const counts = new Map<string, number>();
  for (const r of rows) { const id = financialIdentity(r); counts.set(id, (counts.get(id) ?? 0) + 1); }
  const lines: SnapshotLine[] = [];
  let duplicate = false;
  for (const req of requested) {
    const n = `Row ${req.index + 1}`;
    if (seen.has(req.index)) { reasons.push(`${n} is listed twice`); continue; }
    seen.add(req.index);
    const row = rows[req.index];
    if (!row) { reasons.push(`${n} is no longer on the sheet — reload it`); continue; }
    const identity = financialIdentity(row);
    const what = `${n} "${(row.description ?? "").trim() || "expense"}"`;
    if (identity !== req.identity) { reasons.push(`${what} has changed since you opened the sheet — reload it`); continue; }
    if ((counts.get(identity) ?? 0) > 1) {
      duplicate = true;
      reasons.push(`${what}: DUPLICATE_IDENTITY — another row reads exactly the same, so nothing can tell which one the advance paid for. Make the rows say what each one is for.`);
      continue;
    }
    if (isReviewExpense(row)) { reasons.push(`${what} is a review reward, not an expense`); continue; }
    const { payer, basis } = effectivePayer(row);
    if (payer !== "GUIDE_ADVANCE" || (basis !== "OPERATOR" && basis !== "GUIDE")) { reasons.push(`${what}: its payer is not Company Advance confirmed by a person`); continue; }
    // A part of a pooled row (lib/advances/pool): paid from the job's pot, so it names no one
    // advance; this advance must be allowed to pay for it, and take no more than is left.
    if (req.amountSatang != null) {
      if (!isPooledRow(row)) { reasons.push(`${what} is not paid from the job's advances together — it is settled whole against its own advance`); continue; }
      if (!categoryAllowed(advance, row)) { reasons.push(`${what}: ${advance.advanceNo} may not pay for ${expenseCategory(row) ?? "uncategorised"} costs`); continue; }
      if (partsOf(row).some((p) => p.advanceId === advance.id)) { reasons.push(`${what} already has a part settled against ${advance.advanceNo}`); continue; }
      const left = remainingSatang(row);
      if (!Number.isSafeInteger(req.amountSatang) || req.amountSatang <= 0 || req.amountSatang > left) {
        reasons.push(`${what}: ${(req.amountSatang / 100).toLocaleString()} is not a part of what is left of it (${(left / 100).toLocaleString()})`);
        continue;
      }
      lines.push({ index: req.index, identity, category: expenseCategory(row)!, amountSatang: req.amountSatang, advanceId: advance.id, description: (row.description ?? "").trim(), pooled: true, rowAmountSatang: Math.round(expenseAmount(row) * 100) });
      continue;
    }
    if ((row.advanceId ?? "") !== advance.id) {
      reasons.push(row.advanceId ? `${what} is linked to another advance` : `${what} is not linked to ${advance.advanceNo} — confirm its payer as Company Advance on the job sheet first`);
      continue;
    }
    if (!categoryAllowed(advance, row)) { reasons.push(`${what}: ${advance.advanceNo} may not pay for ${expenseCategory(row) ?? "uncategorised"} costs`); continue; }
    const amountSatang = satang(expenseAmount(row));
    if (!(amountSatang > 0)) { reasons.push(`${what} has no amount`); continue; }
    if (row.advanceSettlement) { reasons.push(`${what} is already settled against ${row.advanceSettlement.advanceNo}`); continue; }
    lines.push({ index: req.index, identity, category: expenseCategory(row)!, amountSatang, advanceId: advance.id, description: (row.description ?? "").trim() });
  }
  if (reasons.length) return { ok: false, reasons, duplicate };
  return { ok: true, lines, amountSatang: lines.reduce((s, l) => s + l.amountSatang, 0) };
}

/** The sheet's rows with the settled ones marked. */
export function markSettled<T extends SheetRow>(rows: readonly T[], lines: readonly SnapshotLine[], marker: SettledMarker): T[] {
  const at = new Map(lines.map((l) => [l.index, l]));
  return rows.map((r, i) => {
    const l = at.get(i);
    if (!l) return r;
    if (!l.pooled) return { ...r, advanceSettlement: marker };
    // A pooled row: one more part. `advanceSettlement` (the first part) keeps the row
    // protected everywhere protected rows are honoured, exactly as a whole settlement does.
    return { ...r, advanceSettlement: r.advanceSettlement ?? marker, advanceSettlementParts: [...partsOf(r), { ...marker, amountSatang: l.amountSatang }] };
  });
}

/** The sheet's rows with one settlement's marks taken off (it was reversed). */
export function unmarkSettled<T extends SheetRow>(rows: readonly T[], entryId: string): { rows: T[]; unmarked: number } {
  let unmarked = 0;
  const out = rows.map((r) => {
    const parts = partsOf(r);
    if (parts.some((p) => p.entryId === entryId)) {
      unmarked++;
      const rest = parts.filter((p) => p.entryId !== entryId);
      const { advanceSettlement: _s, advanceSettlementParts: _p, ...base } = r;
      if (!rest.length) return base as T;
      const { amountSatang: _a, ...first } = rest[0];
      return { ...base, advanceSettlement: first, advanceSettlementParts: rest } as T;
    }
    if (r.advanceSettlement?.entryId !== entryId) return r;
    unmarked++;
    const { advanceSettlement: _s, ...rest } = r;
    return rest as T;
  });
  return { rows: out, unmarked };
}

/**
 * For a writer that recomputes rows wholesale (the no-show ticket re-count, an import): every
 * row that carries a settlement must come out exactly as it went in. Returns the rows to write —
 * with each settled row put back as it was — and the descriptions it had to keep.
 */
export function keepSettledRows<T extends SheetRow>(before: readonly T[], after: readonly T[]): { rows: T[]; kept: string[] } {
  const settled = before.filter((r) => r.advanceSettlement);
  if (!settled.length) return { rows: [...after], kept: [] };
  const kept: string[] = [];
  const out = [...after];
  for (const s of settled) {
    const id = financialIdentity(s);
    const i = before.indexOf(s);
    if (out[i] && financialIdentity(out[i]) === id && out[i].advanceSettlement?.entryId === s.advanceSettlement!.entryId) continue;
    kept.push((s.description ?? "").trim() || "a settled row");
    if (out[i] && (out[i].description ?? "") === (s.description ?? "")) out[i] = s; // same row, changed numbers: put it back
    else if (!out.some((r) => r.advanceSettlement?.entryId === s.advanceSettlement!.entryId && financialIdentity(r) === id)) out.splice(Math.min(i, out.length), 0, s);
  }
  return { rows: out, kept };
}

/** Does any row carry a settlement? A writer that would replace the rows wholesale must refuse. */
export const hasSettledRows = (rows: readonly SheetRow[] | null | undefined) => (rows ?? []).some((r) => !!r.advanceSettlement);

/**
 * Whether the live settlements of one job sheet together claim any row more than once — the
 * one thing that would make posting each of them as its own PEAK journal book a cost twice.
 * A job can be settled by several advances, and by one advance more than once (lib/advances/
 * auto); each is its own journal. What must hold across them: a row settled whole is settled
 * by one entry only, and the parts of a pooled row add up to no more than the row. Null when
 * they are consistent; a reason when not, or when an entry is too old to carry its lines.
 * Pure.
 */
export function overlappingSettlements(entries: readonly { id: string; snapshot: unknown }[]): string | null {
  const whole = new Map<string, number>();
  const parts = new Map<string, { sum: number; row: number | null }>();
  for (const e of entries) {
    const lines = (e.snapshot as { lines?: SnapshotLine[] } | null)?.lines;
    if (!Array.isArray(lines) || !lines.length) return `Settlement ${e.id} does not list its rows — the job's settlements need an accounting review before posting`;
    for (const l of lines) {
      if (!l || typeof l.identity !== "string" || !Number.isSafeInteger(l.amountSatang)) return `Settlement ${e.id} has a line without its row — the job's settlements need an accounting review before posting`;
      if (l.pooled) {
        const p = parts.get(l.identity) ?? { sum: 0, row: null };
        p.sum += l.amountSatang;
        if (Number.isSafeInteger(l.rowAmountSatang)) p.row = l.rowAmountSatang!;
        parts.set(l.identity, p);
      } else whole.set(l.identity, (whole.get(l.identity) ?? 0) + 1);
    }
  }
  for (const [identity, count] of whole) {
    const what = identity.split("|")[0] || "a row";
    if (count > 1) return `"${what}" is settled whole by ${count} settlements of this job — reverse the extra one before posting`;
    if (parts.has(identity)) return `"${what}" is settled whole and in parts on this job — reverse one before posting`;
  }
  for (const [identity, p] of parts) {
    if (p.row === null || p.sum > p.row) return `The parts of "${identity.split("|")[0] || "a row"}" settled on this job come to more than the row — reverse the extra part before posting`;
  }
  return null;
}
