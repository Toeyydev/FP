import { driveMonth } from "@/lib/drive-month";
import { copyPaySlipToJobFolders, type PaySlipFile } from "@/lib/job-folder";
import { isHistoricalPayment } from "@/lib/payments-v2/rules";
import { evidenceName } from "@/lib/evidence-name";
import { accountingWriteRefusal } from "@/lib/advances/write-guard";
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { isOps, canViewFinance } from "@/lib/roles";
import { googleDriveEnabled, folkpathsDriveToken, saveBufferToDrive } from "@/lib/google-drive";
import { sendPaymentNotice } from "@/lib/jobsheet-send";
import { notifyGuide } from "@/lib/booking-import";
import { thb } from "@/lib/jobsheet";
import { SUPPLEMENTAL_LABEL, type SupplementalType } from "@/lib/supplemental-payments/rules";
import { bangkokToday } from "@/lib/payments-v2/rules";
import { paymentBody } from "@/lib/payments-v2/request-schema";
import { previewPayment, recordPayment, type RecordPaymentInput } from "@/lib/payments-v2/service";

export const dynamic = "force-dynamic";

const extOf = (mime: string) => (mime.includes("png") ? "png" : mime.includes("pdf") ? "pdf" : mime.includes("webp") ? "webp" : "jpg");

// Request shape: lib/payments-v2/request-schema (a Next.js route may only export handlers).

// GET ?guideId=&period=YYYY-MM — what a payment for this guide could hold: the jobs waiting
// for money with their current figures, and the payments already recorded for that month.
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!canViewFinance(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const guideId = req.nextUrl.searchParams.get("guideId") ?? "";
  const period = req.nextUrl.searchParams.get("period") ?? "";
  if (!/^\d{4}-\d{2}$/.test(period)) return NextResponse.json({ error: "bad-query" }, { status: 400 });

  // One guide, or the whole month's payments when no guide is named (the history view).
  const payments = await prisma.guidePayment.findMany({
    where: { ...(guideId ? { guideId } : {}), OR: [{ accountingPeriod: period }, { paymentDate: { startsWith: period } }] },
    orderBy: { createdAt: "desc" },
    include: { jobs: true, adjustments: true, supplements: true },
  });
  const guides = await prisma.user.findMany({ where: { guideId: { in: [...new Set(payments.map((p) => p.guideId))] } }, select: { guideId: true, displayName: true } });
  return NextResponse.json({
    guideId, period, today: bangkokToday(),
    payments: payments.map((p) => ({
      id: p.id, paymentNo: p.paymentNo, status: p.status, source: p.source, paymentDate: p.paymentDate, accountingPeriod: p.accountingPeriod,
      guideId: p.guideId, guide: guides.find((g) => g.guideId === p.guideId)?.displayName ?? p.guideId, createdAt: p.createdAt,
      kind: p.kind, supplementTotal: Number(p.supplementTotal),
      jobTotal: Number(p.jobTotal), adjustmentTotal: Number(p.adjustmentTotal), amountTransferred: Number(p.amountTransferred),
      bankRef: p.bankRef, slipUrl: p.slipUrl, noSlipReason: p.noSlipReason, mismatchReason: p.mismatchReason, note: p.note,
      reversedAt: p.reversedAt, reversalReason: p.reversalReason,
      jobs: p.jobs.map((j) => ({ jobNo: j.jobNo, date: j.date, slotIdx: j.slotIdx, payable: Number(j.payable), feeGross: Number(j.feeGross), wht: Number(j.wht), reimbursement: Number(j.reimbursement), reviewReward: Number(j.reviewReward), peakDocumentNo: j.peakDocumentNo })),
      adjustments: p.adjustments.map((a) => ({ type: a.type, amount: Number(a.amount), description: a.description, jobNo: a.jobNo })),
      supplements: p.supplements.map((x) => ({ supplementalId: x.supplementalId, type: x.type, typeLabel: SUPPLEMENTAL_LABEL[x.type as SupplementalType]?.en ?? x.type, grossAmount: Number(x.grossAmount), wht: Number(x.wht), netAmount: Number(x.netAmount), active: x.active })),
    })),
  });
}

// POST (multipart: payload = JSON, file = the bank slip) — record ONE transfer.
// The slip goes to Drive and becomes PaymentEvidence; lib/payments-v2 validates the jobs,
// the date, the amount and the adjustments, and only then are the jobs paid.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!isOps(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const actor = { actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null };

  const form = await req.formData().catch(() => null);
  const parsed = paymentBody.safeParse(JSON.parse(String(form?.get("payload") ?? "null")));
  if (!parsed.success) return NextResponse.json({ error: "bad-body", reasons: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 400 });
  const body = parsed.data;
  // Re-recording a reversed payment's transfer is an Admin correction (lib/bank-transactions):
  // the role on the session is checked against the database too.
  if (body.reuseReversed) {
    const me = actor.actorId ? await prisma.user.findUnique({ where: { id: actor.actorId }, select: { role: true, state: true } }) : null;
    if (me?.role !== "ADMIN" || me.state !== "ACTIVE") return NextResponse.json({ error: "forbidden", reasons: ["Only an admin can re-record a reversed payment's transfer"] }, { status: 403 });
  }
  // Cutover: a payment may still be recorded, but not one that settles an advance.
  if ((body.adjustments ?? []).some((a) => a.type === "ADVANCE_SETTLEMENT")) {
    const refused = await accountingWriteRefusal(prisma);
    if (refused) return NextResponse.json(refused.body, { status: refused.status });
  }

  // The slip of a one-transfer payment is "file"; a payment made in several transfers sends
  // one per transfer, "file_0", "file_1", … in the order of `transfers`.
  type Upload = { size?: number; type?: string; arrayBuffer?: () => Promise<ArrayBuffer> };
  const fileAt = (k: string): Upload | null => {
    const f = form?.get(k) as unknown as Upload | null;
    return f && typeof f.arrayBuffer === "function" && (f.size ?? 0) > 0 ? f : null;
  };
  const parts = body.transfers ?? [];
  const files = parts.length ? parts.map((_, i) => fileAt(`file_${i}`)) : [fileAt("file")];
  for (const f of files) {
    if (!f) continue;
    if ((f.size ?? 0) > 10 * 1024 * 1024) return NextResponse.json({ error: "too-large", reasons: ["A slip is over 10 MB"] }, { status: 400 });
    const m = f.type || "image/jpeg";
    if (!/^image\//.test(m) && m !== "application/pdf") return NextResponse.json({ error: "bad-file", reasons: ["A slip must be an image or a PDF"] }, { status: 400 });
    if (!googleDriveEnabled) return NextResponse.json({ error: "not-configured", reasons: ["Connect Google Drive first — the slip is filed there"] }, { status: 400 });
  }
  const hasFile = !parts.length && !!files[0];
  const pending = { url: "pending" };
  const transfersFor = (slips: (RecordPaymentInput["slip"])[]) => parts.map((p, i) => ({ amount: p.amount, date: p.date, bankRef: p.bankRef ?? null, slip: slips[i] ?? null }));

  // Check everything BEFORE a slip is filed, so a refused payment leaves no stray file.
  const dry = await previewPayment(prisma, { ...body, source: "MANUAL", slip: hasFile ? pending : null, transfers: transfersFor(files.map((f) => (f ? pending : null))), actor });
  if (dry.reasons.length) return NextResponse.json({ error: "not-recordable", reasons: dry.reasons, blocks: dry.blocks, reconciliation: dry.reconciliation }, { status: 409 });

  const guide = await prisma.user.findUnique({ where: { guideId: body.guideId }, select: { displayName: true, fullName: true } });
  const guideName = guide?.fullName || guide?.displayName || body.guideId;
  // Named after the transfer and the jobs it pays — never after another job's EXP. A
  // supplemental payment has no job of its own to be named after.
  const filed: { refreshToken: string; file: PaySlipFile }[] = [];
  async function fileSlip(f: Upload, date: string, label: string): Promise<{ ok: true; slip: NonNullable<RecordPaymentInput["slip"]> } | { ok: false; res: NextResponse }> {
    const refreshToken = await folkpathsDriveToken(actor.actorId ?? undefined);
    if (!refreshToken) return { ok: false, res: NextResponse.json({ error: "not-connected", reasons: ["Connect the Folkpaths Google account first"] }, { status: 400 }) };
    const mime = f.type || "image/jpeg";
    const bytes = Buffer.from(await f.arrayBuffer!());
    const fileHash = crypto.createHash("sha256").update(bytes).digest("hex");
    const monthFolder = driveMonth(date);
    // Job No. first (lib/evidence-name). The short hash keeps two different slips of one
    // day apart — Drive replaces a same-named file.
    const name = evidenceName({ jobs: body.jobs.map((j) => j.jobNo), noJob: "SUPPLEMENTAL", what: `guide pay slip${label}`, guide: guideName, date, refs: [body.guideId, fileHash.slice(0, 8)], ext: extOf(mime) });
    let link: string, fileId: string;
    try {
      ({ link, id: fileId } = await saveBufferToDrive({ refreshToken, name, base64: bytes.toString("base64"), mimeType: mime, folderPath: ["Folkpaths E-slips", ...monthFolder] }));
    } catch (e) {
      return { ok: false, res: NextResponse.json({ error: "drive-failed", reasons: [(e as Error).message.slice(0, 200)] }, { status: 502 }) };
    }
    filed.push({ refreshToken, file: { name, base64: bytes.toString("base64"), mimeType: mime } });
    // One slip, one evidence row: the same file recorded twice is the same evidence.
    const prior = await prisma.paymentEvidence.findFirst({ where: { OR: [{ googleDriveFileId: fileId }, { fileHash }] }, select: { id: true } });
    const evidence = prior ?? await prisma.paymentEvidence.create({
      data: {
        guideId: body.guideId, evidenceType: "K_BIZ_SLIP", googleDriveFileId: fileId, fileHash, driveLink: link,
        originalFilename: name, mimeType: mime, fileSize: bytes.length,
        slipUploadedAt: new Date(), slipUploadedBy: actor.actorId, extractionMethod: "MANUAL_CORRECTION", processingStatus: "COMPLETED",
      },
      select: { id: true },
    });
    return { ok: true, slip: { url: link, evidenceId: evidence.id, uploadedAt: new Date(), uploadedById: actor.actorId } };
  }

  let slip: RecordPaymentInput["slip"] = null;
  const partSlips: RecordPaymentInput["slip"][] = [];
  if (hasFile) {
    const r = await fileSlip(files[0]!, body.paymentDate, "");
    if (!r.ok) return r.res;
    slip = r.slip;
  }
  for (const [i, p] of parts.entries()) {
    const f = files[i];
    if (!f) { partSlips.push(null); continue; }
    const r = await fileSlip(f, p.date, ` — transfer ${i + 1} of ${parts.length}`);
    if (!r.ok) return r.res;
    partSlips.push(r.slip);
  }

  const result = await recordPayment(prisma, { ...body, source: "MANUAL", slip, transfers: parts.length ? transfersFor(partSlips) : undefined, actor });
  if (!result.ok) return NextResponse.json({ error: result.code === "conflict" ? "conflict" : "not-recordable", reasons: result.reasons, reconciliation: result.reconciliation ?? null }, { status: 409 });

  // Recorded: each job this pays gets a copy of the slip in its own folder, in the background.
  const paidJobs = result.payment.jobs.map((j) => ({ ref: j.jobNo, date: j.date }));
  void (async () => { for (const s of filed) await copyPaySlipToJobFolders({ ...s, jobs: paidJobs }); })();

  const noticeSlip = slip ?? [...partSlips].reverse().find((x) => !!x) ?? null;
  // Tell the guide their money is on the way — best effort, never blocks the record. Not for
  // a payment recorded long after it was made (payments-v2/rules isHistoricalPayment).
  if (isHistoricalPayment(body.paymentDate)) return NextResponse.json({ ok: true, payment: result.payment, linked: result.linked ?? null, reconciliation: result.reconciliation, notified: false });
  try {
    if (result.payment.supplements.length) {
      const kinds = [...new Set(result.payment.supplements.map((x) => SUPPLEMENTAL_LABEL[x.type as SupplementalType]?.en.toLowerCase() ?? "extra payment"))].join(" and ");
      const amount = thb(result.payment.amountTransferred);
      await notifyGuide(body.guideId, `💸 An additional payment has been transferred — ${amount} (${kinds}). It is separate from your earlier payments.`, "Additional payment transferred 💸", `${amount} · ${kinds}`, undefined, noticeSlip?.url ? { url: noticeSlip.url } : {});
    } else {
      await sendPaymentNotice(body.guideId, result.payment.jobs.map((j) => ({ date: j.date, slotIdx: j.slotIdx })), undefined, noticeSlip?.url);
    }
  } catch { /* notifying is best-effort */ }
  return NextResponse.json({ ok: true, payment: result.payment, linked: result.linked ?? null, reconciliation: result.reconciliation });
}
