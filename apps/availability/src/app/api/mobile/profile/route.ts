import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { authenticateMobile } from "@/lib/mobile-auth";
import { audit } from "@/lib/audit";
import { guideProfileStatus, PROFILE_STATUS_SELECT } from "@/lib/profile";

// GET — what FolkOPS holds about the token's guide, for the app's Profile screen.
//
// The screen used to state "Licence: Verified" and "Bank details: On file" as
// fixed text, which said nothing about the account in front of it. These are the
// real values.
//
// The bank account number is masked to its last four digits: enough for a guide to
// recognise which account they are paid into, without a full account number
// sitting in the app.
export async function GET(req: Request) {
  const a = await authenticateMobile(req);
  if (!a.ok) return NextResponse.json({ error: a.error }, { status: a.status });

  const u = await prisma.user.findUnique({
    where: { guideId: a.user.guideId },
    select: { guideId: true, displayName: true, fullName: true, email: true, phone: true, licenseNo: true, bankName: true, bankAccountNo: true, bankAccountName: true, ...PROFILE_STATUS_SELECT },
  });
  if (!u) return NextResponse.json({ error: "not-found" }, { status: 404 });

  const accountNo = decrypt(u.bankAccountNo) ?? "";
  const status = guideProfileStatus(u as Record<string, unknown>);

  return NextResponse.json({
    guideId: u.guideId,
    displayName: u.displayName,
    fullName: u.fullName,
    email: u.email,
    phone: u.phone,
    // The licence number as recorded. FolkOPS holds no expiry date for it, so the
    // app must not imply one.
    licenseNo: u.licenseNo,
    bank: {
      name: decrypt(u.bankName),
      accountName: decrypt(u.bankAccountName),
      last4: accountNo ? accountNo.replace(/\D/g, "").slice(-4) : null,
    },
    // What still has to be filled in — the same gate that refuses a save on
    // /api/mobile/availability, so the app can say exactly what is missing.
    // `fields` carries the keys, so the Thai app names them in Thai.
    profile: status,
  });
}

// PATCH { displayName } — the guide changes their nickname from the app.
//
// Only the nickname. fullName is the name on the guide's ID card, printed on job
// orders and pay slips: the app can never change it, so asking to is refused
// outright rather than ignored. Answers with the nickname as saved.
export async function PATCH(req: Request) {
  const a = await authenticateMobile(req);
  if (!a.ok) return NextResponse.json({ error: a.error }, { status: a.status });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (body && "fullName" in body) return NextResponse.json({ error: "fullname-locked" }, { status: 403 });
  const parsed = z.object({ displayName: z.string().trim().min(1).max(60) }).strict().safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "bad-body" }, { status: 400 });

  const u = await prisma.user.update({
    where: { guideId: a.user.guideId },
    data: { displayName: parsed.data.displayName },
    select: { displayName: true },
  });
  await audit({ actorId: a.user.id, actorRole: a.user.role, action: "profile.nickname-updated", entityType: "User", entityId: a.user.id, detail: { via: "mobile" } });
  return NextResponse.json({ ok: true, displayName: u.displayName });
}
