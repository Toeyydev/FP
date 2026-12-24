import { actorMayAttest, certificatesDue } from "@/lib/certificates/auto";
import { NextRequest, NextResponse } from "next/server";
import { autoSettleSheet } from "@/lib/advances/auto";
import { liveJobAdvances } from "@/lib/advances/coverage";
import { sheetRowFate, rowStays } from "@/lib/sheet-reconcile";
import { paymentCoverage } from "@/lib/payment-coverage";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { jobAdvanceView } from "@/lib/advances/job-view";
import { guideAdvanceCard } from "@/lib/advances/guide-card";
import { audit } from "@/lib/audit";
import { financialHistoryBlockers } from "@/lib/payments-v2/history";
import { decrypt } from "@/lib/crypto";
import { DEFAULT_GUIDE_FEE, defaultExpensesForTour, feeAdjustmentProblems, guideFeeOrStandard, guideFeeWhtRule, isApproved, normaliseGuideFee, isReviewExpense, stampReviewTaxFree, type Booking, type Expense, type GuideFee } from "@/lib/jobsheet";
import { ensureJobRef } from "@/lib/jobref";
import { scheduledStart, tourDayTimeline } from "@/lib/tour-day-timeline";
import { SLOT_TIMES } from "@/lib/slots";
import { roundGuides } from "@/lib/round-guides";
import { LOCKED_REASON } from "@/lib/private-tour";
import { tellGuideRemoved } from "@/lib/assignment-removal";
import { untagGuideSlotBookings } from "@/lib/offers";
import { approverNameOf } from "@/lib/jobsheet-approval";
import { guestContactsFor } from "@/lib/guest-contacts";
import { bookingZ, expenseZ, guideFeeZ, num } from "@/lib/jobsheet-schema";
import { canViewFinance, isAdmin } from "@/lib/roles";
import { redactRowsForNonAdmin } from "@/lib/certificates/access";
import { defaultAccountingDates, expenseDisposition, expenseMappingStatus, expenseRowsReady, guidePayoutTotal, peakSyncEligibility } from "@/lib/peak-sync";
import { peakJobStatus } from "@/lib/peak-job-status";
import { peakAccountMap } from "@/lib/peak-account-map";
import { bookingRef } from "@/lib/booking-ref";
import { readPastSheetGaps } from "@/lib/past-sheet-sync";
import { guideSlotBookings, keepReportedNoShows, SHEET_BOOKING_STATUSES, sheetRefs, toSheetBooking, type SheetBooking } from "@/lib/sheet-bookings";
import { ticketsFromRate } from "@/lib/rate-kind";
import { applyRateDefaults, expectedPayerFrom, jobRates } from "@/lib/rate-payer";
import { sendJobSheetsForDate } from "@/lib/jobsheet-send";
import { removeTourEvents } from "@/lib/tour-calendar-sync";
import { hasHistoricalJobSheet, historicalDeleteConflict, isRestrictViolation } from "@/lib/historical-guard";
import { paymentDocumentLocks } from "@/lib/peak-payment-server";
import { documentHoldsJobs, documentStatus } from "@/lib/peak-payment-document";
import { handoverLock, handoverNeedsRecording } from "@/lib/tour-handover-server";
import { payerRuleReasons, stampPayerActor, type PayerRuleRow } from "@/lib/payer-rules";
import { releaseBlocker, releaseRows, withdrawnCertificateIds, type ReleasedRow } from "@/lib/certificates/release";
import { claimsServerOwned, mergeServerOwned, stripServerOwned, type ProtectedRow } from "@/lib/protected-expense-fields";
import { ensureRowIds } from "@/lib/expense-row-id";
import { attachmentsFor, mirrorAll } from "@/lib/expense-attachments/service";
import { carryNoReceipt } from "@/lib/expense-attachments/no-receipt-row";
import { linkAdvanceRows } from "@/lib/advances/link";
import type { SheetRow } from "@/lib/advances/settlement";
import type { Prisma } from "@prisma/client";
import { FIXED_ITEMS, operatorRowProblems } from "@/lib/guide-fixed-expenses";
import { reviewHistory } from "@/lib/job-expense-review";
import { carryGuideReported, guideVarianceCheck, type Row as SnapshotRow, type VarianceChange } from "@/lib/guide-snapshot";
import { accountForExpenseType } from "@/lib/peak-accounts";
import { isPrivateJob, jobTourName } from "@/lib/private-tour";

function ops(role?: string) {
  return role === "OPERATOR" || role === "ADMIN";
}

// Header fields auto-pulled from the guide's profile (operator is authorized to see PII).
async function guideHeader(guideId: string) {
  const u = await prisma.user.findUnique({ where: { guideId } });
  if (!u) return null;
  return {
    guideId: u.guideId, name: u.fullName || u.displayName, email: u.email,
    userId: u.id, external: u.external, // a one-off guide (lib/tour-handover): no login, PEAK contact made from FolkOPS
    tel: u.phone || "", taxId: decrypt(u.taxId), address: decrypt(u.currentAddress) || decrypt(u.idCardAddress),
    licenseNo: u.licenseNo || "", // tour-guide licence — recorded via /api/jobsheet/license
    // Stable supplier mapping. Its ABSENCE is what blocks sync — never fall back to
    // resolving this guide by name at post time.
    peakContactId: u.peakContactId || null,
    peakContactCode: u.peakContactCode || null,
    peakContactName: u.peakContactName || null,
  };
}

// GET ?guideId&date&slotIdx — operator only. Returns the saved sheet, or a
// default scaffold (preset expenses + standard guide fee) if none exists yet.
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const guideId = req.nextUrl.searchParams.get("guideId") || "";
  const date = req.nextUrl.searchParams.get("date") || "";
  const slotIdx = Number(req.nextUrl.searchParams.get("slotIdx") ?? "-1");
  if (!guideId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(slotIdx >= 0)) return NextResponse.json({ error: "bad-query" }, { status: 400 });

  // Operators/admin edit any sheet; a guide may only VIEW their own.
  const isOps = ops(session.user.role);
  if (!canViewFinance(session.user.role) && session.user.guideId !== guideId) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const [header, existing, assignment] = await Promise.all([
    guideHeader(guideId),
    prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } } }),
    prisma.assignment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } } }),
  ]);
  const tourId = existing?.tourId || assignment?.tourId || "";
  const tour = tourId ? await prisma.tour.findUnique({ where: { id: tourId } }) : null;

  // Give every saved sheet a job number. Sheets auto-created from a late-booking
  // combine never got one (ref stayed null → "auto on save"); assign the next ref
  // for the date the first time it's opened so the "No." always shows.
  if (existing && !existing.ref) {
    try {
      existing.ref = await ensureJobRef(existing.id, date);
    } catch { /* ref is best-effort; never block opening the sheet */ }
  }

  // Check-ins for this tour. Fetched as rows (not a count) so the job timeline can
  // show WHEN the guide arrived/started/completed; `checkedIn` is unchanged —
  // "the guide has checked in" — and still gates the guide's no-show boxes.
  const checkins = await prisma.checkin.findMany({ where: { guideId, date, slotIdx }, select: { type: true, at: true, lat: true, lng: true, distanceM: true, withinGeofence: true, recordedByRole: true }, orderBy: { at: "asc" } });
  const checkedIn = checkins.length > 0;
  // The tour day — check-in, start, check-out, report — for the guide and the operator alike
  // (lib/tour-day-timeline). The report is read here for both; the operator's history below
  // reads it again only for its own lines.
  const dayReport = await prisma.tourReport.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { submittedAt: true, noShow: true, leftEarly: true, completedPax: true } });
  // What Approve would certify, shown on the button to the one person whose click attests it
  // (lib/certificates/auto). Null for everybody else, and once approved.
  const attester = isOps && !isApproved(existing?.approvalStatus) && existing ? await actorMayAttest({ id: session.user.id ?? "", role: session.user.role ?? "" }) : false;
  const approveCertifies = attester ? (await certificatesDue({ guideId, date, slotIdx })).reduce((s, c) => s + c.totalSatang, 0) : 0;
  const tourDay = { scheduled: SLOT_TIMES[slotIdx] ?? null, steps: tourDayTimeline({ checkins, report: dayReport, start: scheduledStart(date, SLOT_TIMES[slotIdx] ?? "") }) };

  // Paid state for this slot. Once the operator has uploaded the slip / marked it paid
  // (per-tour TourPayment, or the guide's whole-month payroll), the guide's summary
  // shows the operator's FINAL official expenses (which equal the transfer) instead of
  // the report flow. Slip = per-tour e-slip, else the monthly batch slip.
  const period = date.slice(0, 7);
  const [tourPay, payroll] = await Promise.all([
    prisma.tourPayment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { status: true, paidAt: true, eslipUrl: true, peakRef: true, peakPaymentRef: true } }),
    prisma.payrollStatus.findUnique({ where: { guideId_period: { guideId, period } }, select: { status: true, paidAt: true, eslipUrl: true, peakRef: true } }),
  ]);
  // A month-level payroll only settles jobs that had already happened when the
  // transfer was made — see lib/payment-coverage. Without that check, a payroll
  // run on the 19th marked a tour on the 30th as paid before it took place.
  const cover = paymentCoverage(date, tourPay, payroll);
  const payment = {
    paid: cover.paid,
    paidAt: cover.paidAt,
    // The slip and the accounting ref follow whichever record actually paid it;
    // showing a payroll slip against a job that payroll did not cover would be
    // evidence for a transfer that never included this tour.
    slip: cover.source === "tour" ? tourPay?.eslipUrl ?? null : cover.source === "payroll" ? payroll?.eslipUrl ?? null : null,
    status: cover.paid ? "PAID" : tourPay?.status ?? null, // per-tour state for the finance sidebar
    peakRef: cover.source === "tour" ? tourPay?.peakRef ?? null : cover.source === "payroll" ? payroll?.peakRef ?? null : null,
    // Lets the sidebar say WHICH payment settled it, so a month-end date next to
    // a mid-month tour reads as the payroll run it is, not as an error.
    source: cover.source,
  };
  // The combined PEAK document this job is locked to ("Pay N jobs together"), if any —
  // created and awaiting payment, paid, or waiting on someone to check PEAK. The job's
  // own "Sync to PEAK" is refused while it holds the job (paymentDocumentLocks).
  const combinedDoc = tourPay?.peakPaymentRef
    ? await prisma.guidePaymentDocument.findUnique({ where: { paymentRef: tourPay.peakPaymentRef }, select: { paymentRef: true, status: true, peakDocumentNo: true, peakDocumentLink: true, total: true, jobs: true } })
    : null;
  const combinedPayment = combinedDoc && documentHoldsJobs(combinedDoc.status)
    ? { paymentRef: combinedDoc.paymentRef, status: documentStatus(combinedDoc.status), documentNo: combinedDoc.peakDocumentNo, documentLink: combinedDoc.peakDocumentLink, total: combinedDoc.total, jobCount: Array.isArray(combinedDoc.jobs) ? combinedDoc.jobs.length : 0 }
    : null;

  // Whether FolkOPS holds a PEAK document for this job (lib/peak-job-status) — the same
  // answer the Payments page shows. An unsaved sheet pays the standard fee.
  const peakStatus = peakJobStatus({
    sheet: existing, paymentRef: payment.peakRef,
    document: combinedDoc, amount: guidePayoutTotal(((existing?.expenses as Expense[]) ?? []), ((existing?.guideFee as GuideFee) ?? DEFAULT_GUIDE_FEE)).payout,
  });

  // A handover on this tour (lib/tour-handover): this guide handed it over part-way, or
  // took it over. The internal note is for operators only.
  const handoverRow = await prisma.tourHandover.findFirst({
    where: { date, slotIdx, revokedAt: null, OR: [{ fromGuideId: guideId }, { toGuideId: guideId }] },
    orderBy: { createdAt: "desc" },
  });
  const handover = handoverRow ? await (async () => {
    const role = handoverRow.fromGuideId === guideId ? "from" : "to";
    const otherGuideId = role === "from" ? handoverRow.toGuideId : handoverRow.fromGuideId;
    const other = await prisma.user.findUnique({ where: { guideId: otherGuideId }, select: { displayName: true, external: true } });
    // A handover recorded before sheets carried its note and copied guest list.
    const needsRecording = isOps && !!existing && await handoverNeedsRecording(handoverRow, role, existing.operatorNote);
    return { id: handoverRow.id, role, otherGuideId, otherName: other?.displayName ?? null, otherExternal: !!other?.external, time: handoverRow.handedOverAt, reason: handoverRow.reason, note: isOps ? handoverRow.note : null, needsRecording };
  })() : null;

  // Guide advances for this job, as the LEDGER holds them (lib/advances/job-view) — the
  // same numbers the PDF and the Drive document show. Only finance roles (OPERATOR/ADMIN/
  // ACCOUNTANT) receive the ledger. A guide receives the cut-down card (lib/advances/guide-card):
  // amount, Transferred, To return — no ADV number, reference, date, slip or PEAK detail.
  const advanceSheet = await prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { expenses: true } });
  const advanceView = await jobAdvanceView(prisma, { guideId, date, slotIdx, expenses: (advanceSheet?.expenses as unknown as Expense[]) ?? [] });
  const seesLedger = canViewFinance(session.user.role);
  const advance = seesLedger ? advanceView : undefined;
  const guideAdvance = seesLedger ? undefined : guideAdvanceCard(advanceView);

  // Collapse repeated guests to a single row — the same booking must appear only once
  // (a re-import or combine can leave a guest listed twice). The SAME booking can
  // arrive under two name spellings ("Romel Sierra" vs "Sierra, Romel"), so dedupe by
  // booking ref (the stable identity) first, then fall back to name for manual rows
  // with no ref. Keeps the first; blank (manual) rows are never merged.
  const dedupeByName = <T extends { name?: string; bookingNo?: string }>(rows: T[]): T[] => {
    const seen = new Set<string>(); const out: T[] = [];
    for (const r of rows) {
      const ref = (r?.bookingNo || "").trim().toLowerCase();
      const nm = (r?.name || "").trim().toLowerCase();
      const key = ref ? `ref:${ref}` : nm ? `nm:${nm}` : "";
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push(r);
    }
    return out;
  };

  // Current bookings at this date + slot. By default ALL combine into one job; if
  // the slot was SPLIT across guides, this guide sees only the bookings tagged to
  // them (plus any untagged).
  const allAtSlot = await prisma.booking.findMany({
    where: { date, slotIdx, status: { in: [...SHEET_BOOKING_STATUSES] } },
    select: { customerName: true, externalRef: true, confirmationCode: true, pax: true, assignedGuideId: true, isPrivate: true, status: true, noShow: true, noShowPax: true, source: true, rateTitle: true, arrivedAt: true },
    orderBy: { createdAt: "asc" },
  });
  // When each booking was ticked "มาแล้ว" at the meeting point, by either reference
  // (lib/guide-lifecycle recordArrival). Kept on the Booking, never in the saved sheet,
  // so saving the sheet can never wipe it.
  const arrivals: Record<string, string> = {};
  for (const b of allAtSlot) {
    if (!b.arrivedAt) continue;
    for (const r of [b.externalRef, b.confirmationCode]) if (r) arrivals[r] = b.arrivedAt.toISOString();
  }
  // Split slot → this guide's sheet is only the guests tagged to them (lib/sheet-bookings,
  // shared with the guide's expense report so a sheet gets the same guests either way).
  const linked = guideSlotBookings(allAtSlot, guideId);
  const liveBookings: SheetBooking[] = linked.map(toSheetBooking);
  // Private bookings, by either reference, for the ส่วนตัว / Joint labels — live from the
  // bookings, never saved in the sheet. The other guides at this time are for operators only.
  const privateRefs = allAtSlot.filter((b) => b.isPrivate).flatMap((b) => [b.externalRef, b.confirmationCode].filter((r): r is string => !!r));
  const round = isOps ? await roundGuides(date, slotIdx) : [];
  // A private job shows as "Private · <tour>" — on the page, for the office and the guide.
  const shownTour = tour ? { ...tour, name: jobTourName(tour.name, isPrivateJob(linked)) } : null;

  // Standard expense template (labels + prices) with pax left BLANK — the operator
  // fills the counts via "fill down" on the sheet, so nothing is silently auto-scaled
  // to a guest count that may be stale. Used for a fresh sheet AND to backfill a saved
  // sheet that has none (e.g. one auto-created from a late add, which writes only bookings).
  const catalogue = defaultExpensesForTour(tour?.name, tourId);
  const defaultExpenses = catalogue;
  // Never show an empty expense table / blank fee for a real tour — fall back to the
  // standard template + guide fee when the saved sheet has none.
  //
  // Expense rows go out redacted unless the reader is an admin. A row that a certificate
  // stands behind carries the certificate's id, its number and a reason sentence that
  // names it — and this response goes to the GUIDE for their own sheet. Closing the
  // certificate endpoints does nothing about that: the document's number travels here,
  // in the row, on a screen the guide is meant to see.
  //
  // Done inside `fill` because every saved-sheet answer on this route goes through it,
  // and a redaction applied at each return is a redaction somebody adds a fourth return
  // without.
  const seesCertificates = isAdmin(session.user.role);
  const fill = <T extends { expenses?: unknown; guideFee?: unknown }>(sheet: T) => {
    const expenses = Array.isArray(sheet.expenses) && sheet.expenses.length > 0 ? sheet.expenses : defaultExpenses;
    return {
      ...sheet,
      expenses: seesCertificates ? expenses : redactRowsForNonAdmin(expenses as Record<string, unknown>[]),
      guideFee: sheet.guideFee && typeof sheet.guideFee === "object" && Object.keys(sheet.guideFee as object).length ? sheet.guideFee : DEFAULT_GUIDE_FEE,
    };
  };

  // ── Job meta + timeline ────────────────────────────────────────────────────
  // Everything below is READ-ONLY presentation assembled from records that already
  // exist. Nothing is invented: an event appears only when its row/timestamp is
  // really there, so an empty timeline means nothing happened, not "not implemented".
  // Operator-only: the guide's view renders neither the timeline nor the header
  // meta, so a guide's page load must not pay for these queries at all.
  type AuditRow = { action: string; actorId: string | null; createdAt: Date; detail?: unknown };
  const [report, auditRows, operatorUser] = isOps
    ? await Promise.all([
      prisma.tourReport.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { submittedAt: true, noShow: true, leftEarly: true } }),
      existing ? prisma.auditLog.findMany({ where: { entityType: "JobSheet", entityId: existing.id }, select: { action: true, actorId: true, createdAt: true, detail: true }, orderBy: { createdAt: "asc" }, take: 60 }) : Promise.resolve([] as AuditRow[]),
      existing?.createdById ? prisma.user.findUnique({ where: { id: existing.createdById }, select: { displayName: true } }) : Promise.resolve(null),
    ])
    : [null, [] as AuditRow[], null];
  const actorIds = [...new Set(auditRows.map((r) => r.actorId).filter((x): x is string => !!x))];
  const actors = actorIds.length ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, displayName: true } }) : [];
  const actorName = (id: string | null) => (id ? actors.find((u) => u.id === id)?.displayName ?? null : null);

  // Audit actions worth showing on a job's own timeline, in the operator's words.
  const AUDIT_LABELS: Record<string, string> = {
    "jobsheet.saved": "Job sheet saved",
    "jobsheet.imported": "Job sheet imported",
    "jobsheet.guide_expenses": "Guide submitted expenses",
    "jobsheet.receipt_uploaded": "Receipt attached",
    "jobsheet.receipt_removed": "Receipt removed",
    "jobsheet.drive_saved": "Saved to Drive",
    "jobsheet.drive_saved_pdf": "PDF saved to Drive",
    "jobsheet.attendance_synced": "Attendance synced",
    "jobsheet.handed_over": "Tour handed over to another guide",
    "jobsheet.handover_undone": "Handover undone",
  };
  const CHECKIN_LABELS: Record<string, string> = { ARRIVE: "Guide arrived at meeting point", START: "Tour started", COMPLETE: "Tour completed" };
  const ev: { at: string; label: string; by?: string | null }[] = [];
  const push = (at: Date | string | null | undefined, label: string, by?: string | null) => { if (at) ev.push({ at: new Date(at).toISOString(), label, by: by ?? null }); };
  push(assignment?.createdAt, "Guide assigned");
  push(existing?.createdAt, "Job sheet created", operatorUser?.displayName ?? null);
  for (const c of checkins) push(c.at, CHECKIN_LABELS[c.type] ?? `Check-in: ${c.type}`);
  push(report?.submittedAt, `End-of-tour report submitted${report && (report.noShow || report.leftEarly) ? ` · ${report.noShow} no-show, ${report.leftEarly} left early` : ""}`);
  push(existing?.guideExpensesAt, "Guide expense report received");
  push(existing?.approvedAt, "Expenses approved");
  push(payment.paidAt, "Payment recorded");
  // A PEAK document's number stays on the timeline after it leaves the sheet: posted,
  // and — if it was voided in PEAK — recorded as voided.
  const detailOf = (r: AuditRow) => (r.detail && typeof r.detail === "object" ? r.detail as Record<string, unknown> : {});
  const auditLabel = (r: AuditRow): string | undefined =>
    r.action === "jobsheet.peak_synced" ? `Synced to PEAK · ${String(detailOf(r).documentNo ?? "")}`.replace(/ · $/, "")
      : r.action === "jobsheet.peak_voided" ? `PEAK document ${String(detailOf(r).previousDocumentNo ?? "")} recorded as voided in PEAK`
      : AUDIT_LABELS[r.action];
  for (const r of auditRows) { const l = auditLabel(r); if (l) push(r.createdAt, l, actorName(r.actorId)); }
  const history = isOps ? ev.sort((a, b) => a.at.localeCompare(b.at)) : [];

  // Header facts that live outside the sheet JSON. `ota` is the booking channel
  // (bokun/gyg/viator/manual) of this job's guests; `lead` is the first guest —
  // the booking the operator calls about. Both derived, nothing stored.
  // PEAK readiness for this sheet. Pure computation over data already loaded —
  // no PEAK call, nothing posted. `accounts` is config, `peak` is the verdict the
  // sidebar renders and the Sync action would gate on.
  const accounts = await peakAccountMap();
  // Who approved the expenses, by name — the sheet shows approval, not a certification.
  const approvedByName = await approverNameOf(prisma, existing?.approvedBy);
  // WhatsApp links for the guests, read live from Booking.phone — never stored on the
  // sheet. Operators, or the guide assigned to this job for their own guests only.
  const guestContacts = await guestContactsFor(prisma, { isOps, guideId: session.user.guideId }, { guideId, date, slotIdx });
  // Files behind each expense row, by row id (lib/expense-attachments), for whoever may see them.
  const attachments = existing ? await attachmentsFor(prisma, existing, { id: session.user.id ?? null, role: session.user.role, guideId: session.user.guideId ?? null }) : {};
  // Operator review (owner 2026-11-15, lib/job-expense-review): each fixed item's PEAK account as
  // FolkOPS maps it (read-only; null = not mapped — Admin/Accountant set it), and the review history.
  const review = isOps ? {
    expenseAccounts: await (async () => {
      const maps = await prisma.peakAccountMapping.findMany({ where: { isActive: true }, select: { folkopsCategory: true, peakAccountCode: true, peakAccountName: true, isActive: true } });
      return Object.fromEntries(FIXED_ITEMS.map((f) => { const m = accountForExpenseType(f.expenseType, maps); return [f.key, m ? { code: m.peakAccountCode, name: m.peakAccountName } : null]; }));
    })(),
    reviewHistory: existing ? await reviewHistory(prisma, existing.id) : [],
  } : {};
  // The last time the booking reconciliation moved this sheet's expected guest count
  // (lib/booking-reconcile) — shown as "Synced from booking · 6 → 8", never as attendance.
  const lastSync = existing ? await prisma.auditLog.findFirst({ where: { action: "jobsheet.expected_pax_changed", entityType: "JobSheet", entityId: existing.id }, orderBy: { createdAt: "desc" }, select: { createdAt: true, detail: true } }) : null;
  const bookingSync = lastSync ? (() => { const d = lastSync.detail as { oldExpectedPax?: number; newExpectedPax?: number; source?: string } | null; return { at: lastSync.createdAt.toISOString(), from: d?.oldExpectedPax ?? null, to: d?.newExpectedPax ?? null, source: d?.source ?? null }; })() : null;
  // The Rates the job's guests booked — what the sheet's default payers come from (lib/rate-payer).
  const rates = await jobRates(prisma, { guideId, date, slotIdx });
  const peak = !isOps ? null : (() => {
    const exps = ((existing?.expenses as Expense[]) ?? defaultExpenses) as Expense[];
    const gf = ((existing?.guideFee && Object.keys(existing.guideFee as object).length ? existing.guideFee : DEFAULT_GUIDE_FEE) as unknown) as GuideFee;
    const dates = defaultAccountingDates(date, existing ?? undefined);
    const state = {
      peakSyncStatus: existing?.peakSyncStatus ?? null,
      peakDocumentId: existing?.peakDocumentId ?? null,
      peakDocumentNo: existing?.peakDocumentNo ?? null,
      syncedAt: existing?.syncedAt ?? null,
      syncError: existing?.syncError ?? null,
      lastPayloadHash: existing?.lastPayloadHash ?? null,
    };
    const eligibility = peakSyncEligibility({
      expenses: exps, guideFee: gf, approved: isApproved(existing?.approvalStatus),
      peakContactId: header?.peakContactId, accountingDate: dates.accountingDate,
      origin: existing?.origin ?? null,
      accounts, jobRef: existing?.ref, bookings: (existing?.bookings as Booking[]) ?? [], state,
      advances: liveJobAdvances(advanceView.advances),
    });
    return {
      ...state,
      ...dates,
      paymentDate: existing?.paymentDate ?? null,
      accountsConfigured: Object.keys(accounts).length > 0,
      rowsReady: expenseRowsReady(exps, accounts), // the expense TABLE only — not the whole sheet
      contactMapped: !!header?.peakContactId,
      eligibility,
      // Per-row disposition so the table can label each line without duplicating
      // the rules on the client.
      // Indexed to match sheet.expenses so the client can look up rows[i] directly.
      // Review rewards are guide compensation, not tour cost — they are never mapped
      // to an expense account, so they carry NULL rather than a meaningless
      // "UNMAPPED / BLOCKED" that a later caller could wrongly count as a blocker.
      rows: exps.map((e) => (isReviewExpense(e) ? null : { mappingStatus: expenseMappingStatus(e, accounts), disposition: expenseDisposition(e, accounts) })),
      // The category → account chart itself, so the screen can re-derive each row's status
      // from what is on screen while it is being edited (rows above describe the SAVED sheet,
      // by index — stale, and on the wrong row, once a line is added, removed or recategorised).
      accounts,
    };
  })();

  const jobMeta = !isOps ? null : {
    operator: operatorUser?.displayName ?? null,
    ota: [...new Set(linked.map((b) => b.source).filter(Boolean))].join(" · ") || null,
    lead: linked[0]?.customerName ?? null,
    leadRef: linked[0] ? bookingRef(linked[0].externalRef, linked[0].confirmationCode) : null,
    meetingPoint: tour?.meetingPoint ?? null,
  };

  // Saved sheet: keep it live. Surface any booking that arrived AFTER it was saved
  // (e.g. a late add), so the assigned job always reflects the real guest list —
  // while keeping the operator's edits to the rows already on the sheet.
  if (existing) {
    // A past tour is a finished record: never auto-add or drop its bookings, so the
    // operator's curated sheet stays exactly as saved. Only upcoming/today sheets get
    // reconciled against live bookings (to surface late adds / re-slots).
    const todayBKK = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    // A replacement's guest list is a copy of the original guide's (lib/tour-handover):
    // those bookings belong to the original guide at this slot, and reconciling would
    // take every one of them off again. Kept exactly as saved, like a past tour.
    if (date < todayBKK || handover?.role === "to") {
      // Nothing is added by itself — but a person is told what is missing, and may add it
      // with one button (lib/past-sheet-sync). Not on a replacement's copy of the list.
      const pastBookingGaps = isOps && date < todayBKK && handover?.role !== "to" ? await readPastSheetGaps(prisma, { guideId, date, slotIdx }).catch(() => null) : null;
      return NextResponse.json({ pastBookingGaps, header, tour: shownTour, saved: true, canEdit: isOps, isAdmin: isAdmin(session.user.role), role: session.user.role ?? null, userId: session.user.id ?? null, checkedIn, tourDay, approveCertifies, payment, combinedPayment, handover, peakStatus, advance, guideAdvance, history, jobMeta, peak, approvedByName, guestContacts, arrivals, privateRefs, round, attachments, ...review, bookingSync, rates, sheet: fill({ ...existing, bookings: dedupeByName((Array.isArray(existing.bookings) ? existing.bookings : []) as SheetBooking[]) }), reconciledAdded: 0, reconciledRemoved: 0 });
    }
    const saved = (Array.isArray(existing.bookings) ? existing.bookings : []) as SheetBooking[];

    // Match a saved row to a live booking by BOOKING NUMBER only — the sole trustworthy
    // identity. A GYG ref and its GET- confirmation code both count as that booking's
    // number, so an old sheet that stored the GET- code still lines up with the same
    // guest's GYG ref (and we refresh the row to the GYG ref). We deliberately do NOT
    // bridge by name: two different guests can share a name under different booking
    // numbers (e.g. two "John Smith" on the 10 Jul tour), and those MUST stay two rows.
    // Name is a fallback only for a manual row that carries no booking number at all.
    const refKeys = (b: { externalRef?: string | null; confirmationCode?: string | null }) =>
      [b.externalRef, b.confirmationCode].map((x) => (x || "").trim().toLowerCase()).filter(Boolean);
    const canonRef = (b: { externalRef?: string | null; confirmationCode?: string | null }) => bookingRef(b.externalRef, b.confirmationCode);
    const rowRef = (r: SheetBooking) => (r.bookingNo || "").trim().toLowerCase();
    const matchLive = (r: SheetBooking) => {
      const rRef = rowRef(r);
      if (rRef) return linked.find((lb) => refKeys(lb).includes(rRef));  // numbered row: its number only
      const rName = (r.name || "").trim().toLowerCase();                 // manual row (no number): by name
      return rName ? linked.find((lb) => (lb.customerName || "").trim().toLowerCase() === rName) : undefined;
    };

    // A saved (numbered) row whose booking is now active at a DIFFERENT date OR slot was
    // re-slotted (incl. a Bokun date change, e.g. 26→27 Jun) — drop it. Matched strictly
    // by booking number so a same-name guest elsewhere never drags this row off the sheet.
    const savedRefs = [...new Set(saved.map((r) => (r.bookingNo || "").trim()).filter(Boolean))];
    const elsewhere = savedRefs.length ? await prisma.booking.findMany({
      where: {
        status: { in: ["PENDING", "OFFERED", "ASSIGNED"] },
        NOT: { date, slotIdx },
        OR: [{ externalRef: { in: savedRefs } }, { confirmationCode: { in: savedRefs } }],
      },
      select: { externalRef: true, confirmationCode: true },
    }) : [];
    const movedRefSet = new Set(elsewhere.flatMap(refKeys));
    // A guest who CANCELLED must come off the sheet. Until now reconcile could not
    // even see them: allAtSlot loads only PENDING/OFFERED/ASSIGNED, so a cancelled
    // row matched nothing, was not "moved" and was not "handed to another guide" —
    // and so fell through the filter below and stayed for ever. Production carried
    // 39 such rows across 20 sheets, 110 pax of guests who were not coming: tickets
    // bought for them, and a payout computed on their heads.
    const cancelledHere = savedRefs.length ? await prisma.booking.findMany({
      where: {
        date, slotIdx,
        status: { in: ["CANCELLED", "IGNORED"] },
        OR: [{ externalRef: { in: savedRefs } }, { confirmationCode: { in: savedRefs } }],
      },
      select: { externalRef: true, confirmationCode: true },
    }) : [];
    const cancelledRefSet = new Set(cancelledHere.flatMap(refKeys));
    // A guest re-tagged to ANOTHER guide at this same slot (a hybrid split) must drop
    // off this guide's saved sheet, so the two guides' sheets stay separated.
    const otherGuideRefSet = new Set(allAtSlot.filter((b) => b.assignedGuideId && b.assignedGuideId !== guideId).flatMap(refKeys));

    const inferTickets = !isApproved(existing.approvalStatus) && payment.status !== "PAID";
    const matched = new Map<SheetBooking, (typeof linked)[number]>();
    for (const r of saved) { const lb = matchLive(r); if (lb) matched.set(r, lb); }
    const coveredLive = new Set(matched.values());
    const kept = saved
      .filter((r) => {
        if (matched.has(r)) return true;                    // still active at this slot
        const rRef = rowRef(r);
        if (!rRef) return true;                             // manual row — always keep
        // The rule itself lives in lib/sheet-reconcile so it can be tested.
        return rowStays(sheetRowFate({
          matched: false, ref: rRef,
          cancelledRefs: cancelledRefSet, movedRefs: movedRefSet, otherGuideRefs: otherGuideRefSet,
        }));
      })
      .map((r) => {
        const lb = matched.get(r);
        if (!lb) return r;
        const row = { ...r, bookingNo: canonRef(lb) }; // refresh GET- → GYG
        // A blank Tickets on a saved row matched to its live booking is filled from the Rate
        // where the Rate is unambiguous (lib/rate-kind) — in this response only; the
        // operator's Save stores it. A value someone chose is never replaced, and an approved
        // or paid sheet is shown exactly as saved.
        if (inferTickets && !(row.tickets ?? "").trim()) { const t = ticketsFromRate(lb.rateTitle); if (t) row.tickets = t; }
        return row;
      });
    const added = linked
      .filter((lb) => !coveredLive.has(lb))
      .map(toSheetBooking)
      .map((r) => (inferTickets ? r : { ...r, tickets: "" })); // approved / paid: nothing inferred
    const reconciledRemoved = saved.length - kept.length;
    const sheet = fill({ ...existing, bookings: dedupeByName(kept.concat(added)) });
    return NextResponse.json({ header, tour: shownTour, saved: true, canEdit: isOps, isAdmin: isAdmin(session.user.role), role: session.user.role ?? null, userId: session.user.id ?? null, checkedIn, tourDay, approveCertifies, payment, combinedPayment, handover, peakStatus, advance, guideAdvance, history, jobMeta, peak, approvedByName, guestContacts, arrivals, privateRefs, round, attachments, ...review, bookingSync, rates, sheet, reconciledAdded: added.length, reconciledRemoved });
  }

  // No saved sheet yet — scaffold from the current bookings.
  const bookings = liveBookings.length
    ? liveBookings
    : [{ name: "", bookingNo: "", bookedPax: assignment?.pax ?? null, actualPax: null, tickets: "", status: "" }];

  return NextResponse.json({
    header, tour: shownTour, saved: false, canEdit: isOps, isAdmin: isAdmin(session.user.role), role: session.user.role ?? null, userId: session.user.id ?? null, checkedIn, tourDay, approveCertifies, payment, combinedPayment, handover, peakStatus, advance, guideAdvance, history, jobMeta, peak, guestContacts, arrivals, privateRefs, round, attachments, ...review, bookingSync, rates,
    sheet: { ref: null, guideId, date, slotIdx, tourId, status: "Confirmed", bookings: dedupeByName(bookings), expenses: defaultExpenses, guideFee: DEFAULT_GUIDE_FEE, operatorNote: null, approvalStatus: null, approvedBy: null, approvedAt: null, updatedAt: null },
  });
}


// PUT — operator only. Upserts the sheet; assigns a FOLK-BKK-… ref on first save.
export async function PUT(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  // Read the body once, before zod sees it. zod strips the server-owned fields as part
  // of parsing, so by the time `parsed.data` exists there is no way to tell whether the
  // sender tried to set one — and a request that tried is worth recording.
  const raw: unknown = await req.json().catch(() => null);
  const rawExpenses = (raw as { expenses?: unknown })?.expenses;
  const forged = claimsServerOwned(Array.isArray(rawExpenses) ? (rawExpenses as object[]) : []);
  const parsed = z.object({
    guideId: z.string().min(1), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotIdx: z.number().int().min(0),
    tourId: z.string().default(""), status: z.string().max(40).default("Confirmed"),
    bookings: z.array(bookingZ).max(20), expenses: z.array(expenseZ).max(40), guideFee: guideFeeZ,
    operatorNote: z.string().max(2000).optional().default(""),
    // The version of the sheet the browser was editing. Optional — an older client that
    // does not send it still saves — but when it is there, a save that would overwrite
    // somebody else's edit is refused instead of silently winning.
    baseUpdatedAt: z.string().datetime().optional(),
    // Which advance a Company Advance row was paid from, when more than one on the job could
    // have (lib/advances/link). A proposal: the server decides, and links one by itself when
    // only one advance fits.
    advanceChoices: z.array(z.object({ index: z.number().int().min(0).max(99), advanceId: z.string().min(1).max(64) })).max(40).optional(),
  }).safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "bad-body", detail: parsed.error.issues[0] ? `${parsed.error.issues[0].path.join(".")}: ${parsed.error.issues[0].message}` : undefined }, { status: 400 });
  const d = parsed.data;

  // The payer rules, enforced here and not only in the dropdown. A rule that lives in a
  // select element is a rule until somebody posts JSON — and these decide whether money
  // leaves the company, so they are refused server-side (lib/payer-rules).
  // The booked Rates: what each row's payer is expected to be (an override departs from the
  // Rate's suggestion when there is one), and what a row with no payer is suggested.
  const rates = await jobRates(prisma, { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx });
  const payerProblems = payerRuleReasons(d.expenses as PayerRuleRow[], "This sheet", expectedPayerFrom(rates));
  if (payerProblems.length) {
    return NextResponse.json({ error: "payer-rule", reasons: payerProblems, detail: payerProblems.join("\n") }, { status: 409 });
  }
  // Anything the server owns on a row is dropped here, before the row is looked at
  // again. A waiver or a payer stamp that arrived in the request body is one the sender
  // wrote for themselves; the real ones are read from the database further down and
  // carried across (lib/protected-expense-fields).
  d.expenses = stripServerOwned(d.expenses as ProtectedRow[]) as typeof d.expenses;

  const key = { guideId_date_slotIdx: { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx } };

  const existing = await prisma.jobSheet.findUnique({ where: key });
  let ref = existing?.ref ?? null; // a new sheet is numbered right after it is written (ensureJobRef)
  const operatorNote = d.operatorNote.trim() || null;

  // A guest the guide reported as a no-show stays on the sheet (owner rule, 2026-09-13).
  // Removing that row and saving puts it back — with its name, booked pax, and the
  // reported count — so the job keeps its record of who did not come.
  const [slotLive, guidesAtSlot, otherSheets] = await Promise.all([
    prisma.booking.findMany({
      where: { date: d.date, slotIdx: d.slotIdx, OR: [{ status: { in: [...SHEET_BOOKING_STATUSES] } }, { status: "CANCELLED", OR: [{ noShow: true }, { noShowPax: { gt: 0 } }] }] },
      select: { customerName: true, externalRef: true, confirmationCode: true, pax: true, assignedGuideId: true, isPrivate: true, noShow: true, noShowPax: true, status: true, tourId: true, rateTitle: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.assignment.count({ where: { date: d.date, slotIdx: d.slotIdx } }),
    prisma.jobSheet.findMany({ where: { date: d.date, slotIdx: d.slotIdx, NOT: { guideId: d.guideId } }, select: { bookings: true } }),
  ]);
  // A private tour's sheet is locked: a save cannot add another booking to it (lib/private-tour).
  if (existing && guideSlotBookings(slotLive.filter((b) => b.status !== "CANCELLED"), d.guideId).some((b) => b.isPrivate)) {
    const was = ((existing.bookings as unknown as SheetBooking[] | null) ?? []);
    const no = (r: { bookingNo?: string | null }) => (r.bookingNo ?? "").trim().toLowerCase();
    const filled = (l: { bookingNo?: string | null; name?: string | null }[]) => l.filter((r) => no(r) || (r.name ?? "").trim());
    const known = new Set([...was.map(no), ...slotLive.filter((b) => b.isPrivate).flatMap((b) => [b.externalRef, b.confirmationCode].map((x) => (x ?? "").trim().toLowerCase()))]);
    if (filled(d.bookings).some((r) => no(r) && !known.has(no(r))) || filled(d.bookings).length > Math.max(1, filled(was).length)) {
      return NextResponse.json({ error: "private-locked", reasons: [LOCKED_REASON], detail: LOCKED_REASON }, { status: 409 });
    }
  }
  const { rows: bookings, restored, mismatched } = keepReportedNoShows(d.bookings, slotLive, d.guideId, {
    guidesAtSlot, tourId: d.tourId || null, otherSheetRefs: sheetRefs(otherSheets),
  });

  // The save itself, in one transaction: read the row as it stands, carry the server's
  // own fields onto what is being written, and refuse if either the sheet moved under
  // this request or a signed-for row is not the row it was signed for.
  let payerReasons: { row: string; paidBy: string | null; reason: string }[] = [];
  let payerChanges: { row: string; from: string | null; to: string | null }[] = [];
  let amountChanges: { row: string; from: string; to: string }[] = [];
  let releasedRows: ReleasedRow[] = [];
  const isOpsSave = ops(session!.user!.role);
  let advanceLinks: { row: string; from: string | null; to: string | null }[] = [];
  let varianceChanges: VarianceChange[] = [];
  const written = await prisma.$transaction(async (tx) => {
    const current = await tx.jobSheet.findUnique({ where: key, select: { id: true, expenses: true, guideFee: true, updatedAt: true, approvalStatus: true } });
    if (current && d.baseUpdatedAt && new Date(d.baseUpdatedAt).getTime() !== current.updatedAt.getTime()) {
      return { kind: "stale" as const };
    }
    // A guide fee under ฿1,000 carries no withholding (owner decision 2026-10-25) — enforced
    // here, not only in the editor. Only when the fee is created or edited: an untouched fee
    // keeps the rate it was saved, and maybe paid, with (lib/jobsheet guideFeeWhtRule).
    const storedFee = (current?.guideFee ?? null) as GuideFee | null;
    d.guideFee = normaliseGuideFee(d.guideFee as GuideFee) as typeof d.guideFee;
    const FEE_KEYS = ["price", "time", "whtPct", "payType", "customPayable", "customNature", "adjustReason", "adjustNote"] as const;
    const feeEdited = !storedFee || FEE_KEYS.some((k) => (storedFee[k] ?? null) !== ((d.guideFee as GuideFee)[k] ?? null));
    // Approved or paid, the fee is what was approved or paid: unapprove first, as for any
    // change to the job's money. Compared with the fee in force, so saving a sheet that
    // stored none (it reads as the standard fee) is not an edit.
    if (current && feeEdited) {
      const inForce = guideFeeOrStandard(storedFee);
      const changed = FEE_KEYS.some((k) => (inForce[k] ?? null) !== ((d.guideFee as GuideFee)[k] ?? null));
      if (changed) {
        const [pay, job] = await Promise.all([
          tx.tourPayment.findUnique({ where: key, select: { status: true } }),
          tx.guidePaymentJob.findFirst({ where: { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx, active: true }, select: { id: true } }),
        ]);
        if (isApproved(current.approvalStatus) || pay?.status === "PAID" || job) return { kind: "fee-locked" as const };
      }
    }
    if (feeEdited) {
      const problems = feeAdjustmentProblems(d.guideFee as GuideFee);
      if (problems.length) return { kind: "fee-invalid" as const, problems };
      d.guideFee = guideFeeWhtRule(d.guideFee as GuideFee, storedFee) as typeof d.guideFee;
    }
    // Review incentives carry no withholding from 2026-10-06 (owner decision): a review row
    // added from that day is marked tax-free by the server; rows already on the sheet keep the
    // tax they were paid with (lib/jobsheet stampReviewTaxFree).
    d.expenses = stampReviewTaxFree((current?.expenses as Expense[]) ?? [], (d.expenses as Expense[]) ?? []).rows as typeof d.expenses;
    // An operator may correct a recorded payer while the job is not paid; once it is paid,
    // the payer is part of what was paid and stays.
    const [tp, activeJob] = await Promise.all([
      tx.tourPayment.findUnique({ where: key, select: { status: true } }),
      tx.guidePaymentJob.findFirst({ where: { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx, active: true }, select: { id: true } }),
    ]);
    const allowPayerChange = isOpsSave && tp?.status !== "PAID" && !activeJob;
    // Rows whose certificate was withdrawn are freed before the merge, on a job that is not
    // approved, paid or in PEAK (lib/certificates/release) — whichever order the office
    // withdrew and unapproved in.
    let storedRows = (current?.expenses as ProtectedRow[]) ?? [];
    if (isOpsSave && current) {
      const withdrawn = await withdrawnCertificateIds(tx, storedRows);
      if (withdrawn.size && !(await releaseBlocker(tx, { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx }, current.approvalStatus))) {
        const freed = releaseRows(storedRows, withdrawn);
        storedRows = freed.rows;
        releasedRows = freed.released;
      }
    }
    const merged = mergeServerOwned(storedRows, d.expenses as ProtectedRow[], ref || "This job sheet", { allowPayerChange });
    payerChanges = merged.payerChanges ?? [];
    amountChanges = merged.amountChanges ?? [];
    if (merged.conflicts.length) return { kind: "conflicts" as const, conflicts: merged.conflicts };
    // Stamped AFTER the merge, so a carried stamp is seen and left alone. Stamping the
    // request body instead would have put whoever pressed Save over the person who
    // actually recorded the payer.
    // A row with no payer, or only a default nobody confirmed, takes the default the booked
    // Rate gives it — after the merge, so a stamp, waiver or certificate request carried from
    // the stored row is seen and that row is left alone. Still a default: never stamped.
    const withDefaults = applyRateDefaults(merged.rows as ProtectedRow[], rates).rows;
    const stampedRows = stampPayerActor(withDefaults as PayerRuleRow[], session.user.id ?? null);
    // Which company advance each confirmed Company Advance row was paid from (lib/advances/link).
    const jobAdvances = await tx.guideAdvance.findMany({
      where: { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx, reversedAt: null },
      select: { id: true, advanceNo: true, guideId: true, date: true, slotIdx: true, allowedCategories: true, reversedAt: true },
    });
    const linked = linkAdvanceRows(stampedRows as SheetRow[], ((current?.expenses as SheetRow[] | null) ?? []), jobAdvances, { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx }, d.advanceChoices ?? []);
    if (linked.problems.length) return { kind: "advance-link" as const, problems: linked.problems };
    advanceLinks = linked.changes;
    const stamped = linked.rows as unknown as PayerRuleRow[];
    // Owner 2026-11-16: a cost the guide paid is Water / Bus / Ferry (Inc. Guide) on the operator's
    // sheet too (lib/guide-fixed-expenses operatorRowProblems). Rows unchanged since the last save
    // are history and pass; the rule bites when a row is added or edited.
    const fixedProblems = operatorRowProblems(stamped as unknown as Expense[], (current?.expenses as Expense[] | null) ?? []);
    if (fixedProblems.length) return { kind: "fixed-items" as const, problems: fixedProblems };
    // A reason given for a payer that departs from the expected one: kept on the row, and
    // named in this save's audit with who gave it (the row's own stamp says when).
    const before = ((current?.expenses as PayerRuleRow[] | null) ?? []);
    payerReasons = stamped.flatMap((e, i) => {
      const reason = (e.paidByReason ?? "").trim();
      if (!reason) return [];
      const was = before.find((b) => (b.description ?? "") === (e.description ?? "")) ?? before[i];
      return (was?.paidByReason ?? "").trim() === reason && (was?.paidBy ?? "") === (e.paidBy ?? "") ? [] : [{ row: (e.description ?? "").trim(), paidBy: e.paidBy ?? null, reason }];
    });
    // Every row gets its stable id (lib/expense-row-id), and the legacy receipt fields are
    // re-read from the attachments table: a file attached while this sheet was open in
    // another tab is not wiped by saving the older copy.
    // The guide's Water / Bus / Ferry snapshot is the server's (lib/guide-snapshot): carried from
    // the stored row by id, never taken from the request. A Price or Qty changed away from it in
    // this save needs a reason; put back to the guide's figures, it needs none.
    const withIds0 = ensureRowIds(stamped as unknown as Expense[]).rows;
    const variance = guideVarianceCheck((current?.expenses as SnapshotRow[] | null) ?? [], carryGuideReported((current?.expenses as SnapshotRow[] | null) ?? [], withIds0 as SnapshotRow[]));
    if (variance.problems.length) return { kind: "guide-variance" as const, problems: variance.problems };
    varianceChanges = variance.changes;
    const withIds = variance.rows as unknown as Expense[];
    // …and each row's "no receipt" reason is the stored one (lib/expense-attachments/no-receipt-row):
    // a save never sets it, so an older copy of the sheet cannot wipe or forge it.
    const expenses = carryNoReceipt((current?.expenses as { rowId?: string | null }[] | null) ?? [], current ? await mirrorAll(tx, current.id, withIds) : withIds) as unknown as Prisma.InputJsonValue;
    if (!current) {
      return { kind: "ok" as const, sheet: await tx.jobSheet.create({ data: { ref, guideId: d.guideId, date: d.date, slotIdx: d.slotIdx, tourId: d.tourId, status: d.status, bookings, expenses, guideFee: d.guideFee, operatorNote, createdById: session!.user!.id ?? null } }) };
    }
    // updatedAt in the WHERE: if another save landed between the read above and here,
    // this matches nothing and the request is told to reload rather than overwrite it.
    const hit = await tx.jobSheet.updateMany({
      where: { id: current.id, updatedAt: current.updatedAt },
      data: { tourId: d.tourId, status: d.status, bookings, expenses, guideFee: d.guideFee, operatorNote },
    });
    if (hit.count === 0) return { kind: "stale" as const };
    return { kind: "ok" as const, sheet: (await tx.jobSheet.findUnique({ where: { id: current.id } }))! };
  });
  if (written.kind === "fee-locked") {
    return NextResponse.json({ error: "fee-locked", reasons: ["This job is approved or paid, so its guide fee cannot be changed. Unapprove it first."] }, { status: 409 });
  }
  if (written.kind === "fixed-items") {
    return NextResponse.json({ error: "fixed-items", reasons: written.problems, detail: written.problems.join("\n") }, { status: 400 });
  }
  if (written.kind === "guide-variance") {
    return NextResponse.json({ error: "guide-variance", reasons: written.problems, detail: written.problems.join("\n") }, { status: 400 });
  }
  if (written.kind === "fee-invalid") {
    return NextResponse.json({ error: "fee-adjustment", reasons: written.problems }, { status: 400 });
  }
  if (written.kind === "stale") {
    return NextResponse.json({ error: "stale", reasons: ["This job sheet was saved by someone else while you had it open. Reload it and make the change again — saving now would quietly undo theirs."] }, { status: 409 });
  }
  if (written.kind === "advance-link") {
    return NextResponse.json({ error: "advance-link", reasons: written.problems, detail: written.problems.join("\n") }, { status: 409 });
  }
  if (written.kind === "conflicts") {
    return NextResponse.json({ error: "protected-row", reasons: written.conflicts, detail: written.conflicts.join("\n") }, { status: 409 });
  }
  let sheet = written.sheet;
  sheet.ref = await ensureJobRef(sheet.id, d.date);
  ref = sheet.ref;
  // Certification timestamp — the FIRST successful save stamps the document (the
  // date printed under the authorized signature). Set-once at the DB level: the
  // NULL guard in the WHERE means rapid double-saves or later edits can never
  // move an earlier stamp; only updatedAt keeps tracking modifications.
  if (!sheet.certifiedAt) {
    await prisma.jobSheet.updateMany({ where: { id: sheet.id, certifiedAt: null }, data: { certifiedAt: new Date() } });
    sheet = (await prisma.jobSheet.findUnique({ where: { id: sheet.id } })) ?? sheet;
  }
  // Keep the assignment's pax in sync with the job sheet's booking total, so the
  // dispatch board ("On-going tours") and the LINE job sheet match the Job Details.
  const paxTotal = bookings.reduce((s, b) => s + (b.bookedPax ?? 0), 0);
  if (paxTotal > 0) {
    await prisma.assignment.updateMany({ where: { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx }, data: { pax: paxTotal } });
  }
  // A sheet that is already approved and has just had a row confirmed as paid from an
  // advance: settle it now, as approval would have (lib/advances/auto). Operators only —
  // a guide's own save decides nothing about the ledger.
  let advanceSettled: Awaited<ReturnType<typeof autoSettleSheet>> = [];
  if (ops(session!.user!.role) && isApproved(sheet.approvalStatus)) {
    advanceSettled = await autoSettleSheet(prisma, { guideId: d.guideId, date: d.date, slotIdx: d.slotIdx }, { actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null }, "jobsheet.save");
    if (advanceSettled.some((x) => x.ok)) sheet = (await prisma.jobSheet.findUnique({ where: { id: sheet.id } })) ?? sheet;
  }
  const restoredNoShows = restored.map((r) => r.bookingNo);
  const noShowMismatches = mismatched;
  // Each Water / Bus / Ferry row saved away from the guide's report: the guide's Price and Qty,
  // the row's before and after, which of the two differ, the reason — and who and when (the
  // audit row's actor and time).
  if (varianceChanges.length) {
    await audit({ actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null, action: "jobsheet.guide_variance", entityType: "JobSheet", entityId: sheet.id, detail: { ref, changes: varianceChanges } });
  }
  await audit({ actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null, action: "jobsheet.saved", entityType: "JobSheet", entityId: sheet.id, detail: { ref, ...(restoredNoShows.length ? { restoredNoShows } : {}), ...(noShowMismatches.length ? { noShowMismatches } : {}), ...(forged ? { ignoredClientOwnedFields: true } : {}), ...(payerReasons.length ? { payerReasons } : {}), ...(payerChanges.length ? { payerChanges } : {}), ...(amountChanges.length ? { amountChanges } : {}), ...(advanceLinks.length ? { advanceLinks } : {}), ...(releasedRows.length ? { releasedFromWithdrawnCertificate: releasedRows } : {}) } });
  // The saved sheet goes back to whoever saved it — an operator, usually — so the rows
  // that a certificate stands behind are stripped on the way out for anyone but an admin.
  // The row they just saved is unchanged in the database; what they are not told is that
  // a certificate is what is holding it up.
  const out = isAdmin(session!.user!.role) ? sheet : { ...sheet, expenses: redactRowsForNonAdmin(sheet.expenses as Record<string, unknown>[]) };
  return NextResponse.json({ ok: true, sheet: out, restoredNoShows, noShowMismatches, advanceSettled });
}

// POST { date: "YYYY-MM-DD", guideId? }  — operator/admin only.
// Sends each assigned guide their personal job sheet for the day via LINE (if
// linked) and as an in-app notification (always, so nothing is missed).
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const parsed = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    guideId: z.string().min(1).optional(),
  }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { date, guideId } = parsed.data;

  const { count, lineSent, lineSkipped } = await sendJobSheetsForDate(date, guideId);
  if (count === 0) return NextResponse.json({ ok: true, count: 0, lineSent: 0, lineSkipped: [] });

  await audit({
    actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null,
    action: "jobsheet.sent", entityType: "Assignment",
    detail: { date, guides: count, lineSent, lineSkipped },
  });

  return NextResponse.json({ ok: true, count, lineSent, lineSkipped });
}


// DELETE { guideId, date, slotIdx, guardStarted? } — operator/admin only. Remove a single
// job sheet and the tour records tied to that slot (assignment, payment, check-ins, report,
// rating) AND hard-delete the slot's bookings — imported (bokun/gyg/viator) as well as
// manual — so a synced booking doesn't reappear as a job (see the block below). The operator
// must have already cancelled the booking on the OTA; this does NOT propagate to the channel.
// Used from Payments (undo a bad import / one-off tour) and from the Job Sheet page.
//   guardStarted: the Job Sheet page's Delete is a before-start-only action — pass this so
//   the delete is refused (409 tour-in-progress) once the guide has checked in, the same
//   guard Dispatch's Remove uses. Payments' undo path omits it, so it can still clear a
//   completed tour's bad import.
export async function DELETE(req: NextRequest) {
  const session = await auth();
  if (!ops(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const guideId = String(body?.guideId || "");
  const date = String(body?.date || "");
  const slotIdx = Number(body?.slotIdx);
  const guardStarted = body?.guardStarted === true;
  if (!guideId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(slotIdx >= 0)) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const where = { guideId, date, slotIdx };
  const locks = await paymentDocumentLocks([where]);
  if (locks.length) return NextResponse.json({ error: "payment-document-lock", reasons: locks, detail: locks.join("\n") }, { status: 409 });
  const handover = await handoverLock(date, slotIdx, guideId);
  if (handover) return NextResponse.json({ error: "handover-on-slot", reasons: [handover], detail: handover }, { status: 409 });

  // Before-start-only delete (from the Job Sheet page): once the guide has checked in the
  // tour is live or done — refuse it, so a running/finished tour isn't wiped by accident.
  if (guardStarted && (await prisma.checkin.count({ where })) > 0) {
    return NextResponse.json({ error: "tour-in-progress" }, { status: 409 });
  }

  // Clear the guide + operator Google Calendar events first so a deleted upcoming tour
  // doesn't linger as a ghost event. Best-effort; never blocks the delete.
  if (guardStarted) {
    const assignment = await prisma.assignment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } } });
    if (assignment) { try { await removeTourEvents(assignment); } catch { /* calendar cleanup is best-effort */ } }
  }

  // Imported bookings (bokun/gyg/viator) for this slot must go too, not just
  // manual ones: otherwise the surviving Booking is re-turned into a job by the
  // Bookings Inbox on the next sync and the row reappears on Payments (the
  // "won't stay deleted" bug for imported bookings). Snapshot them into the audit
  // trail first — they feed PEAK accounting and this is a hard delete.
  // Split-aware: a slot split across guides (any booking tagged with
  // assignedGuideId) only loses THIS guide's tagged bookings, never the co-guide's,
  // mirroring the split rule in GET above; a normal slot combines into one job so
  // all its bookings are this guide's.
  // NB: the operator must have already cancelled the booking on the OTA
  // (GetYourGuide); deleting here does NOT propagate to the channel.
  const atSlot = await prisma.booking.findMany({
    where: { date, slotIdx },
    select: { id: true, source: true, externalRef: true, confirmationCode: true, customerName: true, pax: true, status: true, paymentStatus: true, assignedGuideId: true, isPrivate: true },
  });
  const splitHere = atSlot.some((b) => b.assignedGuideId);
  // Another guide still holds this departure: its guests are theirs too. Deleting this
  // guide's job must never take the guests away from the tour (2026-10-14: a duplicate
  // job's sheet was deleted and the real guest went with it, leaving the remaining guide
  // with an empty tour until the next channel sync brought the booking back).
  const coGuides = await prisma.assignment.count({ where: { date, slotIdx, guideId: { not: guideId } } });
  const deletedBookings = splitHere ? atSlot.filter((b) => b.assignedGuideId === guideId) : coGuides ? [] : atSlot;
  const doomedIds = deletedBookings.map((b) => b.id);
  if (await hasHistoricalJobSheet(where)) {
    const c = historicalDeleteConflict();
    return NextResponse.json(c.body, { status: c.status });
  }
  // Financial history is never deleted with a job: a payment, slip, batch, PEAK document
  // or advance on it means this is reversed or voided, not erased (lib/payments-v2/history).
  const history = await financialHistoryBlockers(prisma, [where]);
  if (history.length) return NextResponse.json({ error: "financial-history", reasons: history, detail: history.join("\n") }, { status: 409 });
  const heldJob = await prisma.assignment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, select: { tourId: true } });
  await prisma.$transaction([
    prisma.checkin.deleteMany({ where }),
    prisma.tourReport.deleteMany({ where }),
    // The offer this guide had accepted for the slot is no longer theirs.
    prisma.jobOffer.updateMany({ where: { date, slotIdx, assignedGuideId: guideId, status: { not: "EXPIRED" } }, data: { status: "CANCELLED", assignedGuideId: null } }),
    prisma.guideRating.deleteMany({ where }),
    prisma.tourPayment.deleteMany({ where }),
    prisma.assignment.deleteMany({ where }),
    prisma.jobSheet.deleteMany({ where }),
    ...(doomedIds.length ? [prisma.booking.deleteMany({ where: { id: { in: doomedIds } } })] : []),
  ]);
  // A booking still tagged to this guide on a shared tour would point at nobody.
  if (coGuides) await untagGuideSlotBookings(guideId, date, slotIdx);
  await audit({ actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null, action: "jobsheet.deleted", entityType: "JobSheet", detail: { guideId, date, slotIdx, guardStarted, deletedBookings, keptForOtherGuides: coGuides > 0 ? atSlot.length - deletedBookings.length : 0 } });
  // The guide had this tour and no longer does — they are told, as Remove on Jobs tells them.
  if (heldJob) await tellGuideRemoved(guideId, date, slotIdx, heldJob.tourId, "The job was deleted by the operator.");
  return NextResponse.json({ ok: true, keptBookings: coGuides > 0 ? atSlot.length - deletedBookings.length : 0 });
}
