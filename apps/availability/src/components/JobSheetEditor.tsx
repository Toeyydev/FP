"use client";

import { isProtected, type ProtectedRow } from "@/lib/protected-expense-fields";
import { liveJobAdvances } from "@/lib/advances/coverage";
import SlipCheckPanel, { existingAdvanceHref, type SlipDecisionFields } from "./SlipCheckPanel";
import AdvanceBankSelect from "./AdvanceBankSelect";
import AdvancePeakStatus from "./AdvancePeakStatus";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import UpsellExtras from "./UpsellExtras";
import { InlineExtra, UpsellJobProvider } from "./upsell/UpsellJob";
import UpsellJobStaff from "./upsell/UpsellJobStaff";
import JobProcessStrip from "@/components/JobProcessStrip";
import TourDayTimeline from "@/components/TourDayTimeline";
import GuideNextStep from "@/components/GuideNextStep";
import type { TimelineStep } from "@/lib/tour-day-timeline";
import { isFoodTourId } from "@/lib/bookings";
import { adoptReportedExpenses, adoptReportedLine, droppedByAdoption, computeTotals, EXPENSE_CATEGORIES, expenseAccountingStatus, expenseAmount, expenseCategory, expenseCategoryLabel, isApproved, isReviewExpense, jobCostBreakdown, uncategorisedExpenseRows, noShowStats, noShowStatus, PEAK_SERVICE_COST_LABEL, reviewBelongsToJob, STANDARD_EXPENSE_DESCRIPTIONS, standardExpenseDescription, upgradeStandardDescriptions, guideFeeWhtRule, feeIsWhtFree, feeIsAdjusted, feeIsLegacyHalf, FEE_ADJUST_OTHER, FEE_ADJUST_REASONS, shownStandardFee, foodCostRows, reportedFoodCost, thb, type Booking, type Expense, type GuideFee, type GuidePayType, reviewRewardTotal } from "@/lib/jobsheet";
import { PAYMENT_SOURCES } from "@/lib/advance";
import AdvanceOperations, { type OpsData } from "./AdvanceOperations";
import { effectivePayer, expectedPayerFor, expenseKind, isOverride, MIN_PAYER_REASON } from "@/lib/payer-rules";
import { rateDefaultFor, RATE_KIND_LABEL, type JobRates, type RateKind } from "@/lib/rate-payer";
import { canonicalPaidBy, expenseDisposition, expenseMappingStatus, expenseRowsReady, figuresNeedRecheck, guidePayoutView, jobSheetTotals, tourCostBreakdown, type PeakAccountMap, type SyncDisposition } from "@/lib/peak-sync";
import { contactSaveDecision, contactSaveHint, contactBoxOpen } from "@/lib/peak-contact-action";
import { approvalView, JOB_SHEET_ROLE_NOTE_TH } from "@/lib/jobsheet-approval";
import CertificateReference from "@/components/CertificateReference";
import WhatsAppButton from "@/components/WhatsAppButton";
import TicketBadge from "@/components/TicketBadge";
import dynamic from "next/dynamic";
import SeparateGuideDialog from "@/components/SeparateGuideDialog";
import type { RoundGuide } from "@/lib/round-guides";
import MoveDepartureDialog from "@/components/MoveDepartureDialog";
import ChangeTourDialog from "@/components/ChangeTourDialog";
import { JOB_SHEET_COMPANY_INFO as CO } from "@/lib/company";
import { SLOT_TIMES } from "@/lib/slots";
import { shrinkImage, shrunkName } from "@/lib/shrink-image";
import ReceiptFiles, { type AttachmentView, type ReceiptChange } from "@/components/ReceiptFiles";
import HandoverDialog from "@/components/HandoverDialog";
import PeakPaymentDialog, { type CreatedDocument } from "@/components/PeakPaymentDialog";
import RecordPaymentDialog from "@/components/RecordPaymentDialog";
import RecordGuidePaymentDialog, { type PayableJob } from "@/components/RecordGuidePaymentDialog";
import { HANDOVER_REASON_LABEL, type HandoverReason } from "@/lib/tour-handover";
import { NAME_PREFIXES } from "@/lib/peak-guide-contact";
import ExpenseCertificatePanel from "@/components/ExpenseCertificatePanel";
import CopyMemo from "@/components/CopyMemo";
import GuideAdvanceCard from "@/components/GuideAdvanceCard";
import GuideTourExpenses from "@/components/GuideTourExpenses";
import GuideTicketReceipts from "@/components/GuideTicketReceipts";
import OperatorExpenseReview from "@/components/OperatorExpenseReview";
import GuideNotesPanel from "@/components/GuideNotesPanel";
import { ticketTopUp } from "@/lib/advances/ticket-topup";
import { fillDownKeepingReported, guideReportedLabel, snapshotOf, varianceFromGuide, type Row as SnapshotRow } from "@/lib/guide-snapshot";
import { fixedItemOf, isAdvanceRow, operatorRowProblems, shownAs, type ReportRow } from "@/lib/guide-fixed-expenses";
import type { GuideAdvanceCard as GuideAdvanceCardData } from "@/lib/advances/guide-card";
import { advanceMemo, returnMemo } from "@/lib/bank-memo";
import { ceDate } from "@/lib/ce-date";
// The scanner (camera + barcode reader) loads only when a guide opens it.
const TicketScanner = dynamic(() => import("@/components/TicketScanner"), { ssr: false });

const UNIT_OPTIONS = ["คน", "เที่ยว", "ครั้ง"];

type Header = { guideId: string; name: string; email: string; tel: string; taxId: string; address: string; licenseNo?: string; peakContactId?: string | null; peakContactCode?: string | null; peakContactName?: string | null; userId?: string; external?: boolean } | null;
type Tour = { id: string; name: string; time: string; durationMin?: number | null; meetingPoint?: string | null } | null;
// Read-only job facts assembled server-side from records that already exist.
type JobMeta = { operator: string | null; ota: string | null; lead: string | null; leadRef: string | null; meetingPoint: string | null } | null;
type HistoryEvent = { at: string; label: string; by?: string | null };
// PEAK readiness, computed server-side (lib/peak-sync). Read-only here: this screen
// never posts to PEAK and never invents a document number.
type PeakRow = null | { mappingStatus: "READY" | "NEEDS_REVIEW" | "UNMAPPED"; disposition: SyncDisposition };
type PeakInfo = {
  peakSyncStatus: string | null; peakDocumentId: string | null; peakDocumentNo: string | null;
  syncedAt: string | null; syncError: string | null; lastPayloadHash: string | null;
  accountingDate: string | null; documentDate: string | null; paymentDate: string | null;
  accountsConfigured: boolean; contactMapped: boolean; rowsReady: boolean;
  eligibility: { status: "NOT_READY" | "READY" | "SYNCING" | "SYNCED" | "FAILED" | "BLOCKED"; canSync: boolean; reasons: string[]; changedSinceSync: boolean };
  rows: PeakRow[];
  accounts?: PeakAccountMap; // the category → account chart; absent from an older server
} | null;

// Google Calendar "add event" link — opens a pre-filled event the guide saves
// in one tap (Google then sends its own reminders). Bangkok time → UTC.
function gcalUrl(tourName: string, date: string, slotIdx: number, durationMin: number, details: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [H, M] = (SLOT_TIMES[slotIdx] || "09:00").split(":").map(Number);
  const startMs = Date.UTC(y, m - 1, d, H, M) - 7 * 3600 * 1000;
  const f = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const dates = `${f(startMs)}/${f(startMs + durationMin * 60000)}`;
  const params = new URLSearchParams({ action: "TEMPLATE", text: `Folkpaths tour — ${tourName}`, dates, details });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
type Sheet = {
  ref: string | null; guideId: string; date: string; slotIdx: number; tourId: string; status: string;
  bookings: Booking[]; expenses: Expense[]; guideFee: GuideFee; updatedAt?: string | null;
  guideExpenses?: Expense[] | null; guideExpensesAt?: string | null; guideExpensesNote?: string | null;
  operatorNote?: string | null;
  approvalStatus?: string | null; approvedBy?: string | null; approvedAt?: string | null;
  certifiedAt?: string | null; // first successful save — the certification date (server-stamped, set once)
};
// Advance rows as returned by /api/jobsheet (paidAt on advances, returnedAt on returns).
// Phase 3: these come from the LEDGER (lib/advances/job-view), not re-added on the client.
type AdvanceRow = { peakSync?: import("./AdvancePeakStatus").AdvancePeakState | null; id: string; amount: number; paidAt?: string; returnedAt?: string; method: string; txRef?: string | null; peakRef?: string | null; slipUrl?: string | null; note?: string | null;
  advanceNo?: string; receiptNo?: string; receivedDate?: string; status?: string; settled?: number; outstanding?: number; allocated?: number; unallocated?: number; allocatedHere?: number;
  allowedCategories?: string[]; advanceDate?: string; used?: number; returned?: number };
type AdvanceTotals = { totalAdvancePaid: number; usedFromAdvance: number; totalReturned: number; deductedFromPayments: number; outstanding: number; taggedFromAdvance: number; tagsNotYetSettled: number; awaitingLink?: number };
/** A row paid from the job's advances together (lib/advances/pool), as the server stores it. */
type PooledView = { advancePool?: boolean | null; advanceSettlementParts?: { advanceNo: string; amountSatang: number }[] | null };
// A Company Advance row as settlement sees it (lib/advances/job-view JobAdvanceLine).
type AdvanceLine = { index: number; identity: string; description: string; amount: number; category: string | null; advanceId: string | null; settled: boolean; settledBy: string | null };
type AdvanceData = { advances: AdvanceRow[]; returns: AdvanceRow[]; totals: AdvanceTotals; lines?: AdvanceLine[]; jobSheetId?: string | null; sheetVersion?: string | null; status: string; frozen: boolean };
const EMPTY_ADVANCE: AdvanceData = { advances: [], returns: [], totals: { totalAdvancePaid: 0, usedFromAdvance: 0, totalReturned: 0, deductedFromPayments: 0, outstanding: 0, taggedFromAdvance: 0, tagsNotYetSettled: 0, awaitingLink: 0 }, lines: [], status: "NO_ADVANCE", frozen: false };
const dtShort = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
// Bilingual label — English with the Thai accounting term underneath, so the job
// sheet reads as a proper Thai accounting document (accountant-requested).
const TH = ({ en, th }: { en: string; th: string }) => (
  <>{en}<span className="js-th" style={{ display: "block", fontSize: 9.5, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", lineHeight: 1.2 }}>{th}</span></>
);

const numOrNull = (v: string): number | null => { if (v.trim() === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

function paxProblems(sheet: Pick<Sheet, "bookings" | "expenses">): string[] {
  const bad = (v: number | null | undefined) => v != null && (!Number.isInteger(v) || v < 0);
  return [
    ...sheet.bookings.flatMap((b, i) => [
      ...(bad(b.bookedPax) ? [`Booking row ${i + 1}: Booked Pax must be a whole number of zero or more.`] : []),
      ...(bad(b.actualPax) ? [`Booking row ${i + 1}: Actual Pax must be a whole number of zero or more.`] : []),
    ]),
    ...sheet.expenses.flatMap((e, i) => bad(e.pax) ? [`Expense row ${i + 1} (${e.description || "unnamed"}): quantity must be a whole number of zero or more.`] : []),
  ];
}

const CATEGORY_TH: Record<string, string> = { entrance: "ค่าบัตร", meal: "ค่าอาหาร", transport: "ค่าเดินทาง" };

export default function JobSheetEditor() {
  const router = useRouter();
  const sp = useSearchParams();
  const guideId = sp.get("guideId") || "";
  const date = sp.get("date") || "";
  const slotIdx = Number(sp.get("slotIdx") ?? "-1");

  const [header, setHeader] = useState<Header>(null);
  const [tour, setTour] = useState<Tour>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [saved, setSaved] = useState(false);
  // The version the last successful save produced — what approving right after a save reviewed.
  const savedVersion = useRef<string | null>(null);
  const [canEdit, setCanEdit] = useState(true);
  // The Rates this job's guests booked (lib/rate-payer): kinds seen, and bookings with none recorded.
  // The Rates this job's guests booked (lib/rate-payer): what a row's payer is SUGGESTED from.
  const [rates, setRates] = useState<JobRates | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  // A tour that already ran: bookings at its departure missing from this sheet, or on it
  // but still waiting in Bookings (lib/past-sheet-sync). Shown, never added by itself.
  type GapBooking = { id: string; ref: string; pax: number | null; source: string | null; status: string };
  const [pastGaps, setPastGaps] = useState<{ missing: GapBooking[]; unsettled: GapBooking[] } | null>(null);
  const [gapBusy, setGapBusy] = useState(false);
  // The slip check for a new advance (components/SlipCheckPanel); the server runs it again.
  const [slipReady, setSlipReady] = useState(false);
  const [slipFields, setSlipFields] = useState<SlipDecisionFields>({});
  // Who is looking (from the server): the Advance panel shows only what this role may do.
  const [role, setRole] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  // Which advance a Company Advance row was paid from, when more than one fits — sent with the
  // save as the operator's choice; the server decides (lib/advances/link).
  const [advanceChoices, setAdvanceChoices] = useState<Record<number, string>>({});
  const [chooser, setChooser] = useState<null | { index: number; options: AdvanceRow[] }>(null);
  const [approvedByName, setApprovedByName] = useState<string | null>(null);
  // WhatsApp links by booking number, read live from the bookings by the server — only for
  // guests this viewer may contact, and never saved on the sheet.
  const [guestContacts, setGuestContacts] = useState<Record<string, { whatsapp: string; display: string }>>({});
  // Booking ref → when the guide ticked "มาแล้ว" (Booking.arrivedAt; never part of the saved sheet).
  const [privateRefs, setPrivateRefs] = useState<string[]>([]); // private bookings (lib/private-tour)
  const [round, setRound] = useState<RoundGuide[]>([]); // every guide at this time — operators only
  const [separateOpen, setSeparateOpen] = useState(false); // แยกไกด์ (components/SeparateGuideDialog)
  const [arrivals, setArrivals] = useState<Record<string, string>>({});
  const [scanOpen, setScanOpen] = useState(false);
  // Row id → the files behind that expense row (lib/expense-attachments).
  const [attachments, setAttachments] = useState<Record<string, AttachmentView[]>>({});
  // Operator review (owner 2026-11-15): each fixed item's PEAK account and the review history.
  const [reviewHist, setReviewHist] = useState<{ at: string; action: string; by: string; detail: Record<string, unknown> }[]>([]);
  const [moveOpen, setMoveOpen] = useState(false); // Move departure (components/MoveDepartureDialog)
  const [tourOpen, setTourOpen] = useState(false); // Change tour, admin only (components/ChangeTourDialog)
  // The booking reconciliation's last change to the EXPECTED guest count (never attendance).
  const [bookingSync, setBookingSync] = useState<{ at: string; from: number | null; to: number | null; source: string | null } | null>(null);
  const [checkedIn, setCheckedIn] = useState(false);
  const [tourDay, setTourDay] = useState<{ scheduled: string | null; steps: TimelineStep[] } | null>(null);
  const [ticketsUnsaved, setTicketsUnsaved] = useState(false); // ticket rows follow the guest tags on screen, not yet stored
  const [approveCertifies, setApproveCertifies] = useState(0); // satang Approve would certify in this user's name
  const [payment, setPayment] = useState<{ paid: boolean; paidAt: string | null; slip: string | null; status?: string | null; peakRef?: string | null; source?: "tour" | "payroll" | null } | null>(null);
  // The combined PEAK document ("Pay N jobs together") holding this job, if any.
  // Another guide finished this tour, or this guide finished it for someone (api/tour-handover).
  const [handover, setHandover] = useState<{ id: string; role: "from" | "to"; otherGuideId: string; otherName: string | null; otherExternal: boolean; time: string; reason: string; note: string | null; needsRecording?: boolean } | null>(null);
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [handoverAsked, setHandoverAsked] = useState(false);
  const [peakPrefix, setPeakPrefix] = useState(2);
  const [peakStatus, setPeakStatus] = useState<{ state: "IN_PEAK" | "NOT_IN_PEAK" | "NOTHING_TO_POST"; documentNo: string | null; source: string | null } | null>(null);
  const [combinedPayment, setCombinedPayment] = useState<{ paymentRef: string; status: string | null; documentNo: string | null; documentLink: string | null; total: number; jobCount: number } | null>(null); // paid state + slip (from the operator)
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  // Pay this job from its own sheet (owner, 2026-11-07): the guide's jobs of the month as
  // Guide Payments lists them (/api/guide-payments/candidates — the same eligibility the
  // service enforces), so the button only shows where a payment would be accepted.
  type PayCandidate = { jobNo: string | null; date: string; slotIdx: number; tour: string; amountDue: number; eligible: boolean; blockedReason: string | null; accountingMonth: string };
  const [payRows, setPayRows] = useState<PayCandidate[] | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  // The last Save the server refused, and why. Kept on screen until a save succeeds, so
  // edits still showing after a refusal can never be read as saved. `stale` means the
  // sheet changed underneath this page: nothing more may be saved from it until it is
  // reloaded, or the next Save would undo whatever changed.
  const [saveProblem, setSaveProblem] = useState<{ stale: boolean; reasons: string[] } | null>(null);
  // The guide's unpaid jobs this month (api/pay/peak-document/candidates): one transfer
  // is one PEAK document, so they are offered together before this job alone.
  const [monthJobs, setMonthJobs] = useState<{ date: string; slotIdx: number; ref: string | null; tour: string; amount: number; ready: boolean; waiting: string | null }[] | null>(null);
  const [payTogetherOpen, setPayTogetherOpen] = useState(false);
  const [recordPay, setRecordPay] = useState<CreatedDocument | null>(null);
  const [showFull, setShowFull] = useState(false); // guides see the summary; expand for full sheet
  const [secTab, setSecTab] = useState<"all" | "details" | "expenses" | "fee">("all"); // operator section tabs — "all" keeps the classic single-scroll sheet
  const [drive, setDrive] = useState<{ enabled: boolean; connected: boolean }>({ enabled: false, connected: false }); // Google Drive save
  const [guideExp, setGuideExp] = useState<Expense[]>([]); // guide's own expense report (separate from official)
  const [foodSpent, setFoodSpent] = useState<string>(""); // food tour: the one food total the guide reports
  const [guideNote, setGuideNote] = useState(""); // free-text note with the guide's report
  const [expBusy, setExpBusy] = useState(false);
  const [fillPax, setFillPax] = useState(""); // "fill down": one guest count → every expense line's pax
  // Guide advance + settlement (cash movements — separate from expenses, see lib/advance)
  const [advance, setAdvance] = useState<AdvanceData>(EMPTY_ADVANCE);
  // A guide's cut-down Company ADV (the server sends a guide this instead of `advance`).
  const [guideAdv, setGuideAdv] = useState<GuideAdvanceCardData | null>(null);
  // Whether the job's advances have been read from the server yet. Until they have, "no
  // advance on record" is not something this screen may say.
  const [advanceLoaded, setAdvanceLoaded] = useState(false);
  const [advKind, setAdvKind] = useState<null | "advance" | "return">(null); // which record-form is open
  const [advanceBank, setAdvanceBank] = useState("");
  const [advForm, setAdvForm] = useState<{ amount: string; at: string; method: string; txRef: string; note: string; file: File | null; confirmedArrived: boolean }>({ amount: "", at: "", method: "bank", txRef: "", note: "", file: null, confirmedArrived: false });
  // A new advance: what it may pay for (entrance by default), its purpose, and why "other".
  const [advCats, setAdvCats] = useState<string[]>(["entrance"]);
  const [allowBusy, setAllowBusy] = useState(false); // the row's "allow this category on the advance" button
  // A food tour's advance is the food money (owner, 2026-09-23): Meals is ticked from the start.
  useEffect(() => { if (sheet?.tourId && isFoodTourId(sheet.tourId)) setAdvCats((c) => (c.includes("meal") ? c : [...c, "meal"])); }, [sheet?.tourId]);
  const [advPurpose, setAdvPurpose] = useState("");
  const [advOtherReason, setAdvOtherReason] = useState("");
  const [advBusy, setAdvBusy] = useState(false);
  // Operator screen only (the PDF prints everything): the More ▾ menu, and the parts of
  // the sheet that open on demand — guide details, the money detail, history & files,
  // and the guide's other unpaid jobs in the side panel.
  const [moreOpen, setMoreOpen] = useState(false);
  const [identOpen, setIdentOpen] = useState(false);
  const [moneyOpen, setMoneyOpen] = useState(false);
  const [histOpen, setHistOpen] = useState(false);
  const [jobsOpen, setJobsOpen] = useState(false);
  // Operator: the advance details under the one-line summary, closed by default.
  // Remembered on this device (a convenience only — the page works without it).
  const [advOpen, setAdvOpenState] = useState(false);
  useEffect(() => { try { if (localStorage.getItem("folkops.advanceDetailsOpen") === "1") setAdvOpenState(true); } catch { /* storage blocked */ } }, []);
  const setAdvOpen = (f: (o: boolean) => boolean) => setAdvOpenState((o) => { const n = f(o); try { localStorage.setItem("folkops.advanceDetailsOpen", n ? "1" : "0"); } catch { /* storage blocked */ } return n; });
  const [showCross, setShowCross] = useState(false); // expand the cross-check again after approval
  const [jobMeta, setJobMeta] = useState<JobMeta>(null); // operator / OTA / lead guest / meeting point
  const [history, setHistory] = useState<HistoryEvent[]>([]); // real recorded events only
  const [histTab, setHistTab] = useState<"timeline" | "files">("timeline");
  const [peak, setPeak] = useState<PeakInfo>(null);
  const [peakAccounts, setPeakAccounts] = useState<{ code: string; name: string }[]>([]);
  const [contactEdit, setContactEdit] = useState<string | null>(null); // inline PEAK-contact mapping
  const [peakContacts, setPeakContacts] = useState<{ id: string; name: string; code?: string | null; taxNumberMasked?: string | null }[] | null>(null);
  // Narrows the list. Finding the right contact stays a human act — this only
  // helps them look.
  const [contactSearch, setContactSearch] = useState("");
  const [contactsError, setContactsError] = useState("");
  // Computed server-side (lib/peak-contact-suggest) because the strongest signal is
  // the tax number, and the full number deliberately never leaves the server.
  const [contactSuggestion, setContactSuggestion] = useState<{ contactId: string; reason: string; explanation: string } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/jobsheet?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`, { cache: "no-store" });
    if (!r.ok) { setMsg("Could not load this job sheet."); return; }
    const d = await r.json();
    setPastGaps(d.pastBookingGaps ?? null);
    setHeader(d.header); setTour(d.tour); setSheet(d.sheet); setSaved(d.saved); setCanEdit(d.canEdit !== false); setRates(d.rates && Array.isArray(d.rates.kinds) && Array.isArray(d.rates.titles) ? d.rates : null); setIsAdmin(d.isAdmin === true); setRole(typeof d.role === "string" ? d.role : null); setUserId(typeof d.userId === "string" ? d.userId : null); setApprovedByName(typeof d.approvedByName === "string" ? d.approvedByName : null); setGuestContacts(d.guestContacts && typeof d.guestContacts === "object" ? d.guestContacts : {}); setArrivals(d.arrivals && typeof d.arrivals === "object" ? d.arrivals : {}); setPrivateRefs(Array.isArray(d.privateRefs) ? d.privateRefs : []); setRound(Array.isArray(d.round) ? d.round : []); setAttachments(d.attachments && typeof d.attachments === "object" ? d.attachments : {}); setBookingSync(d.bookingSync ?? null); setCheckedIn(!!d.checkedIn); setTourDay(d.tourDay && Array.isArray(d.tourDay.steps) ? d.tourDay : null); setApproveCertifies(Number(d.approveCertifies) || 0); setPayment(d.payment ?? null); setCombinedPayment(d.combinedPayment ?? null); setHandover(d.handover ?? null); setPeakStatus(d.peakStatus ?? null);
    setAdvance(d.advance ?? EMPTY_ADVANCE);
    setGuideAdv(d.guideAdvance ?? null);
    setAdvanceLoaded(!!d.advance);
    setJobMeta(d.jobMeta ?? null); setHistory(Array.isArray(d.history) ? d.history : []); setPeak(d.peak ?? null);
    // Seed the guide's expense report: their last submission if any, else the standard
    // expense lines (with prices) as a starting template to fill in.
    const s = d.sheet as Sheet;
    // The guide reports what they paid on tour — never the review reward (the operator's to record).
    setGuideExp((s?.guideExpenses && s.guideExpenses.length ? s.guideExpenses : (s?.expenses ?? [])).filter((e: Expense) => !isReviewExpense(e)).map((e: Expense) => ({ ...e })));
    setGuideNote(s?.guideExpensesNote ?? "");
    setReviewHist(Array.isArray(d.reviewHistory) ? d.reviewHistory : []);
  }, [guideId, date, slotIdx]);
  useEffect(() => { if (guideId && date && slotIdx >= 0) load(); }, [load, guideId, date, slotIdx]);
  // Other Tour Cost may have a standing default (set under PEAK sync), but a row
  // can always override it here — the row's own account wins. The chart is only
  // fetched when such a row exists: most sheets have none and should not pay for
  // the call.
  const needsAccountPicker = !!sheet?.expenses?.some(
    (e) => !isReviewExpense(e) && expenseCategory(e) === "other" && expenseAmount(e) > 0,
  );
  useEffect(() => {
    if (!needsAccountPicker || !canEdit || peakAccounts.length) return;
    fetch("/api/peak/accounts", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.ok && setPeakAccounts(d.accounts ?? []))
      .catch(() => {});
  }, [needsAccountPicker, canEdit, peakAccounts.length]);

  useEffect(() => { fetch("/api/jobsheet/drive").then((r) => (r.ok ? r.json() : null)).then((d) => d && setDrive({ enabled: !!d.enabled, connected: !!d.connected })).catch(() => {}); }, []);

  // Entrance-fee items (Grand Palace, Wat Pho, Wat Arun) are paid only for guests
  // whose tickets are "Included". Keep their pax in sync with that count.
  useEffect(() => {
    setSheet((prev) => {
      if (!prev) return prev;
      // Only sync attraction (ticket) pax to the ticket-included headcount ONCE the
      // operator has started tagging tickets. Until then, every expense pax is the
      // operator's to set (blank defaults + "Fill down"), so we never force it to 0.
      const anyTicketTagged = prev.bookings.some((b) => b.tickets === "included" || b.tickets === "not");
      if (!anyTicketTagged) return prev;
      const ATTRACTIONS = ["grand palace", "wat pho", "wat arun"];
      const inclPax = prev.bookings.reduce((s, b) => s + (b.tickets === "included" ? (b.actualPax ?? b.bookedPax ?? 0) : 0), 0);
      let changed = false;
      const expenses = prev.expenses.map((e) => {
        const isAttraction = ATTRACTIONS.some((a) => e.description.trim().toLowerCase().startsWith(a));
        if (isAttraction && e.pax !== inclPax) { changed = true; return { ...e, pax: inclPax }; }
        return e;
      });
      if (!changed) return prev;
      // The screen now differs from what is stored, and every figure in the Advance panel
      // is the stored one. Say so: Approve and the PDF save first only when this is false,
      // and a corrected count nobody saved left the panel adding up to the wrong total.
      if (canEdit && !isApproved(prev.approvalStatus) && !payment?.paid) { setSaved(false); setTicketsUnsaved(true); }
      return { ...prev, expenses };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(sheet?.bookings?.map((b) => [b.tickets, b.actualPax, b.bookedPax]))]);

  // MUST stay above the `if (!sheet) return` below. React counts hooks per render:
  // an effect placed after that early return does not run while `sheet` is null and
  // does once it loads, which is "Rendered more hooks than during the previous
  // render" — the whole page then dies with a client-side exception.
  // The guides already exist in PEAK, so this is a LINK, not a creation. Fetched
  // whenever the mapping control is on screen — which includes an unmapped guide,
  // where the box opens by itself. Guarding on `contactEdit` alone meant the box
  // sat on "Loading PEAK contacts…" without ever sending the request, because
  // nothing had opened it. A mapped guide still fetches nothing until asked.
  useEffect(() => {
    if (!peak || !contactBoxOpen(contactEdit, peak.contactMapped) || peakContacts !== null) return;
    // The guide goes with the request so the SERVER can suggest a contact: matching
    // on a tax number needs PEAK's full number, which never reaches the browser.
    const gid = sheet?.guideId;
    fetch(`/api/peak/contacts${gid ? `?guideId=${encodeURIComponent(gid)}` : ""}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.ok) { setPeakContacts(d.contacts ?? []); setContactSuggestion(d.suggestion ?? null); }
        else { setPeakContacts([]); setContactsError(d.error || "Could not load the PEAK contact list."); }
      })
      .catch(() => { setPeakContacts([]); setContactsError("Could not reach the server to load PEAK contacts."); });
  }, [contactEdit, peakContacts, sheet?.guideId, peak]);

  // Dispatch's "Hand over…" opens this page with ?handover=1: open the dialog once the
  // sheet has loaded. Above the early return, like every hook here.
  useEffect(() => {
    if (handoverAsked || !sheet || !canEdit || sp.get("handover") !== "1") return;
    setHandoverAsked(true);
    if (!handover) setHandoverOpen(true);
  }, [handoverAsked, sheet, canEdit, sp, handover]);

  const loadMonthJobs = useCallback(async () => {
    if (!sheet || !canEdit) { setMonthJobs(null); return; }
    try {
      const r = await fetch(`/api/pay/peak-document/candidates?guideId=${encodeURIComponent(sheet.guideId)}&date=${sheet.date}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      setMonthJobs(r.ok && Array.isArray(d.jobs) ? d.jobs : null);
    } catch { setMonthJobs(null); }
  }, [sheet?.guideId, sheet?.date, canEdit]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadMonthJobs(); }, [loadMonthJobs, peak?.peakDocumentNo, payment?.paid]);
  const approvedForPay = !!sheet && isApproved(sheet.approvalStatus);
  const loadPayRows = useCallback(async () => {
    if (!sheet || !canEdit || !approvedForPay || payment?.paid) { setPayRows(null); return; }
    try {
      const r = await fetch(`/api/guide-payments/candidates?period=${sheet.date.slice(0, 7)}&guideId=${encodeURIComponent(sheet.guideId)}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      setPayRows(r.ok && Array.isArray(d.rows) ? d.rows : null);
    } catch { setPayRows(null); }
  }, [sheet?.guideId, sheet?.date, canEdit, approvedForPay, payment?.paid]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadPayRows(); }, [loadPayRows]);
  // This job is unpaid and goes into PEAK only through a combined document (one per
  // transfer — lib/combined-payment perSheetSyncRefusal); the candidates include it.
  const thisInMonthJobs = !!sheet && (monthJobs ?? []).some((j) => j.date === sheet.date && j.slotIdx === sheet.slotIdx);
  // Paid on its own record but not in PEAK: it goes in with its transfer, from Payments.
  const paidNotInPeak = !!payment?.paid && payment.source !== "payroll";
  if (!sheet) return <div className="wrap"><section className="panel"><div className="op-empty">{msg || "…"}</div></section></div>;

  const t = computeTotals(sheet.expenses, sheet.guideFee);
  // Cost view: tour operating rows, plus a review reward only when it belongs to
  // THIS job (lib/jobsheet) — a carried-over reward is payment, not job cost.
  const cost = jobCostBreakdown(sheet.expenses, sheet.guideFee, sheet.ref, sheet.bookings);
  // Who actually paid each row — the one calculator the documents and the payment
  // screens use, so this table cannot disagree with them about the same job.
  const payer = tourCostBreakdown(sheet.expenses, sheet.guideFee);
  // Every figure the Summary shows, derived once (lib/peak-sync). Net Pay excludes
  // Company Direct rows — the company already paid those vendors directly, so
  // reimbursing them would pay for the same thing twice.
  const money = jobSheetTotals(sheet.expenses, sheet.guideFee, sheet.ref, sheet.bookings);
  // Which figures are not yet safe to pay from, and why. Marked AT the number as
  // well as listed, so nobody reads a total without seeing that it is provisional.
  // Each row's account status, from the rows ON SCREEN (owner, 21 Nov 2026): the server's
  // per-row verdict describes the saved sheet by index, so after adding, removing or
  // recategorising a line it went stale and landed on the wrong row ("No account" on a
  // mapped Ferry). Same pure rule and the same chart the server uses (lib/peak-sync).
  const peakRows: PeakRow[] | undefined = peak?.accounts
    ? sheet.expenses.map((e) => (isReviewExpense(e) ? null : { mappingStatus: expenseMappingStatus(e, peak.accounts), disposition: expenseDisposition(e, peak.accounts) }))
    : peak?.rows;
  const peakRowsReady = peak?.accounts ? expenseRowsReady(sheet.expenses, peak.accounts) : !!peak?.rowsReady;
  const recheck = figuresNeedRecheck(sheet.expenses, money, {}, peakRows?.map((r) => r?.mappingStatus),
    // Operators only: the guide's own view shows what the guide reported, not who is held to account for a payer.
    canEdit && advanceLoaded ? { advances: liveJobAdvances(advance.advances) } : {});
  const flagged = (f: "totalTourExpenses" | "reimbursementDue" | "netPayToGuide") => recheck.some((r) => r.field === f);
  const ro = !canEdit; // read-only (guide view)
  // Guides may tick no-shows only AFTER they've checked in AND within 30 min of the
  // tour start (that's when who turned up is known). Operators can mark any time.
  const startMs = Date.parse(`${sheet.date}T00:00:00Z`) + (((SLOT_TIMES[sheet.slotIdx] || "00:00").split(":").map(Number).reduce((h, m) => h * 60 + m, 0)) * 60_000) - 7 * 3600 * 1000;
  const inNoShowWindow = Date.now() >= startMs && Date.now() <= startMs + 30 * 60_000;
  const canMarkNoShow = canEdit || (checkedIn && inNoShowWindow);
  // "มาแล้ว": a guide ticks guests off from check-in until the no-show window closes.
  const canMarkArrived = canEdit || (checkedIn && Date.now() <= startMs + 30 * 60_000);
  const isPrivateRow = (b: Booking) => !!b.bookingNo && privateRefs.includes(b.bookingNo.trim());
  const arrivedOf = (b: Booking) => (b.bookingNo ? arrivals[b.bookingNo.trim()] : undefined) ?? null;
  const bkkTime = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });
  const markArrived = async (b: Booking, on: boolean) => {
    const ref = b.bookingNo.trim();
    if (!ref) return;
    const before = arrivals[ref];
    setArrivals((m) => { const n = { ...m }; if (on) n[ref] = before ?? new Date().toISOString(); else delete n[ref]; return n; });
    const res = await jfetch("/api/jobsheet/arrived", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet!.guideId, date: sheet!.date, slotIdx: sheet!.slotIdx, bookingNo: ref, arrived: on }) }).catch(() => null);
    const d = res && res.ok ? await res.json().catch(() => null) : null;
    if (!d?.ok) {
      setArrivals((m) => { const n = { ...m }; if (before) n[ref] = before; else delete n[ref]; return n; });
      setMsg("Arrival not saved — try again");
      return;
    }
    setArrivals((m) => { const n = { ...m }; if (d.arrivedAt) n[ref] = d.arrivedAt; else delete n[ref]; return n; });
  };
  // Any edit marks the sheet dirty, so the PDF / Excel / e-slip buttons (which
  // auto-save only when !saved) always persist the change before exporting/uploading.
  const up = (patch: Partial<Sheet>) => { setSheet({ ...sheet, ...patch }); setSaved(false); if (msg) setMsg(""); };
  const setBooking = (i: number, p: Partial<Booking>) => up({ bookings: sheet.bookings.map((b, j) => j === i ? { ...b, ...p } : b) });
  // Guide (or operator) records how many of a booking's guests didn't arrive
  // (0 = all came, whole pax = fully absent, in between = partial). Persists to the
  // Booking so it shows in the operator's Tour Log; updates the row locally without
  // dirtying the sheet.
  const markNoShow = async (i: number, b: Booking, noShowPax: number) => {
    const P = b.bookedPax ?? 0;
    const ns = Math.max(0, Math.min(noShowPax, P || noShowPax));
    setSheet((s) => s ? { ...s, bookings: s.bookings.map((x, j) => j === i ? { ...x, noShowPax: ns, status: noShowStatus(ns, x.bookedPax), actualPax: Math.max(0, (x.bookedPax ?? 0) - ns) } : x) } : s);
    if (!b.bookingNo) return;
    // Record it first — the API also mirrors the count / status / actual pax onto the sheet.
    // Refused or unreachable: put the row back and say so, rather than show a change that was
    // never saved.
    const res = await jfetch("/api/jobsheet/noshow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet!.guideId, date: sheet!.date, slotIdx: sheet!.slotIdx, bookingNo: b.bookingNo, noShowPax: ns }) }).catch(() => null);
    if (!res || !res.ok) {
      setSheet((s) => s ? { ...s, bookings: s.bookings.map((x, j) => j === i ? b : x) } : s);
      setMsg("No-show not saved — try again");
      return;
    }
    // …then upload a fresh copy to the Folkpaths Drive right away so the operator's
    // record reflects it immediately (best-effort; needs a saved sheet + Drive).
    if (drive.enabled && drive.connected) {
      try {
        const r = await jfetch("/api/jobsheet/drive", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet!.guideId, date: sheet!.date, slotIdx: sheet!.slotIdx }) });
        setMsg(r.ok ? (ns > 0 ? "No-show saved & uploaded to Drive ✓" : "Updated & uploaded to Drive ✓") : "No-show saved ✓");
      } catch { setMsg("No-show saved ✓"); }
    } else setMsg(ns > 0 ? "No-show saved ✓" : "Updated ✓");
  };
  // Guide Payment: Standard fee vs what this job actually pays (lib/jobsheet payableGuideFee).
  const feeReduced = feeIsAdjusted(sheet.guideFee) || feeIsLegacyHalf(sheet.guideFee);
  const feeLocked = isApproved(sheet.approvalStatus) || !!payment?.paid;
  const setFeeAdjust = (p: Partial<GuideFee>) => up({ guideFee: guideFeeWhtRule({ ...sheet.guideFee, ...p }, sheet.guideFee) });
  // A legacy half (count 0.5) becomes a real rate × 1 the moment its type is chosen, so 50% of
  // it is not a quarter.
  const setPayType = (v: GuidePayType) => setFeeAdjust({
    time: feeIsLegacyHalf(sheet.guideFee) ? 1 : sheet.guideFee.time,
    payType: v === "FULL" ? null : v,
    ...(v === "CUSTOM" ? {} : { customPayable: null, customNature: null }),
    ...(v === "FULL" ? { adjustReason: null, adjustNote: null } : {}),
  });
  const setExpense = (i: number, p: Partial<Expense>) => up({ expenses: sheet.expenses.map((e, j) => j === i ? { ...e, ...p } : e) });
  const sum = (key: "bookedPax" | "actualPax") => sheet.bookings.reduce((s, b) => s + (b[key] ?? 0), 0);
  // Total no-show pax reported across the sheet's bookings (per-booking count, with a
  // fallback for legacy rows that only carry the "no-show" status).
  const noShow = noShowStats(sheet.bookings);
  const noShowTotal = noShow.pax;
  // Guests ticked "มาแล้ว" against everyone booked on the sheet.
  const arrivedPax = sheet.bookings.reduce((n, b) => n + (arrivedOf(b) ? Math.max(0, (b.bookedPax ?? 0) - (b.noShowPax ?? 0)) : 0), 0);
  const bookedTotal = sheet.bookings.reduce((n, b) => n + (b.bookedPax ?? 0), 0);

  // ---- Advance / settlement (cash movements; never part of the expense total) ----
  // Phase 3: the balance is the LEDGER's (lib/advances), sent with the sheet. Tagging an
  // expense "from the advance" proposes a settlement; it no longer moves the balance on
  // its own, and a return settles nothing until an operator confirms and allocates it.
  const advT = advance.totals;
  const todayBKKstr = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  const tourCompleted = sheet.date < todayBKKstr || checkedIn;
  const hasAdvance = advance.advances.length > 0 || advance.returns.length > 0;
  // Expense rows marked "From company advance" — the summary shows even before an advance exists.
  const advRows = sheet ? sheet.expenses.filter((e) => e.paidBy === "advance").length : 0;
  const liveAdvances = advance.advances.filter((a) => a.status !== "VOID");
  // Ticket money still to send (owner, 1 Dec 2026): bookings with tickets included can arrive
  // after the advance went out, and the office lost track of the total (lib/advances/ticket-topup).
  const topUp = ticketTopUp(sheet.bookings, sheet.expenses, liveAdvances.map((a) => ({ amount: Number(a.amount) || 0 })));
  // What of the job's advance the guide still holds — shown on "Pay & PEAK" before a transfer.
  const advanceStillOut = advanceLoaded && advance.advances.length > 0 ? Math.max(0, advT.outstanding) : 0;
  const payThis = payRows?.find((r) => r.date === sheet?.date && r.slotIdx === sheet?.slotIdx) ?? null;
  // The older labels some summaries still use, derived from the ledger status (lib/advances/summaries).
  const advSt: "SETTLED" | "NOT_REQUIRED" | "PENDING_SETTLEMENT" | "OPEN" =
    advance.status === "SETTLED" ? "SETTLED" : advance.status === "NO_ADVANCE" ? "NOT_REQUIRED" : advance.status === "RETURN_DUE" || tourCompleted ? "PENDING_SETTLEMENT" : "OPEN";
  const advChip = advance.status === "SETTLED"
    ? <span className="badge active">✓ Settled</span>
    : advance.status === "NO_ADVANCE"
      ? <span className="badge muted">No advance</span>
      : advance.status === "NEEDS_REVIEW"
        ? <span className="badge pending">Needs review — the advance ledger does not add up</span>
        : advance.status === "RETURN_DUE" || tourCompleted
          ? <span className="badge pending">Return due {thb(advT.outstanding)}</span>
          : <span className="badge invited">{advance.status === "IN_USE" ? "In use" : "Open"} · {thb(advT.outstanding)} out</span>;


  const advError = (d: { error?: string; reasons?: string[]; detail?: string }, status: number) =>
    status === 503 ? (d.detail ?? "Recording is paused while advances move to the new ledger — try again shortly.")
    : d.error === "no-sheet" ? (canEdit ? "Save the sheet first." : "Ask the operator to save the job sheet first.")
    : d.error === "duplicate" ? "That amount was just recorded — refresh before recording it again."
    : d.error === "forbidden" ? "Not allowed."
    : d.error === "bad-amount" ? "Enter a positive amount in baht."
    : (d.error === "not-connected" || d.error === "not-configured") ? "Connect Google Drive first (slip upload)."
    : d.detail || d.reasons?.join(" · ") || "Couldn't record it — try again.";

  async function submitAdvance(kind: "advance" | "return") {
    if (!sheet) return;
    const amt = Number(advForm.amount.replace(/[,\s]/g, ""));
    if (!Number.isFinite(amt) || amt <= 0) { setMsg("Enter a positive amount in baht."); return; }
    if (advForm.method === "bank" && !advForm.txRef.trim()) { setMsg("ใส่เลขอ้างอิงรายการโอนจากธนาคาร"); return; }
    if (kind === "advance" && !advCats.length) { setMsg("Choose at least one category this advance may pay for."); return; }
    if (kind === "advance" && advCats.includes("other") && advOtherReason.trim().length < 8) { setMsg("Say why this advance may pay for other costs (at least 8 characters)."); return; }
    if (!advForm.file) { setMsg("แนบสลิปโอนเงินก่อนบันทึก"); return; }
    if (advForm.method === "bank" && canEdit && !advanceBank) { setMsg("เลือกบัญชีธนาคารบริษัทที่เงินจริงเข้า–ออก"); return; }
    // The advance keys off the job sheet existing — not off this page's unsaved edits. A sheet
    // never saved is saved first; one that exists is left as it is, so an edit that cannot be
    // saved yet (a ticket row waiting for this very advance) does not block recording it.
    if (canEdit && !saved && !sheet.updatedAt) { const ok = await save(); if (!ok) return; }
    setAdvBusy(true); setMsg("");
    const fd = new FormData();
    fd.append("kind", kind); fd.append("guideId", sheet.guideId); fd.append("date", sheet.date); fd.append("slotIdx", String(sheet.slotIdx));
    fd.append("amount", advForm.amount);
    if (advForm.at) fd.append("at", advForm.at);
    fd.append("method", advForm.method);
    if (advanceBank) fd.append("bankAccount", advanceBank);
    if (advForm.txRef.trim()) fd.append("txRef", advForm.txRef.trim());
    if (advForm.note.trim()) fd.append("note", advForm.note.trim());
    if (kind === "return" && canEdit && advForm.confirmedArrived) fd.append("confirmedArrived", "1");
    if (kind === "advance") {
      for (const [k, v] of Object.entries(slipFields)) if (v) fd.append(k, v);
      fd.append("allowedCategories", advCats.join(","));
      if (advPurpose.trim()) fd.append("purpose", advPurpose.trim());
      if (advCats.includes("other")) fd.append("otherReason", advOtherReason.trim());
    }
    if (advForm.file) {
      let blob: Blob = advForm.file;
      try { blob = await shrinkImage(advForm.file); } catch { /* keep original */ }
      fd.append("file", blob, shrunkName(advForm.file.name, blob));
    }
    const r = await jfetch("/api/jobsheet/advance", { method: "POST", body: fd });
    const d = await r.json().catch(() => ({}));
    setAdvBusy(false);
    if (!r.ok) {
      setMsg(advError(d, r.status));
      // One transfer is one advance: open the one that already holds it, in a new tab.
      if (r.status === 409 && d.duplicateOf?.id && window.confirm(`${d.hint ?? "This transfer is already recorded."}\n\nOpen ${d.duplicateOf.advanceNo} on Payments → Advances?`)) window.open(existingAdvanceHref(d.duplicateOf.id), "_blank");
      return;
    }
    setAdvance({ ...EMPTY_ADVANCE, ...d });
    setAdvKind(null); setAdvForm({ amount: "", at: "", method: "bank", txRef: "", note: "", file: null, confirmedArrived: false });
    setMsg(kind === "advance" ? "Advance recorded ✓"
      : d.returns?.some((x: AdvanceRow) => x.status === "CLAIMED") ? "Return recorded — waiting to be checked against the bank ✓"
      : "Return recorded as received ✓ — allocate it to the advance under Payments → Advances");
  }

  // Re-read the job's advances from the server (lib/advances/job-view) after any advance action
  // or save — every figure on the panel is the server's.
  // Allow one more category on an advance (POST /api/advances/:id/categories — audited, refused
  // server-side when advance writes are frozen), then re-read the advance so the row's payer works.
  async function allowCategory(a: { id: string; advanceNo?: string; allowedCategories?: string[] }, category: string) {
    setAllowBusy(true); setMsg("");
    try {
      const allowed = a.allowedCategories?.length ? a.allowedCategories : ["entrance"];
      const r = await jfetch(`/api/advances/${a.id}/categories`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ allowedCategories: [...new Set([...allowed, category])], otherReason: null }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg(Array.isArray(d.reasons) && d.reasons.length ? d.reasons.join(" · ") : String(d.detail ?? d.error ?? `Not done (HTTP ${r.status})`)); return; }
      await refreshAdvance();
      setMsg(`${a.advanceNo ?? "The advance"} may now pay for ${category} ✓ — Save the sheet to keep the payer`);
    } finally { setAllowBusy(false); }
  }

  async function refreshAdvance() {
    if (!sheet) return;
    const fresh = await jfetch(`/api/jobsheet?guideId=${encodeURIComponent(sheet.guideId)}&date=${sheet.date}&slotIdx=${sheet.slotIdx}`);
    const fd2 = await fresh.json().catch(() => ({}));
    if (fd2.advance) setAdvance(fd2.advance);
    if ("guideAdvance" in fd2) setGuideAdv(fd2.guideAdvance ?? null);
    if (fd2.sheet?.updatedAt) setSheet((x) => (x ? { ...x, updatedAt: fd2.sheet.updatedAt, expenses: x.expenses.map((e, i) => ({ ...e, ...(fd2.sheet.expenses?.[i]?.advanceId ? { advanceId: fd2.sheet.expenses[i].advanceId } : {}) })) } : x));
  }
  // The live advances of this job that may pay for a category (lib/advances/categories, as the
  // server will check it). Company Advance is offered only when at least one exists.
  const advancesFor = (category: string | null) => liveAdvances.filter((a) => !!category && (a.allowedCategories ?? ["entrance"]).includes(category));

  // ---- Guide's own expense report (separate from the operator's official set) ----
  const setGExp = (i: number, p: Partial<Expense>) => setGuideExp((arr) => arr.map((e, j) => j === i ? { ...e, ...p } : e));
  const addGExp = () => setGuideExp((arr) => [...arr, { description: "", price: null, pax: null }]);
  const rmGExp = (i: number) => setGuideExp((arr) => arr.filter((_, j) => j !== i));
  const guideExpTotal = guideExp.reduce((s, e) => s + expenseAmount(e), 0);
  async function submitGuideExpenses(rows?: Expense[]) {
    if (!sheet) return;
    setExpBusy(true); setMsg("");
    const clean = rows ?? guideExp.filter((e) => (e.description || "").trim() || expenseAmount(e) > 0);
    const r = await jfetch("/api/jobsheet/expenses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, expenses: clean, note: guideNote.trim() }) });
    setExpBusy(false);
    if (r.ok) { setMsg("Expenses sent to the operator ✓"); load(); return; }
    // The server decides who may file for this job; say why it refused rather than
    // inviting a retry that can never succeed.
    const err = (await r.json().catch(() => null))?.error;
    setMsg(err === "already-paid" ? "This job is already paid — its expense report is closed."
      : err === "not-assigned" ? "You are not assigned to this job, so you can't report its expenses."
      : err === "forbidden" ? "You can't report expenses for another guide's job."
      : "Couldn't submit expenses — try again.");
  }
  // Operator: merge the guide's reported figures into the official expenses (then Save).
  // Make the official expenses EXACTLY the guide's reported figures — the guide ran the
  // tour, so their report is the actual spend. The Total updates to the guide's number
  // (an unreported template line like the lotus drops off). A line the guide left out
  // that still has a real amount is called out in the confirm so it isn't lost by
  // accident — the operator can cancel and add it back.
  async function acceptGuideExpenses() {
    if (!sheet?.guideExpenses) return;
    const norm = (s: string) => (s || "").trim().toLowerCase();
    const gd = sheet.guideExpenses;
    const adopted = adoptReportedExpenses(sheet.expenses ?? [], gd);
    const droppedReal = droppedByAdoption(sheet.expenses ?? [], gd).filter((e) => expenseAmount(e) > 0);
    const gdTot = gd.reduce((s, e) => s + expenseAmount(e), 0);
    const warn = droppedReal.length
      ? `\n\nThe guide didn't report these — they'll be removed:\n${droppedReal.map((e) => `· ${e.description}  ${thb(expenseAmount(e))}`).join("\n")}`
      : "";
    if (!confirm(`Set the official expenses to the guide's reported figures (${thb(gdTot)})?${warn}`)) return;
    up({ expenses: adopted });                 // Total updates to the guide's number right away
    const ok = await save({ expenses: adopted }); // …and persist it in the same click
    if (ok) setMsg(`Official expenses set to the guide's report (${thb(gdTot)}) ✓`);
  }
  // Cross-check rows: merge official + guide-reported by description.
  const crossRows = (() => {
    const norm = (s: string) => (s || "").trim().toLowerCase();
    const op = sheet?.expenses ?? [], gd = sheet?.guideExpenses ?? [];
    const keys = [...new Set([...op.map((e) => norm(e.description)), ...gd.map((e) => norm(e.description))])];
    return keys.map((k) => {
      const o = op.find((e) => norm(e.description) === k), g = gd.find((e) => norm(e.description) === k);
      const oa = o ? expenseAmount(o) : null, ga = g ? expenseAmount(g) : null;
      const desc = (o?.description || g?.description || "").trim();
      let flag: "match" | "differ" | "added" | "opOnly" = "match";
      if (oa == null) flag = "added"; else if (ga == null) flag = "opOnly"; else if (Math.round(oa) !== Math.round(ga)) flag = "differ";
      return { desc, key: k, g, oa, ga, flag };
    });
  })();

  const norm2 = (x: string) => (x || "").trim().toLowerCase();
  function adoptGuideLine(row: { key: string; g?: Expense; flag: string }) {
    if (!sheet || !row.g) return;
    if (row.flag === "added") {
      up({ expenses: [...sheet.expenses, { ...row.g }] });
    } else {
      // Copy the guide's figures VERBATIM — a blank/zero from the guide is the whole
      // point of adopting (e.g. "we never bought those tickets"). Falling back to the
      // operator's old numbers here made Use a silent no-op on blank guide rows.
      up({ expenses: sheet.expenses.map((e) => (norm2(e.description) === row.key ? adoptReportedLine(e, row.g!) : e)) });
    }
    setMsg(`Adopted “${(row.g!.description || row.key).trim()}” from the guide’s report — adjust if needed, then Save.`);
  }

  // `override` lets a caller save fields it just computed WITHOUT waiting for the
  // async setState to land (e.g. accept-guide-expenses saves the merged list right
  // away). Falls back to current sheet state when omitted.
  // A dropped request must never leave the screen stuck. fetch() REJECTS on a
  // network failure — a phone losing signal mid-save, the server restarting, the
  // PWA going offline — and every handler below sets busy=true before awaiting it.
  // An unhandled rejection therefore skips setBusy(false), leaving Save, Approve
  // and the rest disabled until the page is reloaded, with nothing on screen to
  // say why. A synthetic failed Response keeps each handler on its normal !r.ok
  // path, which already clears busy and shows a message.
  const jfetch = async (url: string, init?: RequestInit): Promise<Response> => {
    try { return await fetch(url, init); }
    catch { return new Response(JSON.stringify({ error: "offline" }), { status: 503, headers: { "content-type": "application/json" } }); }
  };

  async function save(override?: Partial<Sheet>): Promise<boolean> {
    if (saveProblem?.stale) { setMsg("Not saved — reload the sheet first."); return false; }
    const s = { ...sheet!, ...override };
    const invalidPax = paxProblems(s);
    if (invalidPax.length) {
      setSaveProblem({ stale: false, reasons: invalidPax });
      setMsg("Not saved — check pax");
      return false;
    }
    setBusy(true); setMsg("");
    // Old short names (Water / Bus / Ferry) are upgraded to the fixed labels on Save —
    // never on a protected row, whose name is part of what was confirmed (lib/jobsheet).
    const expenses = upgradeStandardDescriptions(s.expenses);
    const r = await jfetch("/api/jobsheet", {
      method: "PUT", headers: { "content-type": "application/json" },
      // The version this form was opened on. The server refuses a save built on a stale
      // one rather than quietly undoing whoever saved in between.
      body: JSON.stringify({ guideId: s.guideId, date: s.date, slotIdx: s.slotIdx, tourId: s.tourId, status: s.status, bookings: s.bookings, expenses, guideFee: s.guideFee, operatorNote: s.operatorNote ?? "", ...(s.updatedAt ? { baseUpdatedAt: new Date(s.updatedAt).toISOString() } : {}),
        ...(Object.keys(advanceChoices).length ? { advanceChoices: Object.entries(advanceChoices).map(([index, advanceId]) => ({ index: Number(index), advanceId })) } : {}) }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      // Every refusal says it was not saved, with the server's own reasons when it gave
      // any — a payer-rule or protected-row refusal used to read as a bare "Save failed."
      const reasons: string[] = Array.isArray(d.reasons) && d.reasons.length ? d.reasons.map(String)
        : d.error === "offline" ? ["No connection — your changes are still here. Try Save again."]
        : d.error === "bad-body" ? [d.detail ? `Check: ${d.detail}` : "Please check the values."]
        : d.error === "forbidden" ? ["Operator only."]
        : [`The server refused the save (${r.status}).`];
      setSaveProblem({ stale: d.error === "stale", reasons });
      setMsg("Not saved");
      return false;
    }
    setSaveProblem(null);
    setTicketsUnsaved(false);
    setAdvanceChoices({});
    void refreshAdvance(); // links set by this save show in the Advance panel straight away
    const kept: string[] = d.restoredNoShows ?? [];
    const differ: { bookingNo: string; absentOnSheet: number; reported: number }[] = d.noShowMismatches ?? [];
    setSheet(d.sheet); setSaved(true);
    savedVersion.current = d.sheet?.updatedAt ?? null;
    const parts = ["Saved ✓"];
    if (kept.length) parts.push(`kept ${kept.length} reported no-show${kept.length === 1 ? "" : "s"} on the sheet (${kept.join(", ")})`);
    if (differ.length) parts.push(`needs review: ${differ.map((m) => `${m.bookingNo} shows ${m.absentOnSheet} absent, the guide reported ${m.reported}`).join("; ")}`);
    if (kept.length || differ.length) parts.push("To withdraw a no-show, untick it in the No-show column");
    setMsg(parts.join(" — "));
    // The month's payment list carries this job's payout and whether it is ready; it was
    // fetched before this save and would otherwise keep offering the old figures.
    loadMonthJobs();
    return true;
  }
  async function sendToGuide() {
    // Auto-save first so you never hit a "save first" dead-end.
    if (!saved) { const ok = await save(); if (!ok) return; }
    setBusy(true); setMsg("Sending…");
    const r = await jfetch("/api/jobsheet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: sheet!.date, guideId: sheet!.guideId }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg("Send failed."); return; }
    if ((d.count ?? 0) === 0) { setMsg("Nothing to send — assign a guide to this slot first."); return; }
    setMsg(d.lineSent > 0 ? `✅ Sent to guide on LINE` : `✅ Sent to guide's in-app inbox (link LINE to also send there)`);
  }

  // Operator: sign off (or un-sign) the actual expenses before payout / PEAK sync.
  // Auto-saves first so approval always ties to the persisted figures. Records
  // approvedBy/approvedAt server-side; the pill in the toolbar reflects the state.
  // A month-level payroll date sitting next to a mid-month tour date looks like a
  // mistake unless it says what it is. Name the payment that settled the job.
  const paidLabel = (): string => {
    if (!payment?.paidAt) return "";
    const d = new Date(payment.paidAt);
    const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    if (payment.source !== "payroll") return ` · ${day}`;
    return ` · ${d.toLocaleDateString("en-GB", { month: "short" })} payroll, ${day}`;
  };

  async function toggleApprove() {
    if (!sheet) return;
    // The version on this screen is the one being signed off. If the sheet changed on the
    // server since (a booking update, another operator), the server refuses and this screen
    // says so — it never reloads and approves by itself.
    let reviewed = sheet.updatedAt ?? null;
    if (!saved) { const ok = await save(); if (!ok) return; reviewed = savedVersion.current; }
    const approve = !isApproved(sheet.approvalStatus);
    setBusy(true); setMsg(approve ? "Approving…" : "Removing approval…");
    const r = await jfetch("/api/jobsheet/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, approve, ...(reviewed ? { reviewedUpdatedAt: new Date(reviewed).toISOString() } : {}) }) });
    const d = await r.json().catch(() => ({}));
    if (d.error === "JOB_SHEET_CHANGED_REVIEW_AGAIN") { setBusy(false); setMsg("Job Sheet changed since you reviewed it. Please review the latest version before approving."); return; }
    if (!r.ok) { setBusy(false); setMsg(d.error === "offline" ? "No connection — nothing was changed. Try again." : d.error === "no-sheet" ? "Save the sheet first." : d.error === "forbidden" ? "Operator only." : d.error === "reviewed-version-required" ? (d.reasons ?? []).join(" ") : "Couldn't update approval."); return; }
    // Approving writes the sheet, so it has a new version: take it straight from the
    // answer. The next Save sends it back as baseUpdatedAt, and holding the old one got
    // that Save refused as stale.
    setSheet((s) => s ? { ...s, approvalStatus: d.approvalStatus, approvedBy: d.approvedBy, approvedAt: d.approvedAt, updatedAt: d.updatedAt ?? s.updatedAt } : s);
    // Approval settles the advance rows it covers by itself (lib/advances/auto): say what
    // happened, and say plainly when the ledger refused, so nothing is assumed settled.
    const auto = (Array.isArray(d.advanceSettled) ? d.advanceSettled : []) as { advanceNo: string; ok: boolean; amount: number; reasons: string[] }[];
    const settledNote = auto.filter((x) => x.ok).map((x) => `${thb(x.amount)} settled against ${x.advanceNo}`).join(" · ");
    const refusedNote = auto.filter((x) => !x.ok).map((x) => `${x.advanceNo || "Advance"} not settled: ${x.reasons[0] ?? "see Advances"}`).join(" · ");
    // A food tour: approval records the food rows as paid from the advance (lib/advances/food-tour).
    const food = d.foodTour as { advanceNo: string | null; rows: number; amount: number; reasons: string[] } | undefined;
    const foodNote = !food ? "" : food.reasons.length ? `Food rows left for you: ${food.reasons[0]}` : food.rows ? `Food ${thb(food.amount)} recorded as paid from ${food.advanceNo}` : "";
    const certs = (Array.isArray(d.certificates) ? d.certificates : []) as { certificateNo: string | null; status: string; stopped: string | null }[];
    const certNote = certs.map((c) => c.stopped ? `Certificate not finished: ${c.stopped}` : c.status === "READY_TO_ATTEST" ? `Certificate ${c.certificateNo} is ready to certify` : `Certificate ${c.certificateNo} issued`).join(" · ");
    setMsg(isApproved(d.approvalStatus) ? ["Approved ✓", foodNote, settledNote, refusedNote, certNote].filter(Boolean).join(" — ") : "Approval removed");
    // PEAK readiness is computed SERVER-side and one of its reasons is "Job sheet
    // is not approved". Without this refetch the panel kept the stale list and
    // contradicted the ✓ Approved badge printed four lines above it — on the one
    // screen where an operator decides whether money is ready to move.
    // Safe to reload: the sheet was saved above before approval was sent. The month's
    // payment list changes with approval too (ready / not ready). Busy until both are
    // back, so a second click cannot start another approval against a half-loaded page.
    try { await Promise.all([load(), loadMonthJobs()]); } finally { setBusy(false); }
  }

  // Post this sheet to PEAK as an expense document.
  //
  // Every refusal comes from the server — the same peakSyncEligibility this panel
  // renders — so the button re-implements none of the rules and simply shows what
  // came back. On failure the server has already recorded FAILED + the reason, so
  // reloading makes the panel agree with the message rather than contradict it.

  async function syncToPeak(confirmRepost = false, confirmSeparateDocument = false, confirmResyncAfterVoid = false) {
    if (!sheet) return;
    if (!saved) { const ok = await save(); if (!ok) return; }
    if (confirmRepost && !confirmSeparateDocument && !window.confirm(
      "This sheet was already posted to PEAK and has changed since.\n\nPEAK cannot amend the first document, so posting again leaves TWO documents for this job. Continue?",
    )) return;
    setBusy(true); setMsg(confirmRepost ? "Posting a correction…" : "Posting to PEAK…");
    const r = await jfetch("/api/jobsheet/peak-sync", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, ...(confirmRepost ? { confirmRepost: true } : {}), ...(confirmSeparateDocument ? { confirmSeparateDocument: true } : {}), ...(confirmResyncAfterVoid ? { confirmResyncAfterVoid: true } : {}) }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    // The guide has other unpaid jobs this month. The server wrote nothing; ask, and only
    // an explicit yes posts this job as a document of its own.
    if (r.status === 409 && d.error === "separate-document-warning") {
      const others = Array.isArray(d.otherJobs) ? d.otherJobs.map((j: { ref?: string | null; date: string; slotIdx: number }) => `• ${j.ref ?? `${j.date} slot ${j.slotIdx}`}`).join("\n") : "";
      const yes = window.confirm(`${d.reason}${others ? `\n\n${others}` : ""}\n\nTo pay these jobs with one PEAK document, cancel and use "Pay N jobs together" on Payments instead.\n\nSync this job on its own anyway?`);
      if (!yes) { setMsg("Not synced — nothing was posted to PEAK."); return; }
      return syncToPeak(confirmRepost, true, confirmResyncAfterVoid);
    }
    if (!r.ok) {
      setMsg(
        d.error === "offline" ? "No connection — nothing was posted. Try again."
          : d.error === "changed-since-sync" ? `Already posted as ${d.documentNo ?? "a document"} and changed since — use Post a correction.`
          : d.error === "resync-after-void" ? (d.reason ?? "This job's previous PEAK document was voided. Confirm before creating a new one.")
          : d.error === "not-eligible" ? (d.reasons?.[0] ?? "This sheet is not ready to post.")
          : d.error === "not-postable" ? (d.reason ?? "This sheet cannot be posted.")
          : d.error === "use-combined-document" || d.error === "paid-use-transfer-document" ? (d.reason ?? "Use the combined PEAK document — one per transfer.")
          : d.error === "peak-not-connected" ? "PEAK is not connected on the server."
          : d.error === "no-sheet" ? "Save the sheet first."
          : d.error === "forbidden" ? "Operator only."
          : d.reason ?? "Couldn't post to PEAK.",
      );
      await load();
      return;
    }
    setMsg(`Posted to PEAK — ${d.documentNo}`);
    await load();
  }

  // The sheet's own PEAK document was voided or cancelled in PEAK itself. Record that, so
  // the job can be synced again or paid together with the guide's other jobs. FolkOPS
  // does not contact PEAK: the operator confirms by typing the document number back, and
  // the server keeps the old number in the job's audit history.
  async function markVoidedInPeak() {
    if (!sheet || !peak?.peakDocumentNo) return;
    const docNo = peak.peakDocumentNo;
    const typed = window.prompt(
      `Only use this after ${docNo} has been voided or cancelled in PEAK itself.\n\n` +
      `FolkOPS does not contact PEAK. This removes ${docNo} from this job sheet so the job can be synced again or paid together with the guide's other jobs. ${docNo} stays in this job's history.\n\n` +
      `Type the document number to confirm:`,
      "",
    );
    if (typed === null) return;
    if (typed.trim() !== docNo) { setMsg(`Not changed — "${typed.trim()}" does not match ${docNo}.`); return; }
    setBusy(true); setMsg("Recording the voided document…");
    const r = await jfetch("/api/jobsheet/peak-voided", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, documentNo: docNo, confirmVoidedInPeak: true }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg(r.ok
      ? `${docNo} recorded as voided in PEAK — this job can be synced or paid together again.`
      : d.error === "offline" ? "No connection — nothing was changed."
      : d.error === "forbidden" ? "Operator only."
      : d.reason ?? "Couldn't record it — nothing was changed.");
    await load();
  }

  // Operator: record (or clear) the guide's PEAK Contact id. This is the mapping
  // whose absence blocks every sync, so it is editable right where that block is
  // reported rather than on a separate admin screen. Writes to the guide's profile,
  // not to this sheet — one guide, one contact, reused by every job.
  // A suggestion, not a selection: derived for display only and never written.
  // The operator clicks it into the list and then presses Save — two acts, so an
  // inattentive click cannot commit the wrong supplier.
  const suggestedContact = contactSuggestion
    ? peakContacts?.find((c) => c.id === contactSuggestion.contactId) ?? null
    : null;

  // Does the box hold something worth writing? Drives both the button and the guard.
  const contactDecision = contactSaveDecision(contactEdit, header?.peakContactId);

  // `intent` is required to clear, because an empty id is destructive at the API.
  // Mapping refuses a blank outright instead of quietly clearing the mapping.
  async function savePeakContact(value: string, intent: "map" | "unlink" = "map", resolveConflict = false) {
    if (!sheet) return;
    const decision = contactSaveDecision(value, header?.peakContactId);
    if (intent === "map" && decision.action !== "save") { setMsg(contactSaveHint(decision) ?? ""); return; }
    const nextId = decision.action === "save" ? decision.contactId : "";
    setBusy(true); setMsg(intent === "unlink" ? "Removing mapping…" : "Mapping guide to PEAK…");
    const r = await jfetch("/api/jobsheet/peak-contact", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        guideId: sheet.guideId,
        peakContactId: nextId,
        // Snapshot the name from the list so the sheet can say WHO it is mapped to
        // rather than showing an opaque id.
        peakContactName: peakContacts?.find((c) => c.id === nextId)?.name,
        peakContactCode: peakContacts?.find((c) => c.id === nextId)?.code ?? undefined,
        ...(resolveConflict ? { resolveConflict: true } : {}),
      }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    // One person with two guide records (the same tax ID) has one supplier in PEAK. An
    // admin may link both records to it; the server checks the tax IDs match.
    if (!r.ok && d.error === "contact-already-linked" && !resolveConflict) {
      const other = `${d.conflict?.guideId ?? "another guide"}${d.conflict?.displayName ? ` (${d.conflict.displayName})` : ""}`;
      if (confirm(`This PEAK contact is already linked to ${other}.\n\nOnly if ${sheet.guideId} and ${other} are the SAME PERSON: link ${sheet.guideId} to it as well?\n\nAdmins only. Both guides must have the same tax ID.`)) {
        return savePeakContact(value, intent, true);
      }
    }
    if (!r.ok) {
      setMsg(
        d.error === "contact-already-linked"
          // Naming the other guide matters: the usual cause is the wrong pick,
          // not a genuinely shared supplier.
          ? `That PEAK contact is already linked to ${d.conflict?.guideId ?? "another guide"}${d.conflict?.displayName ? ` (${d.conflict.displayName})` : ""}. Pick the right contact, or ask an admin if it really is the same person.`
          : d.error === "admin-only" ? "Only an admin can link a PEAK contact that another guide already uses."
          : d.error === "not-same-person" ? (d.reason ?? "Those guides are not the same person.")
          : d.error === "no-guide" ? "Guide not found."
          : d.error === "forbidden" ? "Operator only."
          : "Couldn't save the mapping.",
      );
      return;
    }
    setContactEdit(null);
    setMsg(d.peakContactId ? "Guide mapped to PEAK contact ✓" : "PEAK contact mapping removed");
    load(); // re-evaluates sync eligibility server-side
  }

  // A file added or removed on an expense row (components/ReceiptFiles): the server sends
  // back the sheet (row ids, receipt link) and the files. An operator's sheet was saved
  // first, so taking the server's copy loses nothing.
  const receiptsChanged = (d: ReceiptChange) => {
    if (d.attachments) setAttachments(d.attachments);
    if (d.sheet) { setSheet(d.sheet as Sheet); if (canEdit) setSaved(true); }
  };

  // Operator: return the job to the operator — unassign this guide and send its bookings
  // back to the Bookings inbox to re-dispatch. Notifies the guide. Blocked once the guide
  // has checked in (before-start only). Reuses DELETE /api/assignments (release: true).
  async function returnToOperator() {
    if (!sheet) return;
    const when = `${sheet.date} · ${SLOT_TIMES[sheet.slotIdx] ?? ""}`;
    const who = header?.name || sheet.guideId;
    if (!confirm(`Return this tour to the operator?\n${who} · ${when} · ${tour?.name ?? sheet.tourId}\n\n${sheet.guideId} is unassigned and the tour's bookings go back to the inbox to re-dispatch. The guide is notified.`)) return;
    setBusy(true); setMsg("Returning to operator…");
    const r = await jfetch("/api/assignments", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, release: true }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg(d.error === "tour-in-progress" ? "Can't return — the guide already checked into this tour. Undo it from the Tour Log instead." : "Failed to return the job."); return; }
    router.back();
  }
  // Operator: delete the whole tour record for this slot (sheet + assignment + payment +
  // check-ins + report + rating + manual bookings). For a cancelled tour or a bad import;
  // real (Bokun) bookings are kept. Blocked once the guide has checked in. Reuses
  // DELETE /api/jobsheet with guardStarted so a started tour can't be wiped here.
  async function deleteJobSheet() {
    if (!sheet) return;
    const when = `${sheet.date} · ${SLOT_TIMES[sheet.slotIdx] ?? ""}`;
    const who = header?.name || sheet.guideId;
    if (!confirm(`Delete this job sheet?\n${who} · ${when} · ${tour?.name ?? sheet.tourId}\n\nDeletes the job sheet, the guide's assignment, payment, check-in, report and rating — AND removes this slot's bookings (including OTA/Bokun ones) so they don't re-appear as a job. Cancel them on the OTA first. Cannot be undone.`)) return;
    setBusy(true); setMsg("Deleting…");
    const r = await jfetch("/api/jobsheet", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, guardStarted: true }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg(d.error === "tour-in-progress" ? "This tour has already started — delete it from Payments / Tour Log instead." : d.error === "forbidden" ? "Operator only." : "Delete failed."); return; }
    router.back();
  }

  // A one-off guide is put into PEAK from FolkOPS (api/guides/peak-contact): link the
  // contact with their tax ID, or create one. Recording the handover already tried.
  async function addGuideToPeak() {
    if (!header?.guideId) return;
    setBusy(true);
    const r = await fetch("/api/guides/peak-contact", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: header.guideId, prefix: peakPrefix }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok && d.ok) { setMsg(`${header.guideId} ${d.status === "created" ? "created in" : "linked to"} PEAK${d.code ? ` (${d.code})` : ""}`); await load(); return; }
    alert((Array.isArray(d.reasons) && d.reasons.length ? d.reasons : [`Not added to PEAK (${r.status})`]).join("\n"));
  }

  async function recordHandoverOnSheets() {
    if (!handover) return;
    setBusy(true);
    const r = await fetch("/api/tour-handover", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: handover.id }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { alert((Array.isArray(d.reasons) && d.reasons.length ? d.reasons : [`Not recorded (${r.status})`]).join("\n")); return; }
    setMsg(`Handover noted on both sheets${d.guestsCopied ? ` · ${d.guestsCopied} guest row${d.guestsCopied === 1 ? "" : "s"} copied` : ""}`);
    await load();
  }

  async function undoHandover() {
    if (!handover) return;
    const replacement = handover.role === "from" ? handover.otherGuideId : guideId;
    const original = handover.role === "from" ? guideId : handover.otherGuideId;
    if (!confirm(`Undo the handover?\n\n${replacement}'s assignment and job sheet on this tour are deleted, and ${original} gets the guide fee back. A one-off guide stays on file.`)) return;
    setBusy(true);
    const r = await fetch("/api/tour-handover", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: handover.id }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { alert((Array.isArray(d.reasons) && d.reasons.length ? d.reasons : [`The handover was not undone (${r.status})`]).join("\n")); return; }
    // This sheet was the replacement's — it no longer exists. Go to the original guide's.
    if (handover.role === "to") { window.location.href = `/job-sheet?guideId=${encodeURIComponent(original)}&date=${date}&slotIdx=${slotIdx}`; return; }
    setMsg("Handover undone");
    await load();
  }

  const L = { width: "100%", boxSizing: "border-box" as const, padding: "5px 7px", border: "1px solid var(--line,#d9d9d9)", borderRadius: 6, font: "inherit" };

  return (
    <div className={ro ? "wrap jobsheet gv" : "wrap jobsheet"}>
      {moveOpen && (
        <MoveDepartureDialog guideId={sheet.guideId} guideName={header?.name || sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} tourId={sheet.tourId} tourName={tour?.name || sheet.tourId}
          rows={sheet.bookings.map((b) => ({ name: b.name ?? "", bookingNo: b.bookingNo ?? "", bookedPax: b.bookedPax ?? null }))} contacts={guestContacts}
          onClose={() => setMoveOpen(false)} onMoved={() => { load(); }} />
      )}
      {separateOpen && (
        <SeparateGuideDialog guideId={sheet.guideId} guideName={header?.name || sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} tourName={tour?.name || sheet.tourId}
          rows={sheet.bookings.map((b) => ({ name: b.name ?? "", bookingNo: b.bookingNo ?? "", bookedPax: b.bookedPax ?? null }))} round={round}
          onClose={() => setSeparateOpen(false)} onDone={() => { load(); }} />
      )}
      {tourOpen && (
        <ChangeTourDialog guideId={sheet.guideId} guideName={header?.name || sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx}
          onClose={() => setTourOpen(false)} onChanged={() => { setMsg("Tour changed"); load(); }} />
      )}
      {/* Top bar. The operator's is Back · title · More ▾ · Save (owner/teacher 2026-10-16:
          the page was cluttered — 11 buttons). Approve lives on "Check this job". The menu's
          buttons stay in the page while it is closed, so every action is still one click
          away from the keyboard and from tests. The guide's bar is unchanged. */}
      {canEdit ? (
      <div className="js-bar js-bar-op no-print">
        <button className="btn ghost" onClick={() => router.back()}>← Back</button>
        <div className="js-title">
          <b>{tour?.name || sheet.tourId}
            {isAdmin && <>{" "}<button type="button" className="js-change-tour-link" disabled={isApproved(sheet.approvalStatus)} onClick={() => setTourOpen(true)}>Change tour</button></>}
          </b>
          {isAdmin && isApproved(sheet.approvalStatus) && <span className="js-change-tour-lock">Approved — undo the approval to change the tour</span>}
          <span>{new Date(`${sheet.date}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} · {SLOT_TIMES[sheet.slotIdx] ?? tour?.time ?? ""} · {sum("bookedPax") || 0} guests · {header?.name || sheet.guideId}{sheet.ref ? ` · ${sheet.ref}` : ""}
            {" · "}<select className="js-title-status" value={sheet.status} onChange={(e) => up({ status: e.target.value })} aria-label="Status">
              {Array.from(new Set(["Confirmed", "Pending", "Cancelled", sheet.status])).map((st) => <option key={st}>{st}</option>)}
            </select></span>
        </div>
        <div className="js-bar-actions">
          <span style={{ color: saved ? "var(--green,#1a7f37)" : "var(--ink-soft,#888)", fontWeight: 600, fontSize: 13 }}>{msg}</span>
          <div className="js-more">
            <button type="button" className="btn js-more-btn" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>More ▾</button>
            <div className={`js-more-menu${moreOpen ? " open" : ""}`} role="menu" onClick={() => setMoreOpen(false)}>
              <button className="btn" disabled={busy} onClick={async () => { if (!saved) await save(); window.open(`/api/jobsheet/pdf?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`, "_blank", "noopener"); }}>PDF</button>
              <button className="btn" disabled={busy} onClick={async () => { if (!saved) await save(); window.open(`/job-order?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`, "_blank", "noopener"); }}>Job order</button>
              <button className="btn" disabled={busy} onClick={async () => { if (!saved) await save(); window.location.href = `/api/jobsheet/export?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`; }}>Excel</button>
              <a className="btn" target="_blank" rel="noopener noreferrer"
                href={gcalUrl(tour?.name ?? "Tour", sheet.date, sheet.slotIdx, tour?.durationMin || 180, `Guide: ${header?.name ?? ""}\nFolkpath job · open the app for full details`)}>Add to Google Calendar</a>
              <button className="btn" disabled={busy} onClick={sendToGuide}>Send to guide</button>
              <button className="btn js-move-open" disabled={busy || !saved} title={saved ? "Move guests to another date or time — the venue closed, a guest is sick…" : "Save or discard your changes first"} onClick={() => setMoveOpen(true)}>ย้ายรอบ · Move guests…</button>
              <button className="btn js-separate-open" disabled={busy || !saved} title={saved ? "Give some of these guests another guide at the same time — a private party beside a joint group" : "Save or discard your changes first"} onClick={() => setSeparateOpen(true)}>แยกไกด์ · Separate guide…</button>
              {drive.enabled && !drive.connected && <a className="btn" href="/api/google/connect" title="Connect a Google account so the PDF can be saved to Drive">☁ Connect Google Drive</a>}
              <hr />
              {!handover && date <= new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10) && <button className="btn" disabled={busy} title="Another guide finished this tour (this guide fell sick or was injured) — the guide fee moves to them" onClick={() => setHandoverOpen(true)}>🤒 Hand over…</button>}
              <button className="btn" disabled={busy || checkedIn || !!handover} title={handover ? "This tour was handed over — undo the handover first" : checkedIn ? "The guide has checked in — return or undo it from the Tour Log instead" : "Unassign this guide and send the job back to the inbox to re-dispatch (notifies the guide)"} onClick={returnToOperator}>↩ Return to operator</button>
              <button className="btn danger" disabled={busy || checkedIn || !!handover} title={handover ? "This tour was handed over — undo the handover first" : checkedIn ? "The guide has checked in — delete it from Payments / Tour Log instead" : "Delete this job sheet and its tour records"} onClick={deleteJobSheet}>Delete job sheet</button>
            </div>
          </div>
          <button className="btn primary" disabled={busy || !!saveProblem?.stale} onClick={() => save()}>{busy ? "…" : "Save"}</button>
        </div>
      </div>
      ) : (
      <div className="js-bar js-bar-guide no-print">
        <div className="jbg-back">
          <button className="btn ghost" onClick={() => router.back()}>← Back</button>
          <span style={{ color: "var(--ink-soft,#888)", fontWeight: 600, fontSize: 13 }}>View only</span>
        </div>
        <div className="jbg-acts">
          <span className="jbg-msg" style={{ color: saved ? "var(--green,#1a7f37)" : "var(--ink-soft,#888)", fontWeight: 600, fontSize: 13 }}>{msg}</span>
          <button className="btn primary" onClick={() => window.open(`/api/jobsheet/joborder?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`, "_blank", "noopener")} title="Open your official guide job order (ใบสั่งงานมัคคุเทศก์)">Job order</button>
          <button className="btn" onClick={() => window.open(`/api/jobsheet/pdf?guideId=${encodeURIComponent(guideId)}&date=${date}&slotIdx=${slotIdx}`, "_blank", "noopener")} title="Open the full job sheet as a PDF for reference">📄 PDF</button>
          <a className="btn" target="_blank" rel="noopener noreferrer"
            href={gcalUrl(tour?.name ?? "Tour", sheet.date, sheet.slotIdx, tour?.durationMin || 180, `Guide: ${header?.name ?? ""}\nFolkpath job · open the app for full details`)}><span className="jbg-long">Add to Google Calendar</span><span className="jbg-short">Calendar</span></a>
        </div>
      </div>
      )}

      {saveProblem && (
        <div className="js-save-problem no-print" role="alert" style={{ margin: "0 0 14px", padding: "10px 14px", borderRadius: 8, background: "#fdecea", border: "1px solid #f3c2bd", color: "#9b1c1c", fontSize: 13.5, display: "grid", gap: 6 }}>
          <b>Not saved — the changes on this page are not in the job sheet · ยังไม่ได้บันทึก</b>
          {saveProblem.reasons.map((reason, i) => <span key={i} style={{ fontWeight: 500 }}>{reason}</span>)}
          {saveProblem.stale && (
            <span>
              <button className="btn sm" disabled={busy} onClick={async () => {
                if (!window.confirm("Reload the job sheet as it is saved now?\n\nChanges on this page that were not saved are discarded — make them again after the reload.")) return;
                setSaveProblem(null); setMsg("");
                await Promise.all([load(), loadMonthJobs()]);
              }}>Reload the job sheet</button>
            </span>
          )}
        </div>
      )}

      {/* Who else guides at this time, each with their own sheet — and the warning when private
          and join-in guests are still together on this one (owner, 24 Dec 2026). */}
      {canEdit && round.length > 0 && (round.length > 1 || round.some((g) => g.kind === "private" || g.kind === "mixed")) && (() => {
        const mixed = round.find((g) => g.guideId === sheet.guideId)?.kind === "mixed";
        return (
          <div className={`js-round no-print${mixed ? " mixed" : ""}`}>
            <b>รอบ {SLOT_TIMES[sheet.slotIdx] ?? ""} · ไกด์ {round.length} คน</b>
            <div className="js-round-list">
              {round.map((g) => {
                const label = <><span className={`js-kind ${g.kind ?? "joint"}`}>{g.kind === "private" ? "ส่วนตัว · ล็อก" : g.kind === "mixed" ? "ส่วนตัว + Joint" : "Joint"}</span> <b>{g.name}</b> · {g.pax} pax</>;
                return g.guideId === sheet.guideId
                  ? <span key={g.guideId} className="js-round-guide on" aria-current="page">{label}</span>
                  : <a key={g.guideId} className="js-round-guide" href={`/job-sheet?guideId=${encodeURIComponent(g.guideId)}&date=${date}&slotIdx=${slotIdx}`}>{label}</a>;
              })}
            </div>
            {round.find((g) => g.guideId === sheet.guideId)?.kind === "private" && <div className="js-private-locked">งานส่วนตัว ล็อกแล้ว booking อื่นเข้างานนี้ไม่ได้</div>}
            {mixed && <div className="js-round-warn">
              <span>ใบงานนี้มีทั้งทัวร์ส่วนตัวและ Joint group ควรแยกไกด์คนละใบ</span>
              <button className="btn sm primary" disabled={busy || !saved} onClick={() => setSeparateOpen(true)}>แยกไกด์</button>
            </div>}
          </div>
        );
      })()}

      {handover && (
        <div className="no-print" role="status" style={{ margin: "0 0 14px", padding: "10px 14px", borderRadius: 8, background: "#fff8c4", border: "1px solid #ecd9bf", fontSize: 13.5, display: "grid", gap: 6 }}>
          <b>
            🤒 {handover.role === "from"
              ? `Handed over to ${handover.otherGuideId} ${handover.otherName ?? ""}${handover.otherExternal ? " (one-off guide)" : ""} at ${handover.time}`
              : `Replacement for ${handover.otherGuideId} ${handover.otherName ?? ""} from ${handover.time}`}
            {" · "}{HANDOVER_REASON_LABEL[handover.reason as HandoverReason] ?? handover.reason}
          </b>
          <span style={{ color: "var(--ink-soft)" }}>
            {handover.role === "from"
              ? "The guide fee moved to the replacement. Everything else on this sheet stays as it was, and the expenses this guide paid are still reimbursed."
              : `The guest list was copied from ${handover.otherGuideId}'s sheet. This sheet carries this guide's fee and their own expenses.`}
          </span>
          {canEdit && handover.note && <span>Note: {handover.note}</span>}
          {canEdit && (
            <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <a className="btn sm" href={`/job-sheet?guideId=${encodeURIComponent(handover.otherGuideId)}&date=${date}&slotIdx=${slotIdx}`}>Open {handover.otherGuideId}&apos;s job sheet</a>
              {handover.needsRecording && <button className="btn sm primary" disabled={busy} onClick={recordHandoverOnSheets} title="Add the handover note to both sheets and copy the guest list to the replacement">Copy guests &amp; note</button>}
              <button className="btn sm ghost" disabled={busy} onClick={undoHandover}>Undo handover</button>
            </span>
          )}
        </div>
      )}

      {sheet.status === "Review: no-show" && (
        <div className="no-print" style={{ margin: "0 0 14px", padding: "10px 14px", borderRadius: 8, background: "var(--danger-bg)", border: "1px solid var(--danger-line)", color: "var(--danger)", fontWeight: 600, fontSize: 13.5 }}>
          ⚠ A guide reported a no-show on this tour. Check who did not come and the ticket counts before payout.
        </div>
      )}

      {/* …and the guide at the top of their page, before the payout. */}
      {ro && tourDay && <div className="gv-day"><TourDayTimeline steps={tourDay.steps} scheduled={tourDay.scheduled} date={sheet.date} />
      {/* …and the one thing to do next, as one big button (Idea B). */}
      <GuideNextStep steps={tourDay.steps} date={sheet.date} slotIdx={sheet.slotIdx} time={tourDay.scheduled} tourName={tour?.name ?? ""}
        pax={sheet.bookings.reduce((a, b) => a + (b.bookedPax ?? 0), 0) || null} paid={!!payment?.paid} onDone={() => void load()} /></div>}

      {ro && (() => {
        const totalPax = sheet.bookings.reduce((s, b) => s + (b.actualPax ?? b.bookedPax ?? 0), 0);
        // Tour expenses only: the review reward is pay, shown on its own line in the payout.
        const exp = sheet.expenses.filter((e) => expenseAmount(e) > 0 && !isReviewExpense(e));
        const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const paid = !!payment?.paid;
        // Once paid (slip uploaded), the report flow closes and the summary shows the
        // operator's FINAL official expenses (t.totalExpenses) — which equal the transfer.
        const canReport = (checkedIn || sheet.date <= today) && !paid; // tour done & not yet paid → guide reports
        // The review reward is guide COMPENSATION recorded by the operator — never
        // something the guide reports on. It was being lost: while the report window
        // is open the guide's payout is built from their own rows, and a guide who
        // has filed a report has no review lines in it, so the reward silently
        // vanished from "You'll receive". Take it from the operator's record and add
        // it once — that also stops it double-counting when the report was seeded
        // from those same rows.
        // Same payer rule as the transfer: company-paid and advance-paid rows are not
        // reimbursed, and until the operator approves (or pays) the figure is an estimate.
        const payoutView = guidePayoutView({
          operatorExpenses: sheet.expenses, reportedExpenses: guideExp,
          netGuideFee: t.netGuideFee, useReported: canReport,
          approved: isApproved(sheet.approvalStatus), paid,
        });
        const reviewReward = payoutView.reviewReward;
        const expShown = payoutView.tourExpenses;
        const grandShown = payoutView.total;
        return (
          <section className="panel guide-sum">
            <div className="gs-head">
              <h2>{tour?.name ?? "Your tour"}</h2>
              <div className="gs-when">{sheet.date} · {SLOT_TIMES[sheet.slotIdx] ?? ""}{totalPax ? ` · ${totalPax} pax` : ""}</div>
            </div>
            <div className="gs-grid">
              {/* Extras (Tour Upsell): one provider for the tick after each name and the Send below;
                  the guide's own job only — nothing is drawn while the switch is off. */}
              <UpsellJobProvider enabled={role === "GUIDE"} guideId={sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} sheetRefs={sheet.bookings.map((b) => b.bookingNo ?? "")}>
              <div>
                <h3>Your customers ({sheet.bookings.length}){noShowTotal > 0 ? <span style={{ color: "var(--danger)", fontWeight: 700 }}> · {noShowTotal} no-show</span> : null}<span className="js-arrived-count" style={{ color: "#2e7d4f", fontWeight: 700 }}> · มาแล้ว {arrivedPax}/{bookedTotal}</span></h3>
                <GuestCounts rows={sheet.bookings} sync={bookingSync} />
                {/* Today the guide scans each guest's ticket here: the server checks it against this
                    departure and ticks "มาแล้ว" (components/TicketScanner, lib/ticket-checkin). */}
                {role === "GUIDE" && (sheet.date === todayBKKstr || (checkedIn && canMarkArrived)) && <button type="button" className="btn sm js-scan-open" onClick={() => setScanOpen(true)} style={{ display: "inline-block", margin: "2px 0 8px" }}>สแกนตั๋วเช็กอิน · Scan ticket</button>}
                {scanOpen && <TicketScanner job={{ date: sheet.date, slotIdx: sheet.slotIdx }} onClose={() => setScanOpen(false)} onArrived={(c) => {
                  setArrivals((m) => ({ ...m, [c.bookingNo.trim()]: c.arrivedAt }));
                  // Some of the group did not come: the sheet's own rows changed on the server.
                  if (c.noShowChanged) void load();
                }} />}
                {ro && !canMarkNoShow && <div style={{ fontSize: 11.5, color: "var(--ink-soft)", margin: "2px 0 6px" }}>{!checkedIn ? "Check in to report no-shows." : "No-show reporting is open for 30 minutes after the tour starts."}</div>}
                {sheet.bookings.length ? (
                  <ol className="gs-cust">
                    {sheet.bookings.map((b, i) => {
                      const P = b.bookedPax ?? 0;
                      const ns = b.noShowPax ?? (b.status === "no-show" ? P : 0); // absent pax on this booking
                      const full = P > 0 && ns >= P, partial = ns > 0 && ns < P;
                      return (
                      <li key={i} className="gs-guest">
                        {(() => { const at = arrivedOf(b); return (
                          <label className="js-arrived" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap", color: at ? "#2e7d4f" : "var(--ink-soft)", cursor: canMarkArrived && b.bookingNo ? "pointer" : "default" }} title={b.bookingNo ? "Tick when this booking has arrived" : "No reference to tick"}>
                            <input type="checkbox" checked={!!at} disabled={!canMarkArrived || !b.bookingNo} onChange={(e) => markArrived(b, e.target.checked)} style={{ width: 18, height: 18, accentColor: "#2e7d4f" }} />
                            มาแล้ว{at ? ` ${bkkTime(at)}` : ""}
                          </label>
                        ); })()}
                        <span className="gs-name" style={{ textDecoration: full ? "line-through" : "none", color: full ? "var(--danger)" : "inherit" }}><b>{b.name || "—"}</b>{isPrivateRow(b) ? <> <span className="js-kind private">ส่วนตัว</span></> : null}{b.bookingNo ? <span className="gs-ref"> · {b.bookingNo}</span> : ""}{(b.actualPax ?? b.bookedPax) != null ? <span className="gs-ref"> · {partial ? `${P - ns} of ${P}` : (b.actualPax ?? b.bookedPax)} pax</span> : ""}{(b.tickets === "included" || b.tickets === "not") && <span style={{ display: "inline-block", marginLeft: 6, verticalAlign: "middle" }}><TicketBadge tickets={b.tickets} /></span>}</span>
                        {role === "GUIDE" && <InlineExtra bookingNo={b.bookingNo} />}
                        {b.bookingNo && guestContacts[b.bookingNo] && <WhatsAppButton href={guestContacts[b.bookingNo].whatsapp} display={guestContacts[b.bookingNo].display} name={b.name} />}
                        {canMarkNoShow ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
                            <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 700, color: ns > 0 ? "var(--danger)" : "var(--ink-soft)", cursor: b.bookingNo ? "pointer" : "default" }} title={b.bookingNo ? "Mark this booking as a no-show" : "No reference to mark"}>
                              <input type="checkbox" checked={ns > 0} disabled={!b.bookingNo} onChange={(e) => markNoShow(i, b, e.target.checked ? P : 0)} style={{ width: 17, height: 17, accentColor: "var(--danger)" }} />
                              No-show
                            </label>
                            {P > 1 && b.bookingNo && (
                              <span style={{ fontSize: 11.5, color: "var(--ink-soft)", display: "inline-flex", alignItems: "center", gap: 4 }} title="How many of this booking actually came">
                                came
                                <input type="number" min={0} max={P} value={P - ns} onChange={(e) => markNoShow(i, b, P - Math.max(0, Math.min(P, Number(e.target.value) || 0)))} style={{ width: 44, padding: "3px 5px", border: "1px solid var(--line-strong)", borderRadius: 6, font: "inherit", fontSize: 11.5, textAlign: "right" }} />
                                / {P}
                              </span>
                            )}
                          </span>
                        ) : (full ? <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--danger)", whiteSpace: "nowrap" }}>✗ No-show</span> : partial ? <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--danger)", whiteSpace: "nowrap" }}>✗ {ns} of {P} no-show</span> : null)}
                      </li>
                      );
                    })}
                  </ol>
                ) : <div className="gs-empty">No customer list yet.</div>}
                {role === "GUIDE" && <UpsellExtras />}
              </div>
              </UpsellJobProvider>
              <div>
                <h3>Payout</h3>
                {/* The operator's recorded expenses, ALWAYS visible. This list used to
                    be hidden behind !canReport — that is, until the job was marked
                    paid — so for most of a job's life an operator's correction was
                    invisible to the guide it concerned. A guide who has already filed
                    their own report saw only their own figures and had no way to tell
                    that Folkpaths had recorded something different. */}
                {/* Company ADV rows (tickets) are not the guide's tour expenses — they are listed
                    under Ticket receipts, upload-only (owner 2026-11-15). */}
                {exp.filter((e) => !isAdvanceRow(e)).length ? (
                  <>
                  {canReport && <div className="gs-exp-head">Recorded by Folkpaths<small>ที่บริษัทบันทึกไว้</small></div>}
                  <ul className="gs-exp">
                    {exp.filter((e) => !isAdvanceRow(e)).map((e, i) => (
                      <li key={i} style={{ flexWrap: "wrap" }}>
                        <span>{shownAs(e).label}{shownAs(e).recordedAs && <small className="gs-calc"> · recorded as “{shownAs(e).recordedAs}”</small>}<br /><small className="gs-calc">{thb(e.price ?? 0)} × {e.pax ?? 0} pax{/inc\.?\s*guide/i.test(e.description ?? "") ? " (incl. guide)" : ""}</small></span>
                        <b>{thb(expenseAmount(e))}</b>
                        {ro && <div className="gs-receipts" style={{ flexBasis: "100%", marginTop: 4 }}>
                          <ReceiptFiles compact sheetKey={sheet} row={e} index={sheet.expenses.indexOf(e)} files={(e.rowId && attachments[e.rowId]) || []}
                            canAdd={role === "GUIDE" && !!sheet.ref} locked={isApproved(sheet.approvalStatus)} onChanged={receiptsChanged} />
                        </div>}
                      </li>
                    ))}
                    <li className="gs-total"><span>Total expenses</span><b>{thb(exp.filter((e) => !isAdvanceRow(e)).reduce((a, e) => a + expenseAmount(e), 0))}</b></li>
                  </ul>
                  </>
                ) : <div className="gs-empty">No expenses recorded.</div>}
                {ro && (
                  <GuideTicketReceipts sheetKey={sheet} rows={sheet.expenses.map((row, index) => ({ row, index })).filter(({ row }) => isAdvanceRow(row) && expenseAmount(row) > 0)}
                    attachments={attachments} canUpload={role === "GUIDE" && !!sheet.ref} locked={isApproved(sheet.approvalStatus)} onChanged={receiptsChanged} />
                )}
                <div className="gs-payout">
                  {/* "Reimbursed" is a thing that has happened. Until the transfer is made it has
                      not, and telling a guide their money is back when it is not is the one
                      mistake this line can make. */}
                  <div className="gs-payout-row"><span>{payoutView.status === "final" ? "Expenses reimbursed to you" : "Expenses to be reimbursed to you"}{payoutView.basis === "reported" ? " (your report)" : ""}<br /><small className="gs-calc">{payoutView.status === "final" ? "เงินคืนค่าใช้จ่ายที่มัคคุเทศก์สำรองจ่าย" : "ค่าใช้จ่ายที่ต้องคืนให้มัคคุเทศก์"}</small></span><b>{thb(expShown)}</b></div>
                  {payoutView.notReimbursed.company > 0 && <div className="gs-payout-row" style={{ color: "var(--ink-soft)" }}><span>Paid by Folkpaths directly — not reimbursed<br /><small className="gs-calc">บริษัทจ่ายเอง ไม่ใช่เงินคืนให้มัคคุเทศก์</small></span><span>{thb(payoutView.notReimbursed.company)}</span></div>}
                  {payoutView.notReimbursed.advance > 0 && <div className="gs-payout-row" style={{ color: "var(--ink-soft)" }}><span>Paid from a Folkpaths advance — settled with the advance<br /><small className="gs-calc">จ่ายจากเงินทดรอง เคลียร์กับเงินทดรอง</small></span><span>{thb(payoutView.notReimbursed.advance)}</span></div>}
                  {/* Each line net of the tax taken on IT. The fee line used to carry the
                      review reward's tax as well, and the reward was shown before tax —
                      so a guide comparing the two against their bank statement found
                      neither figure. The sum is the same; the lines are now true. */}
                  <div className="gs-payout-row"><span>Guide fee · after {sheet.guideFee.whtPct ?? 3}% WHT<br /><small className="gs-calc">ค่าจ้างไกด์ หลังหักภาษี {thb(payer.whtOnFee)}</small></span><b>{thb(payer.feeNet)}</b></div>
                  {reviewReward > 0 && <div className="gs-payout-row"><span>{payer.whtOnReview > 0 ? <>Review reward · after {sheet.guideFee.whtPct ?? 3}% WHT<br /><small className="gs-calc">ค่าตอบแทนรีวิว หลังหักภาษี {thb(payer.whtOnReview)}</small></> : <>Review reward · no tax<br /><small className="gs-calc">ค่าตอบแทนรีวิว ไม่หักภาษี</small></>}</span><b>{thb(payer.reviewNet)}</b></div>}
                  <div className="gs-payout-row gs-grand"><span>{payoutView.status === "final" ? "You received" : "You’ll receive"}{payoutView.status === "estimate" && <><br /><small className="gs-calc">Estimate · waiting for the operator to confirm · ประมาณการ รอ operator ยืนยัน</small></>}{payoutView.status === "confirmed" && <><br /><small className="gs-calc">Confirmed by the operator · waiting for the transfer · ยืนยันแล้ว รอโอน</small></>}</span><b>{thb(grandShown)}</b></div>
                </div>
                {payoutView.status !== "final" && payoutView.unspecified > 0 && <div style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 6 }}>{thb(payoutView.unspecified)} of these expenses has no payer recorded yet — it is not in the figure above, and the payment waits until the operator records who paid. · มี {thb(payoutView.unspecified)} ที่ยังไม่ระบุผู้จ่าย ยังไม่รวมในยอดข้างบน และจะยังจ่ายไม่ได้จนกว่า operator จะระบุ</div>}
                {canEdit && hasAdvance && (() => {
                  // Money the guide already sent back that is not counted yet: a claim being
                  // checked, or confirmed money not yet put against an advance. A receipt is a
                  // transfer, not a job, so this is the guide's whole pending amount — shown
                  // with the arithmetic, so nobody transfers the same balance twice.
                  const claimed = advance.returns.filter((r) => r.status === "CLAIMED").reduce((a, r) => a + r.amount, 0);
                  const confirmedUncounted = advance.returns.filter((r) => r.status === "VERIFIED" && (r.unallocated ?? 0) > 0).reduce((a, r) => a + (r.unallocated ?? 0), 0);
                  const pending = Math.round((claimed + confirmedUncounted) * 100) / 100;
                  const stillToReturn = Math.max(0, Math.round((advT.outstanding - pending) * 100) / 100);
                  return (
                  <div style={{ marginTop: 8, padding: "8px 10px", background: advSt === "SETTLED" ? "var(--ok-bg,#eef7f0)" : "var(--grey-bg,#f7f7f7)", border: `1px solid ${advSt === "SETTLED" ? "var(--ok-line,#cfe6d6)" : "var(--line)"}`, borderRadius: 8, fontSize: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontWeight: 700 }}>
                      <span>Advance from Folkpaths</span>
                      <span>{advSt === "SETTLED" ? "✓ Settled" : stillToReturn > 0 ? `Return ${thb(stillToReturn)}` : advT.outstanding > 0 ? "Return being checked" : ""}</span>
                    </div>
                    <div style={{ color: "var(--ink-soft)", marginTop: 3, fontVariantNumeric: "tabular-nums" }}>
                      Received {thb(advT.totalAdvancePaid)} · Spent {thb(advT.usedFromAdvance)} · Returned {thb(advT.totalReturned)} · Balance {thb(advT.outstanding)}
                    </div>
                    {claimed > 0 && (
                      <div style={{ color: "var(--ink)", marginTop: 4 }}>
                        Your return of {thb(claimed)} is being checked against the Folkpaths bank account — the balance changes once it is confirmed.
                        <br /><small className="gs-calc">เงินที่แจ้งคืนกำลังตรวจสอบกับบัญชีบริษัท ยอดคงเหลือจะเปลี่ยนเมื่อยืนยันแล้ว</small>
                      </div>
                    )}
                    {confirmedUncounted > 0 && (
                      <div style={{ color: "var(--ink)", marginTop: 4 }}>
                        Folkpaths has received {thb(confirmedUncounted)} from you and will count it against your advance.
                        <br /><small className="gs-calc">บริษัทได้รับเงินคืนแล้ว รอบันทึกหักกับเงินทดรอง</small>
                      </div>
                    )}
                    {stillToReturn > 0 && tourCompleted && (
                      <div style={{ color: "var(--ink)", marginTop: 4 }}>
                        Transfer {thb(stillToReturn)} back to Folkpaths{pending > 0 ? ` (balance ${thb(advT.outstanding)} less the ${thb(pending)} you already sent)` : ""}, then record it in the full sheet (“See full details” → Record return).
                      </div>
                    )}
                    {stillToReturn === 0 && advT.outstanding > 0 && pending > 0 && (
                      <div style={{ color: "var(--ink)", marginTop: 4 }}>Nothing more to transfer for now — what you sent covers the balance once it is counted.</div>
                    )}
                  </div>
                  );
                })()}
                {/* A guide gets only their read-only Company ADV card (lib/advances/guide-card):
                    the server never sends them the ledger. */}
                {!canEdit && guideAdv && (
                  <GuideAdvanceCard card={guideAdv} job={{ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, ref: sheet.ref }}
                    onChanged={setGuideAdv}
                    onUpload={() => document.querySelector(".gs-exp")?.scrollIntoView({ block: "start", behavior: "smooth" })} />
                )}
                {paid && (
                  <div style={{ marginTop: 8, padding: "8px 10px", background: "var(--ok-bg, #eef7f0)", border: "1px solid var(--ok-line, #cfe6d6)", borderRadius: 8, fontSize: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontWeight: 700, color: "var(--green, #2f7d4f)" }}>
                      <span>✓ Paid{paidLabel()}</span>
                      {payment?.slip && <a href={payment.slip} target="_blank" rel="noopener noreferrer" style={{ color: "var(--green, #2f7d4f)", fontWeight: 700 }}>View slip</a>}
                    </div>
                    <div style={{ color: "var(--ink-soft)", marginTop: 3 }}>These are the operator&apos;s final figures — they match your transfer.</div>
                  </div>
                )}
                {payoutView.basis === "reported" && <div style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 6 }}>Based on the expenses you report below — the operator confirms the final figure.</div>}
              </div>
            </div>
            {canReport && isFoodTourId(sheet.tourId) && (() => {
              // Food tour (owner, 2026-10-27): one figure — what the food cost — against the
              // food advance. No list of stops, no receipt required (lib/jobsheet foodCostRows).
              // A guide is sent only their Company ADV card (lib/advances/guide-card), not the ledger:
              // its amount is the transferred advance. Operators keep the ledger figure.
              const adv = canEdit ? advT.totalAdvancePaid : (guideAdv?.amount ?? 0);
              const shown = foodSpent !== "" ? foodSpent : (reportedFoodCost(sheet.guideExpenses) || "").toString();
              const spent = Number(shown) || 0;
              const diff = Math.round((adv - spent) * 100) / 100;
              return (
                <div className="js-food-report" style={{ marginTop: 16, borderTop: "1px solid var(--line)", paddingTop: 14, display: "grid", gap: 8, maxWidth: 420 }}>
                  <h3 style={{ margin: 0 }}>ค่าอาหาร Food Tour</h3>
                  {adv > 0 && <div style={{ display: "flex", justifyContent: "space-between" }}><span>บริษัทโอนให้ (Adv)</span><b className="js-food-adv">{thb(adv)}</b></div>}
                  <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                    <span>ใช้ไปจริง</span>
                    <input className="js-food-spent" type="number" min={0} inputMode="decimal" value={shown} onChange={(e) => setFoodSpent(e.target.value)} style={{ ...L, width: 120, textAlign: "right" }} />
                  </label>
                  {adv > 0 && spent > 0 && (
                    <div className="js-food-diff" style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid var(--line)", paddingTop: 6, fontWeight: 700 }}>
                      {diff >= 0 ? <><span>เหลือคืนบริษัท</span><span>{thb(diff)}</span></> : <><span>บริษัทจ่ายเพิ่มให้คุณ</span><span>{thb(-diff)}</span></>}
                    </div>
                  )}
                  <button className="btn primary js-food-submit" disabled={expBusy || spent <= 0} onClick={() => submitGuideExpenses(foodCostRows(spent, adv))}>{expBusy ? "Sending…" : "ส่งรายงาน"}</button>
                  {sheet.guideExpensesAt && <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>✓ Last sent {new Date(sheet.guideExpensesAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.</div>}
                </div>
              );
            })()}
            {canReport && !isFoodTourId(sheet.tourId) && (
              // Three fixed items only (owner 2026-11-15, lib/guide-fixed-expenses); tickets are under Ticket receipts.
              <GuideTourExpenses sheetKey={sheet} reported={(sheet.guideExpenses ?? []) as ReportRow[]} official={sheet.expenses}
                defaultPax={sheet.bookings.reduce((s2, b) => s2 + (b.actualPax ?? b.bookedPax ?? 0), 0) + 1 || null}
                note={sheet.guideExpensesNote ?? null} sentAt={sheet.guideExpensesAt ?? null} onSubmitted={() => load()} />
            )}
            <div style={{ marginTop: 14, textAlign: "center" }}>
              <button className="btn" onClick={() => setShowFull((s) => !s)}>{showFull ? "Hide full details" : "📄 See full details"}</button>
            </div>
          </section>
        );
      })()}

      {/* Floating save — the toolbar Save scrolls out of view on a long sheet, which
          read as "there is no Save button" mid-edit. Appears only when dirty. */}
      {canEdit && !saved && (
        <div className="no-print" style={{ position: "fixed", right: 18, bottom: 18, zIndex: 60, display: "flex", gap: 10, alignItems: "center", background: "var(--card,#fff)", border: "1px solid var(--line,#ddd)", borderRadius: 999, boxShadow: "0 6px 20px rgba(0,0,0,.14)", padding: "8px 10px 8px 16px" }}>
          <span style={{ fontSize: 12.5, color: "var(--ink-soft,#777)", fontWeight: 600 }}>Unsaved changes<span style={{ display: "block", fontSize: 10.5, fontWeight: 500 }}>มีการแก้ไข ยังไม่บันทึก</span></span>
          <button className="btn primary" disabled={busy || !!saveProblem?.stale} onClick={() => save()}>{busy ? "…" : "Save · บันทึก"}</button>
        </div>
      )}


      {(canEdit || showFull) && (
      <div className="js-detail-grid">
      <section className="panel js-sheet" style={{ padding: 18 }}>
       {/* Section tabs — "All" is the classic single-scroll sheet (default, so the
           existing workflow is unchanged); the others focus one part of the job. */}
       <div className="subtabs no-print" style={{ marginBottom: 14 }}>
         {([["all", "All"], ["details", "Job details"], ["expenses", "Expenses"], ["fee", "Fee & summary"]] as const).map(([k, l]) => (
           <button key={k} type="button" className={`subtab${secTab === k ? " active" : ""}`} onClick={() => setSecTab(k)}>{l}</button>
         ))}
       </div>
       {/* Tour day (check-in → report) beside "Check this job" — the two things an operator
           reads first. The process strip moved under History & files. */}
       {/* Everything the guide wrote about this job, first (owner, 2 Dec 2026; lib/guide-notes). */}
       {canEdit && <GuideNotesPanel guideId={sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} version={(sheet as { updatedAt?: string | null }).updatedAt ?? null} />}
       {canEdit && (<div className="js-top">
       {tourDay && <TourDayTimeline steps={tourDay.steps} scheduled={tourDay.scheduled} date={sheet.date} />}
       {/* Check this job — Idea B (owner, 2026-10-16): the operator's four questions, in order.
           Each card says where it stands from the sheet's own data, the next one open is
           highlighted, and its button goes to the part of the sheet that answers it. The
           figures are the same jobSheetTotals the Summary and the transfer use. */}
       {canEdit && (() => {
         const goTo = (tab: "details" | "expenses", id: string) => { setSecTab(tab); setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60); };
         const bookedPax = sheet.bookings.reduce((a, b) => a + (b.bookedPax ?? 0), 0);
         const allCounted = sheet.bookings.length > 0 && sheet.bookings.every((b) => b.actualPax != null);
         const came = sheet.bookings.reduce((a, b) => a + (b.actualPax ?? 0), 0);
         const tourRows = sheet.expenses.filter((e) => !isReviewExpense(e) && expenseAmount(e) > 0);
         // What still needs the operator: the same rechecks the Summary marks (lib/peak-sync).
         const lookList = [...(uncategorisedExpenseRows(sheet.expenses).length ? [`${uncategorisedExpenseRows(sheet.expenses).length} row(s) with no category`] : []), ...recheck.map((r) => r.short)];
         const toLook = lookList.length;
         const approvedNow = isApproved(sheet.approvalStatus);
         const inPeak = peakStatus?.state !== "NOT_IN_PEAK";
         const cards: { key: string; title: string; th: string; summary: string; done: boolean; warn?: boolean; tip?: string; action: React.ReactNode }[] = [
           { key: "guests", title: "Who came", th: "ลูกค้ามากี่คน", done: allCounted,
             summary: sheet.bookings.length === 0 ? "No bookings on this sheet" : allCounted ? `${came} of ${bookedPax} came${bookedPax - came > 0 ? ` · ${bookedPax - came} no-show` : ""}` : `${sheet.bookings.length} booking${sheet.bookings.length === 1 ? "" : "s"} · ${bookedPax} booked · not counted yet`,
             action: <button type="button" className="btn sm" onClick={() => goTo("details", "js-guests")}>Guests</button> },
           { key: "expenses", title: "What the guide spent", th: "ค่าใช้จ่าย", done: toLook === 0 && (!!sheet.guideExpensesAt || approvedNow), warn: toLook > 0, tip: lookList.join("\n"),
             summary: `${tourRows.length} row${tourRows.length === 1 ? "" : "s"} · ${thb(money.totalTourExpenses)}${toLook > 0 ? ` · ${toLook} need${toLook === 1 ? "s" : ""} a look` : sheet.guideExpensesAt ? " · guide reported" : " · guide has not reported"}`,
             action: <button type="button" className="btn sm" onClick={() => goTo("expenses", "js-expenses")}>Expenses</button> },
           { key: "approve", title: "Approve", th: "อนุมัติ", done: approvedNow,
             summary: `Pay the guide ${thb(money.netPayToGuide)} · fee ${thb(payer.feeNet)} + reimbursement ${thb(money.reimbursementDue)}${payer.reviewReward > 0 ? ` + review ${thb(payer.reviewNet)}${payer.whtOnReview > 0 ? " (net of WHT)" : " (no tax)"}` : ""}`,
             action: approvedNow
               ? <button type="button" className="btn sm ghost" disabled={busy} onClick={toggleApprove}>Unapprove</button>
               : <button type="button" className="btn sm primary js-check-approve" disabled={busy} onClick={toggleApprove}>Approve</button> },
           { key: "pay", title: "Pay & PEAK", th: "โอนเงินและลง PEAK", done: !!payment?.paid && inPeak,
             summary: payment?.paid ? `Paid${payment.paidAt ? ` ${new Date(payment.paidAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""} · ${peakStatus?.documentNo ?? payment.peakRef ?? (inPeak ? "in PEAK" : "not in PEAK yet")}`
               : !approvedNow ? "After approval"
               : payThis?.eligible ? `${thb(payThis.amountDue)} to ${header?.name || sheet.guideId}`
               : payThis?.blockedReason ?? "Approved — transfer on Payments",
             warn: !payment?.paid && approvedNow && advanceStillOut > 0,
             tip: advanceStillOut > 0 ? `Advance ${thb(advanceStillOut)} is still with the guide` : undefined,
             action: payment?.paid || !approvedNow ? <a className="btn sm" href="/payments">Payments →</a>
               : payThis?.eligible ? <button type="button" className="btn sm primary js-check-pay" onClick={() => setPayOpen(true)}>Record payment…</button>
               : <a className="btn sm" href="/payments">Payments →</a> },
         ];
         const current = cards.findIndex((c) => !c.done);
         return (
           <section className="js-check no-print" aria-label="Check this job">
             <div className="js-check-head"><b>Check this job</b><span>{cards.filter((c) => c.done).length} of {cards.length} done</span></div>
             <ol>
               {cards.map((c, i) => (
                 <li key={c.key} className={`js-check-card${c.done ? " done" : ""}${i === current ? " now" : ""}${c.warn && !c.done ? " warn" : ""}`} data-step={c.key} title={c.tip || undefined}>
                   <span className="js-check-n" aria-hidden="true">{c.done ? "✓" : i + 1}</span>
                   <span className="js-check-body"><b>{c.title}</b><small>{c.summary}{c.key === "approve" && !approvedNow && approveCertifies > 0 && <span className="js-approve-certifies" style={{ display: "block", marginTop: 2 }}>จะออกใบรับรองแทนใบเสร็จ {thb(approveCertifies / 100)} ในชื่อคุณด้วย</span>}{c.key === "pay" && !payment?.paid && approvedNow && advanceStillOut > 0 && <span className="js-pay-advance-warn" style={{ display: "block", marginTop: 2, color: "var(--danger,#c0392b)" }}>⚠ Advance {thb(advanceStillOut)} {advT.usedFromAdvance > 0 ? "not fully used or returned" : "has no row paid from it yet"}</span>}</small></span>
                   {c.action}
                 </li>
               ))}
             </ol>
           </section>
         );
       })()}
       </div>)}
       <fieldset disabled={ro} style={{ border: 0, margin: 0, padding: 0, minInlineSize: "auto" }}>
        {/* Letterhead, Job No. table and the guide's details: the operator's screen shows
            them on demand (the title bar already says tour, date, guide, job no. and status);
            they always print — the sheet is an accounting document. */}
        {canEdit && (
          <button type="button" className="js-open-line no-print js-ident-toggle" aria-expanded={identOpen} onClick={() => setIdentOpen((o) => !o)}>
            <span>Guide &amp; job details</span><small>{header?.name || sheet.guideId} · {header?.tel || "no phone"} · {sheet.tourId}</small><b>{identOpen ? "Hide ▴" : "Show ▸"}</b>
          </button>
        )}
        <div className={canEdit && !identOpen ? "js-ident js-closed" : "js-ident"}>
        {/* Header */}
        <div className="js-head">
          {/* Company/legal reference — deliberately small and secondary (§header
              hierarchy): the eye must land on JOB SHEET + the job no., not on the
              Tax ID. Exact official spellings — legal entity and licensed tour
              operator are intentionally spelled differently. */}
          <div className="js-brand" style={{ breakInside: "avoid" }}>
            <div style={{ fontSize: 11.5, fontWeight: 600, letterSpacing: "0.06em" }}>{CO.brandName}</div>
            <div style={{ fontSize: 9, color: "var(--ink-soft,#888)" }}>Operated by {CO.operatedBy} / {CO.legalNameTh}</div>
            <div style={{ fontSize: 8.5, color: "var(--ink-soft,#999)" }}>Tax ID {CO.taxId} · Tour Operator {CO.tourOperatorNameTh} · License {CO.tourismLicenseNo}</div>
          </div>
          <table className="js-meta"><tbody>
            <tr><td style={{ whiteSpace: "nowrap" }}>Job No. <small style={{ fontSize: 8.5, color: "var(--ink-soft)", marginLeft: 3 }}>เลขที่งาน</small></td><td>{sheet.ref ?? <span style={{ color: "#aaa" }}>—</span>}</td></tr>
            <tr><td style={{ whiteSpace: "nowrap" }}>Updated <small style={{ fontSize: 8.5, color: "var(--ink-soft)", marginLeft: 3 }}>ปรับปรุงล่าสุด</small></td><td>{sheet.updatedAt ? new Date(sheet.updatedAt).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : <i style={{ color: "#aaa" }}>not saved yet</i>}</td></tr>
            <tr><td style={{ whiteSpace: "nowrap" }}>Tour ID <small style={{ fontSize: 8.5, color: "var(--ink-soft)", marginLeft: 3 }}>รหัสทัวร์</small></td><td><b>{sheet.tourId || "—"}</b></td></tr>
            <tr><td style={{ whiteSpace: "nowrap" }}>Guide ID <small style={{ fontSize: 8.5, color: "var(--ink-soft)", marginLeft: 3 }}>รหัสมัคคุเทศก์</small></td><td>{sheet.guideId}</td></tr>
            <tr><td style={{ whiteSpace: "nowrap" }}>Status <small style={{ fontSize: 8.5, color: "var(--ink-soft)", marginLeft: 3 }}>สถานะงาน</small></td><td>
              <select value={sheet.status} onChange={(e) => up({ status: e.target.value })} className="no-print-border">
                {/* include the live status (e.g. "Review: no-show", set by a guide's report) so it
                    renders instead of a blank box and is never lost when the operator saves */}
                {Array.from(new Set(["Confirmed", "Pending", "Cancelled", sheet.status])).map((s) => <option key={s}>{s}</option>)}
              </select>
              <span className="print-only">{sheet.status}</span>
            </td></tr>
          </tbody></table>
        </div>

        {/* Job header — the facts an operator needs before reading any money.
            Every field below is existing data: the sheet, the guide's profile, the
            tour record, or this job's bookings (jobMeta, assembled server-side).
            The guide's PII rows stay — the printed sheet is an accounting document. */}
        <div className="js-guide">
          <div><span>Tour Date <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>วันที่นำเที่ยว</small></span><b>{date}</b></div>
          <div><span>Time <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>เวลาเริ่มทัวร์</small></span><b style={{ color: "var(--primary)" }}>{SLOT_TIMES[sheet.slotIdx] ?? tour?.time ?? ""}</b></div>
          <div><span>Tour Name <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>ชื่อรายการนำเที่ยว</small></span><b style={{ color: "var(--primary)" }}>{tour?.name || ""}</b></div>
          <div><span>Pax <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>จำนวนผู้เดินทาง</small></span><b>{sum("actualPax") || sum("bookedPax") || "—"}</b></div>
          {/* .js-guide is a 4-column grid whose rows use display:contents, so every
              CHILD of this div is a grid item — a label and exactly one value. An
              extra element here (e.g. a separate span for the channel) adds a third
              item and shifts every following label/value pair by one cell, which
              desyncs the whole header. Keep the value a single node. */}
          <div><span>Guide Name <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>ชื่อมัคคุเทศก์</small></span>{header?.name || ""}</div>
          <div><span>Guide License ID <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>เลขที่ใบอนุญาตมัคคุเทศก์</small></span>{header?.licenseNo || "—"}</div>
          <div><span>Tax ID <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>เลขประจำตัวผู้เสียภาษี</small></span>{header?.taxId || "—"}</div>
          <div><span>Address <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>ที่อยู่</small></span>{header?.address || "—"}</div>
          <div><span>E-mail <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>อีเมล</small></span>{header?.email || ""}</div>
          <div><span>Tel. <small style={{ fontSize: 8.5, color: "var(--ink-soft)" }}>โทรศัพท์</small></span>{header?.tel || "—"}</div>
        </div>
        </div>

        {/* Job details */}
        <div id="js-guests" style={{ display: secTab === "all" || secTab === "details" ? undefined : "none" }}>
        <h3 className="js-section">Job Details<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"รายละเอียดงาน"}</small></h3>
        <GuestCounts rows={sheet.bookings} sync={bookingSync} />
        {canEdit && pastGaps && (pastGaps.missing.length > 0 || pastGaps.unsettled.length > 0) && (
          <div className="banner warn no-print js-past-gaps" role="status" style={{ display: "grid", gap: 6, background: "#fff7e8", border: "1px solid #e0b964", borderRadius: 8, padding: "8px 12px", margin: "6px 0", fontSize: 13 }}>
            {pastGaps.missing.length > 0 && <div><b>{pastGaps.missing.length} booking{pastGaps.missing.length === 1 ? "" : "s"} at this departure {pastGaps.missing.length === 1 ? "is" : "are"} not on this sheet</b> ({pastGaps.missing.reduce((t, g) => t + (g.pax ?? 0), 0)} pax): {pastGaps.missing.map((g) => `${g.ref} ×${g.pax ?? "?"}`).join(", ")} · มีบุ๊กกิ้งของรอบนี้ที่ยังไม่อยู่ใน job sheet</div>}
            {pastGaps.unsettled.length > 0 && <div>{pastGaps.unsettled.length} booking{pastGaps.unsettled.length === 1 ? "" : "s"} on this sheet still {pastGaps.unsettled.length === 1 ? "waits" : "wait"} in Bookings ({pastGaps.unsettled.map((g) => `${g.ref} · ${g.status}`).join(", ")}) · บุ๊กกิ้งยังค้างสถานะรอในหน้า Bookings</div>}
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <button className="btn sm primary js-past-gaps-fix" disabled={gapBusy || !saved || !sheet.updatedAt} title={!saved ? "Save or discard your changes first" : undefined} onClick={async () => {
                setGapBusy(true); setMsg("");
                const r = await fetch("/api/jobsheet/past-bookings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: sheet.guideId, date: sheet.date, slotIdx: sheet.slotIdx, bookingIds: [...pastGaps.missing, ...pastGaps.unsettled].map((g) => g.id), sheetVersion: sheet.updatedAt }) });
                const d = await r.json().catch(() => ({}));
                setGapBusy(false);
                if (!r.ok) { setMsg(d.detail || d.reasons?.join(" · ") || "Could not update the bookings — reload and try again."); return; }
                await load();
                setMsg(`${d.added?.length ? `Added ${d.added.length} booking${d.added.length === 1 ? "" : "s"} · ` : ""}${d.settled?.length ?? 0} marked as guided by ${sheet.guideId} ✓ — check Actual Pax and Tickets`);
              }}>{gapBusy ? "…" : `${pastGaps.missing.length ? `Add ${pastGaps.missing.length} to this sheet and mark` : "Mark"} as guided by ${sheet.guideId}`}</button>
              {!saved && <span className="muted" style={{ fontSize: 12 }}>Save your changes first.</span>}
              <span className="muted" style={{ fontSize: 12 }}>Adds rows only — nothing on the sheet is changed or removed.</span>
            </div>
          </div>
        )}
        <table className="js-table">
          <thead><tr><th><TH en="No." th="ลำดับ" /></th><th><TH en="Guest Name" th="ชื่อผู้เดินทาง" /></th><th><TH en="Booking No." th="เลขที่การจอง" /></th><th><TH en="Booked Pax" th="จำนวนที่จอง" /></th><th><TH en="Actual Pax" th="จำนวนผู้เดินทางจริง" /></th><th><TH en="Tickets" th="บัตรเข้าชม" /></th><th className="no-print"><TH en="Arrived" th="มาแล้ว" /></th><th className="no-print"><TH en="No-show" th="ไม่มา" /></th><th className="no-print" /></tr></thead>
          <tbody>
            {sheet.bookings.map((b, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td><input style={L} value={b.name} onChange={(e) => setBooking(i, { name: e.target.value })} /></td>
                <td><input style={L} value={b.bookingNo} onChange={(e) => setBooking(i, { bookingNo: e.target.value })} /></td>
                <td><input style={{ ...L, width: 70 }} type="number" min={0} step={1} value={b.bookedPax ?? ""} onChange={(e) => setBooking(i, { bookedPax: numOrNull(e.target.value) })} /></td>
                <td><input style={{ ...L, width: 70 }} type="number" min={0} step={1} value={b.actualPax ?? ""} onChange={(e) => setBooking(i, { actualPax: numOrNull(e.target.value) })} /></td>
                <td>
                  <select style={{ ...L, appearance: "none", WebkitAppearance: "none", MozAppearance: "none", backgroundImage: "none", cursor: "pointer" }} value={b.tickets} onChange={(e) => setBooking(i, { tickets: e.target.value as Booking["tickets"] })}>
                    <option value="">—</option><option value="included">Included</option><option value="not">Not incl.</option>
                  </select>
                </td>
                <td className="no-print">{(() => { const at = arrivedOf(b); return (
                  <label className="js-arrived" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap", color: at ? "#2e7d4f" : "var(--ink-soft)" }} title={b.bookingNo ? "Tick when this booking has arrived" : "Add the booking no. first"}>
                    <input type="checkbox" checked={!!at} disabled={!b.bookingNo} onChange={(e) => markArrived(b, e.target.checked)} style={{ width: 16, height: 16, accentColor: "#2e7d4f" }} />
                    {at ? bkkTime(at) : ""}
                  </label>
                ); })()}</td>
                <td className="no-print">{(() => {
                  const P = b.bookedPax ?? 0, ns = b.noShowPax ?? (b.status === "no-show" ? P : 0);
                  return (
                    <label className="js-ns-tick" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap", color: ns > 0 ? "var(--danger)" : "var(--ink-soft)" }} title={b.bookingNo ? "This booking did not come" : "Add the booking no. first"}>
                      <input type="checkbox" checked={ns > 0} disabled={!b.bookingNo || isApproved(sheet.approvalStatus)} onChange={(e) => markNoShow(i, b, e.target.checked ? P : 0)} style={{ width: 16, height: 16, accentColor: "var(--danger)" }} />
                      {ns > 0 && ns < P ? `${ns} of ${P}` : ns > 0 ? "No-show" : ""}
                    </label>
                  );
                })()}</td>
                <td className="no-print"><button className="btn sm danger" onClick={() => up({ bookings: sheet.bookings.filter((_, j) => j !== i) })}>×</button></td>
              </tr>
            ))}
            <tr className="js-total"><td /><td colSpan={2} style={{ textAlign: "right" }}>Total</td><td>{sum("bookedPax")}</td><td>{sum("actualPax")}</td><td /><td className="no-print" /><td className="no-print" /><td className="no-print" /></tr>
            {noShowTotal > 0 && <tr className="js-total"><td /><td colSpan={2} style={{ textAlign: "right", color: "var(--danger)" }}>No-show <small style={{ fontSize: 9, fontWeight: 500 }}>ไม่มาใช้บริการ</small></td><td colSpan={2} style={{ color: "var(--danger)", fontWeight: 700, whiteSpace: "nowrap" }}>{noShow.pax} pax · {noShow.bookings} booking{noShow.bookings === 1 ? "" : "s"}</td><td /><td className="no-print" /><td className="no-print" /><td className="no-print" /></tr>}
          </tbody>
        </table>
        <button className="btn sm no-print" onClick={() => up({ bookings: [...sheet.bookings, { name: "", bookingNo: "", bookedPax: null, actualPax: null, tickets: "", status: "" }] })}>+ Add booking</button>
        </div>

        {/* TOUR EXPENSES — company cost in this job. Accounting mapping keys off
            the CATEGORY (lib/jobsheet), never the description. */}
        <div id="js-expenses" style={{ display: secTab === "all" || secTab === "expenses" ? undefined : "none" }}>
        {canEdit && (
          // The Company ADV ticket receipts are reviewed here; the accounting rows below stay the job's
          // record (lib/job-expense-review). The guide's Water / Bus / Ferry are compared below.
          <OperatorExpenseReview sheetKey={sheet} jobRef={sheet.ref ?? null} guideLabel={header?.name ? `${sheet.guideId} ${header.name}` : sheet.guideId}
            official={sheet.expenses} attachments={attachments} history={reviewHist}
            advances={advance.advances as never} settlement={advance.status}
            locked={isApproved((sheet as { approvalStatus?: string | null }).approvalStatus) || !!payment?.paid}
            onChanged={async (m) => { await load(); setMsg(m); }} />
        )}
        <h3 className="js-section" style={{ background: "#fff8c4" }}>TOUR EXPENSES<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"ค่าใช้จ่ายในการนำเที่ยว"}</small><span className="js-sub">Company cost in this job</span></h3>
        {rates && rates.titles.length > 0 && (
          <div className="js-rate-titles no-print" style={{ margin: "0 0 6px", fontSize: 11.5, color: "var(--ink-soft)" }}>
            Booked Rates · เรทที่ลูกค้าจอง: {rates.titles.map((t, k) => (
              <span key={k} style={{ marginRight: 8, ...(t.kind === "UNKNOWN" ? { color: "#b45309", fontWeight: 600 } : {}) }}>
                {t.title ?? "no Rate recorded"} ×{t.bookings} ({RATE_KIND_LABEL[t.kind as RateKind]})
              </span>
            ))}
            <span style={{ display: "block" }}>Rates only suggest who paid — a suggestion is not a payer until someone confirms it.</span>
          </div>
        )}
        <div className="js-table-scroll">
        <table className="js-table js-exp-table">
          <thead><tr>
            <th style={{ width: 26 }}>#</th>
            <th style={{ width: 132 }}><TH en="Expense Category" th="ประเภทค่าใช้จ่าย" /></th>
            <th><TH en="Description" th="รายการ" /></th>
            <th className="no-print" style={{ width: 150 }} title="Source of money used to pay this line — Guide Advance rows settle against the advance below; Guide Personal rows create reimbursement due"><TH en="Paid By" th="แหล่งเงินที่ใช้ชำระ" /></th>
            <th className="no-print" style={{ width: 84 }}><TH en="Receipt" th="หลักฐาน" /></th>
            <th style={{ width: 152, textAlign: "right" }}><TH en="Amount (THB)" th="จำนวนเงิน" /></th>
            <th className="no-print" style={{ width: 92 }}><TH en="Account Status" th="สถานะบัญชี" /></th>
            <th className="no-print" style={{ width: 34 }}><TH en="Actions" th="จัดการ" /></th>
          </tr></thead>
          <tbody>
            {sheet.expenses.map((e, i) => ({ e, i })).filter(({ e }) => !isReviewExpense(e)).map(({ e, i }, n) => {
              // Server-computed status for this row when available (it knows which
              // PEAK accounts are configured); the local rule is the fallback.
              const pr = peakRows?.[i];
              const acct = pr?.mappingStatus ?? (expenseAccountingStatus(e) === "READY" ? "READY" : "NEEDS_REVIEW");
              const already = pr?.disposition === "ALREADY_RECORDED" || !!e.alreadyRecordedInPeak;
              const paid = canonicalPaidBy(e);
              return (
              <tr key={i}>
                <td style={{ color: "var(--ink-soft)" }}>{n + 1}</td>
                <td>
                  {ro ? expenseCategoryLabel(e) : (
                    <select style={{ ...L, appearance: "none", WebkitAppearance: "none", backgroundImage: "none", cursor: "pointer", ...(expenseCategory(e) ? {} : { color: "var(--ink-soft)" }) }}
                      value={expenseCategory(e) ?? ""} onChange={(ev) => {
                        // Keep the operator's payer choice when the category changes. If no
                        // recorded advance may pay for it, the warning below and the server's
                        // save validation make that explicit; silently clearing the choice
                        // made the Advance option appear to vanish.
                        setExpense(i, { expenseType: ev.target.value });
                      }}
                      title="The stable category this expense is booked under. Accounting maps on THIS, not on the description.">
                      <option value="">— choose —</option>
                      {EXPENSE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                  )}
                </td>
                <td>{(() => {
                  const fixed = standardExpenseDescription(e.description);
                  const snap = snapshotOf(e as SnapshotRow);
                  const off = varianceFromGuide(e as SnapshotRow);
                  return fixed ? (<>
                    <select
                      className="js-standard-expense-description"
                      style={{ ...L, cursor: "pointer" }}
                      value={fixed.description}
                      onChange={(ev) => {
                        const picked = STANDARD_EXPENSE_DESCRIPTIONS.find((item) => item.description === ev.target.value)!;
                        setExpense(i, { description: picked.description, expenseType: picked.expenseType });
                      }}
                      title="Fixed standard Job Sheet item">
                      {STANDARD_EXPENSE_DESCRIPTIONS.map((item) => <option key={item.description} value={item.description}>{item.description}</option>)}
                    </select>
                    {/* What the guide reported (owner 2026-11-22, lib/guide-snapshot) — the guide's figures,
                        not the row's: kept when the office changes Price or Qty. A change away from them
                        needs a reason, which the server also requires. */}
                    {snap && (
                      <div className="no-print js-guide-reported" data-differs={off.join(",")} style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 3 }}>
                        {guideReportedLabel(snap)}{off.length ? <span style={{ color: "#b45309", fontWeight: 600 }}> · office changed {off.join(" & ")}</span> : null}
                      </div>
                    )}
                    {snap && off.length > 0 && canEdit && (
                      <input className="no-print js-variance-reason" aria-label={`Why ${e.description} differs from the guide's report`}
                        placeholder="Why it differs from the guide (required)" maxLength={500}
                        value={(e as SnapshotRow).guideVarianceReason ?? ""}
                        onChange={(ev) => setExpense(i, { guideVarianceReason: ev.target.value } as Partial<Expense>)}
                        style={{ ...L, marginTop: 3, fontSize: 12, borderColor: ((e as SnapshotRow).guideVarianceReason ?? "").trim() ? undefined : "#b45309" }} />
                    )}
                  </>) : <>
                    <input style={L} value={e.description} onChange={(ev) => setExpense(i, { description: ev.target.value })} />
                    {/* Owner 2026-11-16: a cost the guide paid is Water / Bus / Ferry (Inc. Guide) here too —
                        the server refuses anything else (lib/guide-fixed-expenses operatorRowProblems). */}
                    {shownAs(e).recordedAs && isProtected(e as ProtectedRow) && (
                      <div className="no-print js-fixed-row-alias" style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 3 }}>Reads as {shownAs(e).label} — kept as recorded (confirmed / certified rows are not renamed)</div>
                    )}
                    {operatorRowProblems([e], []).length > 0 && !isProtected(e as ProtectedRow) && (
                      <div className="no-print js-fixed-row-hint" style={{ fontSize: 11, color: "var(--danger)", marginTop: 3, display: "grid", gap: 3 }}>
                        <span>Paid by the guide → must be Water, Bus or Ferry (Inc. Guide), or set Paid By to Company.</span>
                        <select aria-label="Change to a fixed item" style={{ ...L, cursor: "pointer" }} value="" onChange={(ev) => {
                          const picked = STANDARD_EXPENSE_DESCRIPTIONS.find((item) => item.description === ev.target.value);
                          if (picked) setExpense(i, { description: picked.description, expenseType: picked.expenseType });
                        }}>
                          <option value="">Change to…</option>
                          {STANDARD_EXPENSE_DESCRIPTIONS.map((item) => <option key={item.description} value={item.description}>{item.description}</option>)}
                        </select>
                      </div>
                    )}
                  </>;
                })()}</td>
                <td className="no-print">
                  {/* Payment source maps to the existing paidBy field; legacy rows (unset /
                      "operator") read as Company. "Guide Advance" rows feed the settlement.
                      Deliberately NOT an input to the accounting category — who fronted the
                      cash says nothing about what the cost is. */}
                  {/* An untagged row now shows "— not set —" rather than defaulting the display to
                      Company Direct. Who paid decides whether the guide is reimbursed, so
                      guessing it silently either overpays or underpays a real person. */}
                  <select style={{ ...L, appearance: "none", WebkitAppearance: "none", backgroundImage: "none", cursor: "pointer", ...(paid === "GUIDE_ADVANCE" ? { borderColor: "var(--primary)", fontWeight: 600 } : paid === "GUIDE_PERSONAL" ? { borderColor: "#b45309", fontWeight: 600 } : paid === "UNSPECIFIED" ? { borderColor: "var(--assign)", color: "var(--assign)", fontWeight: 600 } : {}) }} value={paid === "GUIDE_ADVANCE" ? "advance" : paid === "GUIDE_PERSONAL" ? "guide" : paid === "COMPANY_DIRECT" ? "company" : ""} onChange={(ev) => {
                    const v = ev.target.value;
                    // More than one advance could have paid: it is paid from them together — the
                    // server pools it, nothing to choose (owner, 1–2 Dec 2026; lib/advances/pool).
                    setAdvanceChoices((c) => { const { [i]: _drop, ...rest } = c; return rest; });
                    setExpense(i, { paidBy: v, paidBySource: "operator" });
                  }} className="js-payer-select" title={PAYMENT_SOURCES.map((x) => `${x.label} (${x.th}) — ${x.effect}`).join("\n")}>
                    {paid === "UNSPECIFIED" && <option value="">— not set —</option>}
                    {PAYMENT_SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label} — {s.effect}</option>)}
                  </select>
                  {paid === "GUIDE_ADVANCE" && !advancesFor(expenseCategory(e)).length && (
                    <div className="js-advance-not-allowed" style={{ fontSize: 10.5, color: "var(--danger,#b3402f)", marginTop: 2, whiteSpace: "normal" }}>
                      No advance on this job may pay for {expenseCategory(e) ?? "uncategorised"} costs — choose another payer, or allow the category on the advance.
                      {/* The fix, right here: allow this row's category on the job's advance (the same
                          audited change as Edit on the advance card). "other" needs a written reason,
                          so it stays on the card. */}
                      {(role === "OPERATOR" || role === "ADMIN") && ["entrance", "meal", "transport"].includes(expenseCategory(e) ?? "") && liveAdvances.map((a) => (
                        <button key={a.id} type="button" className="btn sm js-advance-allow-category" style={{ display: "block", marginTop: 4, whiteSpace: "normal", textAlign: "left" }} disabled={allowBusy}
                          onClick={() => allowCategory(a, expenseCategory(e)!)}>
                          ให้ {a.advanceNo} จ่าย{CATEGORY_TH[expenseCategory(e)!]}ได้
                        </button>
                      ))}
                    </div>
                  )}
                  {paid === "GUIDE_ADVANCE" && !(advanceChoices[i] || (e as { advanceId?: string }).advanceId) && (advancesFor(expenseCategory(e)).length > 1 || (e as PooledView).advancePool) && (() => {
                    const pot = advancesFor(expenseCategory(e));
                    const parts = (e as PooledView).advanceSettlementParts ?? [];
                    return (
                      <div className="js-advance-pooled" style={{ fontSize: 10.5, color: "var(--ink-soft)", marginTop: 2, whiteSpace: "normal" }}>
                        {parts.length
                          ? <>หักแล้ว: {parts.map((p) => `${p.advanceNo} ${thb(p.amountSatang / 100)}`).join(" + ")}</>
                          : <>→ หักจาก ADV รวม {thb(pot.reduce((s, a) => s + (Number(a.amount) || 0), 0))} ({pot.length} ใบ) · ตอน Approve</>}
                      </div>
                    );
                  })()}
                  {paid === "GUIDE_ADVANCE" && (advanceChoices[i] || (e as { advanceId?: string }).advanceId) && (
                    <div className="js-advance-chosen" style={{ fontSize: 10.5, color: "var(--ink-soft)", marginTop: 2 }}>
                      → {liveAdvances.find((a) => a.id === (advanceChoices[i] || (e as { advanceId?: string }).advanceId))?.advanceNo ?? "an advance"}{advanceChoices[i] ? " (chosen — saved with the sheet)" : ""}
                    </div>
                  )}
                  {/* One advance fits but the row has no link: it was confirmed before the advance was
                      recorded, and the server never links such a row by itself (lib/advances/link) —
                      so a person must choose it here, or it can never be settled. */}
                  {paid === "GUIDE_ADVANCE" && advancesFor(expenseCategory(e)).length === 1 && !(advanceChoices[i] || (e as { advanceId?: string }).advanceId) && (
                    <button type="button" className="btn sm js-advance-pick" style={{ marginTop: 4 }} onClick={() => setChooser({ index: i, options: advancesFor(expenseCategory(e)) })}>
                      {(advanceChoices[i] || (e as { advanceId?: string }).advanceId) ? "Change advance…" : "Choose advance…"}
                    </button>
                  )}
                  {/* A payer nobody confirmed reads as one: the after-tour default, or a value an
                      older app sent without saying who chose it. Picking any payer above confirms it. */}
                  {(paid === "GUIDE_ADVANCE" || paid === "COMPANY_DIRECT") && (
                    <div className="js-not-owed" title={paid === "GUIDE_ADVANCE"
                      ? "Bought with money the company had already handed the guide. It is a cost of the tour, and it settles against their advance — adding it to the transfer would pay for it twice."
                      : "The company paid the vendor directly. It is a cost of the tour and was never the guide's money."}>
                      {paid === "GUIDE_ADVANCE" ? "ไม่รวมในยอดโอนให้ไกด์ — ใช้ตัดเงินทดรอง" : "ไม่รวมในยอดโอนให้ไกด์ — บริษัทชำระโดยตรง"}
                    </div>
                  )}
                  {/* A default is never shown as a confirmed payer. The booked Rate's suggestion,
                      the old after-tour default, a value an app sent without saying who chose it, or
                      or a payer that only the category rule stands behind (owner policy: a rule is not a
                      confirmation; lib/payer-rules effectivePayer):
                      each reads "awaiting confirmation" until a person confirms it here — re-picking
                      the same option in the list above changes nothing, so the button is the way. */}
                  {paid !== "UNSPECIFIED" && (e.paidBySource === "rate-default" || e.paidBySource === "default-after-tour" || e.paidBySource === "unconfirmed" || (e.paidBySource !== "operator" && e.paidBySource !== "guide" && effectivePayer(e).basis !== "OPERATOR" && effectivePayer(e).basis !== "GUIDE")) && (
                    <div style={{ fontSize: 10.5, color: "#b45309", marginTop: 2, whiteSpace: "normal" }}
                      title={e.paidBySource === "rate-default" ? "Suggested by the Rate the guests booked — not a confirmed payer" : e.paidBySource === "default-after-tour" ? "Filled by FolkOPS because the guide reported after the tour — not a confirmed payer" : e.paidBySource === "unconfirmed" ? "Sent by the app without saying who chose it — not a confirmed payer" : "Set by the category rule or recorded without saying who chose it — not a confirmed payer"}>
                      <span className="js-payer-pending">{paid === "GUIDE_PERSONAL" ? "Guide Own Money" : paid === "GUIDE_ADVANCE" ? "Company Advance Money" : e.paidBySource === "rate-default" ? "Company Resource" : "Company paid direct"} · {e.paidBySource === "rate-default" ? "Suggested from booking Rate" : "awaiting confirmation"} · รอยืนยัน</span>
                      {canEdit && <button type="button" className="btn sm js-confirm-payer" style={{ marginLeft: 6 }} disabled={busy} onClick={() => setExpense(i, { paidBySource: "operator" })}>Confirm payer</button>}
                    </div>
                  )}
                  {(() => {
                    // What the booked Rates say about this row, if anything — and whether the
                    // payer on it departs from what is expected, which needs a reason.
                    const sug = rates && expenseAmount(e) > 0 && !isReviewExpense(e) ? rateDefaultFor(e, rates) : null;
                    const confirmed = paid !== "UNSPECIFIED" && !["rate-default", "default-after-tour", "unconfirmed"].includes(e.paidBySource ?? "");
                    // The same rule as the server (lib/payer-rules): only tickets and transport need a reason.
                    const expected = expectedPayerFor(e, () => (sug && "payer" in sug ? sug.payer : null));
                    const needsReason = confirmed && isOverride(expenseKind(e), paid, expected);
                    const label = (p: string) => (p === "GUIDE_PERSONAL" ? "Guide Own Money" : p === "GUIDE_ADVANCE" ? "Company Advance" : "Company Resource");
                    return (<>
                      {sug && "review" in sug && paid === "UNSPECIFIED" && (
                        <div className="js-rate-review" style={{ fontSize: 10.5, color: "var(--assign)", marginTop: 2, whiteSpace: "normal" }}>
                          Review: {sug.why} — choose who paid. · ตรวจสอบเรทที่ลูกค้าจอง แล้วเลือกผู้จ่าย
                        </div>
                      )}
                      {confirmed && sug && "payer" in sug && sug.payer !== paid && (
                        <div className="js-rate-conflict" style={{ fontSize: 10.5, color: "#b45309", marginTop: 2, whiteSpace: "normal" }}>
                          Confirmed as {label(paid)}; the booked Rates suggest {label(sug.payer)}. Kept as confirmed — check it.
                        </div>
                      )}
                      {confirmed && sug && "review" in sug && (
                        <div className="js-rate-conflict" style={{ fontSize: 10.5, color: "#b45309", marginTop: 2, whiteSpace: "normal" }}>
                          Kept as confirmed, but {sug.why} — check it.
                        </div>
                      )}
                      {needsReason && (
                        <input className="js-payer-reason" style={{ ...L, marginTop: 3, fontSize: 11, borderColor: (e.paidByReason ?? "").trim().length < MIN_PAYER_REASON ? "var(--danger,#b3402f)" : undefined }}
                          placeholder={`Why ${label(paid)}, not ${expected ? label(expected) : "the usual payer"}? (kept with the sheet)`}
                          value={e.paidByReason ?? ""} disabled={!canEdit} onChange={(ev) => setExpense(i, { paidByReason: ev.target.value })} />
                      )}
                    </>);
                  })()}
                </td>
                <td className="no-print" style={{ textAlign: "center", minWidth: 90 }}>
                  <ReceiptFiles sheetKey={sheet} row={e} index={i} files={(e.rowId && attachments[e.rowId]) || []} canAdd={canEdit} locked={isApproved(sheet.approvalStatus)}
                    beforeUpload={async () => saved || (await save())} onChanged={receiptsChanged} />
                </td>
                <td className="js-amt">
                  {!ro && (
                    <span className="js-amt-in no-print">
                      <input style={{ ...L, width: 60, textAlign: "right" }} type="number" value={e.price ?? ""} onChange={(ev) => setExpense(i, { price: numOrNull(ev.target.value) })} title="Unit price" />
                      <span>×</span>
                      <input style={{ ...L, width: 44, textAlign: "right" }} type="number" min={0} step={1} value={e.pax ?? ""} onChange={(ev) => setExpense(i, { pax: numOrNull(ev.target.value) })} title="Quantity" />
                      <select style={{ ...L, width: 50, appearance: "none", WebkitAppearance: "none", textAlign: "center", backgroundImage: "none", cursor: "pointer" }} value={e.unit ?? "คน"} onChange={(ev) => setExpense(i, { unit: ev.target.value })} title="เลือกหน่วย">{UNIT_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}</select>
                    </span>
                  )}
                  <b>{thb(expenseAmount(e))}</b>
                </td>
                <td className="no-print">
                  {/* Duplicate protection, settable only on COMPANY_DIRECT rows: a cost
                      the guide fronted cannot already be in PEAK under a supplier's own
                      invoice. Marking it keeps the row in this job's cost but excludes it
                      from the payload, so it is never booked twice. The document number
                      is required by peakSyncEligibility — "it's already in there" without
                      saying where is an unverifiable claim that could hide a real expense. */}
                  {already
                    ? <span className="js-dupe">
                        <span className="js-acct done" title="Counted as this job's cost, never posted to PEAK again">Already recorded</span>
                        {canEdit && (
                          <>
                            <input value={e.sourceDocumentNo ?? ""} placeholder="Document no." title="Supplier invoice / receipt number this cost was booked under"
                              onChange={(ev) => setExpense(i, { sourceDocumentNo: ev.target.value, sourceDocumentType: e.sourceDocumentType || "SUPPLIER_INVOICE" })} />
                            <button type="button" className="btn sm ghost" title="This cost is not in PEAK yet — include it in the sync"
                              onClick={() => setExpense(i, { alreadyRecordedInPeak: false, sourceDocumentNo: undefined, sourceDocumentType: undefined })}>Undo</button>
                          </>
                        )}
                      </span>
                    : acct === "READY"
                      ? <span className="js-acct ok" title={`Maps to ${PEAK_SERVICE_COST_LABEL}`}>Ready to sync</span>
                      : acct === "UNMAPPED"
                        ? <span className="js-acct warn" title={expenseCategory(e) ? "No PEAK account is configured for this category yet" : "Choose an expense category so this line can be mapped to an account"}>{expenseCategory(e) ? "No account" : "Unmapped"}</span>
                        : <span className="js-acct warn" title={paid === "UNSPECIFIED" ? "Set Paid By — it decides whether the guide is reimbursed for this line" : "This Other Tour Cost has no account yet — choose one here, or set a default under PEAK sync"}>Needs review</span>}
                  {/* Per-row account for Other Tour Cost, and the override for it:
                      an account chosen here always beats the category default. With
                      neither, the account is never guessed — the row stays "Needs
                      review" and blocks sync (see expenseMappingStatus in peak-sync). */}
                  {!already && canEdit && expenseCategory(e) === "other" && (
                    <div className="js-row-acct">
                      <input list="js-peak-accounts" value={e.peakAccountCode ?? ""} placeholder="Search PEAK account…"
                        title="The account this expense belongs to. Chosen here it always wins over the Other Tour Cost default set under PEAK sync"
                        aria-label="PEAK account for this expense"
                        onChange={(ev) => {
                          const code = ev.target.value.trim();
                          const acct = peakAccounts.find((a) => a.code === code);
                          setExpense(i, { peakAccountCode: code || null, peakAccountName: acct?.name ?? null });
                        }} />
                      {e.peakAccountCode && <span>{e.peakAccountName || peakAccounts.find((a) => a.code === e.peakAccountCode)?.name || "not in the PEAK list"}</span>}
                    </div>
                  )}
                  {!already && canEdit && paid === "COMPANY_DIRECT" && (
                    <button type="button" className="btn sm ghost js-dupe-mark" title="This cost is already in PEAK under a supplier invoice or receipt — keep it in the job's cost but never post it again"
                      onClick={() => setExpense(i, { alreadyRecordedInPeak: true, sourceDocumentType: "SUPPLIER_INVOICE" })}>Already in PEAK</button>
                  )}
                </td>
                <td className="no-print">{canEdit && <button className="btn sm danger" title="Remove this expense line" onClick={() => up({ expenses: sheet.expenses.filter((_, j) => j !== i) })}>×</button>}</td>
              </tr>
              );
            })}
            {needsAccountPicker && canEdit && (
              <tr className="no-print"><td colSpan={8} style={{ padding: 0, border: 0 }}>
                <datalist id="js-peak-accounts">
                  {peakAccounts.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
                </datalist>
              </td></tr>
            )}
            {/* Three answers, not one. The table used to end in a single total, and the
                single total was read as the amount to transfer — so a ticket bought with
                a company advance looked like money owed to the guide. */}
            {payer.fundedByAdvance > 0 && (
              <tr className="js-total js-total-sub">
                <td colSpan={5} style={{ textAlign: "right" }}>จ่ายจากเงินทดรองบริษัท<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>funded by a company advance — settles the advance, not transferred</small></td>
                <td className="js-amt">{thb(payer.fundedByAdvance)}</td>
                <td className="no-print" />
              </tr>
            )}
            {payer.fundedByCompany > 0 && (
              <tr className="js-total js-total-sub">
                <td colSpan={5} style={{ textAlign: "right" }}>บริษัทจ่ายตรง<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>paid direct by the company — not transferred</small></td>
                <td className="js-amt">{thb(payer.fundedByCompany)}</td>
                <td className="no-print" />
              </tr>
            )}
            {payer.unresolved > 0 && (
              <tr className="js-total js-total-warn">
                <td colSpan={5} style={{ textAlign: "right" }}>
                  ยังไม่ระบุผู้จ่าย — ต้องแก้ก่อนจ่ายเงิน
                  <small style={{ display: "block", fontSize: 10, fontWeight: 500 }}>ยังไม่รวมในยอดโอน — กรุณาระบุว่าใครเป็นผู้จ่าย</small>
                  <small style={{ display: "block", fontSize: 10, fontWeight: 500 }}>Paid By not set — the payment is refused until it is</small>
                </td>
                <td className="js-amt"><b>{thb(payer.unresolved)}</b></td>
                <td className="no-print" />
              </tr>
            )}
            <tr className="js-total js-total-owed">
              <td colSpan={5} style={{ textAlign: "right" }}>ค่าใช้จ่ายที่ไกด์ออกเอง ต้องคืนให้ไกด์<small style={{ fontSize: 10, fontWeight: 500, marginLeft: 5 }}>reimbursable to the guide — part of the transfer</small></td>
              <td className="js-amt"><b>{thb(payer.reimbursableToGuide)}</b></td>
              <td className="no-print" />
            </tr>
            <tr className="js-total">
              <td colSpan={5} style={{ textAlign: "right" }}>ต้นทุนทัวร์ทั้งหมด<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"รวมค่าใช้จ่ายในการนำเที่ยว — total tour cost"}</small></td>
              <td className="js-amt"><b>{thb(payer.tourCost)}</b></td>
              <td className="no-print">
                {/* Reflects the expense ROWS only. A missing guide contact blocks the
                    sheet but says nothing about this table — flagging it here would
                    send the operator hunting through rows that are all correct. */}
                {peakRowsReady
                  ? <span className="js-acct ok" title={`Every expense line has an accepted account (${PEAK_SERVICE_COST_LABEL})`}>Ready to sync</span>
                  : <span className="js-acct warn" title="One or more lines have no accepted accounting category yet">Needs review</span>}
              </td>
              <td className="no-print" />
            </tr>
            <tr className="js-cost-note-row">
              <td colSpan={7} className="js-cost-note">ยอดนี้ใช้วัดต้นทุนของงาน ไม่ใช่ยอดที่ต้องโอนให้ไกด์<span style={{ display: "block" }}>this measures what the job cost — it is not the amount to transfer</span></td>
            </tr>
          </tbody>
        </table>
        </div>
        {!ro && (() => {
          // Flag clearly unusual quantities vs the job's passenger count (guests
          // + guide). Warn only — the operator may proceed if it's intentional.
          const guests = sheet.bookings.reduce((a, b) => a + (b.actualPax ?? b.bookedPax ?? 0), 0);
          const cap = Math.max(2, Math.ceil((guests + 1) * 1.5));
          const odd = guests > 0 ? sheet.expenses.filter((e) => (e.pax ?? 0) > cap && expenseAmount(e) > 0) : [];
          return odd.length ? (
            <div className="no-print" style={{ margin: "6px 0 8px", padding: "8px 12px", borderRadius: 8, background: "#fdf3e7", border: "1px solid #ecd9bf", color: "#b45309", fontSize: 12.5, fontWeight: 600 }}>
              ⚠ {odd.map((e) => `${e.description || "?"} (Qty ${e.pax})`).join(", ")} — this quantity is unusually high compared with the job passenger count ({guests} pax). Please review before finalizing.<br />
              <span style={{ fontWeight: 500 }}>จำนวนรายการนี้สูงกว่าจำนวนผู้เดินทางอย่างมีนัยสำคัญ กรุณาตรวจสอบก่อนบันทึก Job Sheet</span>
            </div>
          ) : null;
        })()}
        {!ro && (() => {
          // A PEAK document refuses a row with no category, and used to be the first place
          // to say so. Warn here instead. Saving is not blocked: a sheet is often filled in
          // before anyone knows how its costs are booked.
          const missing = uncategorisedExpenseRows(sheet.expenses);
          return missing.length ? (
            <div className="js-category-missing no-print" role="status" style={{ margin: "6px 0 8px", padding: "8px 12px", borderRadius: 8, background: "#fdf3e7", border: "1px solid #ecd9bf", color: "#b45309", fontSize: 12.5, fontWeight: 600 }}>
              ⚠ Expense category required before creating a PEAK document · ต้องระบุหมวดค่าใช้จ่ายก่อนสร้างเอกสาร PEAK
              <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontWeight: 500 }}>
                {missing.map((m) => <li key={m.rowNo}>Row {m.rowNo} · {m.description} · {thb(m.amount)}</li>)}
              </ul>
            </div>
          ) : null;
        })()}
        <button className="btn sm no-print" onClick={() => up({ expenses: [...sheet.expenses, { description: "", price: null, pax: null }] })}>+ Add expense</button>
        {!ro && (() => {
          // Expense pax starts blank — the operator enters the guest count once here
          // and fills every line (attraction/ticket lines get the count, "(Inc. Guide)"
          // lines get +1). They can still tweak any line by hand afterwards.
          const guestTotal = sheet.bookings.reduce((s, b) => s + (b.actualPax ?? b.bookedPax ?? 0), 0);
          return (
            <span className="no-print" style={{ display: "inline-flex", alignItems: "center", gap: 8, marginLeft: 10, flexWrap: "wrap" }}>
              <span style={{ fontSize: 12, color: "var(--ink-soft,#888)" }}>Fill down pax:</span>
              <input type="number" min={0} value={fillPax} placeholder={String(guestTotal || "")} onChange={(e) => setFillPax(e.target.value)} style={{ ...L, width: 72 }} title="Guest count to apply to every expense line (Inc. Guide +1)" />
              <button className="btn sm" title="Set every expense line's pax from this guest count" onClick={() => {
                const p = fillPax.trim() === "" ? guestTotal : Math.max(0, Math.floor(Number(fillPax) || 0));
                // Water / Bus / Ferry the guide reported keep their Qty — actual usage, not the guest count.
                const r = fillDownKeepingReported(sheet.expenses as SnapshotRow[], p);
                up({ expenses: r.rows as Expense[] });
                setMsg(r.skipped.length ? `Filled down to ${p}. Skipped ${r.skipped.length} row${r.skipped.length === 1 ? "" : "s"} the guide reported: ${r.skipped.join(", ")} — their Qty is actual usage.` : `Filled down to ${p}.`);
              }}>Fill down</button>
            </span>
          );
        })()}

        {/* Guide-reported expenses — cross-check (operator only). Once the sheet is
            APPROVED the review is decided — collapse to a closure line (the full
            comparison stays one click away for audit). */}
        {canEdit && sheet.guideExpenses && sheet.guideExpenses.length > 0 && isApproved(sheet.approvalStatus) && (
          <div className="no-print" style={{ marginTop: 18, border: "1px solid var(--ok-line,#cfe6d6)", background: "var(--ok-bg,#eef7f0)", borderRadius: 10, padding: "9px 12px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontWeight: 700, color: "var(--green,#2f7d4f)", fontSize: 13 }}>✓ Guide report reviewed — official figures approved<span style={{ display: "block", fontSize: 10.5, fontWeight: 500 }}>ตรวจสอบรายงานไกด์แล้ว — ยึดตามตัวเลขที่อนุมัติ</span></span>
            {sheet.approvedAt && <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{new Date(sheet.approvedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>}
            <button className="btn sm ghost" style={{ marginLeft: "auto" }} onClick={() => setShowCross((v) => !v)}>{showCross ? "Hide comparison" : "Show comparison"}</button>
          </div>
        )}
        {/* A Water / Bus / Ferry report filed since #419 shows on its own rows ("Guide reported …",
            lib/guide-snapshot), so it needs no comparison. Any other report — food lines, or a
            fixed-item report filed before #419, whose rows carry no snapshot — is shown here, or
            the guide's figures would appear nowhere on the sheet. */}
        {canEdit && sheet.guideExpenses && sheet.guideExpenses.length > 0 && !(sheet.guideExpenses.every((e) => !!fixedItemOf(e)) && sheet.expenses.some((e) => !!snapshotOf(e as SnapshotRow))) && (!isApproved(sheet.approvalStatus) || showCross) && (() => {
          const opTot = sheet.expenses.reduce((s, e) => s + expenseAmount(e), 0);
          const gdTot = sheet.guideExpenses!.reduce((s, e) => s + expenseAmount(e), 0);
          return (
            <div className="no-print" style={{ marginTop: 18, border: "1px solid #ecd9bf", borderRadius: 10, overflow: "hidden" }}>
              <div style={{ background: "#fff8c4", padding: "7px 12px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <b style={{ fontSize: 13 }}>Guide-reported expenses · cross-check</b>
                <span style={{ fontSize: 11, color: "var(--ink-soft)" }}>{sheet.guideExpensesAt ? `reported ${new Date(sheet.guideExpensesAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}</span>
              </div>
              {sheet.guideExpensesNote && <div style={{ padding: "8px 12px", fontSize: 12.5, color: "var(--ink)", background: "#fffdf4", borderBottom: "1px solid #f0e6cf" }}><b style={{ color: "var(--ink-soft)", fontWeight: 600 }}>Guide note: </b>{sheet.guideExpensesNote}</div>}
              <div className="js-table-scroll">
              <table style={{ width: "100%", minWidth: 480, borderCollapse: "collapse", fontSize: 12.5 }}>
                <thead><tr style={{ background: "#f4f4f4", fontSize: 10.5, textTransform: "uppercase", color: "var(--ink-soft)" }}>
                  <th style={{ textAlign: "left", padding: "5px 10px" }}>Description</th><th style={{ textAlign: "right", padding: "5px 10px" }}>Operator</th><th style={{ textAlign: "right", padding: "5px 10px", color: "var(--primary)" }}>Guide</th><th style={{ textAlign: "right", padding: "5px 10px" }}>Check</th>
                </tr></thead>
                <tbody>
                  {crossRows.map((r, i) => (
                    <tr key={i} style={{ borderTop: "1px solid #eee", background: r.flag === "differ" ? "#fdf3e7" : r.flag === "added" ? "#eef4ec" : undefined }}>
                      <td style={{ padding: "5px 10px" }}>{r.desc}</td>
                      <td style={{ padding: "5px 10px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{r.oa == null ? "—" : thb(r.oa)}</td>
                      <td style={{ padding: "5px 10px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: r.flag === "differ" || r.flag === "added" ? 700 : 400, color: r.flag === "differ" ? "#b45309" : r.flag === "added" ? "#2e7d4f" : "inherit" }}>{r.ga == null ? "—" : thb(r.ga)}</td>
                      <td style={{ padding: "5px 10px", textAlign: "right", fontWeight: 700, whiteSpace: "nowrap", color: r.flag === "match" ? "#2e7d4f" : r.flag === "differ" ? "#b45309" : r.flag === "added" ? "#2e7d4f" : "var(--ink-soft)" }}>
                        {r.flag === "match" ? "✓" : r.flag === "differ" ? "⚠ differs" : r.flag === "added" ? "+ added" : "operator only"}
                        {(r.flag === "differ" || r.flag === "added") && r.g && (
                          <button className="btn sm ghost" style={{ marginLeft: 8 }} title={r.flag === "added" ? "Add this guide-reported line to the official expenses (adjust, then Save)" : "Use the guide's figure for this line only (adjust, then Save)"} onClick={() => adoptGuideLine(r)}>← {r.flag === "added" ? "Add" : "Use"}</button>
                        )}
                      </td>
                    </tr>
                  ))}
                  <tr style={{ borderTop: "2px solid #ddd", background: "#fafafa", fontWeight: 800 }}>
                    <td style={{ padding: "6px 10px" }}>Total</td>
                    <td style={{ padding: "6px 10px", textAlign: "right" }}>{thb(opTot)}</td>
                    <td style={{ padding: "6px 10px", textAlign: "right", color: "var(--primary)" }}>{thb(gdTot)}</td>
                    <td style={{ padding: "6px 10px", textAlign: "right", color: Math.round(opTot) === Math.round(gdTot) ? "#2e7d4f" : "#b45309" }}>{Math.round(opTot) === Math.round(gdTot) ? "✓" : `Δ ${thb(Math.abs(gdTot - opTot))}`}</td>
                  </tr>
                </tbody>
              </table>
              </div>
              <div style={{ padding: "10px 12px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <button className="btn sm primary" disabled={busy} onClick={acceptGuideExpenses}>{busy ? "Saving…" : "Accept guide’s figures"}</button>
                {!isApproved(sheet.approvalStatus) && (
                  <button className="btn sm" disabled={busy} title="Keep the official (operator) figures, approve the sheet, and close this review — the guide's report stays for audit" onClick={() => { if (confirm(`Keep the official figures (${thb(opTot)}) and approve this sheet?\n\nThe guide's report (${thb(gdTot)}) stays recorded for audit.`)) toggleApprove(); }}>✓ Keep operator’s figures · ยึดตาม Operator</button>
                )}
                <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>accept = use the guide’s numbers · keep = the official numbers stand and the sheet is approved</span>
              </div>
            </div>
          );
        })()}

        </div>

        {/* Guide fee */}
        <div style={{ display: secTab === "all" || secTab === "fee" ? undefined : "none" }}>
        <div style={{ breakInside: "avoid", pageBreakInside: "avoid" }}>
        {/* GUIDE PAYMENT — the guide's earning for this job. Kept strictly out of
            Tour Expenses: this is what the company OWES the guide, not what the tour
            cost. Every figure comes from computeTotals (lib/jobsheet) — the same math
            Payments pays on; nothing is recalculated here. */}
        <h3 className="js-section" style={{ background: "#f4d9c4" }}>GUIDE PAYMENT<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"ค่าจ้างมัคคุเทศก์"}</small></h3>
        <table className="js-table js-pay-table">
          <tbody>
            <tr>
              <td>{feeReduced ? <TH en="Standard Guide Fee" th="ค่าจ้างมาตรฐาน" /> : <TH en="Guide Fee" th="ค่าจ้างมัคคุเทศก์" />}</td>
              <td className="js-amt">
                {!ro && (
                  <span className="js-amt-in no-print">
                    <input style={{ ...L, width: 84, textAlign: "right" }} type="number" disabled={feeLocked} value={sheet.guideFee.price ?? ""} onChange={(e) => up({ guideFee: guideFeeWhtRule({ ...sheet.guideFee, price: numOrNull(e.target.value) }, sheet.guideFee) })} title="Agreed rate" />
                    <span>×</span>
                    <input style={{ ...L, width: 44, textAlign: "right" }} type="number" disabled={feeLocked} value={sheet.guideFee.time ?? ""} onChange={(e) => up({ guideFee: guideFeeWhtRule({ ...sheet.guideFee, time: numOrNull(e.target.value) }, sheet.guideFee) })} title="Number of times/days" />
                  </span>
                )}
                <b>{thb(feeReduced ? shownStandardFee(sheet.guideFee) : t.gross)}</b>
              </td>
            </tr>
            {!ro && (
              <tr className="no-print js-pay-type-row">
                <td><TH en="Payment Type" th="ประเภทการจ่าย" /></td>
                <td className="js-amt">
                  <select className="js-pay-type" style={{ ...L, width: "auto", maxWidth: "100%" }} disabled={feeLocked} title={feeLocked ? "Unapprove the job to change its guide fee" : undefined} value={sheet.guideFee.payType ?? (feeIsLegacyHalf(sheet.guideFee) ? "HALF_COMPENSATION" : "FULL")} onChange={(e) => setPayType(e.target.value as GuidePayType)}>
                    <option value="FULL">Full Guide Fee</option>
                    <option value="HALF_COMPENSATION">50% Compensation</option>
                    <option value="CUSTOM">Custom Amount</option>
                  </select>
                </td>
              </tr>
            )}
            {feeReduced && (
              <tr className="js-fee-payable-row">
                <td><TH en="Guide Fee Payable" th="ค่าจ้างที่จ่ายจริง" /></td>
                <td className="js-amt">
                  {!ro && sheet.guideFee.payType === "CUSTOM" && <span className="js-amt-in no-print"><input className="js-custom-payable" style={{ ...L, width: 84, textAlign: "right" }} type="number" min={0} disabled={feeLocked} value={sheet.guideFee.customPayable ?? ""} onChange={(e) => setFeeAdjust({ customPayable: numOrNull(e.target.value) })} /></span>}
                  <b className="js-fee-payable">{thb(t.gross)}</b>
                </td>
              </tr>
            )}
            {feeIsAdjusted(sheet.guideFee) && !ro && sheet.guideFee.payType === "CUSTOM" && (
              <tr className="no-print">
                <td><TH en="Book as" th="ลงบัญชีเป็น" /></td>
                <td className="js-amt">
                  <select className="js-custom-nature" style={{ ...L, width: "auto", maxWidth: "100%" }} disabled={feeLocked} value={sheet.guideFee.customNature ?? ""} onChange={(e) => setFeeAdjust({ customNature: (e.target.value || null) as GuideFee["customNature"] })}>
                    <option value="">Choose…</option>
                    <option value="FEE">Guide fee</option>
                    <option value="COMPENSATION">Compensation (change / cancellation)</option>
                  </select>
                </td>
              </tr>
            )}
            {feeIsAdjusted(sheet.guideFee) && (
              <tr className="js-fee-reason-row">
                <td><TH en="Reason" th="เหตุผล" /></td>
                <td className="js-amt" style={{ whiteSpace: "normal" }}>
                  {!ro && (
                    <span className="no-print" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      <select className="js-fee-reason" style={{ ...L, width: "auto", maxWidth: "100%" }} disabled={feeLocked} value={sheet.guideFee.adjustReason ?? ""} onChange={(e) => setFeeAdjust({ adjustReason: e.target.value || null })}>
                        <option value="">Choose a reason…</option>
                        {FEE_ADJUST_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                      <input className="js-fee-note" style={{ ...L, width: 220, maxWidth: "100%", textAlign: "left" }} maxLength={500} disabled={feeLocked} placeholder={sheet.guideFee.adjustReason === FEE_ADJUST_OTHER ? "Note (required)" : "Note (optional)"} value={sheet.guideFee.adjustNote ?? ""} onChange={(e) => setFeeAdjust({ adjustNote: e.target.value })} />
                    </span>
                  )}
                  <span className={ro ? undefined : "print-only"}>{[sheet.guideFee.adjustReason, sheet.guideFee.adjustNote].filter(Boolean).join(" — ")}</span>
                </td>
              </tr>
            )}
            <tr>
              <td><TH en="WHT %" th="อัตราภาษีหัก ณ ที่จ่าย" /></td>
              <td className="js-amt">
                {!ro && <span className="js-amt-in no-print"><input className="js-wht-pct" style={{ ...L, width: 52, textAlign: "right" }} type="number" value={sheet.guideFee.whtPct ?? ""} disabled={feeLocked || feeIsWhtFree(sheet.guideFee)} onChange={(e) => up({ guideFee: { ...sheet.guideFee, whtPct: numOrNull(e.target.value) } })} title={feeIsWhtFree(sheet.guideFee) ? "Guide fee under ฿1,000 — no withholding (ค่าตัวต่ำกว่า ฿1,000 ไม่หักภาษี)" : "Withholding tax rate on the guide fee — applies to the fee only, never to tour expenses"} /></span>}
                <b>{sheet.guideFee.whtPct ?? 0}%</b>
              </td>
            </tr>
            {/* The tax, against the pay it was actually taken on.
                This table used to end in `netGuideFee` — the FEE less ALL the
                withholding, the review incentive's included — under the heading "Net to
                Pay". On a job with a ฿400 incentive that read as ฿1,500 fee, ฿57 tax,
                ฿1,443 net: a 3.8% rate on the fee, and the ฿400 the guide had earned
                nowhere on the screen. Each kind of pay now carries its own tax, and the
                total is the sum of the lines rather than a figure that explains none of
                them. */}
            <tr><td><TH en="WHT on fee" th="ภาษีหัก ณ ที่จ่าย — ค่าจ้าง" /></td><td className="js-amt"><b>−{thb(payer.whtOnFee)}</b></td></tr>
            <tr className={payer.reviewReward > 0 ? "js-total js-comp-sub" : "js-total"}>
              <td><TH en="Guide fee, net" th="ค่าจ้างไกด์สุทธิ" /></td><td className="js-amt"><b>{thb(payer.feeNet)}</b></td>
            </tr>
            {payer.reviewReward > 0 && (
              <>
                <tr><td><TH en="Review incentive" th="ค่าตอบแทนรีวิวไกด์" /></td><td className="js-amt"><b>{thb(payer.reviewReward)}</b></td></tr>
                {payer.whtOnReview > 0
                  ? <tr><td><TH en="WHT on review incentive" th="ภาษีหัก ณ ที่จ่าย — ค่าตอบแทนรีวิว" /></td><td className="js-amt"><b>−{thb(payer.whtOnReview)}</b></td></tr>
                  : <tr className="js-review-no-tax"><td><TH en="Review incentive — no tax" th="ค่าตอบแทนรีวิว ไม่หักภาษี" /></td><td className="js-amt"><b>{thb(0)}</b></td></tr>}
                <tr className="js-total js-comp-sub"><td><TH en="Review incentive, net" th="ค่าตอบแทนรีวิวสุทธิ" /></td><td className="js-amt"><b>{thb(payer.reviewNet)}</b></td></tr>
                <tr className="js-total js-comp-total">
                  <td><TH en="Total compensation, net" th="รวมค่าตอบแทนสุทธิ" /><small style={{ display: "block", fontSize: 9.5, fontWeight: 400, color: "var(--ink-soft)" }}>{`gross ${thb(payer.feeGross + payer.reviewReward)} − WHT ${thb(payer.withholding)}`}</small></td>
                  <td className="js-amt"><b>{thb(payer.feeNet + payer.reviewNet)}</b></td>
                </tr>
              </>
            )}
          </tbody>
        </table>

        {/* Money, as one line ending in the transfer (operator screen). The guide-fee table
            above always shows (owner 2026-10-18: the fee and the fee after WHT, on screen);
            Show opens the Summary — or the "Fee & summary" tab does. It always prints. */}
        {canEdit && (
          <button type="button" className="js-open-line js-money-line no-print" aria-expanded={moneyOpen || secTab === "fee"} onClick={() => setMoneyOpen((o) => !o)}>
            <span><small>Reimbursement</small> {thb(money.reimbursementDue)}</span>
            {payer.reviewReward > 0 && <span><small>Review</small> {thb(payer.reviewNet)}</span>}
            <span className="js-money-total"><small>Transfer to guide</small> {thb(money.netPayToGuide)}</span>
            <b>{moneyOpen || secTab === "fee" ? "Hide summary ▴" : "Summary ▸"}</b>
          </button>
        )}
        {/* Additional Guide Payment — review rewards are guide compensation, not
            tour operating cost. A reward earned on ANOTHER job (Related Job No.
            differs) is paid out with this job but never counted as its expense. */}
        {(() => {
          const rows = sheet.expenses.map((e, i) => ({ e, i })).filter(({ e }) => isReviewExpense(e));
          if (!rows.length && ro) return null;
          return (
            // An operator still needs the empty table on screen to add a row to.
            // On paper it is a heading and column titles over nothing, so the
            // printed evidence document simply omits the section — the same way
            // it omits any other section that has nothing to certify.
            <div className={rows.length ? undefined : "no-print js-review-empty"}
                 style={{ marginTop: 14, breakInside: "avoid", pageBreakInside: "avoid" }}>
              <h3 className="js-section" style={{ background: "#efe7f3" }}>Additional Guide Payment / Review Reward<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"รายการจ่ายเพิ่มเติมให้มัคคุเทศก์"}</small><span className="js-sub">Separate from tour expenses and the base guide fee</span></h3>
              <table className="js-table">
                <thead><tr>
                  <th style={{ textAlign: "left" }}><TH en="Payment Type" th="ประเภทการจ่าย" /></th>
                  <th style={{ width: 150 }}><TH en="Related Job No." th="เลขที่การจองที่รีวิว" /></th>
                  <th className="no-print" style={{ width: 180 }}><TH en="Note" th="หมายเหตุ" /></th>
                  <th style={{ width: 120, textAlign: "right" }}><TH en="Amount" th="จำนวนเงิน" /></th>
                  <th className="no-print" style={{ width: 34 }} />
                </tr></thead>
                <tbody>
                  {rows.map(({ e, i }) => {
                    const own = reviewBelongsToJob(e, sheet.ref, sheet.bookings);
                    return (
                      <tr key={i}>
                        {/* Payment Type is still stored as the row's description, and
                            isReviewExpense() classifies a row by that text starting with
                            "Review" (lib/jobsheet) — it decides payouts, the PDF and the
                            guide's Pay screen. So a type that drops the prefix would move
                            this row into Tour Expenses. Warn in place rather than silently
                            reclassifying; giving these rows their own stored kind is a
                            data migration, out of scope here. */}
                        <td>{ro ? (e.description || "Review Reward") : <input style={{ ...L, ...(isReviewExpense(e) ? {} : { borderColor: "var(--danger)" }) }} value={e.description} title={'Type "Review" or "รีวิว" — e.g. "Review reward" or "ค่ารีวิว".\nThis is what keeps the row in Additional Guide Payment (PEAK 510110) instead of Tour Expenses (510104).\n\nพิมพ์ "Review" หรือ "รีวิว" เช่น "Review reward" หรือ "ค่ารีวิว"\nคำนี้คือสิ่งที่ทำให้บรรทัดนี้เป็นค่าตอบแทนไกด์ ไม่ใช่ต้นทุนทัวร์'} onChange={(ev) => setExpense(i, { description: ev.target.value })} />}<small style={{ display: "block", fontSize: 9.5, color: "var(--ink-soft)" }}>Review reward · ค่าตอบแทนรีวิว{own ? "" : " · paid with this job, not a cost of it · จ่ายพร้อมงานนี้ ไม่ใช่ต้นทุนของงานนี้"}</small>{!ro && !isReviewExpense(e) && <small style={{ display: "block", fontSize: 9.5, color: "var(--danger)", fontWeight: 600 }}>Must contain &ldquo;Review&rdquo; or &ldquo;\u0e23\u0e35\u0e27\u0e34\u0e27&rdquo; · \u0e15\u0e49\u0e2d\u0e07\u0e21\u0e35\u0e04\u0e33\u0e27\u0e48\u0e32 &ldquo;Review&rdquo; \u0e2b\u0e23\u0e37\u0e2d &ldquo;\u0e23\u0e35\u0e27\u0e34\u0e27&rdquo;</small>}</td>
                        <td>{ro ? (e.relatedBookingNo || e.relatedJobRef || "—") : <input style={{ ...L, fontFamily: "monospace", fontSize: 12 }} value={e.relatedBookingNo ?? ""} placeholder="GYG… (เว้นว่าง = แขกงานนี้)" title="Booking no. of the guest who left the review — a booking on this job's guest list counts as this job's cost; any other booking is paid out here without inflating this job" onChange={(ev) => setExpense(i, { relatedBookingNo: ev.target.value })} />}</td>
                        <td className="no-print">{ro ? (e.notes || "—") : <input style={L} value={e.notes ?? ""} placeholder="e.g. great review from customer" onChange={(ev) => setExpense(i, { notes: ev.target.value })} />}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{ro ? thb(expenseAmount(e)) : <span style={{ display: "inline-flex", gap: 4, alignItems: "center", justifyContent: "flex-end" }}><input style={{ ...L, width: 58, textAlign: "right" }} type="number" value={e.price ?? ""} onChange={(ev) => setExpense(i, { price: numOrNull(ev.target.value) })} />×<input style={{ ...L, width: 40, textAlign: "right" }} type="number" min={0} step={1} value={e.pax ?? ""} onChange={(ev) => setExpense(i, { pax: numOrNull(ev.target.value) })} /></span>}</td>
                        <td className="no-print">{canEdit && <button className="btn sm danger" onClick={() => up({ expenses: sheet.expenses.filter((_, j) => j !== i) })}>×</button>}</td>
                      </tr>
                    );
                  })}
                  {rows.length > 0 && (
                    <tr className="js-total">
                      <td colSpan={3} style={{ textAlign: "right" }}>Total Additional Payment<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"รวมรายการจ่ายเพิ่มเติม"}</small></td>
                      <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}><b>{thb(cost.reviewOwn + cost.reviewOther)}</b></td>
                      <td className="no-print" />
                    </tr>
                  )}
                </tbody>
              </table>
              {canEdit && <div className="no-print" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
                {/* The row is marked tax-free here for the figures on screen; the server marks it
                    again on save and ignores what the browser sent (lib/jobsheet stampReviewTaxFree). */}
                <button className="btn sm js-add-review" title="Reward for reviews — ฿50 × number of reviews. Paid in full, no tax · ค่ารีวิวไม่หักภาษี" onClick={() => up({ expenses: [...sheet.expenses, { description: "Review reward", price: 50, pax: 1, taxFree: true }] })}>★ + Review reward</button>
                <span className="js-review-note" style={{ fontSize: 12, color: "var(--ink-soft)" }}>
                  Reviews are paid in full with this job, no tax · ค่ารีวิวจ่ายพร้อมงานนี้ ไม่หักภาษี. Put them on any one of the guide&rsquo;s job sheets.
                </span>
              </div>}
            </div>
          );
        })()}
        </div>


        </div>


       </fieldset>

       {/* Advance / Settlement — money sent to the guide BEFORE the tour, the spend
           from it (paidBy = "Guide Advance" expense rows above) and what came back.
           A cash-movement ledger: it never adds to the expense total. Lives outside
           the read-only fieldset so the GUIDE can still record their return. */}
       {/* Operators must always be able to see where an advance is recorded, including
           before this job has one. Previously the whole section disappeared when both
           the ledger and expense tags were empty, leaving no route from the job sheet. */}
       {advanceLoaded && (canEdit || hasAdvance) && (
       <div className="advance-settlement" style={{ display: secTab === "all" || secTab === "expenses" ? undefined : "none", marginTop: 16 }}>
          {ticketsUnsaved && (
            <div className="no-print js-tickets-unsaved" role="status" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "8px 12px", margin: "8px 0", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13 }}>
              <span style={{ flex: "1 1 200px" }}>จำนวนตั๋วถูกปรับตามแขกที่รวมตั๋ว ยังไม่ได้บันทึก ยอดด้านล่างจะเปลี่ยนหลังบันทึก</span>
              <button type="button" className="btn sm primary js-tickets-save" disabled={busy} onClick={() => save()}>บันทึกจำนวนตั๋ว</button>
            </div>
          )}
        {/* Operator: one line — given · used · returned · to return — and a link to the
            advance on Payments → Advances, where advances and returns are recorded. The
            full settlement below stays one click away, and always prints with the sheet. */}
        {canEdit && (
          <div className="no-print js-advance-summary adv-sum">
            <b>Company advance</b>
            {hasAdvance ? <>
              <span><small>Given</small> <b className="num">{thb(advT.totalAdvancePaid)}</b></span>
              <span><small>Used</small> <b className="num">{thb(advT.usedFromAdvance)}</b></span>
              <span><small>Returned</small> <b className="num">{thb(advT.totalReturned)}</b></span>
              {advT.deductedFromPayments > 0 && <span><small>Deducted</small> <b className="num">{thb(advT.deductedFromPayments)}</b></span>}
              {advT.outstanding !== 0 && <span><small>To return</small> <b className="num adv-due">{thb(advT.outstanding)}</b></span>}
              <span className={`badge ${advance.status === "SETTLED" ? "ok" : advance.status === "NEEDS_REVIEW" ? "pending" : "invited"}`}>{advance.status === "SETTLED" ? "✓ Settled" : advance.status === "NEEDS_REVIEW" ? "Needs review" : advance.status === "RETURN_DUE" || tourCompleted ? "Return due" : advance.status === "IN_USE" ? "In use" : "Open"}</span>
            </> : <span className="adv-missing">{advRows > 0 ? `${advRows} row${advRows === 1 ? "" : "s"} marked “From company advance” · ` : ""}No advance recorded for this job</span>}
            {topUp.toSendSatang > 0 && (
              <span className="js-advance-topup" style={{ flexBasis: "100%", display: "flex", flexWrap: "wrap", gap: "4px 10px", alignItems: "baseline", background: "#FFF7E8", border: "1px solid #F1D9AE", borderRadius: 8, padding: "6px 10px" }}>
                <span>ค่าตั๋วที่ต้องใช้ <b className="num">{thb(topUp.neededSatang / 100)}</b> · โอนแล้ว <b className="num">{thb(topUp.sentSatang / 100)}</b></span>
                <b style={{ color: "#9A3412" }}>→ ต้องโอนเพิ่ม <span className="num">{thb(topUp.toSendSatang / 100)}</span></b>
              </span>
            )}
            <span className="adv-sum-links">
              {liveAdvances.map((a) => <a key={a.id} className="mono" href={existingAdvanceHref(a.id)}>{a.advanceNo} →</a>)}
              {/* Owner, 2026-11-07: record an advance right here again. Opens the form below
                  (the same one, posting to the same advance ledger as Payments → Advances). */}
              <button type="button" className="btn sm js-advance-record" disabled={advBusy || advance.frozen}
                onClick={() => { setAdvOpenState(true); setAdvKind("advance"); setAdvForm((f) => ({ ...f, amount: topUp.toSendSatang > 0 ? String(topUp.toSendSatang / 100) : "", txRef: "", note: "", file: null, confirmedArrived: false }));
                  window.setTimeout(() => document.querySelector(".js-advance-form")?.scrollIntoView({ block: "center", behavior: "smooth" }), 50); }}>+ Record advance{topUp.toSendSatang > 0 ? ` ${thb(topUp.toSendSatang / 100)}` : ""}</button>
              {/* Owner, 23 Nov 2026: record the guide's return right here too (a no-show, nothing
                  bought). Same form and ledger as Payments → Advances → Record return…; the return
                  goes to PEAK once it is checked against the bank and allocated, as before. */}
              {hasAdvance && advT.outstanding > 0 && (
                <button type="button" className="btn sm js-advance-record-return" disabled={advBusy || advance.frozen}
                  onClick={() => { setAdvOpenState(true); setAdvKind("return"); setAdvForm((f) => ({ ...f, amount: String(advT.outstanding), txRef: "", note: "", file: null, confirmedArrived: false }));
                    window.setTimeout(() => document.querySelector(".js-advance-form")?.scrollIntoView({ block: "center", behavior: "smooth" }), 50); }}>+ Record return</button>
              )}
              {hasAdvance && <button type="button" className="btn sm js-advance-details" aria-expanded={advOpen} onClick={() => setAdvOpen((o) => !o)}>{advOpen ? "Hide details" : "Details"}</button>}
            </span>
          </div>
        )}
        <div className={canEdit && !advOpen ? "adv-details adv-closed" : "adv-details"}>
        <h3 className="js-section" style={{ background: "#e8f1ea", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <span>Advance / Settlement<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"การเคลียร์เงินทดรองจ่าย"}</small></span>
          <span className="no-print">{advChip}</span>
        </h3>
        {sheet.ref && (
          <div className="no-print js-advance-memos" style={{ display: "flex", gap: 14, flexWrap: "wrap", margin: "4px 0 6px" }}>
            {canEdit && <CopyMemo memo={advanceMemo([sheet.ref])} label="Advance transfer" />}
            {hasAdvance && <CopyMemo memo={returnMemo(sheet.ref)} label="Guide returning money" />}
          </div>
        )}
        {advance.frozen && (
          <div className="no-print" role="status" style={{ margin: "6px 0", padding: "8px 12px", borderRadius: 8, background: "var(--warn-bg,#fbf4e4)", border: "1px solid var(--warn-line,#e2c27a)", fontSize: 12.5 }}>
            Recording advances and returns is paused while they move to the new ledger. The figures below are safe to read.
          </div>
        )}
        {hasAdvance ? (
          <>
            <table className="js-table" style={{ fontSize: 13 }}>
              <thead><tr>
                <th style={{ textAlign: "left" }}>Description<small style={{ display: "block", fontSize: 9, fontWeight: 500, color: "var(--ink-soft)" }}>รายการ</small></th>
                <th style={{ width: 155 }}>Date<small style={{ display: "block", fontSize: 9, fontWeight: 500, color: "var(--ink-soft)" }}>วันที่</small></th>
                <th className="no-print" style={{ width: 70 }}>Slip<small style={{ display: "block", fontSize: 9, fontWeight: 500, color: "var(--ink-soft)" }}>สลิป</small></th>
                <th style={{ width: 110, textAlign: "right" }}>Amount<small style={{ display: "block", fontSize: 9, fontWeight: 500, color: "var(--ink-soft)" }}>จำนวนเงิน</small></th>
              </tr></thead>
              <tbody>
                {advance.advances.map((a) => (
                  <tr key={a.id} style={a.status === "VOID" ? { opacity: 0.55 } : undefined}>
                    <td>Advance Paid<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"เงินทดรองจ่ายให้มัคคุเทศก์"}</small> <span className="mono" style={{ fontSize: 11.5 }}>{a.advanceNo}</span><AdvancePeakStatus state={a.peakSync} />{a.status === "VOID" ? " · reversed" : ""}{a.txRef ? <span style={{ color: "var(--ink-soft)", fontSize: 11.5 }}> · {a.txRef}</span> : null}</td>
                    <td style={{ whiteSpace: "nowrap", fontSize: 12.5, color: "var(--ink-soft)" }}>{dtShort(a.paidAt)} · {a.method}</td>
                    <td className="no-print" style={{ textAlign: "center" }}>{a.slipUrl ? <a href={a.slipUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, fontWeight: 700 }}>📎 Slip</a> : <span style={{ color: "var(--ink-soft)", fontSize: 11 }}>—</span>}</td>
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{thb(a.amount)}</td>
                  </tr>
                ))}
                <tr>
                  <td style={{ paddingLeft: 18 }}>Expenses settled from Advance<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"ค่าใช้จ่ายที่เคลียร์กับเงินทดรองแล้ว"}</small></td>
                  <td /><td className="no-print" />
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>− {thb(advT.usedFromAdvance)}</td>
                </tr>
                {advT.tagsNotYetSettled > 0 && (
                  <tr style={{ fontSize: 12.5, color: "var(--ink-soft)" }}>
                    <td style={{ paddingLeft: 34 }}>Marked “from advance” on this sheet, not yet settled<small style={{ fontSize: 10, marginLeft: 5 }}>{"ยังไม่ได้เคลียร์"}</small></td>
                    <td /><td className="no-print" />
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>({thb(advT.tagsNotYetSettled)})</td>
                  </tr>
                )}
                {advance.returns.filter((r) => (r.allocatedHere ?? 0) > 0).map((r) => (
                  <tr key={`ret-${r.id}`}>
                    <td style={{ paddingLeft: 18 }}>Advance Returned<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"เงินทดรองคงเหลือส่งคืน"}</small> <span className="mono" style={{ fontSize: 11.5 }}>{r.receiptNo}</span><AdvancePeakStatus state={r.peakSync} /></td>
                    <td style={{ whiteSpace: "nowrap", fontSize: 12.5, color: "var(--ink-soft)" }}>{r.receivedDate} · {r.method}</td>
                    <td className="no-print" style={{ textAlign: "center" }}>{r.slipUrl ? <a href={r.slipUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, fontWeight: 700 }}>📎 Slip</a> : <span style={{ color: "var(--ink-soft)", fontSize: 11 }}>—</span>}</td>
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>− {thb(r.allocatedHere ?? 0)}</td>
                  </tr>
                ))}
                {advT.deductedFromPayments > 0 && (
                  <tr>
                    <td style={{ paddingLeft: 18 }}>Deducted from a guide payment<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"หักจากการจ่ายค่าตอบแทน"}</small></td>
                    <td /><td className="no-print" />
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>− {thb(advT.deductedFromPayments)}</td>
                  </tr>
                )}
                <tr className="js-total">
                  <td colSpan={2} style={{ textAlign: "right" }}>Outstanding Advance<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"เงินทดรองจ่ายคงค้าง"}</small></td>
                  <td className="no-print" />
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: advT.outstanding === 0 ? "var(--green,#2f7d4f)" : "inherit" }}><b>{thb(advT.outstanding)}</b></td>
                </tr>
              </tbody>
            </table>
            {advance.returns.filter((r) => r.status === "CLAIMED" || (r.unallocated ?? 0) > 0).length > 0 && (
              <div style={{ margin: "8px 0 0", padding: "8px 12px", borderRadius: 8, background: "var(--grey-bg,#fafafa)", border: "1px solid var(--line)", fontSize: 12.5 }}>
                <b>Returns not counted yet</b> — a return settles nothing until it is confirmed and allocated (Payments → Advances):{" "}
                {advance.returns.filter((r) => r.status === "CLAIMED" || (r.unallocated ?? 0) > 0).map((r) => `${r.receiptNo} ${thb(r.status === "CLAIMED" ? r.amount : (r.unallocated ?? 0))} ${r.status === "CLAIMED" ? "waiting to be checked" : "not yet allocated"}`).join(" · ")}
              </div>
            )}
          </>
        ) : (
          <div style={{ fontSize: 12.5, color: "var(--ink-soft)", padding: "6px 2px" }}>No ticket advance issued for this job. Record one when the company transfers ticket money to the guide before the tour. The approved Entrance Ticket rows marked “From company advance” clear the balance.</div>
        )}

        {/* Record forms — operator records advances and returns; the guide may record
            their own RETURN (they made the transfer back) but never an advance. */}
        <div className="no-print" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          {canEdit && advKind && <button className="btn sm" onClick={() => setAdvKind(null)}>Cancel</button>}
          {!canEdit && hasAdvance && advT.outstanding > 0 && <button className="btn sm" disabled={advBusy || advance.frozen} onClick={() => { setAdvKind(advKind === "return" ? null : "return"); setAdvForm((f) => ({ ...f, amount: advT.outstanding > 0 ? String(advT.outstanding) : "", txRef: "", note: "", confirmedArrived: false })); }}>{advKind === "return" ? "Cancel" : "+ Record return"}</button>}
          {canEdit && <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>You can also manage advances and returns on <a href="/payments?view=advances">Payments → Advances</a>.</span>}
          {!canEdit && hasAdvance && <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>Advance {thb(advT.totalAdvancePaid)} · Settled by expenses {thb(advT.usedFromAdvance)} · Returned {thb(advT.totalReturned)}{advT.deductedFromPayments > 0 ? ` · Deducted ${thb(advT.deductedFromPayments)}` : ""} · Balance {thb(advT.outstanding)}</span>}
        </div>
        {advKind && (
          <div className="no-print js-advance-form" style={{ marginTop: 8, padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 8, background: "var(--grey-bg,#fafafa)", display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
            <label style={{ fontSize: 11, color: "var(--ink-soft)", fontWeight: 600 }}>Amount (฿)<br />
              <input style={{ ...L, width: 110, marginTop: 2 }} type="number" min={1} value={advForm.amount} onChange={(e) => setAdvForm((f) => ({ ...f, amount: e.target.value }))} placeholder="฿ ยอดโอน" /></label>
            <label style={{ fontSize: 11, color: "var(--ink-soft)", fontWeight: 600 }}>{advKind === "advance" ? "Paid at" : "Returned at"}<br />
              <input style={{ ...L, width: 190, marginTop: 2 }} type="datetime-local" value={advForm.at} onChange={(e) => setAdvForm((f) => ({ ...f, at: ceDate(e.target.value) }))} title="Leave blank for now" /></label>
            <label style={{ fontSize: 11, color: "var(--ink-soft)", fontWeight: 600 }}>Method<br />
              <select style={{ ...L, width: 120, marginTop: 2 }} value={advForm.method} onChange={(e) => setAdvForm((f) => ({ ...f, method: e.target.value }))}>
                <option value="bank">Bank transfer</option><option value="cash">Cash</option><option value="other">Other</option>
              </select></label>
            <label style={{ fontSize: 11, color: "var(--ink-soft)", fontWeight: 600 }}>Transfer ref{advForm.method === "bank" ? "" : " (optional)"}<br />
              <input style={{ ...L, width: 150, marginTop: 2 }} value={advForm.txRef} onChange={(e) => setAdvForm((f) => ({ ...f, txRef: e.target.value }))} /></label>
            {canEdit && <AdvanceBankSelect value={advanceBank} onChange={setAdvanceBank} disabled={advBusy} />}
            <label style={{ fontSize: 11, color: "var(--ink-soft)", fontWeight: 600 }}>Note (optional)<br />
              <input style={{ ...L, width: 170, marginTop: 2 }} maxLength={500} value={advForm.note} onChange={(e) => setAdvForm((f) => ({ ...f, note: e.target.value }))} /></label>
            {advKind === "return" && canEdit && (
              <label style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }} title="Tick only if you have seen this money in the company bank account">
                <input type="checkbox" checked={advForm.confirmedArrived} onChange={(e) => setAdvForm((f) => ({ ...f, confirmedArrived: e.target.checked }))} />
                I have seen it in the company account
              </label>
            )}
            <label className="btn sm" style={{ cursor: "pointer" }} title="Attach the transfer slip (image or PDF, max 10 MB)">
              {advForm.file ? `📎 ${advForm.file.name.slice(0, 18)}…` : "📎 Slip"}
              <input type="file" accept="image/*,application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; setAdvForm((prev) => ({ ...prev, file: f })); e.target.value = ""; }} />
            </label>
            {advKind === "advance" && (
              <div className="js-advance-create-categories" style={{ flexBasis: "100%", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
                <span style={{ fontWeight: 600, color: "var(--ink-soft)" }}>May pay for:</span>
                {[["entrance", "Entrance tickets"], ["meal", "Meals"], ["transport", "Transport"], ["other", "Other"]].map(([k, label]) => (
                  <label key={k} style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    <input type="checkbox" value={k} className="js-create-cat" checked={advCats.includes(k)} onChange={(ev) => setAdvCats((c) => (ev.target.checked ? [...c, k] : c.filter((x) => x !== k)))} />{label}
                  </label>
                ))}
                {advCats.includes("other") && <input className="js-create-other-reason" style={{ ...L, minWidth: 240 }} placeholder="Why may it pay for other costs? (kept in the history)" value={advOtherReason} onChange={(ev) => setAdvOtherReason(ev.target.value)} />}
                <input className="js-create-purpose" style={{ ...L, minWidth: 200 }} placeholder="Purpose (optional)" maxLength={200} value={advPurpose} onChange={(ev) => setAdvPurpose(ev.target.value)} />
              </div>
            )}
            {advKind === "advance" && (
              <div style={{ flexBasis: "100%" }}>
                <SlipCheckPanel file={advForm.file} guideId={sheet.guideId} amount={advForm.amount} advanceDate={advForm.at ? advForm.at.slice(0, 10) : new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)}
                  bankRef={advForm.txRef} isAdmin={isAdmin} onChange={(ready, fields) => { setSlipReady(ready); setSlipFields(fields); }} />
              </div>
            )}
            <button className="btn sm primary js-advance-submit" disabled={advBusy || (advKind === "advance" && !!advForm.file && !slipReady)} onClick={() => submitAdvance(advKind)}>{advBusy ? "…" : advKind === "advance" ? "Record advance" : "Record return"}</button>
          </div>
        )}
        <AdvanceOperations data={advance as unknown as OpsData} guideId={sheet.guideId} role={role} userId={userId}
          approved={(sheet as { approvalStatus?: string | null }).approvalStatus === "APPROVED"} saved={saved}
          onChanged={refreshAdvance} setMsg={setMsg} />
        </div>
        {chooser && (
          <div className="no-print js-advance-chooser" role="dialog" aria-label="Choose the advance" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.35)", display: "grid", placeItems: "center", zIndex: 50 }}>
            <div style={{ background: "var(--surface,#fff)", borderRadius: 12, padding: 16, maxWidth: 560, width: "92%" }}>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>Which advance paid for “{sheet.expenses[chooser.index]?.description || `row ${chooser.index + 1}`}”?</div>
              <div style={{ fontSize: 12.5, color: "var(--ink-soft)", marginBottom: 8 }}>More than one advance on this job may pay for this cost. Choose one — the server checks it again when you save.</div>
              <table style={{ width: "100%", fontSize: 12.5 }}>
                <thead><tr><th style={{ textAlign: "left" }}>Advance</th><th>Issued</th><th>Outstanding</th><th>Status</th><th>May pay for</th><th>Date</th><th /></tr></thead>
                <tbody>{chooser.options.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">{a.advanceNo}</td><td style={{ textAlign: "right" }}>{thb(a.amount)}</td><td style={{ textAlign: "right" }}>{thb(a.outstanding ?? 0)}</td>
                    <td>{a.status}</td><td>{(a.allowedCategories ?? ["entrance"]).join(", ")}</td><td>{a.advanceDate ?? ""}</td>
                    <td><button className="btn sm primary js-advance-choose" data-advance={a.advanceNo} onClick={() => {
                      setAdvanceChoices((c) => ({ ...c, [chooser.index]: a.id }));
                      setExpense(chooser.index, { paidBy: "advance", paidBySource: "operator" });
                      setChooser(null);
                    }}>Choose</button></td>
                  </tr>
                ))}</tbody>
              </table>
              <div style={{ marginTop: 10, textAlign: "right" }}><button className="btn sm" onClick={() => setChooser(null)}>Cancel</button></div>
            </div>
          </div>
        )}
       </div>
       )}

       {/* Financial Summary — placed BELOW Advance/Settlement per owner: the
           final money recap right before certification. */}
       <div className={canEdit && !moneyOpen && secTab !== "fee" ? "js-closed" : undefined} style={{ display: secTab === "all" || secTab === "fee" ? undefined : "none", marginTop: 16 }}>
        {/* Financial Summary — accounting presentation (see lib/jobsheet helpers):
            Total Job Expenses = tour expenses + GROSS guide fee; WHT shown
            separately and never subtracted from job expenses. Advance lines are
            cash movements, never added to totals. The Payments payout figure
            (expenses + net fee) is a different number and lives in Payments. */}
        {(() => {
          return (
        <>
        <div className="js-money-row">
          <div className="js-money-col">
        <div className="js-summary" style={{ breakInside: "avoid", pageBreakInside: "avoid" }}>
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4 }}>SUMMARY<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>สรุปรายการทางการเงิน</small></div>
          {/* Company cost. Every figure is read from jobCostBreakdown/computeTotals —
              the expense rows are summed ONCE, there (lib/jobsheet). A review reward
              earned on ANOTHER job is paid out with this transfer but is deliberately
              not part of this job's cost, so it sits outside the Total. */}
          {/* Only the three full-weight lines sum into Total Company Cost. The
              indented "of which" lines are BREAKDOWNS of the line above them:
              WHT is withheld from the guide's fee and remitted, not extra cost,
              and Reimbursement Due is the guide-paid SUBSET of tour expenses —
              adding either would double-count. Listed flat, they made the total
              look like it did not add up. */}
          <div><span>Total Tour Expenses{flagged("totalTourExpenses") && <em className="js-recheck-tag">recheck</em>}<small style={{ display: "block", fontSize: 9.5, color: "var(--ink-soft)", fontWeight: 400 }}>ค่าใช้จ่ายในการนำเที่ยว (ต้นทุนบริษัท)</small></span><b>{thb(money.totalTourExpenses)}</b></div>
          <div className="js-sum-sub"><span>of which confirmed reimbursable to guide{flagged("reimbursementDue") && <em className="js-recheck-tag">recheck</em>}<small>ยอดที่ต้องคืนให้มัคคุเทศก์ (สำรองจ่าย)</small></span><b style={{ color: money.reimbursementDue > 0 ? "#b45309" : undefined }}>{thb(money.reimbursementDue)}</b></div>
          {money.companyDirectTotal > 0 && <div className="js-sum-sub"><span>of which paid direct by company<small>บริษัทชำระโดยตรง</small></span><b>{thb(money.companyDirectTotal)}</b></div>}
          {money.awaitingConfirmationTotal > 0 && <div className="js-sum-sub warn js-sum-awaiting"><span>of which awaiting payer confirmation<small>รอยืนยันผู้จ่าย — ยังไม่รวมในยอดโอน</small></span><b>{thb(money.awaitingConfirmationTotal)}</b></div>}
          {money.unspecifiedTotal > 0 && <div className="js-sum-sub warn"><span>of which Paid By not set<small>ยังไม่ระบุแหล่งเงิน</small></span><b>{thb(money.unspecifiedTotal)}</b></div>}
          <div><span>Guide Fee<small style={{ display: "block", fontSize: 9.5, color: "var(--ink-soft)", fontWeight: 400 }}>ค่าจ้างมัคคุเทศก์</small></span><b>{thb(money.guideFeeGross)}</b></div>
          <div className="js-sum-sub"><span>of which withheld as tax (WHT){payer.reviewReward > 0 ? " — on the fee" : ""}<small>ภาษีหัก ณ ที่จ่าย — นำส่งสรรพากร</small></span><b>{thb(payer.whtOnFee)}</b></div>
          {payer.reviewReward > 0 && (
            <div className="js-sum-sub"><span>and on the review incentive<small>ภาษีหัก ณ ที่จ่าย — ค่าตอบแทนรีวิว</small></span><b>{thb(payer.whtOnReview)}</b></div>
          )}
          <div className="grand"><span>Total Company Cost<small style={{ display: "block", fontSize: 9.5, color: "var(--ink-soft)", fontWeight: 400 }}>รวมต้นทุน</small></span><b>{thb(money.totalCompanyCost)}</b></div>
          {/* Total Company Cost is what the job cost; it is NOT what to transfer.
              Reading one as the other is the mistake this line exists to prevent. */}
          <div className="js-sum-hand">what the job cost — not the amount to transfer<span className="js-sum-arrow" aria-hidden="true"> ↓</span></div>
          {cost.reviewOther > 0 && <div className="js-sum-note"><span>Paid with this job, earned on another<small style={{ display: "block", fontSize: 9.5, color: "var(--ink-soft)", fontWeight: 400 }}>จ่ายพร้อมงานนี้ ไม่ใช่ต้นทุนของงานนี้</small></span><b>{thb(cost.reviewOther)}</b></div>}
        </div>
          </div>
          <div className="js-money-col">

        {/* What the guide actually receives, and where that payment stands. Kept
            visually apart from company cost — they are different questions.
            Net Pay to Guide is computeTotals().grandTotal, the exact figure Payments
            transfers; it is never re-derived here. */}
        <div className="js-netpay" style={{ breakInside: "avoid", pageBreakInside: "avoid" }}>
          <div className="js-netpay-main">
            {/* The one number an operator acts on. Everything above it is cost
                reporting; this is the transfer. Say that outright rather than
                leaving them to work out which figure to use. */}
            <span>Transfer to guide{flagged("netPayToGuide") && <em className="js-recheck-tag">recheck</em>}<small>ยอดที่ต้องโอนให้มัคคุเทศก์</small></span>
            <b>{thb(money.netPayToGuide)}</b>
          </div>
          {/* Show how the figure is built. Without this, a sheet whose expenses were
              all settled by the company looks like the tour expenses simply vanished
              between the Summary above and this box. */}
          <div className="np-parts">
            {/* Each kind of pay less ITS OWN tax. These three add to the transfer; the
                fee line used to carry the review incentive's tax as well, which made it
                look short and left the incentive unexplained. */}
            <div><span>Guide fee after WHT</span><b>{thb(payer.feeNet)}</b></div>
            {payer.reviewReward > 0 && <div><span>Review incentive after WHT</span><b>{thb(payer.reviewNet)}</b></div>}
            {money.additionalGuidePayment - payer.reviewReward > 0.005 && (
              <div><span>Additional payment</span><b>{thb(money.additionalGuidePayment - payer.reviewReward)}</b></div>
            )}
            <div><span>Confirmed reimbursement to guide</span><b>{thb(money.reimbursementDue)}</b></div>
            {money.settledByCompany > 0 && (
              <div className="np-note">
                <span>{thb(money.settledByCompany)} of tour expenses is not paid here — the company already settled it{money.advanceSpentTotal > 0 ? " (guide advance)" : " (paid direct)"}.</span>
              </div>
            )}
            {money.awaitingConfirmationTotal > 0 && (
              <div className="np-note warn js-transfer-awaiting">
                <span>{thb(money.awaitingConfirmationTotal)} awaiting payer confirmation — not in this transfer until someone confirms who paid.</span>
              </div>
            )}
            {money.unspecifiedTotal > 0 && (
              <div className="np-note warn">
                <span>{thb(money.unspecifiedTotal)} has no Paid By set, so it is not in this transfer. Set who paid on those rows.</span>
              </div>
            )}
          </div>
          {/* Payment status deliberately does NOT appear here. The job sheet is the
              evidence document — it certifies that the tour ran, what it cost, and
              what is owed, and it gets signed. Whether the transfer has since gone
              out is mutable state that changes AFTER certification, so printing it
              on a signed document means the paper and the truth disagree the moment
              anything moves. It lives on the operator's Finance panel (no-print)
              and on Payments, which is the record of what was actually transferred. */}
          {/* Payments still transfers expenses + net fee, company-direct rows
              included. Until that screen adopts this formula the two figures differ,
              and hiding that would let someone pay the wrong amount believing the
              sheet agreed with it. */}
          {/* Everything that makes a figure above provisional, itemised. A quiet
              one-liner was too easy to read past on a number someone is about to
              transfer money against. */}
          {recheck.length > 0 && (
            <div className="js-recheck">
              <div className="js-recheck-head">Recheck before paying<span>{recheck.length} thing{recheck.length === 1 ? "" : "s"} to confirm</span></div>
              <ul>
                {recheck.map((r, i) => (
                  <li key={i} data-code={r.code}>
                    <b>{r.short}{r.amount ? ` · ${thb(r.amount)}` : ""}</b>
                    <span>{r.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Job notes — kept in the summary area where the money is read. Uses the
            existing operatorNote field; editable only where the sheet is. */}
        {(canEdit || (sheet.operatorNote ?? "").trim()) && (
          <div className="js-notes no-print" style={{ marginTop: 12 }}>
            <div className="js-notes-label">Notes<small>หมายเหตุ</small></div>
            {canEdit
              ? <textarea value={sheet.operatorNote ?? ""} maxLength={2000} onChange={(e) => up({ operatorNote: e.target.value })} rows={2} placeholder="Internal operations note — not shown to the guide" />
              : <div style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>{sheet.operatorNote}</div>}
          </div>
        )}
          </div>
        </div>
        </>
          );
        })()}
       </div>

       {/* Approval, certificates, the process strip and History & files: one line on the
           operator's screen, opened on demand. The approval block still prints. */}
       {canEdit && (
         <button type="button" className="js-open-line no-print js-hist-toggle" aria-expanded={histOpen} onClick={() => setHistOpen((o) => !o)}>
           <span>History &amp; files</span><small>{isApproved(sheet.approvalStatus) ? "approved" : "not approved"} · {history.length} event{history.length === 1 ? "" : "s"}{isAdmin ? " · certificates" : ""} · process</small><b>{histOpen ? "Hide ▴" : "Show ▸"}</b>
         </button>
       )}
       <div className={canEdit && !histOpen ? "js-closed" : undefined}>
       {/* Where this job is in the process, and who it is waiting for (lib/job-process). */}
       {canEdit && <JobProcessStrip guideId={guideId} date={date} slotIdx={slotIdx} refresh={`${sheet.updatedAt ?? ""}|${sheet.approvalStatus ?? ""}`} />}
       {/* Certificates in lieu of receipts — the rows a guide fronted that no supplier
           issues paper for. Shown here, next to the expenses they are about, and never
           on the printed sheet.

           ADMIN, not canEdit. An operator can edit this sheet and must not learn that a
           certificate exists, where its file is, or whose handwriting is on it. The
           server refuses them too — this only keeps the screen honest about it. */}
       {isAdmin && sheet.ref && (
         <div className="no-print">
           <ExpenseCertificatePanel guideId={sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} isAdmin={isAdmin} onChanged={() => void load()} />
           {/* Costs paid from a company advance with no ticket kept: their own certificate. */}
           <ExpenseCertificatePanel kind="COMPANY_ADVANCE" guideId={sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} isAdmin={isAdmin} onChanged={() => void load()} />
         </div>
       )}

       {/* Approval — who approved the expenses, and when. A job sheet is the operating
           record and the expense approval; the certificate in lieu of receipt is a separate
           accounting document, so there is no certification statement or signature here
           (lib/jobsheet-approval). Printable. */}
       {(() => {
         const a = approvalView(sheet, approvedByName);
         return (
           <div className="js-approval" aria-label="การอนุมัติค่าใช้จ่าย" style={{ marginTop: 26, borderTop: "1px dashed var(--line,#d9d9d9)", paddingTop: 12, breakInside: "avoid", pageBreakInside: "avoid" }}>
             <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 4 }}>Approval <span style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-soft,#8a8f8b)" }}>การอนุมัติค่าใช้จ่าย</span></div>
             <table style={{ borderCollapse: "collapse", fontSize: 12.5 }}><tbody>
               <tr><td style={{ color: "var(--ink-soft,#555)", paddingRight: 12 }}>สถานะ</td><td><b style={{ color: a.approved ? "var(--green,#1b7a3e)" : "inherit" }}>{a.statusTh}</b> · {a.statusEn}</td></tr>
               {a.approved && <tr><td style={{ color: "var(--ink-soft,#555)", paddingRight: 12 }}>ผู้อนุมัติ</td><td>{a.approverName ?? "—"}</td></tr>}
               {a.approved && <tr><td style={{ color: "var(--ink-soft,#555)", paddingRight: 12 }}>วันเวลาที่อนุมัติ</td><td>{a.approvedAt ?? "—"}</td></tr>}
             </tbody></table>
             <div style={{ fontSize: 10.5, color: "var(--ink-soft,#6b746f)", marginTop: 6, lineHeight: 1.5 }}>{JOB_SHEET_ROLE_NOTE_TH}</div>
           </div>
         );
       })()}
       {isAdmin && sheet.ref && (
         <div className="no-print">
           {/* Re-read after every save or approval: a payer confirmed a moment ago changes which
               rows need a certificate, and the panel must not keep saying "none". */}
           <CertificateReference key={`${sheet.updatedAt ?? ""}|${(sheet as { approvalStatus?: string | null }).approvalStatus ?? ""}`} guideId={sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} />
         </div>
       )}
       {/* HISTORY & FILES — everything here is a record that already exists:
           timeline events come from the sheet/assignment/check-in/report/payment
           timestamps and the audit log (assembled in /api/jobsheet); files are the
           receipts, advance slips and payment slip already stored in Drive. Nothing
           is synthesised, so an empty tab means nothing was recorded. */}
       {canEdit && (
       <div className="js-history no-print">
         <h3 className="js-section" style={{ background: "#eef0f3" }}>HISTORY &amp; FILES<small style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-soft,#8a8f8b)", marginLeft: 5 }}>{"ประวัติและเอกสาร"}</small></h3>
         <div className="subtabs" style={{ margin: "10px 0" }}>
           {([["timeline", "Timeline"], ["files", "Files"]] as const).map(([k, l]) => (
             <button key={k} type="button" className={`subtab${histTab === k ? " active" : ""}`} onClick={() => setHistTab(k)}>{l}</button>
           ))}
         </div>
         {histTab === "timeline" ? (
           history.length ? (
             <ol className="js-timeline">
               {history.map((h, i) => (
                 <li key={i}>
                   <span className="js-tl-at">{dtShort(h.at)}</span>
                   <span className="js-tl-label">{h.label}</span>
                   {h.by && <span className="js-tl-by">{h.by}</span>}
                 </li>
               ))}
             </ol>
           ) : <div className="op-empty" style={{ padding: 14 }}>No recorded events for this job yet.</div>
         ) : (() => {
           const files: { name: string; url: string; kind: string }[] = [];
           sheet.expenses.forEach((e, i) => {
             const more = (e.rowId && attachments[e.rowId]) || [];
             if (e.receiptUrl && !more.some((f) => f.link === e.receiptUrl)) files.push({ name: e.receiptName || `Receipt ${i + 1}`, url: e.receiptUrl, kind: `Receipt · ${e.description || "expense"}` });
             for (const f of more) if (f.link) files.push({ name: f.name, url: f.link, kind: `Receipt · ${e.description || "expense"}` });
           });
           advance.advances.forEach((a) => { if (a.slipUrl) files.push({ name: `Advance slip · ${thb(a.amount)}`, url: a.slipUrl, kind: "Guide advance" }); });
           advance.returns.forEach((a) => { if (a.slipUrl) files.push({ name: `Return slip · ${thb(a.amount)}`, url: a.slipUrl, kind: "Advance return" }); });
           if (payment?.slip) files.push({ name: "Payment slip", url: payment.slip, kind: "Guide payment" });
           return files.length ? (
             <table className="js-table">
               <thead><tr><th><TH en="File" th="เอกสาร" /></th><th style={{ width: 220 }}><TH en="Type" th="ประเภท" /></th><th style={{ width: 70 }} /></tr></thead>
               <tbody>
                 {files.map((f, i) => (
                   <tr key={i}>
                     <td style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{f.name}</td>
                     <td style={{ color: "var(--ink-soft)" }}>{f.kind}</td>
                     <td><a className="btn sm" href={f.url} target="_blank" rel="noopener noreferrer">Open</a></td>
                   </tr>
                 ))}
               </tbody>
             </table>
           ) : <div className="op-empty" style={{ padding: 14 }}>No files attached to this job yet.</div>;
         })()}
       </div>
       )}
       </div>
      </section>

      {/* Finance / accounting side panel — operator-only snapshot of where this job
          stands on the money side. Read state lives here; money ACTIONS stay on
          their own screens (Payments / Payment batches). */}
      {canEdit && (
        <aside className="panel no-print js-fin-side" style={{ padding: "14px 16px" }}>
          <h3 style={{ margin: "0 0 12px", fontSize: 14 }}>Finance & accounting</h3>

          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-soft)", fontWeight: 700 }}>Approval</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              {isApproved(sheet.approvalStatus)
                ? <span className="badge active">✓ Approved</span>
                : <span className="badge muted">Not approved</span>}
              {/* Approve / Unapprove is on "Check this job" — one place for it. */}
            </div>
            {sheet.approvedAt && <div style={{ fontSize: 11.5, color: "var(--ink-soft)", marginTop: 3 }}>{new Date(sheet.approvedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>}
          </div>

          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-soft)", fontWeight: 700 }}>Payment</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              {payment?.paid
                ? <span className="badge active">✓ Paid</span>
                : payment?.status === "APPROVED"
                  ? <span className="badge pending">Approved</span>
                  : <span className="badge muted">Pending</span>}
              {payment?.paidAt && <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{paidLabel().replace(/^ · /, "")}</span>}
              {payment?.slip && <a href={payment.slip} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, fontWeight: 700 }}>Slip</a>}
            </div>
            <div style={{ fontSize: 12.5, marginTop: 5 }}>Payable <b style={{ fontVariantNumeric: "tabular-nums" }}>{thb(money.netPayToGuide)}</b></div>
          </div>

          {hasAdvance && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-soft)", fontWeight: 700 }}>Guide advance</div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>{advChip}</div>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
                Advance {thb(advT.totalAdvancePaid)} · Used {thb(advT.usedFromAdvance)}<br />Returned {thb(advT.totalReturned)} · Balance <b style={{ color: advT.outstanding < 0 ? "var(--danger)" : "var(--ink)" }}>{thb(advT.outstanding)}</b>
              </div>
            </div>
          )}

          {/* Extras cash the guide collected for the company — its own block, never part of the
              guide's pay above. Read only; nothing is drawn while Extras is off. */}
          <UpsellJobStaff guideId={sheet.guideId} date={sheet.date} slotIdx={sheet.slotIdx} isAdmin={isAdmin} />

          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-soft)", fontWeight: 700 }}>PEAK accounting</div>
            {peakStatus && (
              <div role="status" style={{ marginTop: 4 }}>
                {peakStatus.state === "IN_PEAK"
                  ? <span className="ob ok" title="FolkOPS holds a PEAK document for this job">✓ In PEAK · {peakStatus.documentNo}</span>
                  : peakStatus.state === "NOTHING_TO_POST"
                    ? <span className="ob mut" title="This job pays nothing, so there is nothing to book in PEAK">No PEAK document needed · ฿0</span>
                    : <span className={`pay-peak-missing${payment?.paid ? " paid" : ""}`} title={payment?.paid ? "Paid, but FolkOPS has no PEAK document for this job" : "No PEAK document for this job yet"}>Not in PEAK{payment?.paid ? " · paid" : " yet"}</span>}
              </div>
            )}
            {/* Read-only mirror of the ref recorded on Payments. This screen never
                creates a PEAK expense and never invents a number: no ref means no
                ref. A synced sheet shows syncedAt; one whose number was typed in on
                Payments says so instead, because a timestamp we cannot source would
                be a fabrication. */}
            <div style={{ marginTop: 4, fontSize: 12, color: "var(--ink-soft)" }}>PEAK Expense</div>
            {thisInMonthJobs && !combinedPayment && !(peak?.peakDocumentNo || payment?.peakRef) && (() => {
              const all = monthJobs ?? [];
              const ready = all.filter((j) => j.ready);
              const monthLabel = new Date(`${sheet.date.slice(0, 7)}-01T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
              return (
                <div className="js-pay-together" role="region" aria-label="Unpaid jobs this month" style={{ marginTop: 6, padding: 8, border: "1px solid var(--line)", borderRadius: 8, background: "var(--grey-bg, #f6f5f3)" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>{header?.name || sheet.guideId} has {all.length} unpaid job{all.length === 1 ? "" : "s"} in {monthLabel}{" "}
                    <button type="button" className="js-link-btn js-pay-together-toggle" aria-expanded={jobsOpen} onClick={() => setJobsOpen((o) => !o)}>{jobsOpen ? "hide" : "show"}</button></div>
                  <ul className={jobsOpen ? undefined : "js-closed"} style={{ margin: "4px 0 0", paddingLeft: 16, fontSize: 11.5, lineHeight: 1.5 }}>
                    {all.map((j) => (
                      <li key={`${j.date}|${j.slotIdx}`} style={{ color: j.ready ? "var(--ink)" : "var(--ink-soft)" }}>
                        {j.date.slice(8)} · {SLOT_TIMES[j.slotIdx] ?? ""} · {j.ref ?? "no job sheet"} · {thb(j.amount)}{j.date === sheet.date && j.slotIdx === sheet.slotIdx ? " (this job)" : ""}{j.ready ? "" : ` — not ready: ${(j.waiting ?? "").replace(/^\S+\s/, "")}`}
                      </li>
                    ))}
                  </ul>
                  <button className="btn sm primary" style={{ marginTop: 6 }} disabled={busy || ready.length === 0} onClick={() => setPayTogetherOpen(true)}>
                    Put {ready.length} job{ready.length === 1 ? "" : "s"} in one PEAK document…
                  </button>
                  <div className={jobsOpen ? undefined : "js-closed"} style={{ marginTop: 4, fontSize: 11, color: "var(--ink-soft)", lineHeight: 1.45 }}>One transfer is one PEAK document: create it when you are about to pay, with every job that transfer pays. Jobs are not posted to PEAK one sheet at a time.</div>
                </div>
              );
            })()}
            {(() => {
              const el = peak?.eligibility;
              // In a combined PEAK document: that document is this job's accounting. It must
              // not also be synced on its own (the server refuses it too), so no Sync here.
              if (combinedPayment) {
                const st = combinedPayment.status;
                const label = st === "AWAITING_PAYMENT" ? "Awaiting payment" : st === "PAID" ? "Paid" : st === "PAYING" || st === "PAYMENT_UNCERTAIN" ? "Payment not confirmed by PEAK" : "Not confirmed by PEAK yet";
                return (
                  <div className="js-combined-doc" role="status">
                    <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--ink-soft)" }}>Included in combined PEAK document</div>
                    <div style={{ marginTop: 2, fontFamily: "monospace", fontSize: 12.5, fontWeight: 700 }}>{combinedPayment.documentNo ?? combinedPayment.paymentRef} · {label}</div>
                    <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--ink-soft)" }}>{combinedPayment.paymentRef} · {combinedPayment.jobCount} job{combinedPayment.jobCount === 1 ? "" : "s"} · {thb(combinedPayment.total)}</div>
                    <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {combinedPayment.documentLink && <a className="btn sm" href={combinedPayment.documentLink} target="_blank" rel="noopener noreferrer">View PEAK document</a>}
                      <a className="btn sm" href="/payments">{st === "AWAITING_PAYMENT" ? "Record payment on Payments" : "Open Payments"}</a>
                    </div>
                  </div>
                );
              }
              const docNo = peak?.peakDocumentNo || payment?.peakRef;
              // Synced: show the real document number and when. Never a generated one.
              if (docNo) return (
                <>
                  <div style={{ marginTop: 2, fontFamily: "monospace", fontSize: 12.5, fontWeight: 700 }}>{docNo}</div>
                  {peak?.syncedAt && <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--ink-soft)" }}>Synced {new Date(peak.syncedAt).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</div>}
                  {!peak?.syncedAt && <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--ink-soft)" }}>Recorded manually on Payments.</div>}
                  {peak?.peakDocumentNo && (
                    <button className="btn sm ghost" style={{ marginTop: 6 }} disabled={busy} onClick={markVoidedInPeak}
                      title="Only after this document was voided or cancelled in PEAK itself. FolkOPS does not contact PEAK; the number stays in this job's history.">Voided in PEAK…</button>
                  )}
                  {el?.changedSinceSync && (
                    <div className="js-sync-warn">
                      <b>Accounting data changed after PEAK sync</b>
                      <span>Nothing is re-posted automatically. PEAK cannot amend the document above, so posting again adds a second one for this job.</span>
                      <button className="btn sm" style={{ marginTop: 6 }} disabled={busy} onClick={() => syncToPeak(true)}>Post a correction…</button>
                    </div>
                  )}
                </>
              );
              if (el?.status === "FAILED") return (
                <>
                  <div style={{ marginTop: 2, fontSize: 13, fontWeight: 700, color: "var(--danger)" }}>Sync failed</div>
                  {peak?.syncError && <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--ink-soft)", lineHeight: 1.45 }}>{peak.syncError}</div>}
                  {!thisInMonthJobs && !paidNotInPeak && <button className="btn sm" style={{ marginTop: 6 }} disabled={busy} onClick={() => syncToPeak()}>Try again</button>}
                </>
              );
              if (el?.status === "SYNCING") return <div style={{ marginTop: 2, fontSize: 13, fontWeight: 700 }}>Syncing…</div>;
              if (peak?.peakSyncStatus === "VOIDED") return (
                <div className="js-peak-voided" role="status" style={{ marginTop: 6, padding: 9, border: "1px solid #d6a24b", borderRadius: 8, background: "#fff8e8" }}>
                  <b>This job&rsquo;s previous PEAK document was voided.</b>
                  <div style={{ marginTop: 4, fontSize: 11.5, lineHeight: 1.45 }}>To pay it with the guide&rsquo;s other jobs, use Payments. Syncing here creates a new PEAK document.</div>
                  <div style={{ marginTop: 7, display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <a className="btn sm primary" href="/payments">Open Payments</a>
                    <button className="btn sm" disabled={busy} onClick={() => {
                      const typed = window.prompt(`A PEAK document for this job was voided before. Syncing creates a NEW document.\n\nType SYNC to continue:`, "");
                      if (typed?.trim().toUpperCase() !== "SYNC") { setMsg("Not synced — nothing was posted to PEAK."); return; }
                      void syncToPeak(false, false, true);
                    }}>Sync again…</button>
                  </div>
                </div>
              );
              if (el?.status === "READY") return (
                <>
                  <div style={{ marginTop: 2, fontSize: 13, fontWeight: 700, color: "var(--green)" }}>Ready to sync</div>
                  {thisInMonthJobs
                    ? <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--ink-soft)", lineHeight: 1.45 }}>Goes into PEAK through the document above — one per transfer.</div>
                    : paidNotInPeak
                      ? <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--ink-soft)", lineHeight: 1.45 }}>Already paid — it goes into PEAK with the other jobs its transfer paid: Payments → Paid → &ldquo;Put N jobs paid … in PEAK&rdquo;. <a href="/payments">Open Payments</a></div>
                      : <button className="btn sm primary" style={{ marginTop: 6 }} disabled={busy} onClick={() => syncToPeak()}>Sync to PEAK</button>}
                  <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--ink-soft)", lineHeight: 1.45 }}>Creates an unpaid expense in PEAK, one line per row. The transfer is recorded separately.</div>
                </>
              );
              // Not ready / blocked: say exactly what to fix, not just that it failed.
              return (
                <>
                  <div style={{ marginTop: 2, fontSize: 13, fontWeight: 700 }}>Not ready</div>
                  {el?.reasons?.length ? (
                    <ul className="js-sync-reasons">{el.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                  ) : <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--ink-soft)" }}>Recorded on Payments once the payout is posted.</div>}
                </>
              );
            })()}
            {peak && !peak.accountsConfigured && (
              <div style={{ marginTop: 6, fontSize: 11, color: "var(--ink-soft)", lineHeight: 1.45 }}>No account chart is saved yet, so no row can be mapped. Set it on the PEAK sync page.</div>
            )}
            {/* The blocking reason is actionable right here. Shown whenever the
                mapping is missing, and reachable via "Change" once it is set. */}
            {canEdit && header?.external && (
              <div style={{ marginTop: 8, display: "grid", gap: 6, fontSize: 12 }}>
                <span style={{ color: "var(--ink-soft)" }}>One-off guide · <a href={`/profile?userId=${header.userId}`}>guide card &amp; profile</a></span>
                {!header.peakContactId && (
                  <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <select value={peakPrefix} onChange={(e) => setPeakPrefix(Number(e.target.value))} disabled={busy} style={{ width: "auto" }}>
                      {NAME_PREFIXES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                    </select>
                    <button className="btn sm primary" disabled={busy} onClick={addGuideToPeak} title="Links the PEAK contact with this guide's tax ID, or creates one (บุคคลธรรมดา)">Add to PEAK</button>
                  </span>
                )}
              </div>
            )}
            {peak && contactBoxOpen(contactEdit, peak.contactMapped) ? (
              <div className="js-contact-map">
                <label htmlFor="peakContact">PEAK Contact</label>
                {/* The guide already exists in PEAK, so pick them from the list.
                    Falls back to entering the id by hand if the list will not load,
                    so a PEAK outage never blocks the mapping. */}
                {/* Who is being mapped, in the name FolkOPS holds. Shown against
                    PEAK's own list so the operator compares the two themselves. */}
                <div className="js-contact-who">
                  <b>{sheet.guideId}</b>
                  <span>{header?.name || sheet.guideId}</span>
                </div>
                {peakContacts === null ? (
                  <div className="hint">Loading PEAK contacts…</div>
                ) : peakContacts.length ? (
                  <>
                    {/* Offered, never applied. Clicking only moves the selection
                        into the list; saving is still a separate press. */}
                    {suggestedContact && contactEdit !== suggestedContact.id && (
                      <div className="js-contact-suggest">
                        <div>
                          <b>Suggested:</b> {suggestedContact.name}
                          {suggestedContact.code ? ` · ${suggestedContact.code}` : ""}
                          <div className="hint" style={{ marginTop: 2 }}>{contactSuggestion!.explanation} Check it before saving.</div>
                        </div>
                        <button className="btn sm" type="button" onClick={() => setContactEdit(suggestedContact.id)}>Use this</button>
                      </div>
                    )}
                    <input
                      className="search" type="search" value={contactSearch} autoComplete="off"
                      placeholder="Search PEAK contacts by name or code…"
                      onChange={(ev) => setContactSearch(ev.target.value)}
                    />
                    <select
                      id="peakContact" size={6} value={contactEdit ?? ""}
                      onChange={(ev) => setContactEdit(ev.target.value)}
                      style={{ width: "100%", marginTop: 5 }}
                    >
                      <option value="">— not mapped —</option>
                      {peakContacts
                        .filter((c) => {
                          const q = contactSearch.trim().toLowerCase();
                          if (!q) return true;
                          return c.name.toLowerCase().includes(q) || (c.code ?? "").toLowerCase().includes(q);
                        })
                        .map((c) => (
                          // Code and the last digits of a tax number are for
                          // VERIFYING the pick. Full numbers never leave the server.
                          <option key={c.id} value={c.id}>
                            {c.name}
                            {c.code ? ` · ${c.code}` : ""}
                            {c.taxNumberMasked ? ` · ${c.taxNumberMasked}` : ""}
                          </option>
                        ))}
                    </select>
                  </>
                ) : (
                  <input id="peakContact" value={contactEdit ?? ""} placeholder="PEAK contact id" autoComplete="off"
                    onChange={(ev) => setContactEdit(ev.target.value)}
                    onKeyDown={(ev) => { if (ev.key === "Enter") savePeakContact(contactEdit ?? "", "map"); if (ev.key === "Escape") setContactEdit(null); }} />
                )}
                <div className="row" style={{ marginTop: 5 }}>
                  <button
                    className="btn sm primary"
                    disabled={busy || contactDecision.action !== "save"}
                    title={contactSaveHint(contactDecision)}
                    onClick={() => savePeakContact(contactEdit ?? "", "map")}
                  >Save</button>
                  {peak.contactMapped && <button className="btn sm ghost" disabled={busy} onClick={() => setContactEdit(null)}>Cancel</button>}
                  {/* Removing a mapping blocks every future sync for this guide, so
                      it is a deliberate press with its own confirmation — never the
                      side effect of pressing Save on an empty box. */}
                  {peak.contactMapped && (
                    <button
                      className="btn sm ghost" disabled={busy}
                      style={{ marginLeft: "auto", color: "var(--danger, #b3261e)" }}
                      onClick={() => {
                        if (confirm(`Remove the PEAK contact mapping for ${sheet.guideId}? Job sheets for this guide cannot be synced to PEAK until it is mapped again.`)) savePeakContact("", "unlink");
                      }}
                    >Unlink</button>
                  )}
                </div>
                <div className="hint">
                  {contactsError
                    ? `${contactsError} Enter the id by hand, or retry once PEAK responds.`
                    : "Pick the guide's existing supplier record in PEAK. Confirm it by the contact code or the last digits of the tax number — a suggestion is only ever a prompt. The id you choose is stored on the guide's profile and reused by every job; payouts never resolve a contact by name."}
                </div>
              </div>
            ) : peak?.contactMapped ? (
              <div style={{ marginTop: 6, fontSize: 11.5, color: "var(--ink-soft)" }}>
                Guide mapped to PEAK contact{header?.peakContactName ? ` · ${header.peakContactName}` : ""}{!header?.peakContactName && header?.peakContactId ? ` · ${header.peakContactId}` : ""}
                {canEdit && <button className="btn sm ghost" style={{ marginLeft: 6, padding: "1px 6px" }} onClick={() => setContactEdit(header?.peakContactId ?? "")}>Change</button>}
              </div>
            ) : null}
            {peak?.accountingDate && (
              <div style={{ marginTop: 6, fontSize: 11.5, color: "var(--ink-soft)" }}>Accounting date <b style={{ color: "var(--ink)" }}>{peak.accountingDate}</b>{peak.accountingDate === sheet.date ? " (tour date)" : ""}</div>
            )}
          </div>

          <a className="btn sm" href="/payments" style={{ display: "inline-block" }}>Open Payments</a>
        </aside>
      )}
      </div>
      )}
      {payTogetherOpen && sheet && (
        <PeakPaymentDialog
          guideId={sheet.guideId}
          guide={header?.name || sheet.guideId}
          jobs={(monthJobs ?? []).filter((j) => j.ready).map((j) => ({ date: j.date, slotIdx: j.slotIdx, tour: j.tour, ref: j.ref, amount: j.amount }))}
          onClose={() => setPayTogetherOpen(false)}
          onDone={() => { setPayTogetherOpen(false); load(); loadMonthJobs(); }}
          onRecordPayment={(doc) => { setPayTogetherOpen(false); load(); loadMonthJobs(); setRecordPay(doc); }}
        />
      )}
      {payOpen && sheet && payRows && (
        <RecordGuidePaymentDialog
          guideId={sheet.guideId}
          guide={header?.name || sheet.guideId}
          jobs={payRows.map((r): PayableJob => ({ date: r.date, slotIdx: r.slotIdx, ref: r.jobNo, tour: r.tour, amount: r.amountDue, payBlock: r.eligible ? null : r.blockedReason, accountingMonth: r.accountingMonth }))}
          preselect={[`${sheet.date}|${sheet.slotIdx}`]}
          today={new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10)}
          onClose={() => setPayOpen(false)}
          onDone={(m) => { setPayOpen(false); setMsg(m); void load(); }}
        />
      )}
      {recordPay && sheet && (
        <RecordPaymentDialog guideId={sheet.guideId} guide={header?.name || sheet.guideId} doc={recordPay}
          onClose={() => setRecordPay(null)} onDone={() => { setRecordPay(null); load(); loadMonthJobs(); }} />
      )}
      {handoverOpen && (
        <HandoverDialog
          guideId={guideId} guideName={header?.name ?? ""} date={date} slotIdx={slotIdx} tourName={tour?.name ?? sheet.tourId}
          fee={sheet.guideFee}
          onClose={() => setHandoverOpen(false)}
          onDone={async (r) => {
            setHandoverOpen(false);
            const pc = r.peakContact;
            const peakNote = !pc ? "" : "contactId" in pc
              ? ` · PEAK contact ${pc.status === "created" ? "created" : "linked"}${pc.code ? ` (${pc.code})` : ""}`
              : ` · NOT added to PEAK: ${pc.reasons.join("; ")}`;
            setMsg(`Handed over to ${r.toGuideId}${r.toRef ? ` · ${r.toRef}` : ""}${peakNote}`);
            if (pc && !("contactId" in pc)) alert(`The handover is recorded, but ${r.toGuideId} was not added to PEAK:\n\n${pc.reasons.join("\n")}\n\nOpen ${r.toGuideId}'s job sheet and press "Add to PEAK" to try again.`);
            await load();
          }}
        />
      )}
    </div>
  );
}

// Expected guests (from the bookings) and actual guests (what was reported) side by side,
// so a booked count is never read as attendance. "Synced from booking" names the last time
// the booking reconciliation moved the expected count, and by how much.
function GuestCounts({ rows, sync }: { rows: { bookedPax: number | null; actualPax: number | null; status?: string }[]; sync: { at: string; from: number | null; to: number | null } | null }) {
  const expected = rows.reduce((s, r) => s + (Number(r.bookedPax) || 0), 0);
  const reported = rows.some((r) => r.actualPax != null || r.status === "no-show");
  const actual = rows.reduce((s, r) => s + (r.actualPax != null ? Number(r.actualPax) || 0 : r.status === "no-show" ? 0 : Number(r.bookedPax) || 0), 0);
  const at = sync ? new Date(sync.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }) : "";
  return (
    <div className="guest-counts" aria-label="Guest counts" style={{ fontSize: 12, color: "var(--ink-soft,#666)", margin: "2px 0 8px", display: "flex", gap: 12, flexWrap: "wrap" }}>
      <span>Expected guests <b style={{ color: "var(--ink,#111)" }}>{expected}</b></span>
      <span>Actual guests <b style={{ color: "var(--ink,#111)" }}>{reported ? actual : "Not reported"}</b></span>
      {sync && sync.from != null && sync.to != null && <span className="no-print">Synced from booking · updated {at} · {sync.from} → {sync.to} guests</span>}
    </div>
  );
}
