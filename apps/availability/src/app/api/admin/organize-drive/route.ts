import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { isAdmin } from "@/lib/roles";
import { folkpathsDriveToken, googleDriveEnabled, googleDriveFiler } from "@/lib/google-drive";
import { jobsToOrganize, organizeJob } from "@/lib/drive-organize";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("job"), id: z.string().min(1).max(60) }),
]);

// POST — admin only (session AND database role). Files the Drive documents of past jobs in
// each job's own folder (lib/drive-organize).
//   { action: "list" }      the jobs, oldest first; changes nothing
//   { action: "job", id }   files one job; safe to repeat
export async function POST(req: NextRequest) {
  const session = await auth();
  const no = NextResponse.json({ error: "forbidden", reasons: ["Only an admin can organise the Drive folders"] }, { status: 403 });
  if (!isAdmin(session?.user?.role) || !session?.user?.id) return no;
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true, state: true } });
  if (me?.role !== "ADMIN" || me.state !== "ACTIVE") return no;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });
  if (parsed.data.action === "list") return NextResponse.json({ ok: true, jobs: await jobsToOrganize(prisma, today()) });

  if (!googleDriveEnabled) return NextResponse.json({ error: "not-configured", reasons: ["Google Drive is not set up"] }, { status: 400 });
  const refreshToken = await folkpathsDriveToken(session.user.id);
  if (!refreshToken) return NextResponse.json({ error: "not-connected", reasons: ["Connect the Folkpaths Google account first"] }, { status: 400 });
  try {
    const job = await organizeJob(prisma, parsed.data.id, { drive: googleDriveFiler(refreshToken), refreshToken, today: today() }, { actorId: session.user.id, actorRole: "ADMIN" });
    return job ? NextResponse.json({ ok: true, job }) : NextResponse.json({ error: "not-found", reasons: ["No such past job"] }, { status: 404 });
  } catch (e) {
    return NextResponse.json({ error: "drive-failed", reasons: [String((e as Error)?.message ?? e).slice(0, 200)] }, { status: 502 });
  }
}
