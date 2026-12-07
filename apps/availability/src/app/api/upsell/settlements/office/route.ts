import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { answer, cashActor, only } from "@/lib/upsell/cash-access";
import { fileEvidence, type Upload } from "@/lib/evidence-file";
import { bangkokToday } from "@/lib/payments-v2/rules";
import { recordReceivedByOffice } from "@/lib/upsell/settlement";

export const dynamic = "force-dynamic";

// POST (multipart: jobSheetId, amountSatang, transferredAt, bankRef, reason, file) — an Admin
// records a job's Extras cash as received in the company account, from the statement, when the
// guide sent no slip (owner, 7 Dec 2026). Confirmed at once; the PEAK bank clearing is queued.
export async function POST(req: NextRequest) {
  const a = await cashActor();
  if (a instanceof NextResponse) return a;
  const no = only(a, "ADMIN"); if (no) return no;
  const form = await req.formData().catch(() => null);
  const jobSheetId = String(form?.get("jobSheetId") ?? "");
  const job = jobSheetId ? await prisma.jobSheet.findUnique({ where: { id: jobSheetId }, select: { ref: true, guideId: true } }) : null;
  if (!job) return NextResponse.json({ error: "NO_JOB", reasons: ["No such job"] }, { status: 404 });
  const reason = String(form?.get("reason") ?? "").trim();
  if (reason.length < 5) return NextResponse.json({ error: "REASON", reasons: ["Say why the office records it instead of the guide"] }, { status: 400 });
  const r = await fileEvidence(form?.get("file") as unknown as Upload | null, { actorId: a.userId, date: bangkokToday(), label: `${job.ref ?? "job"} extras received ${job.guideId}`, evidenceType: "BANK_STATEMENT", guideId: job.guideId });
  if (!r.ok) return NextResponse.json({ error: "slip", reasons: [r.reason] }, { status: r.status });
  return answer(async () => {
    const s = await recordReceivedByOffice(prisma, { userId: a.userId }, {
      jobSheetId, amountSatang: Number(form?.get("amountSatang")), transferredAt: String(form?.get("transferredAt") ?? ""),
      bankRef: String(form?.get("bankRef") ?? ""), evidenceId: r.evidenceId, reason,
    });
    return { ok: true, settlementNo: s.settlementNo, status: s.status };
  });
}
