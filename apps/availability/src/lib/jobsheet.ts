// Job-sheet types, the default Folkpaths expense catalogue, and the totals math.

import { evidenceName } from "@/lib/evidence-name";
import { isFoodTourId, isPrivateTourId } from "@/lib/bookings";
import { isProtected, type ProtectedRow } from "@/lib/protected-expense-fields";

export type Booking = {
  name: string;
  bookingNo: string;
  bookedPax: number | null;
  actualPax: number | null;
  tickets: "included" | "not" | ""; // hybrid: some bookings include tickets, some don't
  status: string; // "no-show" (all absent) | "partial" (some absent) | "" (all came)
  noShowPax?: number; // how many of this booking didn't arrive (0..bookedPax)
};

// The no-show status label for a booking of `pax` guests with `noShowPax` absent.
export function noShowStatus(noShowPax: number, pax: number | null): "no-show" | "partial" | "" {
  const p = Math.max(0, Math.floor(noShowPax || 0));
  if (p <= 0) return "";
  return pax != null && p < pax ? "partial" : "no-show";
}
// An operational expense line on a job sheet. `description/price/pax` are the billed
// reimbursement (amount = price × pax, see expenseAmount). The rest are OPTIONAL
// finance metadata — additive and fully back-compatible with old rows that carry
// only the first three. None of them change the payout math: computeTotals still
// bills price × pax. `unit` is display-only (คน/เที่ยว/ครั้ง); the accounting fields
// (operational category, who paid, whether the guide is reimbursed, estimate vs
// actual, a supporting receipt, a note) feed the later PEAK-sync flow.
export type ExpenseType = "guide_fee" | "entrance" | "transport" | "meal" | "other";
export type Expense = {
  description: string;
  price: number | null;
  pax: number | null;
  rowId?: string; // stable id of the row (lib/expense-row-id); its attachments are filed under it
  /** Why the row has no receipt (lib/expense-attachments/no-receipt-row). Set only by its own endpoint. */
  noReceipt?: { reason: string; by?: string | null; role?: string | null; at?: string } | null;
  unit?: string;
  expenseType?: ExpenseType | string; // operational category (mapped to a PEAK account in the backend, not here)
  paidBy?: string; // "guide" | "operator" | "company"
  // Where the payer on this line came from — NOT a payment fact, a provenance label:
  //   "operator"           recorded by an operator on the sheet
  //   "guide"              the guide picked it (FolkOPS Mobile sends paidByChoice)
  //   "category-default"   FolkOPS filled the default for the row's CATEGORY (lib/payer-rules)
  //   "default-after-tour" legacy: FolkOPS filled "guide" on every unanswered line. Kept on
  //                        old rows, never written again, and NOT eligible for a payout.
  //   "unconfirmed"        a payer arrived without anyone saying who chose it (older app builds
  //                        pre-selected "guide" on every line), and it is not the operator's
  paidBySource?: PaidBySource;
  /** Why a payer departs from the expected one (lib/payer-rules). */
  paidByReason?: string | null;
  /** The booked Rates a suggested payer came from (lib/rate-payer). Display and audit only. */
  rateBasis?: string;
  reimbursementRequired?: boolean;
  estimatedAmount?: number | null;
  actualAmount?: number | null;
  receiptUrl?: string | null; // Drive link to the supporting receipt (login-gated, not a signed URL)
  receiptFileId?: string | null; // Drive file id — for replace-in-place / audit
  receiptName?: string; // original filename
  receiptAt?: string; // ISO timestamp the receipt was attached
  receiptBy?: string; // User.id who attached it
  notes?: string;
  // Tax presentation for the accounting export. Tour expenses are NOT taxed like the
  // guide fee: these are display/mapping metadata that deliberately feed NO total —
  // computeTotals still bills price × pax, and the guide fee's WHT stays in GuideFee.
  // Unset reads as "No VAT" / "No WHT", which is the case for every row today.
  vat?: string; // "none" | "vat7"
  wht?: string; // "none" | "wht3"
  // PEAK account mapping. Resolved from the CATEGORY through configuration and
  // recorded here once chosen, so a posted row keeps the account it was booked to
  // even if the category→account map is later re-pointed. Never inferred from the
  // description. See lib/peak-sync for the status rules.
  peakAccountCode?: string | null;
  peakAccountId?: string | null;
  peakAccountName?: string | null;
  mappingStatus?: string; // "READY" | "NEEDS_REVIEW" | "UNMAPPED" — derived; stored only when an operator overrides
  // Duplicate protection for company-direct costs that already reached PEAK by
  // their own supplier invoice or receipt. Such a row stays in this job's cost
  // reporting but is excluded from the expense payload, so it is never booked twice.
  sourceDocumentType?: string; // "JOB_SHEET" | "SUPPLIER_INVOICE" | "RECEIPT" | "OTHER"
  sourceDocumentNo?: string;
  peakExistingDocumentId?: string | null;
  alreadyRecordedInPeak?: boolean;
  // Review-reward rows only: no withholding on this row (owner decision 2026-10-06 — review
  // incentives carry no tax). Set by the SERVER on review rows added from that day
  // (stampReviewTaxFree); never accepted from a browser. A review row without it was paid
  // under the earlier rule and keeps the tax it was paid with.
  taxFree?: boolean;
  // Review-reward rows only: the BOOKING the review came from (GYG ref etc.).
  // Empty = a guest of this job; a booking no. on this sheet's guest list =
  // earned here; any other booking no. = reward earned on an earlier job,
  // merely PAID OUT with this one and never a cost of it.
  relatedBookingNo?: string;
  relatedJobRef?: string; // legacy job-ref form, still honoured when present
};
export const PAID_BY_SOURCES = ["operator", "guide", "category-default", "default-after-tour", "unconfirmed", "rate-default"] as const;
export type PaidBySource = (typeof PAID_BY_SOURCES)[number];
export type GuidePayType = "FULL" | "HALF_COMPENSATION" | "CUSTOM";
export type GuideFee = {
  /** The agreed rate × count: the Standard Guide Fee. A compensation never changes these. */
  price: number | null; time: number | null; whtPct: number | null;
  /** Absent on every sheet saved before compensation existed: reads as FULL. */
  payType?: GuidePayType | null;
  customPayable?: number | null; // CUSTOM only: the baht actually payable
  customNature?: "FEE" | "COMPENSATION" | null; // CUSTOM only: which account it books to, chosen by a person
  adjustReason?: string | null;
  adjustNote?: string | null;
};

// The standard items that appear on every new sheet (prices editable per job).
// Categories are set HERE, at the source, because these are known company items —
// never inferred from the description at read time (see expenseCategory).
export const DEFAULT_EXPENSES: Expense[] = [
  { description: "Water (Inc. Guide)", price: 10, pax: null, expenseType: "meal" },
  { description: "Ferry (Inc. Guide)", price: null, pax: null, unit: "เที่ยว", expenseType: "transport" },
  { description: "Grand Palace", price: 500, pax: null, expenseType: "entrance" },
  { description: "Wat Pho", price: 300, pax: null, expenseType: "entrance" },
  { description: "Wat Arun", price: 200, pax: null, expenseType: "entrance" },
  { description: "Lotus (Inc. Guide)", price: 10, pax: null, expenseType: "other" },
  { description: "Bus (Inc. Guide)", price: 15, pax: null, expenseType: "transport" },
];

// The three recurring guide-inclusive consumables/transport lines use fixed names in
// Job Sheet.  Keeping the spelling canonical makes expense matching, certificates and
// later accounting review stable instead of treating "Bus", "Bus (guide)" etc. as
// different costs.
export const STANDARD_EXPENSE_DESCRIPTIONS = [
  { description: "Water (Inc. Guide)", expenseType: "meal" },
  { description: "Bus (Inc. Guide)", expenseType: "transport" },
  { description: "Ferry (Inc. Guide)", expenseType: "transport" },
] as const;

export function standardExpenseDescription(value: string): (typeof STANDARD_EXPENSE_DESCRIPTIONS)[number] | null {
  const v = value.trim();
  return STANDARD_EXPENSE_DESCRIPTIONS.find((item) => {
    const base = item.description.split(" (")[0];
    return new RegExp(`^${base}(?:\\s*\\([^)]*guide[^)]*\\))?$`, "i").test(v);
  }) ?? null;
}
/**
 * The rows a Save sends: former short names (Water / Bus / Ferry) upgraded to the fixed
 * labels — except on a protected row (a confirmed payer, a waiver, a certificate request,
 * an advance settlement). Its description and type are part of what was confirmed and the
 * server refuses any change to them, so upgrading it made every Save of the sheet fail.
 * A protected row keeps its name until a person picks a new one.
 */
export function upgradeStandardDescriptions<T extends Expense>(expenses: readonly T[]): T[] {
  return expenses.map((expense) => {
    if (isProtected(expense as ProtectedRow)) return expense;
    const fixed = standardExpenseDescription(expense.description);
    return fixed ? { ...expense, description: fixed.description, expenseType: fixed.expenseType } : expense;
  });
}
export const DEFAULT_GUIDE_FEE: GuideFee = { price: 1000, time: 1, whtPct: 3 };

/**
 * Owner decision 2026-10-25: a job whose guide fee (rate × count) is under ฿1,000 — a half
 * fee, say — carries no withholding. `prev` is the fee as stored: when an edit takes a fee
 * back up from under the threshold and its rate was the rule's 0%, the standard rate comes
 * back. A fee of ฿1,000 or more keeps whatever rate was entered.
 *
 * Applied only when the fee is edited (or a sheet is created): a sheet nobody touches keeps
 * the rate it was saved — and maybe paid — with.
 */
export const WHT_FREE_FEE_BELOW = 1000;
/** The normal agreed fee for the job: rate × count. */
export const standardGuideFee = (gf: GuideFee | null | undefined) => (Number(gf?.price) || 0) * (Number(gf?.time) || 0);
/**
 * What Folkpaths actually pays for this job. Every total goes through here (computeTotals), so
 * the summary, the transfer and PEAK all follow it. Worked in satang: half of ฿1,501 is ฿750.50.
 */
export function payableGuideFee(gf: GuideFee | null | undefined): number {
  const standard = standardGuideFee(gf);
  if (gf?.payType === "HALF_COMPENSATION") return Math.round(standard * 100 * 0.5) / 100;
  if (gf?.payType === "CUSTOM") return Math.round((Number(gf.customPayable) || 0) * 100) / 100;
  return standard;
}
/** Paid as agreed? False for a compensation, whose standard fee must stay on show. */
export const feeIsAdjusted = (gf: GuideFee | null | undefined) => !!gf?.payType && gf.payType !== "FULL";
/** A half fee saved before compensation existed: count 0.5, no payment type. Shown as 50%
 *  from what is stored; nothing is rewritten, and no reason is asked of it. */
export const feeIsLegacyHalf = (gf: GuideFee | null | undefined) => !gf?.payType && Number(gf?.time) === 0.5;
/** The fee a job was agreed at, on screen and on paper. */
export const shownStandardFee = (gf: GuideFee | null | undefined) => (feeIsLegacyHalf(gf) ? Number(gf?.price) || 0 : standardGuideFee(gf));
/** Does this fee book to the compensation account (510123)? 50% always; Custom only when a
 *  person said it is compensation. Never inferred from the reason, never for a legacy half. */
export const feeIsCompensation = (gf: GuideFee | null | undefined) =>
  gf?.payType === "HALF_COMPENSATION" || (gf?.payType === "CUSTOM" && gf.customNature === "COMPENSATION");
export const FEE_ADJUST_OTHER = "Other";
export const FEE_ADJUST_REASONS = [
  "Tour changed by customer", "Tour cancelled by customer", "Force majeure",
  "Attraction / venue closed", "Operational cancellation", FEE_ADJUST_OTHER,
] as const;
/** Why this compensation cannot be saved. Empty for a full fee, and for a valid one. */
export function feeAdjustmentProblems(gf: GuideFee | null | undefined): string[] {
  if (!feeIsAdjusted(gf)) return [];
  const out: string[] = [];
  if (gf!.payType !== "HALF_COMPENSATION" && gf!.payType !== "CUSTOM") out.push("Unknown payment type");
  if (gf!.payType === "CUSTOM") {
    const amount = gf!.customPayable;
    if (amount == null || !Number.isFinite(Number(amount))) out.push("Enter the payable guide fee");
    else if (Number(amount) < 0) out.push("The payable guide fee cannot be negative");
    else if (Number(amount) > standardGuideFee(gf)) out.push("The payable guide fee cannot be more than the standard guide fee");
    if (gf!.customNature !== "FEE" && gf!.customNature !== "COMPENSATION") out.push("Choose whether this amount is a guide fee or compensation");
  }
  const reason = (gf!.adjustReason ?? "").trim();
  if (!(FEE_ADJUST_REASONS as readonly string[]).includes(reason)) out.push("Choose a reason for the adjustment");
  if (reason === FEE_ADJUST_OTHER && !(gf!.adjustNote ?? "").trim()) out.push("Add a note: the reason is Other");
  return out;
}
/** A full fee stores nothing extra, so a sheet that was never adjusted keeps its exact shape. */
export function normaliseGuideFee(gf: GuideFee): GuideFee {
  const { payType, customPayable, customNature, adjustReason, adjustNote, ...fee } = gf;
  if (!payType || payType === "FULL") return fee;
  return {
    ...fee, payType,
    ...(payType === "CUSTOM" ? { customPayable: customPayable ?? null, customNature: customNature ?? null } : {}),
    adjustReason: (adjustReason ?? "").trim() || null,
    ...((adjustNote ?? "").trim() ? { adjustNote: adjustNote!.trim() } : {}),
  };
}
const feeGross = payableGuideFee;
export function guideFeeWhtRule(next: GuideFee, prev?: GuideFee | null): GuideFee {
  if (feeGross(next) < WHT_FREE_FEE_BELOW) return next.whtPct === 0 ? next : { ...next, whtPct: 0 };
  if (prev && feeGross(prev) < WHT_FREE_FEE_BELOW && Number(prev.whtPct) === 0 && !Number(next.whtPct)) return { ...next, whtPct: DEFAULT_GUIDE_FEE.whtPct };
  return next;
}
export const feeIsWhtFree = (gf: GuideFee | null | undefined) => feeGross(gf) < WHT_FREE_FEE_BELOW;

// The fee a job sheet pays. An entered fee is kept as entered — INCLUDING zero: a job run
// together with another (piggybacked) pays no fee of its own, and 0 × anything or ฿0 is
// that decision, not a blank. Only a sheet with no fee entered at all — {} or no price
// and no explicit zero count — takes the standard fee, so an auto-created sheet does not
// show the guide ฿0 owed.
export function guideFeeOrStandard(gf: unknown): GuideFee {
  if (!gf || typeof gf !== "object") return DEFAULT_GUIDE_FEE;
  const g = gf as GuideFee;
  if (g.price != null) return g;
  if (g.time != null && Number(g.time) === 0) return g;
  return DEFAULT_GUIDE_FEE;
}

// The lotus offering (dok bua) is only bought on tours that visit Wat Pho & Wat Arun.
// Grand-Palace-only, Wat Pho evening, and food tours never carry a lotus fee.
export function tourHasLotus(tourName?: string | null): boolean {
  const nm = (tourName ?? "").toLowerCase();
  return nm.includes("wat pho") && nm.includes("wat arun");
}

// A food tour (owner, 2026-12-10) starts with Water and the food total only — no temple
// tickets, no Ferry, no Bus. The food row is empty until the guide reports what the food
// cost (foodCostRows); an empty row is never recorded from the advance (lib/advances/food-tour).
export const FOOD_TOUR_DEFAULT_EXPENSES: Expense[] = [
  { description: "Water (Inc. Guide)", price: 10, pax: null, expenseType: "meal" },
  { description: "ค่าอาหาร Food Tour", price: null, pax: null, expenseType: "meal" },
];
const isFoodTourName = (tourName?: string | null) => /^\s*eat like a local/i.test(tourName ?? "");

// The standard expense catalogue for a specific tour — the food tour's own set, otherwise
// the temple set without the Lotus line when the tour doesn't visit Wat Pho & Wat Arun.
export function defaultExpensesForTour(tourName?: string | null, tourId?: string | null): Expense[] {
  if (isFoodTourId(tourId) || isFoodTourName(tourName)) return FOOD_TOUR_DEFAULT_EXPENSES;
  // Private tour (owner, 2026-12-23): the guests buy their own temple tickets on site, so
  // the sheet carries no ticket rows — and with none, no ticket advance is asked for.
  if (isPrivateTourId(tourId)) return DEFAULT_EXPENSES.filter((e) => e.expenseType !== "entrance");
  return tourHasLotus(tourName) ? DEFAULT_EXPENSES : DEFAULT_EXPENSES.filter((e) => !/lotus/i.test(e.description));
}

// Fill every expense line's pax from a single guest count — "(Inc. Guide)" lines
// get +1 (the guide joins). The operator triggers this on the sheet ("fill down");
// expense pax is NOT auto-filled on generation, so the column starts blank until
// they do this — keeping the operator in control of the ticket/inclusive counts.
export function fillDownExpensePax(expenses: Expense[], guests: number): Expense[] {
  const g = Math.max(0, Math.floor(guests || 0));
  // Review-reward rows are guide compensation, not per-guest tour costs — a
  // guest count must never overwrite their quantity.
  return (expenses ?? []).map((e) => (isReviewExpense(e) ? e : { ...e, pax: /inc\.?\s*guide/i.test(e.description) ? g + 1 : g }));
}

const n = (v: number | null | undefined) => (typeof v === "number" && isFinite(v) ? v : 0);

export function expenseAmount(e: Expense): number {
  return n(e.price) * n(e.pax);
}

// A "Review reward" expense line — the guide's reward for reviews, entered as a
// normal expense (rate × count, e.g. 2 × ฿50) but surfaced on its own line on the
// job sheet and the guide's Pay so they can see what a review earned them.
// Adopting what a guide reported. The guide's figures are copied verbatim (a blank or
// zero from the guide is the point, e.g. "we never bought those tickets"), and so is the
// guide's Paid By, unless the operator already recorded a payer on the official line.
// That payer decides whether the guide is reimbursed, so it is never silently replaced.
const sameLine = (a: { description?: string | null }, b: { description?: string | null }) =>
  (a.description || "").trim().toLowerCase() === (b.description || "").trim().toLowerCase();
const hasPayer = (e?: { paidBy?: string } | null) => !!(e?.paidBy ?? "").trim();
export function adoptReportedLine(official: Expense, reported: Expense): Expense {
  return {
    ...official,
    price: reported.price ?? null,
    pax: reported.pax ?? null,
    ...(reported.unit ? { unit: reported.unit } : {}),
    ...(!hasPayer(official) && hasPayer(reported) ? { paidBy: reported.paidBy, ...(reported.paidBySource ? { paidBySource: reported.paidBySource } : {}) } : {}),
  };
}
// A row the company or a company advance paid for is not the guide's to report: the guide
// is not reimbursed for it, so it is never in their report. Adopting the report keeps it as
// it is (owner report 2026-11-04: a ticket advance's rows were dropped, and the save refused).
const notTheGuides = (e: Expense) => ["advance", "company"].includes((e.paidBy ?? "").trim());
export function adoptReportedExpenses(official: Expense[], reported: Expense[]): Expense[] {
  const adopt = (g: Expense) => {
    const o = (official ?? []).find((e) => sameLine(e, g));
    // The official row's stable id stays with it: its files and its "no receipt" reason are filed under it.
    const id = o?.rowId ? { rowId: o.rowId } : {};
    return hasPayer(o) ? { ...g, ...id, paidBy: o!.paidBy, paidBySource: o!.paidBySource ?? "operator" } : { ...g, ...id };
  };
  // In the official order, so a kept row stays where the operator put it.
  const inOrder = (official ?? []).flatMap((e) => {
    const g = (reported ?? []).find((r) => sameLine(e, r));
    return g ? [adopt(g)] : notTheGuides(e) ? [e] : [];
  });
  const extra = (reported ?? []).filter((g) => !(official ?? []).some((e) => sameLine(e, g))).map(adopt);
  return [...inOrder, ...extra];
}

/** Official rows that adopting the guide's report would remove. */
export function droppedByAdoption(official: Expense[], reported: Expense[]): Expense[] {
  return (official ?? []).filter((e) => !notTheGuides(e) && !(reported ?? []).some((g) => sameLine(e, g)));
}

export function isReviewExpense(e: { description?: string | null }): boolean {
  const d = (e.description || "").trim().toLowerCase();
  // Thai counts too. Operators work in both languages, and a row typed
  // "ค่ารีวิว" used to fall through as an ordinary tour expense — booked to
  // ต้นทุนการให้บริการ instead of ค่ารีวิวลูกค้า, and left out of the guide's
  // reward. A silent misclassification of someone's pay is not an acceptable
  // outcome for choosing the wrong keyboard.
  return d.startsWith("review") || d.includes("รีวิว");
}
/**
 * Mark which review rows carry no withholding — owner decision 2026-10-06: review
 * incentives are paid in full, with no tax, from that day; rows already paid keep theirs.
 *
 * A review row that matches a stored one by what it says (moved or re-saved unchanged)
 * keeps that row's mark — an old row stays taxed, a tax-free one stays tax-free. A review
 * row the stored sheet did not have, or one whose amount changed, is from today and is
 * tax-free. Only the server calls this; whatever a browser sent for `taxFree` is ignored.
 */
export function stampReviewTaxFree<T extends Expense>(stored: readonly Expense[], incoming: readonly T[]): { rows: T[]; added: number } {
  const sig = (e: Expense) => [(e.description ?? "").trim(), Number(e.price) || 0, Number(e.pax) || 0].join("|");
  const left = new Map<string, boolean[]>();
  for (const e of stored ?? []) if (isReviewExpense(e)) left.set(sig(e), [...(left.get(sig(e)) ?? []), e.taxFree === true]);
  let added = 0;
  const rows = (incoming ?? []).map((e) => {
    const { taxFree: _client, ...rest } = e;
    if (!isReviewExpense(e)) return rest as T;
    const marks = left.get(sig(e)) ?? [];
    if (marks.length) { const was = marks.shift()!; return (was ? { ...rest, taxFree: true } : rest) as T; }
    added++;
    return { ...rest, taxFree: true } as T;
  });
  return { rows, added };
}

/** Review incentive rows that are withheld on — those paid before 2026-10-06 (no `taxFree`). */
export function taxableReviewTotal(expenses: Expense[]): number {
  return (expenses ?? []).filter((e) => isReviewExpense(e) && e.taxFree !== true).reduce((s, e) => s + expenseAmount(e), 0);
}

export function reviewRewardTotal(expenses: Expense[]): number {
  return (expenses ?? []).filter(isReviewExpense).reduce((s, e) => s + expenseAmount(e), 0);
}

/**
 * Every figure the job sheet, the payout and the PEAK documents are built from.
 *
 * WITHHOLDING BASE — owner decision 2026-09-23. A review incentive is extra pay for
 * the guide's work, so it is withheld on exactly like the fee:
 *
 *     base = guide fee + review incentive          (NOT meals, transport, tickets)
 *     wht  = base × whtPct
 *
 * …until 2026-10-06: from then review incentives carry no tax (owner decision), so only a
 * review row WITHOUT `taxFree` — one paid under the earlier rule — is in the base.
 *
 * Reimbursements are the guide's own money coming back and are never taxed, so
 * nothing else in the expense table joins the base.
 *
 * `wht` is the WHOLE withholding, which is what the transfer and ภ.ง.ด.3 need, and
 * `netGuideFee` stays `gross − wht` so every total built on it lands on the right
 * amount without each caller having to learn the new rule. `whtOnFee` and
 * `whtOnReview` split it for the documents, which must show the tax beside the line
 * that bears it; they are derived by subtraction so rounding can never leak a satang
 * between them.
 */
export function computeTotals(expenses: Expense[], guideFee: GuideFee) {
  const totalExpenses = (expenses ?? []).reduce((s, e) => s + expenseAmount(e), 0);
  const gross = payableGuideFee(guideFee);
  const rate = n(guideFee?.whtPct) / 100;
  const reviewReward = reviewRewardTotal(expenses);
  const whtBase = gross + taxableReviewTotal(expenses);
  const wht = whtBase * rate;
  const whtOnFee = gross * rate;
  const whtOnReview = wht - whtOnFee;
  const netGuideFee = gross - wht;
  const grandTotal = totalExpenses + netGuideFee;
  return { totalExpenses, gross, reviewReward, whtBase, wht, whtOnFee, whtOnReview, netGuideFee, grandTotal };
}

// A booking's true no-show pax: the recorded per-booking count when present,
// else the booked−actual difference (covers rows where only Actual Pax was
// zeroed), else the legacy whole-booking "no-show" status.
export function bookingNoShowPax(b: Booking): number {
  if (typeof b.noShowPax === "number") return Math.max(0, Math.floor(b.noShowPax));
  if (b.bookedPax != null && b.actualPax != null) return Math.max(0, b.bookedPax - b.actualPax);
  return b.status === "no-show" ? (b.bookedPax ?? 0) : 0;
}
// No-show PAX (จำนวนผู้เดินทางที่ไม่มาใช้บริการ) and no-show BOOKINGS (จำนวนการจอง
// ที่ไม่มาใช้บริการ) are different units — a 13-booked/8-came job is 5 pax across
// maybe 2 fully-absent bookings. Never display one number as the other.
// Owner rule: a "no-show" is a booking that did not come AT ALL — pax counts the
// BOOKED pax of fully-absent bookings only. Partial reductions (2 booked → 1 came)
// are guests leaving early / trimming, not no-shows, and stay out of both numbers.
export function noShowStats(bookings: Booking[]): { pax: number; bookings: number } {
  let pax = 0, count = 0;
  for (const b of bookings ?? []) {
    const booked = b.bookedPax ?? 0;
    if (booked <= 0) continue;
    const fullyAbsent = b.actualPax === 0 || bookingNoShowPax(b) >= booked;
    if (fullyAbsent) { pax += booked; count++; }
  }
  return { pax, bookings: count };
}

// Tour OPERATING expenses = the expense rows minus Review-reward lines. Review
// Reward is guide compensation (shown with the Guide Fee on documents), not an
// operating cost — but it stays an expense row in the data, stays reimbursed in
// the payout, stays OUT of the WHT base, and still posts to the PEAK expenses
// account: this split is presentation only.
export function tourOperatingExpenses(expenses: Expense[]): number {
  return (expenses ?? []).reduce((s, e) => s + (isReviewExpense(e) ? 0 : expenseAmount(e)), 0);
}

// ── Accounting presentation (Job Sheet / PDF / Drive) ────────────────────────
// Total Job Expenses = actual tour expenses + GROSS guide fee. WHT reduces the
// cash paid to the guide (Net Payable), never the gross fee expense — so this is
// deliberately NOT computeTotals().grandTotal. That figure adds EVERY expense row to
// the net fee, including money the company itself paid, so it is neither the job's
// cost nor the guide's transfer — nothing reads it as money any more (2026-09-23).
// What the job cost and what to transfer both come from lib/peak-sync
// tourCostBreakdown: `tourCost` and `netTransfer`.
export function totalJobExpenses(t: { totalExpenses: number; gross: number }): number {
  return t.totalExpenses + t.gross;
}

// A review reward belongs to THIS job when its related booking is one of this
// job's own guests (booking-no.-first: a review comes from a guest, the guest's
// booking pins the job — no hand-typed job refs to get wrong). Blank = earned
// here. Legacy rows carrying relatedJobRef are honoured by ref comparison.
export function reviewBelongsToJob(e: Expense, jobRef?: string | null, bookings?: Booking[]): boolean {
  const norm = (x?: string | null) => (x ?? "").trim().toLowerCase();
  const bookingNo = norm(e.relatedBookingNo);
  if (bookingNo) return (bookings ?? []).some((b) => norm(b.bookingNo) === bookingNo);
  const rel = norm(e.relatedJobRef);
  return !rel || rel === norm(jobRef);
}

// The document's cost figures. Tour Expenses are operating rows only; a review
// reward counts as this job's cost ONLY when it belongs here — a reward carried
// over from another job increases the transfer to the guide, never this job's
// expenses.
export function jobCostBreakdown(expenses: Expense[], guideFee: GuideFee, jobRef?: string | null, bookings?: Booking[]) {
  const t = computeTotals(expenses, guideFee);
  const reviews = (expenses ?? []).filter(isReviewExpense);
  const reviewOwn = reviews.filter((e) => reviewBelongsToJob(e, jobRef, bookings)).reduce((s, e) => s + expenseAmount(e), 0);
  const reviewOther = reviews.filter((e) => !reviewBelongsToJob(e, jobRef, bookings)).reduce((s, e) => s + expenseAmount(e), 0);
  const tourExpenses = tourOperatingExpenses(expenses);
  return { ...t, tourExpenses, reviewOwn, reviewOther, jobExpenses: tourExpenses + reviewOwn + t.gross };
}
// ── Tour-expense categories (accounting mapping) ─────────────────────────────
// The STORED key is Expense.expenseType — the short keys this app has always
// written. They stay the storage format, so no existing sheet needs migrating.
// `code` is the stable accounting identifier the business/spec uses when talking
// about a category outside the app; `label` is display only.
//
// Rule: an expense is mapped to an account by its CATEGORY KEY, never by its
// description. Descriptions are free text an operator retypes per job — using one
// as an accounting key silently misfiles the expense the first time it changes.
//
// All four categories are expected to land on the same PEAK account group
// (ต้นทุนการให้บริการ), but they stay separate here for operational reporting.
// No PEAK account code is hard-coded: there is no account-mapping mechanism yet,
// and inventing one now would be a guess (see PEAK_SERVICE_COST_LABEL).
export type ExpenseCategoryKey = "entrance" | "transport" | "meal" | "other";
export const EXPENSE_CATEGORIES = [
  { key: "entrance", code: "ENTRANCE_TICKET", label: "Entrance Ticket", th: "ค่าบัตรเข้าชม" },
  { key: "transport", code: "TRANSPORTATION", label: "Transportation", th: "ค่าพาหนะ" },
  { key: "meal", code: "MEAL_REFRESHMENT", label: "Meal / Refreshment", th: "ค่าอาหารและเครื่องดื่ม" },
  { key: "other", code: "OTHER_TOUR_COST", label: "Other Tour Cost", th: "ค่าใช้จ่ายอื่นในการนำเที่ยว" },
] as const;
// The PEAK account group these categories are expected to map to. A LABEL, not a
// code — displayed so the accountant can confirm the intent; nothing posts on it.
export const PEAK_SERVICE_COST_LABEL = "ต้นทุนการให้บริการ";

// Resolve a stored expenseType to a category key. Accepts the short storage key
// and the canonical CODE form, so a row written either way reads back the same.
// Returns null when the row has never been categorised — which is "needs review",
// never a silent default.
export function expenseCategory(e: Pick<Expense, "expenseType">): ExpenseCategoryKey | null {
  const raw = (e.expenseType ?? "").trim().toLowerCase();
  if (!raw) return null;
  const hit = EXPENSE_CATEGORIES.find((c) => c.key === raw || c.code.toLowerCase() === raw);
  return hit ? (hit.key as ExpenseCategoryKey) : null;
}
/**
 * Billed tour-expense rows with no category, numbered as the sheet numbers them (every
 * non-review row counts). A PEAK document refuses these rows (lib/peak-payment-document),
 * so the sheet names them first instead of leaving it to the preview.
 */
export function uncategorisedExpenseRows(expenses: Expense[] | null | undefined): { rowNo: number; description: string; amount: number }[] {
  const out: { rowNo: number; description: string; amount: number }[] = [];
  let rowNo = 0;
  for (const e of expenses ?? []) {
    if (isReviewExpense(e)) continue;
    rowNo++;
    const amount = expenseAmount(e);
    if (amount > 0 && !expenseCategory(e)) out.push({ rowNo, description: (e.description ?? "").trim() || `row ${rowNo}`, amount });
  }
  return out;
}
export function expenseCategoryLabel(e: Pick<Expense, "expenseType">): string {
  const k = expenseCategory(e);
  return EXPENSE_CATEGORIES.find((c) => c.key === k)?.label ?? "Uncategorised";
}
// The Thai name of a stored expenseType, or null when it is not one of ours. Wording
// only — the stored key is what identifies and books the row, never this label.
export function expenseCategoryLabelTh(e: Pick<Expense, "expenseType">): string | null {
  const k = expenseCategory(e);
  return EXPENSE_CATEGORIES.find((c) => c.key === k)?.th ?? null;
}

// Is this row's category settled enough to go to accounting unattended?
// OTHER_TOUR_COST is deliberately NOT auto-approved (it is the catch-all — what
// belongs in it can only be decided per job), and neither is an untagged row.
export type ExpenseAccountingStatus = "READY" | "REVIEW";
export function expenseAccountingStatus(e: Pick<Expense, "expenseType">): ExpenseAccountingStatus {
  const k = expenseCategory(e);
  return k && k !== "other" ? "READY" : "REVIEW";
}
// Sheet-level readiness: every tour-expense row carrying an amount is READY.
// Review-reward rows are guide compensation, not tour cost — they are not counted.
// A sheet with no billed expense rows is not "ready", it is simply empty.
export function tourExpenseAccountingReady(expenses: Expense[]): boolean {
  const rows = (expenses ?? []).filter((e) => !isReviewExpense(e) && expenseAmount(e) > 0);
  return rows.length > 0 && rows.every((e) => expenseAccountingStatus(e) === "READY");
}


export const thb = (v: number) =>
  `฿${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// FOLK-BKK-YYYYMMDD-NN  (NN = nth sheet for that tour date)
export function makeRef(date: string, seq: number) {
  return `FOLK-BKK-${date.replace(/-/g, "")}-${String(seq).padStart(2, "0")}`;
}

// ── Finance approval ─────────────────────────────────────────────────────────
// A job sheet's operator sign-off state. Deliberately minimal for now: a sheet is
// either unapproved (null) or APPROVED. The lifecycle can grow later (DRAFT →
// READY_FOR_REVIEW → APPROVED → SYNCED_TO_PEAK) without changing existing callers.
// Approval is the gate a later PEAK sync will require; it never moves money itself.
export type ApprovalStatus = "APPROVED" | null;
export const isApproved = (status?: string | null): boolean => status === "APPROVED";
// Pure, reversible toggle so an accidental approval can be undone before payout.
export function toggleApproval(current?: string | null): ApprovalStatus {
  return isApproved(current) ? null : "APPROVED";
}

// Drive file names for a job sheet's documents. Drive saves replace a file of the same name,
// and a legacy ref can be shared by two sheets (or two guides can share a display name), so
// the name carries the whole job key — guide id and slot as well as ref and date.
export function jobSheetDriveName(o: { ref: string; guideName: string; date: string; guideId: string; slotIdx: number }, suffix = ""): string {
  return `${o.ref} — ${o.guideName} — ${o.date} — ${o.guideId} — slot ${o.slotIdx}${suffix}`;
}

// A split-payment slip: one file per transfer (slot + a unique id), never replacing another.
export function splitSlipDriveName(o: { guideId: string; guideName: string; date: string; slotIdx: number; seq: number; ext: string; uniqueId: string }): string {
  return `${o.guideId} ${o.guideName} — ${o.date} — slot ${o.slotIdx} — e-slip ${o.seq} — ${o.uniqueId}.${o.ext}`;
}

// A slip paying several jobs at once: named by the exact set of jobs, so only a slip for the
// same set replaces it.
export function combinedSlipDriveName(o: { guideId: string; guideName: string; dateLabel: string; jobs: { date: string; slotIdx: number }[]; peakRef?: string | null; ext: string }, hash: (s: string) => string): string {
  const jobKey = hash(JSON.stringify([o.guideId, o.jobs.map((j) => [j.date, j.slotIdx]).sort()]));
  return `${o.guideId} ${o.guideName} — ${o.dateLabel} (${o.jobs.length} tour${o.jobs.length === 1 ? "" : "s"})${o.peakRef ? ` — ${o.peakRef}` : ""} — ${jobKey} — e-slip.${o.ext}`;
}

// Drive file name for an expense receipt. Unique per job and expense row, even when a legacy
// ref is shared by two sheets or missing: the name carries guide, date and slot, so a re-upload
// replaces only this job's receipt for this row, never another guide's or slot's.
// ── Food tour: one total against the company's food advance ─────────────────────
// Owner (2026-10-27): on a food tour the guide reports ONE figure — what the food cost —
// not each stop. Within the advance it is paid from the advance (the balance is returned);
// above it, the difference is the guide's own money and is paid back with their pay. A food
// tour's food cost is certified without a receipt (lib/certificates/payload isFoodCostRow).
export const FOOD_COST_DESCRIPTION = "ค่าอาหาร Food Tour";
export const FOOD_COST_OVER_DESCRIPTION = "ค่าอาหาร Food Tour (เกินเงินล่วงหน้า)";
export function foodCostRows(spent: number, advance: number): Expense[] {
  const total = Math.max(0, Math.round((Number(spent) || 0) * 100) / 100);
  const adv = Math.max(0, Number(advance) || 0);
  if (total <= 0) return [];
  const row = (description: string, price: number, paidBy: "advance" | "guide"): Expense =>
    ({ description, price, pax: 1, expenseType: "meal", paidBy, paidByChoice: "guide" } as Expense);
  if (adv <= 0) return [row(FOOD_COST_DESCRIPTION, total, "guide")];
  const fromAdvance = Math.min(total, adv);
  return total > adv
    ? [row(FOOD_COST_DESCRIPTION, fromAdvance, "advance"), row(FOOD_COST_OVER_DESCRIPTION, Math.round((total - adv) * 100) / 100, "guide")]
    : [row(FOOD_COST_DESCRIPTION, fromAdvance, "advance")];
}
/** What a food-tour report already says the food cost (both rows), for re-opening the form. */
export function reportedFoodCost(rows: readonly Expense[] | null | undefined): number {
  return (rows ?? []).filter((e) => e.description === FOOD_COST_DESCRIPTION || e.description === FOOD_COST_OVER_DESCRIPTION).reduce((s, e) => s + expenseAmount(e), 0);
}

export function receiptDriveName(opts: { ref?: string | null; guideId: string; date: string; slotIdx: number; index: number; description?: string | null; ext: string; from?: "operator" | "guide" }): string {
  const desc = (opts.description || "").replace(/[\\/'"\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  // A guide's receipt is numbered by the line of THEIR report, which is not the
  // operator's row of the same number — so it is named apart (G<n>, "guide
  // receipt") and never reads as the operator's evidence for a different line.
  const guide = opts.from === "guide";
  const what = `${guide ? "guide receipt G" : "receipt E"}${opts.index + 1}${desc ? ` ${desc}` : ""}`;
  // Job No. first (lib/evidence-name). guideId + slot stay: legacy refs are not unique.
  return evidenceName({ jobs: [opts.ref], what, guide: opts.guideId, date: opts.date, refs: [`slot ${opts.slotIdx}`], ext: opts.ext });
}

// Apply a guide's reported attendance to a job sheet: remove `absent` guests
// (no-show + left-early) from the booking rows — taking them from the largest
// groups first — then re-sync the attraction (Grand Palace / Wat Pho / Wat Arun)
// ticket expenses to who actually showed up. The fixed guide fee is untouched.
const ATTRACTION_PREFIXES = ["grand palace", "wat pho", "wat arun"];
/** A Grand Palace / Wat Pho / Wat Arun ticket row: its count follows the ticket-included guests. */
export const isAttractionTicketRow = (e: Pick<Expense, "description">) => ATTRACTION_PREFIXES.some((a) => (e.description ?? "").trim().toLowerCase().startsWith(a));

// Re-sync the attraction (Grand Palace / Wat Pho / Wat Arun) ticket expenses to the
// number of ticket-included guests who actually showed up (sum of actualPax).
//
// Only when every guest row says whether its tickets are included. A blank Tickets value is
// UNKNOWN, not "no tickets": counting it as 0 used to wipe the operator's ticket count to 0
// whenever a no-show was reported. While any row with guests is still blank, the lines are
// left exactly as they are and a person decides.
export function syncAttractionTickets(bookings: Booking[], expenses: Expense[]): Expense[] {
  const withGuests = bookings.filter((b) => (b.actualPax ?? b.bookedPax ?? 0) > 0);
  if (withGuests.some((b) => b.tickets !== "included" && b.tickets !== "not")) return expenses;
  const inclPax = bookings.reduce((s, b) => s + (b.tickets === "included" ? (b.actualPax ?? 0) : 0), 0);
  return expenses.map((e) =>
    ATTRACTION_PREFIXES.some((a) => (e.description ?? "").trim().toLowerCase().startsWith(a)) ? { ...e, pax: inclPax } : e,
  );
}

export function applyReportedAttendance(bookings: Booking[], expenses: Expense[], absent: number): { bookings: Booking[]; expenses: Expense[] } {
  const rows = bookings.map((b) => ({ ...b, actualPax: b.actualPax ?? b.bookedPax ?? 0 }));
  let remaining = Math.max(0, Math.floor(absent));
  while (remaining > 0) {
    let idx = -1, max = 0;
    rows.forEach((b, i) => { const p = b.actualPax ?? 0; if (p > max) { max = p; idx = i; } });
    if (idx < 0) break; // nobody left to remove
    rows[idx].actualPax = (rows[idx].actualPax ?? 0) - 1;
    remaining--;
  }
  return { bookings: rows, expenses: syncAttractionTickets(rows, expenses) };
}
