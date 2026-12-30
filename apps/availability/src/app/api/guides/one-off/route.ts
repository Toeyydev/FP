import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { isOps } from "@/lib/roles";
import { audit } from "@/lib/audit";
import { externalGuideEmail, nextGuideId } from "@/lib/tour-handover";

export const dynamic = "force-dynamic";

// POST { fullName, phone? } — an outside ("ขาจร") guide who ran a whole tour and was never
// in FolkOPS, typed in from Record who guided. Same kind of account a handover makes
// (api/tour-handover): a guide number, no login, never offered work. Tax ID, bank and the
// PEAK contact are filled in later, when they are paid. Operators only; nobody is notified.
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!isOps(session?.user?.role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ fullName: z.string().trim().min(2).max(160), phone: z.string().trim().max(40).optional() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body", reasons: ["Enter the guide's full name"] }, { status: 400 });
  const { fullName, phone } = parsed.data;

  // Two operators at once can pick the same next number; the unique index refuses the
  // second, so try the next one.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const last = await prisma.user.findFirst({ where: { guideId: { startsWith: "G-" } }, orderBy: { guideId: "desc" }, select: { guideId: true } });
      const guideId = nextGuideId(last?.guideId);
      const u = await prisma.user.create({
        data: { guideId, role: "GUIDE", state: "ACTIVE", external: true, offerBlocked: true, email: externalGuideEmail(guideId), displayName: fullName, fullName, phone: phone || null },
        select: { id: true },
      });
      await audit({ actorId: session!.user!.id ?? null, actorRole: session!.user!.role ?? null, action: "guide.external_created", entityType: "User", entityId: u.id, detail: { guideId, from: "record-who-guided" } });
      return NextResponse.json({ ok: true, guideId, name: fullName });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
      throw e;
    }
  }
  return NextResponse.json({ error: "busy", reasons: ["Could not assign a guide number — try again"] }, { status: 409 });
}
