import { audit } from "@/lib/audit";
import { driveMonth } from "@/lib/drive-month";
import { saveBufferToDrive } from "@/lib/google-drive";

// One folder per job (owner, 2026-11-06, -07 and 2026-12-25): Folkpaths Job Sheets /
// <tour month> / <Job No.> holds the job sheet, the advance slip and the voucher the guide
// confirmed, the return slip, the receipts, the certificate copy and the guide pay slip.

/** A job's own Drive folder, or null when there is no job ref to name it by. */
export const jobFolderPath = (job?: { ref: string | null; date: string } | null): string[] | null =>
  job?.ref ? ["Folkpaths Job Sheets", ...driveMonth(job.date), job.ref] : null;

/** Where a job sheet document is filed: the job's folder, or the month when it has no Job No. yet. */
export const jobSheetFolder = (job: { ref: string | null; date: string }): string[] =>
  jobFolderPath(job) ?? ["Folkpaths Job Sheets", ...driveMonth(job.date)];

export type PaySlipFile = { name: string; base64: string; mimeType: string };

/**
 * A copy of a guide pay slip in the folder of every job it pays. One transfer often pays a
 * week of jobs and a Drive file sits in one folder, so the slip on record stays in
 * Folkpaths E-slips and each job gets a reading copy. Called after the payment is recorded;
 * a failed copy is audited and never undoes or blocks a payment. Never throws.
 */
export async function copyPaySlipToJobFolders(o: { refreshToken: string; file: PaySlipFile; jobs: { ref: string | null; date: string }[] }): Promise<void> {
  const seen = new Set<string>();
  for (const job of o.jobs) {
    const folderPath = jobFolderPath(job);
    if (!folderPath || seen.has(job.ref!)) continue;
    seen.add(job.ref!);
    const base = { actorId: null, actorRole: "SYSTEM", entityType: "JobSheet", entityId: job.ref! };
    try {
      const up = await saveBufferToDrive({ refreshToken: o.refreshToken, ...o.file, folderPath });
      await audit({ ...base, action: "payment.slip_job_copy_saved", detail: { ref: job.ref, driveFileId: up.id, folder: folderPath.join(" / ") } });
    } catch (e) {
      await audit({ ...base, action: "payment.slip_job_copy_failed", detail: { ref: job.ref, error: String((e as Error)?.message ?? "").slice(0, 160) } }).catch(() => {});
    }
  }
}
