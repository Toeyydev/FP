import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { isOps } from "@/lib/roles";
import { rateLimit } from "@/lib/rate-limit";
import { lookupTicket } from "@/lib/ticket-lookup";

// POST { text, typed } — what a scanned ticket (or a typed number / name) says about a booking:
// the guest, and whether the guide asking has them (lib/ticket-scan). Reads only.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const role = session.user.role, guideId = session.user.guideId ?? null;
  if (!isOps(role) && !(role === "GUIDE" && guideId)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  // A person scanning a queue of guests, not a script walking through every name.
  if (!rateLimit(`scan:${session.user.id ?? guideId}`, 150, 10 * 60_000).ok) return NextResponse.json({ error: "busy" }, { status: 429 });
  const parsed = z.object({ text: z.string().trim().min(1).max(500), typed: z.boolean().optional() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });

  const answers = await lookupTicket({ text: parsed.data.text, typed: !!parsed.data.typed, viewerGuideId: isOps(role) ? null : guideId });
  return NextResponse.json({ answers }, { headers: { "Cache-Control": "no-store" } });
}
