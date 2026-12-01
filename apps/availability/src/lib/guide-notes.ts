// Everything a guide wrote about one job, in one place for the office (owner, 2 Dec 2026).
//
// A guide writes in several places, and each landed somewhere else: the end-of-tour report's
// comments only on the Tour Log, the expense report's note inside a cross-check box that no
// longer shows for the fixed Water / Bus / Ferry report, a cancel request in a bell message, a
// return's note on Payments → Advances, a "no receipt" reason on its row. Things the office has
// to act on (a guide sold an upgrade on the spot and took cash) were easy to miss. This gathers
// them for the job sheet, each with where it came from and when.
//
// "Read" is the office's tick, kept in the audit log (who and when), per note. A note is keyed
// by where it came from AND what it says, so a note the guide changes reads as new again.
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

export type GuideNoteSource = "TOUR_REPORT" | "EXPENSE_REPORT" | "CANCEL_REQUEST" | "ADVANCE_RETURN" | "NO_RECEIPT";
export type GuideNote = { key: string; source: GuideNoteSource; label: string; at: string | null; text: string; read: { by: string | null; at: string } | null };

export const GUIDE_NOTE_READ = "jobsheet.guide_note_read";
export const GUIDE_NOTE_UNREAD = "jobsheet.guide_note_unread";

type Db = PrismaClient | Prisma.TransactionClient;
type Job = { guideId: string; date: string; slotIdx: number };

const tag = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const keyOf = (source: GuideNoteSource, id: string, text: string) => `${source}:${id}:${tag(text)}`;
const clean = (s: unknown) => (typeof s === "string" ? s.trim() : "");

/** The guide's notes on this job, oldest first, each with whether the office has read it. */
export async function guideNotesFor(db: Db, job: Job): Promise<GuideNote[]> {
  const sheet = await db.jobSheet.findUnique({ where: { guideId_date_slotIdx: job }, select: { id: true, expenses: true, guideExpensesNote: true, guideExpensesAt: true } });
  const [report, cancels, advances] = await Promise.all([
    db.tourReport.findUnique({ where: { guideId_date_slotIdx: job }, select: { id: true, comments: true, submittedAt: true } }),
    db.auditLog.findMany({ where: { action: "tour.cancel_requested", detail: { path: ["guideId"], equals: job.guideId } }, orderBy: { createdAt: "asc" }, select: { id: true, detail: true, createdAt: true } }),
    db.guideAdvance.findMany({ where: { ...job }, select: { id: true } }),
  ]);
  const receipts = await db.guideAdvanceReceipt.findMany({
    where: { guideId: job.guideId, claimedById: { not: null }, OR: [...(sheet ? [{ jobSheetId: sheet.id }] : []), ...(advances.length ? [{ advanceId: { in: advances.map((a) => a.id) } }] : [])] },
    orderBy: { createdAt: "asc" }, select: { id: true, receiptNo: true, note: true, claimedAt: true, createdAt: true },
  }).catch(() => []);

  const notes: Omit<GuideNote, "read">[] = [];
  const comments = clean(report?.comments);
  if (report && comments) notes.push({ key: keyOf("TOUR_REPORT", report.id, comments), source: "TOUR_REPORT", label: "รายงานจบทัวร์", at: report.submittedAt.toISOString(), text: comments });
  const expNote = clean(sheet?.guideExpensesNote);
  if (sheet && expNote) notes.push({ key: keyOf("EXPENSE_REPORT", sheet.id, expNote), source: "EXPENSE_REPORT", label: "หมายเหตุตอนส่งค่าใช้จ่าย", at: sheet.guideExpensesAt?.toISOString() ?? null, text: expNote });
  for (const c of cancels) {
    const d = (c.detail ?? {}) as { date?: string; slotIdx?: number; reason?: string };
    const reason = clean(d.reason);
    if (d.date !== job.date || d.slotIdx !== job.slotIdx || !reason) continue;
    notes.push({ key: keyOf("CANCEL_REQUEST", c.id, reason), source: "CANCEL_REQUEST", label: "ขอยกเลิกงาน", at: c.createdAt.toISOString(), text: reason });
  }
  for (const r of receipts) {
    const note = clean(r.note);
    if (note) notes.push({ key: keyOf("ADVANCE_RETURN", r.id, note), source: "ADVANCE_RETURN", label: `แจ้งคืนเงิน ADV · ${r.receiptNo}`, at: (r.claimedAt ?? r.createdAt).toISOString(), text: note });
  }
  ((sheet?.expenses as unknown as { rowId?: string; description?: string; receiptUrl?: string | null; receiptFileId?: string | null; noReceipt?: { reason?: string; role?: string | null; at?: string } | null }[] | null) ?? []).forEach((row, i) => {
    const n = row?.noReceipt;
    const reason = clean(n?.reason);
    if (!reason || n?.role !== "GUIDE" || clean(row.receiptUrl) || clean(row.receiptFileId)) return;
    notes.push({ key: keyOf("NO_RECEIPT", row.rowId ?? `row${i}`, reason), source: "NO_RECEIPT", label: `ไม่มีใบเสร็จ · ${clean(row.description) || `row ${i + 1}`}`, at: n?.at ?? null, text: reason });
  });
  notes.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));

  const reads = sheet && notes.length
    ? await db.auditLog.findMany({ where: { entityType: "JobSheet", entityId: sheet.id, action: { in: [GUIDE_NOTE_READ, GUIDE_NOTE_UNREAD] } }, orderBy: { createdAt: "asc" }, select: { action: true, actorId: true, detail: true, createdAt: true } })
    : [];
  const state = new Map<string, GuideNote["read"]>();
  for (const r of reads) {
    const key = (r.detail as { key?: string } | null)?.key;
    if (key) state.set(key, r.action === GUIDE_NOTE_READ ? { by: r.actorId, at: r.createdAt.toISOString() } : null);
  }
  return notes.map((n) => ({ ...n, read: state.get(n.key) ?? null }));
}
