import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { rateLimit } from "@/lib/rate-limit";
import { checkInTicket, scanAutoCheckin } from "@/lib/ticket-checkin";

// POST { date, slotIdx, text, method, presentPax? } — the guide, on their own open job sheet,
// checks a guest in from the ticket the camera read ("scan") or from what they typed
// ("typed"). The session decides whose job it is: there is no guideId to send, so a guide
// can never check in on another guide's job. The answer says what to show — checked in,
// confirm how many came, already checked in (with the first time), not on this tour (no
// details), cancelled, or not recognised (lib/ticket-checkin). The tick on the sheet stays
// with /api/jobsheet/arrived; both write the same Booking.arrivedAt.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const guideId = session.user.guideId ?? null;
  if (session.user.role !== "GUIDE" || !guideId) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  // A guide working through a queue of guests, not a script trying every number.
  if (!rateLimit(`guest-checkin:${session.user.id ?? guideId}`, 200, 10 * 60_000).ok) return NextResponse.json({ error: "busy" }, { status: 429 });

  const parsed = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotIdx: z.number().int().min(0),
    text: z.string().trim().min(1).max(500), method: z.enum(["scan", "typed"]),
    presentPax: z.number().int().min(1).max(100).optional(),
  }).strict().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });

  const r = await checkInTicket({ ...parsed.data, guideId, guideName: session.user.name ?? guideId, auto: scanAutoCheckin(), via: "web", actorId: session.user.id ?? null, actorRole: "GUIDE" });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, answer: r.answer }, { headers: { "Cache-Control": "no-store" } });
}
