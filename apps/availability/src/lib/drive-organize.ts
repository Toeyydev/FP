import type { PrismaClient } from "@prisma/client";
import { audit as realAudit } from "@/lib/audit";
import { issueVoucherFor as realIssueVoucher } from "@/lib/advances/voucher-issue";
import { copyCertificateToJobFolder as realCopyCertificate } from "@/lib/certificates/job-copy";
import { downloadDriveFile, driveFileIdOf, sharedDriveFor, type DriveFiler } from "@/lib/google-drive";
import { jobFolderPath } from "@/lib/job-folder";
import { jobSheetDriveName } from "@/lib/jobsheet";
import { saveJobSheetToDrive as realSaveSheet } from "@/lib/jobsheet-drive";

// Filing what is already in Drive by Job No. (owner, 2026-12-25). Which file belongs to which
// job is read from the database — never guessed — except loose files in the month folder whose
// name begins with the Job No. (job sheets, whose Drive ids were never stored).
//
//   move   the job's own files: same id, same link, new folder
//   copy   pay slips (one slip may pay several jobs; the one on record stays in E-slips), a
//          file that already sits in another job's folder, and a file in the other drive
//   write  the job sheet, when Drive has none or an older one; a voucher filed before the
//          guide confirmed; the reading copy of a certificate that never had one
//
// Never deletes, never touches the private certificate drive, and safe to run again.

export type Filed = { what: string; name: string; result: "moved" | "copied" | "written" | "already" | "missing" | "failed"; why?: string };
export type JobResult = { ref: string; date: string; items: Filed[] };

type Db = PrismaClient;
export type OrganizeDeps = {
  drive: DriveFiler;
  refreshToken: string;
  today: string;
  saveSheet?: (guideId: string, date: string, slotIdx: number) => Promise<string | null>;
  issueVoucher?: (advanceId: string) => Promise<string | null>;
  copyCertificate?: typeof realCopyCertificate;
  download?: typeof downloadDriveFile;
  audit?: typeof realAudit;
};

const cancelled = (s: string | null | undefined) => /^(cancel|void)/i.test(s ?? "");
const JOB_NO = /^FOLK-BKK-\d{8}-\d+$/;

/** Every job sheet with a Job No., tour date up to today, oldest first. */
export async function jobsToOrganize(db: Db, today: string): Promise<{ id: string; ref: string; date: string }[]> {
  const rows = await db.jobSheet.findMany({ where: { ref: { not: null }, date: { lte: today } }, select: { id: true, ref: true, date: true, status: true }, orderBy: [{ date: "asc" }, { ref: "asc" }] });
  return rows.filter((r) => r.ref && !cancelled(r.status)).map((r) => ({ id: r.id, ref: r.ref!, date: r.date }));
}

type Want = { id: string; what: string; copy?: boolean };

/** The Drive files the database ties to this job. */
export async function filesOfJob(db: Db, s: { id: string; ref: string; guideId: string; date: string; slotIdx: number; expenses: unknown; guideExpenses: unknown }): Promise<Want[]> {
  const key = { guideId: s.guideId, date: s.date, slotIdx: s.slotIdx };
  const [attachments, advances, returns, receipts, certificates, tour, payJobs, docs] = await Promise.all([
    db.expenseAttachment.findMany({ where: { jobSheetId: s.id, status: "UPLOADED" }, select: { driveFileId: true, driveLink: true } }),
    db.guideAdvance.findMany({ where: { OR: [{ jobNo: s.ref }, { jobNo: null, ...key }] }, select: { slipFileId: true, slipUrl: true, voucherFileId: true, voucherUrl: true } }),
    db.guideAdvanceReturn.findMany({ where: key, select: { slipFileId: true, slipUrl: true } }),
    db.guideAdvanceReceipt.findMany({ where: { voidedAt: null, OR: [{ jobSheetId: s.id }, { jobSheetId: null, advance: { is: { jobNo: s.ref } } }] }, select: { slipFileId: true, slipUrl: true } }),
    db.expenseCertificate.findMany({ where: { jobSheetId: s.id, jobCopyFileId: { not: null } }, select: { jobCopyFileId: true } }),
    db.tourPayment.findUnique({ where: { guideId_date_slotIdx: key }, select: { eslipUrl: true, slips: true } }),
    db.guidePaymentJob.findMany({ where: { active: true, OR: [{ jobNo: s.ref }, key] }, select: { payment: { select: { status: true, slipUrl: true, transfers: { select: { slipUrl: true } } } } } }),
    db.guidePaymentDocument.findMany({ where: { status: { in: ["PAID", "POSTED"] }, jobs: { array_contains: [{ date: s.date, slotIdx: s.slotIdx }] }, guideId: s.guideId }, select: { slipUrl: true } }),
  ]);
  const out: Want[] = [];
  const add = (what: string, id: string | null | undefined, link?: string | null, copy = false) => {
    const f = id || driveFileIdOf(link);
    if (f && !out.some((x) => x.id === f)) out.push({ id: f, what, ...(copy ? { copy } : {}) });
  };
  for (const a of attachments) add("receipt", a.driveFileId, a.driveLink);
  for (const rows of [s.expenses, s.guideExpenses]) {
    if (!Array.isArray(rows)) continue;
    for (const e of rows as { receiptFileId?: string | null; receiptUrl?: string | null }[]) add("receipt", e?.receiptFileId, e?.receiptUrl);
  }
  for (const a of advances) { add("ADV slip", a.slipFileId, a.slipUrl); add("ADV voucher", a.voucherFileId, a.voucherUrl); }
  for (const r of [...returns, ...receipts]) add("RTN slip", r.slipFileId, r.slipUrl);
  for (const c of certificates) add("CERT", c.jobCopyFileId);
  add("guide pay slip", null, tour?.eslipUrl, true);
  for (const x of (Array.isArray(tour?.slips) ? tour!.slips : []) as { url?: string | null }[]) add("guide pay slip", null, x?.url, true);
  for (const j of payJobs) {
    if (j.payment.status === "REVERSED") continue;
    add("guide pay slip", null, j.payment.slipUrl, true);
    for (const t of j.payment.transfers) add("guide pay slip", null, t.slipUrl, true);
  }
  for (const d of docs) add("guide pay slip", null, d.slipUrl, true);
  return out;
}

/** File everything of one job in its folder. One file's failure never stops the next. */
export async function organizeJob(db: Db, sheetId: string, deps: OrganizeDeps, actor: { actorId: string; actorRole: string }): Promise<JobResult | null> {
  const { drive } = deps;
  const s = await db.jobSheet.findUnique({ where: { id: sheetId } });
  if (!s?.ref || cancelled(s.status) || s.date > deps.today) return null;
  const ref = s.ref;
  const path = jobFolderPath({ ref, date: s.date })!;
  const home = sharedDriveFor(path) ? "shared" as const : "my" as const;
  const items: Filed[] = [];
  const attempt = async (what: string, name: string, f: () => Promise<Filed>) => {
    try { items.push(await f()); } catch (e) { items.push({ what, name, result: "failed", why: String((e as Error)?.message ?? e).slice(0, 160) }); }
  };

  const target = (await drive.folder(path, home, true))!;
  const month = (await drive.folder(path.slice(0, -1), home, true))!;
  let here = await drive.list(target);
  let loose = await drive.list(month);

  // 1. The job sheet in full, as the database has it now.
  const guide = await db.user.findUnique({ where: { guideId: s.guideId }, select: { fullName: true, displayName: true } });
  const sheetName = jobSheetDriveName({ ref, guideName: guide?.fullName || guide?.displayName || s.guideId, date: s.date, guideId: s.guideId, slotIdx: s.slotIdx });
  const doc = [...here, ...loose].find((f) => f.name === sheetName);
  if (!doc?.modifiedTime || new Date(doc.modifiedTime) < s.updatedAt) {
    await attempt("job sheet", sheetName, async () => {
      const link = await (deps.saveSheet ?? realSaveSheet)(s.guideId, s.date, s.slotIdx);
      return link ? { what: "job sheet", name: sheetName, result: "written" } : { what: "job sheet", name: sheetName, result: "failed", why: "the job sheet could not be saved to Drive" };
    });
    here = await drive.list(target);
    loose = await drive.list(month);
  }

  // 2. Loose files in the month folder named after this job alone ("<Job No.> — …"; a slip for
  //    several jobs is "<Job No.> (+2 jobs) — …" and is left where it is).
  for (const f of loose.filter((x) => x.name.startsWith(`${ref} — `))) {
    await attempt("job sheet folder file", f.name, async () => {
      await drive.move(f.id, [month], target);
      here.push(f);
      return { what: "month folder file", name: f.name, result: "moved" };
    });
  }

  // 3. Everything the database ties to the job.
  for (const w of await filesOfJob(db, { ...s, ref })) {
    await attempt(w.what, w.id, async () => {
      const f = await drive.get(w.id);
      if (!f || f.trashed) return { what: w.what, name: w.id, result: "missing", why: f ? "in the Drive bin" : "not found in Drive" };
      if (f.parents.includes(target)) return { what: w.what, name: f.name, result: "already" };
      if (f.place === "other") return { what: w.what, name: f.name, result: "failed", why: "outside the company Drive — left where it is" };
      const parentName = f.parents[0] ? (await drive.get(f.parents[0]))?.name ?? "" : "";
      const copy = w.copy || f.place !== home || JOB_NO.test(parentName);
      if (!copy) { await drive.move(f.id, f.parents, target); here.push(f); return { what: w.what, name: f.name, result: "moved" }; }
      if (here.some((x) => x.name === f.name)) return { what: w.what, name: f.name, result: "already" };
      const id = await drive.copy(f.id, f.name, target);
      here.push({ id, name: f.name });
      return { what: w.what, name: f.name, result: "copied" };
    });
  }

  // 4. The guide's receipt for the advance: a voucher filed before they confirmed is filed again.
  const confirmed = await db.guideAdvance.findMany({ where: { acknowledgedAt: { not: null }, reversedAt: null, OR: [{ jobNo: ref }, { jobNo: null, guideId: s.guideId, date: s.date, slotIdx: s.slotIdx }] }, select: { id: true, advanceNo: true, acknowledgedAt: true, voucherIssuedAt: true } });
  for (const a of confirmed) {
    if (a.voucherIssuedAt && a.voucherIssuedAt >= a.acknowledgedAt!) continue;
    await attempt("ADV voucher", a.advanceNo, async () => ((await (deps.issueVoucher ?? realIssueVoucher)(a.id))
      ? { what: "ADV voucher, confirmed by the guide", name: a.advanceNo, result: "written" }
      : { what: "ADV voucher", name: a.advanceNo, result: "failed", why: "the voucher could not be filed" }));
  }

  // 5. A certificate in force that never got its reading copy (filed before 6 Nov 2026).
  for (const c of await db.expenseCertificate.findMany({ where: { jobSheetId: s.id, status: "LINKED", jobCopyFileId: null, driveUrl: { not: null } } })) {
    await attempt("CERT", c.certificateNo, async () => {
      const pdf = await (deps.download ?? downloadDriveFile)(deps.refreshToken, c.driveUrl!);
      if (!pdf) return { what: "CERT", name: c.certificateNo, result: "missing", why: "the filed certificate could not be read" };
      await (deps.copyCertificate ?? realCopyCertificate)(c, new Uint8Array(Buffer.from(pdf.base64, "base64")));
      const done = await db.expenseCertificate.findUnique({ where: { id: c.id }, select: { jobCopyFileId: true } });
      return done?.jobCopyFileId ? { what: "CERT", name: c.certificateNo, result: "copied" } : { what: "CERT", name: c.certificateNo, result: "failed", why: "the copy could not be saved" };
    });
  }

  await (deps.audit ?? realAudit)({ ...actor, action: "jobsheet.drive_organized", entityType: "JobSheet", entityId: s.id, detail: { ref, items: items.filter((i) => i.result !== "already") } });
  return { ref, date: s.date, items };
}
