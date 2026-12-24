import { foodTourAdvanceIssued } from "@/lib/advances/food-tour";
import { accountingWriteRefusal } from "@/lib/advances/write-guard";
import { evidenceName } from "@/lib/evidence-name";
import { uploadSlip } from "@/lib/advance-slip";
import { NextRequest, NextResponse } from "next/server";
import { advanceSyncStates } from "@/lib/advances/peak-sync";
import { peakLinksFor } from "@/lib/advances/peak-link";
import { issueVoucherFor } from "@/lib/advances/voucher-issue";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { advanceWritesFrozen } from "@/lib/advances/freeze";
import { canViewFinance, isOps } from "@/lib/roles";
import { issueAdvance } from "@/lib/advances/service";
import { fromSatang } from "@/lib/advances/rules";
import { summariesFor } from "@/lib/advances/summaries";
import { bangkokToday } from "@/lib/payments-v2/rules";
import { advanceBody } from "@/lib/advances/request-schema";
import { duplicateTransferBody, liveAdvanceForTransfer } from "@/lib/advances/tx-ref";
import { gateSlip, slipDecisionFrom } from "@/lib/advances/slip-check";

export const dynamic = "force-dynamic";

// GET ?guideId=&status=open — the advances and what each one still owes.
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!canViewFinance(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const guideId = req.nextUrl.searchParams.get("guideId") ?? "";
  const only = req.nextUrl.searchParams.get("status") ?? "";
  const rows = await prisma.guideAdvance.findMany({
    where: { ...(guideId ? { guideId } : {}) },
    orderBy: [{ advanceDate: "desc" }, { advanceNo: "desc" }],
    take: 500,
    select: {
      id: true, advanceNo: true, guideId: true, date: true, slotIdx: true, allowedCategories: true, jobNo: true, advanceDate: true, accountingPeriod: true,
      amountSatang: true, settledSatang: true, purpose: true, method: true, txRef: true, slipUrl: true,
      reversedAt: true, reversalReason: true, peakDocumentNo: true,
      voucherUrl: true, acknowledgedAt: true,
    },
  });
  const sync = await advanceSyncStates(prisma, rows.map(r => `ADVANCE:${r.id}`));
  const links = await peakLinksFor(prisma, "ADVANCE", rows.map((r) => r.id));
  // Where each advance stands: lib/advances/rules advanceSummary, the one definition.
  const summaries = await summariesFor(prisma, rows);
  const advances = rows
    .map((r) => {
      const s = summaries.get(r.id)!;
      return {
        ...r, peakSync: sync.get(`ADVANCE:${r.id}`) ?? null, peakLink: links.get(r.id) ?? null, amount: fromSatang(s.issued), settled: fromSatang(s.ledgerSettled),
        used: fromSatang(s.used), returned: fromSatang(s.returned), deducted: fromSatang(s.deducted),
        outstanding: fromSatang(s.outstanding), status: s.status, problems: s.problems, drift: fromSatang(s.driftSatang),
      };
    })
    .filter((r) => (only === "open" ? r.status === "OPEN" || r.status === "IN_USE" || r.status === "RETURN_DUE" || r.status === null : true));
  return NextResponse.json({ advances, frozen: advanceWritesFrozen() });
}

// POST — record money the company transferred to a guide. Operators only: money going
// out to a guide is the company's to record, never the guide's.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!isOps(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  { const refused = await accountingWriteRefusal(prisma); if (refused) return NextResponse.json(refused.body, { status: refused.status }); }
  const form = req.headers.get("content-type")?.includes("multipart/form-data") ? await req.formData().catch(() => null) : null;
  const raw = form ? { ...Object.fromEntries(form), amount: Number(form.get("amount")) } : await req.json().catch(() => null);
  const parsed = advanceBody.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "bad-body", reasons: parsed.error.issues.map((i) => i.message) }, { status: 400 });

  const file = form?.get("file");
  const { reuseReversedAdvanceId, reuseReason, ...fields } = parsed.data;
  // Re-recording a reversed advance's transfer is an Admin correction (lib/bank-transactions):
  // the role on the session is checked against the database too, and the reason is required.
  if (reuseReversedAdvanceId) {
    const me = session?.user?.id ? await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true, state: true } }) : null;
    if (me?.role !== "ADMIN" || me.state !== "ACTIVE") return NextResponse.json({ error: "forbidden", reasons: ["Only an admin can re-record a reversed advance's transfer"] }, { status: 403 });
    if ((reuseReason ?? "").trim().length < 5) return NextResponse.json({ error: "bad-body", reasons: ["Say why this transfer is re-recorded (kept in the audit)"] }, { status: 400 });
  }
  if (!parsed.data.jobNo?.trim()) return NextResponse.json({ error: "Choose a Job No. for this advance" }, { status: 400 });
  if (!parsed.data.bankAccount?.trim()) return NextResponse.json({ error: "Choose the company bank account used for this transfer" }, { status: 400 });
  if (!parsed.data.bankRef?.trim()) return NextResponse.json({ error: "Enter the bank transfer reference" }, { status: 400 });
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: "Attach the transfer slip" }, { status: 400 });
  const sheet = await prisma.jobSheet.findFirst({ where: { ref: parsed.data.jobNo, guideId: parsed.data.guideId }, select: { id: true, ref: true, date: true } });
  if (!sheet) return NextResponse.json({ error: "Choose an existing Job No. for this guide before uploading" }, { status: 400 });
  // Before anything is uploaded: one transfer is one advance (lib/advances/tx-ref) …
  const existing = await liveAdvanceForTransfer(prisma, parsed.data.bankRef);
  if (existing) return NextResponse.json(duplicateTransferBody(existing, { amount: parsed.data.amount, advanceDate: parsed.data.advanceDate }), { status: 409 });
  // … and the slip shows this transfer to this guide, or a person said why it is still right.
  const actor = { actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null };
  const gate = await gateSlip(prisma, file, parsed.data.guideId, { txRef: parsed.data.bankRef ?? null, amount: parsed.data.amount, advanceDate: parsed.data.advanceDate },
    slipDecisionFrom((k) => form?.get(k) ?? (raw as Record<string, unknown> | null)?.[k]), actor);
  if (!gate.ok) return NextResponse.json(gate.body, { status: gate.status });
  // Job No. first (lib/evidence-name). The bank reference is unique per transfer, so a
  // second advance on the same job never replaces the first one's slip in Drive.
  const g = await prisma.user.findUnique({ where: { guideId: parsed.data.guideId }, select: { displayName: true, fullName: true } });
  const slipName = evidenceName({ jobs: [parsed.data.jobNo], what: "advance slip", guide: g?.fullName || g?.displayName || parsed.data.guideId, date: parsed.data.advanceDate, amount: parsed.data.amount, refs: [parsed.data.bankRef, parsed.data.guideId] });
  const uploaded = await uploadSlip(session!.user!.id, file, slipName, parsed.data.advanceDate, { ref: sheet.ref, date: sheet.date });
  if ("error" in uploaded) return NextResponse.json({ error: uploaded.error }, { status: uploaded.status });
  const slip = uploaded;
  const result = await issueAdvance(prisma, {
    ...fields, reuseReversed: reuseReversedAdvanceId ? { advanceId: reuseReversedAdvanceId, reason: (reuseReason ?? "").trim() } : null, slipUrl: slip?.url, slipFileId: slip?.fileId, today: bangkokToday(), slipCheck: gate.stored, actor,
  });
  if (!result.ok) {
    if (result.duplicateOf) return NextResponse.json(duplicateTransferBody(result.duplicateOf, { amount: parsed.data.amount, advanceDate: parsed.data.advanceDate }), { status: 409 });
    return NextResponse.json({ error: "not-allowed", reasons: result.reasons, detail: result.reasons.join("\n") }, { status: result.status });
  }
  // The guide gets a voucher for money they are now holding. Best-effort: a Drive
  // hiccup must not undo a recorded transfer, and the document can be re-filed.
  // China Town food tour: the food is always paid from the advance (lib/advances/food-tour).
  await foodTourAdvanceIssued(prisma, result.advance.id, actor);
  const voucherUrl = await issueVoucherFor(result.advance.id);
  return NextResponse.json({ ok: true, advance: result.advance, voucherUrl });
}
