import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { SLOT_TIMES } from "@/lib/slots";
import { guideSchedule } from "@/lib/guide-schedule";
import { expensesDueForGuide } from "@/lib/expenses-due";
import { sendPushToUser } from "@/lib/push";

// GET — the signed-in guide's upcoming confirmed tours (today onward), plus the
// finished ones still waiting for their expense report. The schedule deliberately
// hides past tours, which is why a guide could never see what they still owed; the
// app already fetches this on every load, so the reminder rides along.
export async function GET() {
  const session = await auth();
  const guideId = session?.user?.guideId;
  if (!guideId) return NextResponse.json({ items: [], expensesDue: [] });
  const [items, expensesDue] = await Promise.all([guideSchedule(guideId), expensesDueForGuide(guideId)]);
  return NextResponse.json({ items, expensesDue });
}

// POST { date, slotIdx, reason } — a guide ASKS the office to take them off a tour.
// Owner rule, 30 Nov 2026: a guide cannot cancel a job themselves, and must say why. Until then
// this deleted the assignment and the job sheet at once: a guide tapped "ยกเลิก" on the home
// card, pressed OK on an empty reason box, and a same-day tour with nine guests lost its guide
// three seconds before a ticket advance was recorded on it. Now nothing about the job changes
// here — every operator and admin gets the request with the reason, and an operator removes
// the guide on Jobs (the existing Remove, with its own checks) if they agree.
export async function POST(req: NextRequest) {
  const session = await auth();
  const guideId = session?.user?.guideId;
  if (!guideId) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotIdx: z.number().int().min(0), reason: z.string().max(300).optional() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const { date, slotIdx } = parsed.data;
  const reason = (parsed.data.reason ?? "").trim();
  if (reason.length < 3) return NextResponse.json({ error: "reason-required", hint: "Write why you need to cancel." }, { status: 400 });

  const a = await prisma.assignment.findUnique({ where: { guideId_date_slotIdx: { guideId, date, slotIdx } }, include: { tour: true } });
  if (!a) return NextResponse.json({ error: "not-found" }, { status: 404 });

  const ops = await prisma.user.findMany({ where: { role: { in: ["OPERATOR", "ADMIN"] }, state: "ACTIVE" }, select: { id: true } });
  const who = session!.user!.name ?? "";
  const msg = `🙋 ${guideId} ${who} ASKS TO CANCEL: ${a.tour?.name ?? a.tourId} · ${date} ${SLOT_TIMES[slotIdx] ?? ""}\nReason: ${reason}\nThe tour is still theirs. Call them; if you agree, remove them on Jobs and assign another guide.`;
  if (ops.length) {
    await prisma.notification.createMany({ data: ops.map((o) => ({ userId: o.id, kind: "cancel", message: msg })) });
    for (const o of ops) await sendPushToUser(o.id, { title: "Guide asks to cancel", body: msg, url: "/jobs", tag: `cancel-request-${date}-${slotIdx}-${guideId}` });
  }
  await audit({ actorId: session!.user!.id ?? null, action: "tour.cancel_requested", entityType: "Assignment", entityId: a.id, detail: { guideId, date, slotIdx, reason } });

  return NextResponse.json({ ok: true, requested: true });
}
