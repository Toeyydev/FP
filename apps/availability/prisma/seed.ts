import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { seedUpsellProducts } from "../src/lib/upsell/catalog";

const prisma = new PrismaClient();

const TOURS: [string, string, string][] = [
  ["T-001", "Wat Phra Kaew & Grand Palace, Wat Pho & Wat Arun", "08.30 AM"],
  ["T-002", "Wat Phra Kaew & Grand Palace, Wat Pho & Wat Arun", "13.30 PM"],
  ["T-003", "Wat Pho & Wat Arun Guided Tour", "10.00 AM"],
  ["T-004", "Wat Pho & Wat Arun Guided Tour", "15.00 PM"],
  ["T-005", "Wat Phrakaew & Grand Palace", "14.00 PM"],
  ["T-006", "Wat Pho Evening Visit with Temple Cats", "17.30 PM"],
  ["T-007", "Eat Like a Local — China Town", "16.30 PM"],
  ["T-008", "Eat Like a Local — China Town", "17.30 PM"],
  ["T-009", "Eat Like a Local — China Town", "18.30 PM"],
  // The combined tour's Private rate (owner, 2026-12-23): its own tour, so the job sheet
  // carries its own name even at the shared tour's times (lib/bookings rateAwareTourId).
  ["T-010", "Private · Grand Palace, Wat Pho & Wat Arun", "08.30 AM"],
  ["T-011", "Private · Grand Palace, Wat Pho & Wat Arun", "13.30 PM"],
];
// A new Private tour starts with the shared tour's meeting point and notes (same route,
// same times). Not "included": the shared tour's includes the tickets, Private does not.
// Copied once, on create: an operator's later edits on Tours are never reset.
const COPY_ON_CREATE: Record<string, string> = { "T-010": "T-001", "T-011": "T-002" };

async function main() {
  const adminEmail = (process.env.ADMIN_EMAIL || "admin@folkpath.local").toLowerCase();
  const adminPw = process.env.ADMIN_PASSWORD || "folkpath";

  for (const [id, name, time] of TOURS) {
    const from = COPY_ON_CREATE[id] && !(await prisma.tour.findUnique({ where: { id } }))
      ? await prisma.tour.findUnique({ where: { id: COPY_ON_CREATE[id] }, select: { meetingPoint: true, meetingLat: true, meetingLng: true, meetingRadiusM: true, itinerary: true, bring: true, durationMin: true } })
      : null;
    await prisma.tour.upsert({ where: { id }, create: { id, name, time, ...(from ?? {}) }, update: { name, time } });
  }

  // Bootstrap admin (active). The seed runs on every deploy (preDeployCommand), so the
  // update MUST NOT reset the password — otherwise a deploy silently reverts an admin
  // password changed in the app back to ADMIN_PASSWORD. Set the hash only on first
  // create; on an existing admin just keep the account ADMIN + ACTIVE.
  await prisma.user.upsert({
    where: { email: adminEmail },
    create: { email: adminEmail, displayName: "Folkpath Admin", role: "ADMIN", state: "ACTIVE", passwordHash: bcrypt.hashSync(adminPw, 10) },
    update: { role: "ADMIN", state: "ACTIVE" },
  });

  // Tour Upsell products: created once, inactive, with a draft tax profile. A product that
  // already exists is never touched, so an admin's edits survive the next deploy. Every
  // upsell switch is off, so none of them sells anything (lib/upsell/flags).
  const bangkokToday = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const upsell = await seedUpsellProducts(prisma, bangkokToday);
  if (upsell.length) console.log(`Created upsell products (inactive): ${upsell.join(", ")}`);

  // No guide records are pre-seeded. Each guide self-registers (free-flow sign-up
  // → operator approval mints a new G-xxx) and fills in their own details. This
  // seed never deletes or alters guides that already exist in the database.
  console.log(`\nEnsured admin + ${TOURS.length} tours. No guides pre-seeded — guides self sign-up.`);
  console.log(`ADMIN login:  ${adminEmail}  (password = ADMIN_PASSWORD env)\n`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
