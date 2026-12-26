import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { canViewFinance } from "@/lib/roles";
import { SLOT_TIMES, bySlot } from "@/lib/slots";
import { peakConfigured, peakEnabled, peakBaseUrl } from "@/lib/peak-api";
import { peakPayoutReady } from "@/lib/peak-payout";
import { accountChartReady, missingRequired } from "@/lib/peak-accounts";
import { classifyPeakHost, endpointSource } from "@/lib/peak-env";
import { computeTotals, DEFAULT_GUIDE_FEE, type Expense, type GuideFee } from "@/lib/jobsheet";
import { tourCostBreakdown } from "@/lib/peak-sync";

export const dynamic = "force-dynamic";

// GET ?period=YYYY-MM — the operational PEAK picture, with NO external calls
// (page loads must never hang on the accounting service; use /api/peak/test for a
// live connection check). Returns:
//  - config: which pieces of the integration are set up (booleans only — never
//    credential values), so the operator sees why auto-posting is on/off;
//  - refs: this month's PAID tours with vs without a recorded EXP- ref, listing
//    the missing ones so they can be recorded from Payments.
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!canViewFinance(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const thisMonth = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
  const period = req.nextUrl.searchParams.get("period") || thisMonth;
  if (!/^\d{4}-\d{2}$/.test(period)) return NextResponse.json({ error: "bad-period" }, { status: 400 });
  const start = `${period}-01`, end = `${period}-31`;

  // Saved chart mapping. accountChartReady is now driven by these rows, not by the
  // PEAK_ACCT_* env vars — an operator configures it in the app.
  const chartRows = await prisma.peakAccountMapping.findMany({
    select: { folkopsCategory: true, peakAccountCode: true, peakAccountName: true, isActive: true },
  });
  const chartReady = accountChartReady(chartRows);

  const [pays, sheets, guides] = await Promise.all([
    prisma.tourPayment.findMany({ where: { date: { gte: start, lte: end }, status: "PAID" }, select: { guideId: true, date: true, slotIdx: true, peakRef: true, paidAt: true, paidBatchNo: true } }),
    prisma.jobSheet.findMany({ where: { date: { gte: start, lte: end } }, select: { guideId: true, date: true, slotIdx: true, ref: true, expenses: true, guideFee: true } }),
    prisma.user.findMany({ where: { guideId: { not: null } }, select: { guideId: true, displayName: true } }),
  ]);
  const sheetOf = new Map(sheets.map((s) => [`${s.guideId}|${s.date}|${s.slotIdx}`, s]));
  const gName = (gid: string) => guides.find((g) => g.guideId === gid)?.displayName ?? gid;
  const amountOf = (k: string) => {
    const s = sheetOf.get(k);
    const gf = s?.guideFee && typeof s.guideFee === "object" && Object.keys(s.guideFee as object).length ? (s.guideFee as unknown as GuideFee) : DEFAULT_GUIDE_FEE;
    // A PEAK expense document books the GROSS — the fee and the review incentive before
    // withholding, plus what is reimbursed — and settles the withholding separately. So
    // the figure compared here is grossPayable, not the net that leaves the bank.
    return tourCostBreakdown((s?.expenses as unknown as Expense[]) ?? [], gf).grossPayable;
  };

  const rows = pays.map((p) => {
    const k = `${p.guideId}|${p.date}|${p.slotIdx}`;
    return {
      guideId: p.guideId, guide: gName(p.guideId), date: p.date, slotIdx: p.slotIdx, time: SLOT_TIMES[p.slotIdx] ?? "",
      ref: sheetOf.get(k)?.ref ?? null, amount: amountOf(k), peakRef: p.peakRef ?? null,
      paidAt: p.paidAt, batchNo: p.paidBatchNo ?? null,
    };
  }).sort((a, b) => a.date.localeCompare(b.date) || bySlot(a.slotIdx, b.slotIdx));

  return NextResponse.json({
    period,
    config: {
      configured: peakConfigured,      // developer credentials present
      enabled: peakEnabled,            // + owner user token present
      chartReady,                      // the 4 required categories carry a PEAK account code
      chartMissing: missingRequired(chartRows), // which required categories still need one
      // §8: connected + chart-ready still does NOT mean anything posts. Real
      // posting is additionally gated by peakPayoutReady (contact type / payment
      // method env) inside lib/peak-payout, and no Sync action calls it. Sent as
      // its own flag so the card states dormancy as fact rather than inferring it.
      autoPostingEnabled: false,
      payoutConfigReady: peakPayoutReady, // env side of the posting gate, for diagnostics
      // PEAK record reference, not a credential — needed to show which method the
      // current PEAK_PAYMENT_METHOD resolves to.
      paymentMethodId: process.env.PEAK_PAYMENT_METHOD || null,
      // Classified by HOSTNAME, not a substring: the old /dev|sandbox/ test would
      // label any host containing "dev" a sandbox and could report an unrecognised
      // host as production — the reading that makes someone trust sandbox figures.
      environment: classifyPeakHost(peakBaseUrl).environment, // SANDBOX | PRODUCTION | UNKNOWN
      environmentLabel: classifyPeakHost(peakBaseUrl).label,
      apiHost: classifyPeakHost(peakBaseUrl).host,
      sandbox: classifyPeakHost(peakBaseUrl).environment === "SANDBOX", // kept for existing callers
      // The actual API host. Not a credential — a public endpoint — and the only
      // way to confirm WHICH PEAK environment this connection reaches. The
      // `sandbox` flag above is just a substring test on this and can be wrong.
      baseUrl: peakBaseUrl,
      // Which env var supplied it, since PEAK_API_BASE_URL silently overrides
      // PEAK_BASE_URL and a stale value in the winner is invisible otherwise.
      baseUrlSource: endpointSource({ PEAK_API_BASE_URL: process.env.PEAK_API_BASE_URL, PEAK_BASE_URL: process.env.PEAK_BASE_URL }).source,
      baseUrlOverridden: endpointSource({ PEAK_API_BASE_URL: process.env.PEAK_API_BASE_URL, PEAK_BASE_URL: process.env.PEAK_BASE_URL }).overridden,
    },
    refs: {
      total: rows.length,
      synced: rows.filter((r) => r.peakRef).length,
      missing: rows.filter((r) => !r.peakRef),
      recorded: rows.filter((r) => r.peakRef),
    },
  });
}
