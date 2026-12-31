import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { PRIVATE_TOURS, FOOD_ROUNDS } from "../src/lib/bookings";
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
];

async function main() {
  const adminEmail = (process.env.ADMIN_EMAIL || "admin@folkpath.local").toLowerCase();
  const adminPw = process.env.ADMIN_PASSWORD || "folkpath";

  for (const [id, name, time] of TOURS) {
    await prisma.tour.upsert({ where: { id }, create: { id, name, time }, update: { name, time } });
  }

  // The private combined tour, one code per round (lib/bookings tourForKind). Created once with the
  // combined tour's meeting point and details; an operator's edits on the Tours page are kept.
  const base = await prisma.tour.findUnique({ where: { id: "T-001" } });
  for (const [id, time] of PRIVATE_TOURS) {
    await prisma.tour.upsert({ where: { id }, update: {}, create: {
      id, name: "Private · Wat Phra Kaew & Grand Palace, Wat Pho & Wat Arun", time, durationMin: base?.durationMin ?? 240,
      meetingPoint: base?.meetingPoint ?? null, itinerary: base?.itinerary ?? null, bring: base?.bring ?? null,
    } });
  }

  // The food tour's rounds on the hour and its private codes, one per round (lib/bookings
  // FOOD_ROUNDS). Created once with the food tour's meeting point and details; an operator's
  // edits on the Tours page are kept. T-007/T-008/T-009 are in TOURS above.
  const food = await prisma.tour.findUnique({ where: { id: "T-007" } });
  const foodDetails = { durationMin: food?.durationMin ?? 180, meetingPoint: food?.meetingPoint ?? null, meetingLat: food?.meetingLat ?? null, meetingLng: food?.meetingLng ?? null, meetingRadiusM: food?.meetingRadiusM ?? null, itinerary: food?.itinerary ?? null, bring: food?.bring ?? null };
  for (const [time, join, own] of FOOD_ROUNDS) {
    if (!TOURS.some(([id]) => id === join)) await prisma.tour.upsert({ where: { id: join }, update: {}, create: { id: join, name: "Eat Like a Local — China Town", time, ...foodDetails } });
    await prisma.tour.upsert({ where: { id: own }, update: {}, create: { id: own, name: "Private · Eat Like a Local — China Town", time, ...foodDetails } });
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
  console.log(`\nEnsured admin + ${TOURS.length + PRIVATE_TOURS.length + FOOD_ROUNDS.length * 2 - 3} tours. No guides pre-seeded — guides self sign-up.`);
  console.log(`ADMIN login:  ${adminEmail}  (password = ADMIN_PASSWORD env)\n`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
