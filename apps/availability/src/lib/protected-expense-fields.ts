import type { Expense } from "@/lib/jobsheet";

// Fields on an expense row that the SERVER owns, and a browser may not set.
//
// Three of them exist today and none was ever listed in `expenseZ`. zod strips what it
// does not declare, silently, so a save carried none of them back and the database was
// updated with the row minus its metadata:
//
//   evidenceWaiver  an admin's named acceptance of a reimbursement with no receipt
//   paidByBy        who recorded the row's payer
//   paidByAt        when they recorded it
//
// An operator opening a sheet and pressing Save — changing nothing — destroyed every
// waiver on it and re-pointed every payer stamp at themselves. No error was raised,
// because from zod's point of view the browser simply had not sent those keys.
//
// Adding them to `expenseZ` would fix the disappearance and open something worse: a
// waiver that arrives in a request body is a waiver anybody can grant themselves, and a
// `paidByBy` from the client is an audit trail the client writes. So they are not
// accepted from the wire at all. They are read from the stored row and carried across,
// here, where the server can see both sides.

//
//   certificateRequest  an admin asking a certificate to cover this row (lib/certificates/request)
//   advanceId           the company advance this row was paid from — set only by the server,
//                       after lib/advances/categories `linkProblems` finds nothing wrong
//   advanceSettlement   the ledger entry that settled this row against that advance
//                       (lib/advances/settlement). Makes the row protected: its amount,
//                       payer, category and link stay as settled until the entry is reversed.
//   advancePool         the row is paid from the job's advances together, not one of them
//                       (lib/advances/pool; set only by lib/advances/link)
//   advanceSettlementParts  each advance's part of a pooled row, and the entry that settled it
export const SERVER_OWNED_ROW_FIELDS = ["evidenceWaiver", "paidByBy", "paidByAt", "certificateRequest", "advanceId", "advanceSettlement", "advancePool", "advanceSettlementParts"] as const;
export type ServerOwnedField = (typeof SERVER_OWNED_ROW_FIELDS)[number];

export type ProtectedRow = Expense & {
  evidenceWaiver?: unknown;
  paidByBy?: string | null;
  paidByAt?: string | null;
  certificateRequest?: unknown;
  advanceId?: string | null;
  advanceSettlement?: { entryId: string; advanceId: string; advanceNo: string } | null;
  advancePool?: boolean | null;
  advanceSettlementParts?: { entryId: string; advanceId: string; advanceNo: string; amountSatang: number }[] | null;
};

/** Drop every server-owned field from rows that arrived over the wire. */
export function stripServerOwned<T extends object>(rows: readonly T[] | null | undefined): T[] {
  return (rows ?? []).map((row) => {
    const copy = { ...(row as Record<string, unknown>) };
    for (const f of SERVER_OWNED_ROW_FIELDS) delete copy[f];
    return copy as T;
  });
}

/** Did the request try to set one of these itself? Worth refusing loudly rather than ignoring. */
export function claimsServerOwned(rows: readonly object[] | null | undefined): boolean {
  return (rows ?? []).some((row) => SERVER_OWNED_ROW_FIELDS.some((f) => f in (row as Record<string, unknown>)));
}

/** Does this stored row carry anything the server owns? */
export function isProtected(row: ProtectedRow | null | undefined): boolean {
  if (!row) return false;
  if (row.evidenceWaiver && typeof row.evidenceWaiver === "object") return true;
  if (row.certificateRequest && typeof row.certificateRequest === "object") return true;
  if (row.advanceSettlement && typeof row.advanceSettlement === "object") return true;
  return Boolean((row.paidByBy ?? "").trim() || (row.paidByAt ?? "").trim());
}

/**
 * What this row IS, financially. Two rows with the same identity are the same expense.
 *
 * There is no id on an expense row — the sheet stores a bare JSON array, and every
 * caller in the app has always addressed a row by its position in it. That is fine for
 * a row carrying nothing but its own numbers, and not fine for one carrying an
 * admin's signature: if the array is reordered, an index points at a different expense
 * and the waiver would follow the position rather than the thing it was granted for.
 *
 * So a protected row is matched on what it says, not where it sits. `paidBy` is part of
 * it: whether the guide or the company paid is the whole question a receipt answers.
 */
export function financialIdentity(row: ProtectedRow | null | undefined): string {
  const r = (row ?? {}) as ProtectedRow;
  const text = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");
  const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : "");
  return [text(r.description), money(r.price), money(r.pax), text(r.expenseType), text(r.paidBy)].join("|");
}

export type MergeResult = { rows: ProtectedRow[]; conflicts: string[];
  /** Rows whose recorded payer an operator changed in this save (allowPayerChange). */
  payerChanges?: { row: string; from: string | null; to: string | null }[];
  /** Rows whose guest count an operator corrected in this save (allowPayerChange). */
  amountChanges?: { row: string; from: string; to: string }[];
  /** Payer-stamped rows an operator rewrote or removed in this save (allowPayerChange). */
  rowChanges?: { row: string; was: string }[] };

/** The phrase every duplicate-identity refusal carries, so the case is greppable. */
export const DUPLICATE_IDENTITY = "duplicate protected expense identity";

/** Protected by a payer stamp and nothing else: no waiver, no certificate request. */
function stampOnly(row: ProtectedRow): boolean {
  if (row.evidenceWaiver && typeof row.evidenceWaiver === "object") return false;
  if (row.certificateRequest && typeof row.certificateRequest === "object") return false;
  if (row.advanceSettlement && typeof row.advanceSettlement === "object") return false; // a settled row keeps its category too
  return isProtected(row);
}

/** financialIdentity without the payer. */
function identityWithoutPayer(row: ProtectedRow): string {
  return financialIdentity({ ...row, paidBy: undefined });
}

/** financialIdentity without the accounting category. */
function identityWithoutCategory(row: ProtectedRow): string {
  return financialIdentity({ ...row, expenseType: undefined });
}

/** financialIdentity without the guest count. */
function identityWithoutPax(row: ProtectedRow): string {
  return financialIdentity({ ...row, pax: null });
}

/**
 * Carry the server's fields from the stored rows onto the ones being saved — or refuse.
 *
 * A row nobody has signed for passes straight through: operators reorder, retitle,
 * reprice and delete those all day and nothing is lost by it.
 *
 * A row carrying a waiver or a payer stamp is found by WHAT IT SAYS, not by where it
 * sits. There is no id on an expense row, and an index alone would let a waiver follow a
 * position onto a different expense the moment somebody reorders the list. Matching on
 * the expense itself means a row that merely moved keeps what was granted for it, and a
 * row that was repriced, repaid by someone else or deleted is refused instead.
 *
 * When two rows say the same thing, nothing here can tell them apart — and the waivers on
 * them may not be the same waiver, granted by the same person, for the same reason. There
 * is no answer to read out of the data, so this refuses rather than picks one. Resolving
 * it by position would be a guess wearing the clothes of a rule.
 *
 * Changing a signed-for row is a real decision with a reason behind it, so it goes
 * through the admin action that records the reason, not through a save that says nothing.
 */
export function mergeServerOwned(
  stored: readonly ProtectedRow[] | null | undefined,
  incoming: readonly ProtectedRow[] | null | undefined,
  where = "This job sheet",
  /**
   * An operator may change the payer recorded on a row of a job that is not paid yet — the
   * same expense, a different payer, newly stamped with who chose it. Without this, a payer
   * recorded once could never be corrected (a ticket bought from an advance recorded before
   * the advance existed: owner report 2026-10-05). Only a row protected by its payer stamp
   * alone; a waiver, a certificate request or a settlement still needs the exact expense.
   */
  opts: { allowPayerChange?: boolean } = {},
): MergeResult {
  const prev = (stored ?? []) as ProtectedRow[];
  const next = stripServerOwned(incoming ?? []);
  const conflicts: string[] = [];

  const count = (rows: readonly ProtectedRow[], id: string) => rows.reduce((n, r) => n + (financialIdentity(r) === id ? 1 : 0), 0);
  const reported = new Set<string>();
  const payerChanges: NonNullable<MergeResult["payerChanges"]> = [];
  const amountChanges: NonNullable<MergeResult["amountChanges"]> = [];
  const rowChanges: NonNullable<MergeResult["rowChanges"]> = [];

  prev.forEach((old, i) => {
    if (!isProtected(old)) return;
    const id = financialIdentity(old);
    const what = (old.description ?? "").trim() || `row ${i + 1}`;
    const carries = old.advanceSettlement ? `a settlement of company advance ${old.advanceSettlement.advanceNo} (reverse that settlement first)`
      : old.certificateRequest ? "an admin's request for a certificate (withdraw it on the historical evidence page first)"
      : old.evidenceWaiver ? "an accepted receipt waiver"
      : "a recorded payer";

    // Ambiguous on either side: two rows that read the same cannot be told apart, and the
    // records on them need not match. Reported once per identity, not once per row.
    const inPrev = count(prev, id), inNext = count(next, id);
    if (inPrev > 1 || inNext > 1) {
      if (reported.has(id)) return;
      reported.add(id);
      const sides = [inPrev > 1 ? `${inPrev} on the saved sheet` : "", inNext > 1 ? `${inNext} in this save` : ""].filter(Boolean).join(" and ");
      conflicts.push(`${where}: ${DUPLICATE_IDENTITY} — "${what}" (${describe(old)}) appears ${sides}, and one of them carries ${carries}. Nothing can tell those rows apart, so this save is refused rather than attaching the record to whichever came first. Make the rows say what each one is for, or have an admin withdraw the record and grant it again.`);
      return;
    }

    let at = next.findIndex((r) => financialIdentity(r) === id);
    // A row whose only protection is a payer stamp may gain or change its accounting
    // category. The stamp records WHO paid; the category is where the cost is booked, and
    // PEAK refuses a row without one — so refusing the category here left a confirmed row
    // that could never be booked (owner decision 2026-10-01). Matched on everything else
    // the row says, and only when that match is unique on both sides. A waiver or a
    // certificate request still needs the exact expense: a certificate's snapshot includes
    // the category, and it goes stale on the change rather than being carried across.
    if (at < 0 && stampOnly(old)) {
      const loose = identityWithoutCategory(old);
      const hits = next.flatMap((r, j) => (identityWithoutCategory(r) === loose ? [j] : []));
      const before = prev.filter((r) => identityWithoutCategory(r) === loose).length;
      if (hits.length === 1 && before === 1) at = hits[0];
    }
    // The same expense with another payer, chosen by an operator on an unpaid job: the old
    // stamp is not carried — the new choice is stamped afresh with who made it.
    if (at < 0 && stampOnly(old) && opts.allowPayerChange) {
      const loose = identityWithoutPayer(old);
      const hits = next.flatMap((r, j) => (identityWithoutPayer(r) === loose ? [j] : []));
      const before = prev.filter((r) => identityWithoutPayer(r) === loose).length;
      if (hits.length === 1 && before === 1) {
        payerChanges.push({ row: what, from: old.paidBy ?? null, to: next[hits[0]].paidBy ?? null });
        return;
      }
    }
    // The same expense, price and payer for another number of guests, on an unpaid job.
    // Refusing this left a wrong ticket count that nobody could correct (owner report
    // 2026-11-01: 5 guests on rows for a 4-ticket advance). A price stays protected.
    // The stamp and any advance link stay; the change is named in this save's audit.
    if (at < 0 && stampOnly(old) && opts.allowPayerChange) {
      const loose = identityWithoutPax(old);
      const hits = next.flatMap((r, j) => (identityWithoutPax(r) === loose ? [j] : []));
      const before = prev.filter((r) => identityWithoutPax(r) === loose).length;
      if (hits.length === 1 && before === 1) {
        at = hits[0];
        amountChanges.push({ row: what, from: describe(old), to: describe(next[at]) });
      }
    }
    // Owner, 7 Dec 2026 (a Bus row that was really Lotus): on an unpaid job an operator may
    // rewrite or remove a row whose only protection is a payer stamp. The stamp records who
    // chose the payer, not that the expense is right; the old row is named in this save's
    // audit and a rewritten row is stamped afresh. A waiver, certificate request or advance
    // settlement still refuses — and nothing changes once the job is paid or in a payment.
    // The same expense under the same name with another price or count stays refused (the
    // 2026-10-05 rule): only a row that is gone, or now names a different expense, passes.
    const sameName = (r: ProtectedRow) => (r.description ?? "").trim().replace(/\s+/g, " ").toLowerCase() === (old.description ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    if (at < 0 && stampOnly(old) && opts.allowPayerChange && (old.description ?? "").trim() && !next.some(sameName)) {
      rowChanges.push({ row: what, was: describe(old) });
      return;
    }
    if (at < 0) {
      const replacing = next[i] ? ` The row now in position ${i + 1} is ${describe(next[i])}.` : "";
      conflicts.push(`${where} row ${i + 1} "${what}" carries ${carries}, and the expense it was granted for (${describe(old)}) is not in this save.${replacing} Withdraw the record first if this row really changed — the acceptance was given for what it used to say.`);
      return;
    }
    for (const f of SERVER_OWNED_ROW_FIELDS) {
      const v = (old as Record<string, unknown>)[f];
      if (v !== undefined && v !== null) (next[at] as Record<string, unknown>)[f] = v;
    }
  });

  return { rows: next, conflicts, ...(payerChanges.length ? { payerChanges } : {}), ...(amountChanges.length ? { amountChanges } : {}), ...(rowChanges.length ? { rowChanges } : {}) };
}

function describe(row: ProtectedRow): string {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : "?");
  return `${(row.description ?? "").trim() || "untitled"} ${n(row.pax)}×${n(row.price)}${row.paidBy ? `, paid by ${row.paidBy}` : ""}`;
}
