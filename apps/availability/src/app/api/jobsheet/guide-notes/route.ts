import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { isOps } from "@/lib/roles";
import { GUIDE_NOTE_READ, GUIDE_NOTE_UNREAD, guideNotesFor } from "@/lib/guide-notes";

// The guide's notes on one job, for the office (lib/guide-notes).
//   GET  ?guideId&date&slotIdx                          → { notes }
//   POST { guideId, date, slotIdx, key, read: boolean } → ticks one note read (or not), audited

const jobZ = z.object({ guideId: z.string().min(1).max(20), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotIdx: z.coerce.number().int().min(0).max(20) });

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!isOps(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const p = req.nextUrl.searchParams;
  const job = jobZ.safeParse({ guideId: p.get("guideId"), date: p.get("date"), slotIdx: p.get("slotIdx") });
  if (!job.success) return NextResponse.json({ error: "bad-query" }, { status: 400 });
  return NextResponse.json({ notes: await guideNotesFor(prisma, job.data) });
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!isOps(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = jobZ.extend({ key: z.string().min(1).max(200), read: z.boolean() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { key, read, ...job } = parsed.data;
  const sheet = await prisma.jobSheet.findUnique({ where: { guideId_date_slotIdx: job }, select: { id: true, ref: true } });
  if (!sheet) return NextResponse.json({ error: "no-sheet", hint: "Save the job sheet first." }, { status: 404 });
  // Only a note the guide really wrote on this job, as it reads now.
  const notes = await guideNotesFor(prisma, job);
  if (!notes.some((n) => n.key === key)) return NextResponse.json({ error: "no-note", hint: "That note has changed or is gone — reload the job sheet." }, { status: 409 });
  await prisma.auditLog.create({ data: { actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null, action: read ? GUIDE_NOTE_READ : GUIDE_NOTE_UNREAD, entityType: "JobSheet", entityId: sheet.id, detail: { ref: sheet.ref, key } } });
  return NextResponse.json({ notes: await guideNotesFor(prisma, job) });
}
