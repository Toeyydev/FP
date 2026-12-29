import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateMobile } from "@/lib/mobile-auth";
import { rateLimit } from "@/lib/rate-limit";
import { checkInTicket, scanAutoCheckin, undoCheckIn } from "@/lib/ticket-checkin";

// POST { date, slotIdx, text, method, presentPax? } — FolkOPS Mobile checks a guest in on the
// guide's own open job: `text` is what the camera read from the guest's ticket ("scan"), what
// the guide typed ("typed"), or the booking number of the row they ticked ("manual"). The
// token alone decides whose job it is. The answer says what to show: checked in (green),
// confirm how many came, already checked in (orange, with the first time), not this guide's
// (red, no details), cancelled, or not recognised — see lib/ticket-checkin.
//
// POST { date, slotIdx, bookingNo, undo: true } — untick a guest checked in by mistake.
//
// SCAN_AUTO_CHECKIN=1 lets a one-guest ticket check in on the first read. Until real
// GetYourGuide and Viator tickets have been read, it stays off and every scan asks the guide
// to confirm.

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const body = z.union([
  z.object({ date: day, slotIdx: z.number().int().min(0), bookingNo: z.string().trim().min(1).max(100), undo: z.literal(true) }).strict(),
  z.object({ date: day, slotIdx: z.number().int().min(0), text: z.string().trim().min(1).max(500), method: z.enum(["scan", "typed", "manual"]), presentPax: z.number().int().min(1).max(100).optional() }).strict(),
]);

export async function POST(req: Request) {
  const a = await authenticateMobile(req);
  if (!a.ok) return NextResponse.json({ error: a.error }, { status: a.status });
  // A guide working through a queue of guests, not a script trying every number.
  if (!rateLimit(`guest-checkin:${a.user.id}`, 200, 10 * 60_000).ok) return NextResponse.json({ error: "busy" }, { status: 429 });

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  const who = { guideId: a.user.guideId, actorId: a.user.id, actorRole: a.user.role };
  const noStore = { headers: { "Cache-Control": "no-store" } };

  if ("undo" in parsed.data) {
    const r = await undoCheckIn({ ...who, date: parsed.data.date, slotIdx: parsed.data.slotIdx, bookingNo: parsed.data.bookingNo });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    return NextResponse.json({ ok: true, arrivedAt: null }, noStore);
  }
  const r = await checkInTicket({ ...who, guideName: a.user.displayName, ...parsed.data, auto: scanAutoCheckin() });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, auto: scanAutoCheckin(), ...r.answer }, noStore);
}
