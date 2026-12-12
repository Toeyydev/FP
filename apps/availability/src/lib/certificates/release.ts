import type { Prisma } from "@prisma/client";
import { isApproved } from "@/lib/jobsheet";
import { paymentCoverage } from "@/lib/payment-coverage";
import { peakDocumentForJob } from "@/lib/certificates/peak-link";
import type { ProtectedRow } from "@/lib/protected-expense-fields";

// Releasing the rows of a withdrawn certificate (owner report 2026-12-12).
//
// A certificate in lieu of receipts leaves a waiver on each row it covers, and approval
// stamps the payer. Both make the row protected, so its price and quantity cannot change.
// Once the certificate is withdrawn the waiver names a document that is no longer
// evidence, and on a job that is not approved, not paid and not in PEAK there is nothing
// left for the protection to protect: the row is freed (waiver and payer stamp removed;
// who paid is kept) so the office can correct it and approve again, which stamps the
// payer and issues a new certificate.
//
// It runs both when the certificate is withdrawn and when the sheet is saved, so the
// order the office does things in (withdraw then unapprove, or the other way) does not
// matter. On an approved, paid or posted job nothing is released.

export type ReleasedRow = { row: number; description: string; amount: string; certificateId: string };

const waiverCertificateId = (r: ProtectedRow): string | null => {
  const w = r.evidenceWaiver as { certificateId?: unknown } | null | undefined;
  return w && typeof w === "object" && typeof w.certificateId === "string" && w.certificateId ? w.certificateId : null;
};

/** Pure: drop the waiver and payer stamp from rows whose waiver names one of `withdrawn`. */
export function releaseRows<T extends ProtectedRow>(rows: readonly T[], withdrawn: ReadonlySet<string>): { rows: T[]; released: ReleasedRow[] } {
  const released: ReleasedRow[] = [];
  const next = rows.map((r, i) => {
    const id = waiverCertificateId(r);
    if (!id || !withdrawn.has(id)) return r;
    const copy = { ...r } as Record<string, unknown>;
    delete copy.evidenceWaiver; delete copy.paidByBy; delete copy.paidByAt;
    released.push({ row: i + 1, description: r.description ?? "", amount: `${r.pax ?? "?"}×${r.price ?? "?"}`, certificateId: id });
    return copy as T;
  });
  return { rows: next, released };
}

/** Why the rows of this job may not be released, or null when they may. */
export async function releaseBlocker(
  tx: Prisma.TransactionClient,
  job: { guideId: string; date: string; slotIdx: number },
  approvalStatus: string | null | undefined,
): Promise<string | null> {
  if (isApproved(approvalStatus)) return "the job sheet is approved — unapprove it first";
  const key = { guideId_date_slotIdx: job };
  const [tourPay, payroll] = await Promise.all([
    tx.tourPayment.findUnique({ where: key, select: { status: true, paidAt: true } }),
    tx.payrollStatus.findUnique({ where: { guideId_period: { guideId: job.guideId, period: job.date.slice(0, 7) } }, select: { status: true, paidAt: true } }),
  ]);
  if (paymentCoverage(job.date, tourPay, payroll).paid) return "the job is already paid";
  if ((await peakDocumentForJob(job, tx)).found) return "the job is in a PEAK document";
  return null;
}

/** The ids, among the certificates these rows' waivers name, that have been withdrawn. */
export async function withdrawnCertificateIds(tx: Prisma.TransactionClient, rows: readonly ProtectedRow[]): Promise<Set<string>> {
  const ids = [...new Set(rows.map(waiverCertificateId).filter((x): x is string => !!x))];
  if (!ids.length) return new Set();
  const voided = await tx.expenseCertificate.findMany({ where: { id: { in: ids }, status: "VOID" }, select: { id: true } });
  return new Set(voided.map((c) => c.id));
}
