// A meal row marked "From company advance" while the job's advance only allows entrance
// tickets (owner, 24 Dec 2026: a food tour whose advance was recorded as a ticket advance).
// The red warning on the row now carries the fix — a button that allows the row's category on
// the advance — so nobody has to find Edit on the advance card further down.
//
// Proves, in a real browser against a real server and database:
//   1. choosing "From company advance" on the meal row shows the warning and the button
//   2. the button allows meals on the advance (saved, with a history entry), and the warning goes
//   3. Save then keeps the row as paid from the advance
//   4. the advance panel's heading names what the advance covers (no longer "Entrance tickets" only)
//   5. a new advance on a food tour has Meals ticked from the start
//   6. at phone width (390px) the page does not scroll sideways
//
// Run after `next build`:  node scripts/e2e/advance-allow-category.mjs
// Needs DATABASE_URL (a THROWAWAY database — it truncates), the managed browser and
// AUTH_SECRET.
//
// All data invented — this repo is public.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const appDir = fileURLToPath(new URL("../..", import.meta.url));
const url = process.env.DATABASE_URL ?? "";
if (!url || (/railway|amazonaws|supabase|\.com\b/i.test(url) && !/test/i.test(url))) {
  console.error("refusing to run: DATABASE_URL must be a throwaway test database (this truncates tables)");
  process.exit(2);
}
const PORT = Number(process.env.E2E_PORT ?? 3985);
const BASE = `http://localhost:${PORT}`;
const SHOTS = (process.env.E2E_SCREEN_DIR ?? "").trim();
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const OUTBOUND = join(appDir, ".e2e-outbound.log");
writeFileSync(OUTBOUND, "");
const PASSWORD = "e2e-password-not-real-1";

const prisma = new PrismaClient();
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };

function browserPath() {
  const root = join(appDir, ".browser-cache", "chrome-headless-shell");
  for (const build of readdirSync(root)) for (const dir of readdirSync(join(root, build))) {
    const exe = join(root, build, dir, "chrome-headless-shell");
    if (existsSync(exe)) return exe;
  }
  throw new Error("managed browser not installed — npm run browser:install");
}

// ── data ─────────────────────────────────────────────────────────────────────
const G = "G-983";
const DATE = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
const SLOT = 7; // 18:30 — a food tour
const FOOD = "T-009";
async function seed() {
  const tables = ["AuditLog", "Notification", "GuideAdvanceEntry", "GuideAdvanceReturn", "GuideAdvanceReceipt", "GuideAdvance", "TourReport", "TourPayment", "JobSheet", "Booking", "Assignment", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: FOOD, name: "Example Night Food Walk", time: "18:30", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  await prisma.user.create({ data: { email: "g983@example.test", displayName: "Guide Example", fullName: "Guide Example", guideId: G, role: "GUIDE", state: "ACTIVE", passwordHash: hash } });
  const admin = await prisma.user.create({ data: { email: "admin983@example.test", displayName: "Admin Example", fullName: "Admin Example", role: "ADMIN", state: "ACTIVE", passwordHash: hash } });
  await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: SLOT, tourId: FOOD, pax: 1 } });
  const sheet = await prisma.jobSheet.create({ data: { ref: "FOLK-TEST-MEAL-01", guideId: G, date: DATE, slotIdx: SLOT, tourId: FOOD, status: "Confirmed", bookings: [], guideFee: { price: 900, time: 1, whtPct: 3 },
    expenses: [{ description: "Food (example)", expenseType: "meal", price: 800, pax: 1, paidBy: "guide", paidBySource: "guide" }] } });
  const adv = await prisma.guideAdvance.create({ data: { guideId: G, date: DATE, slotIdx: SLOT, amount: 1000, paidAt: new Date(), method: "bank", txRef: "TX-E2E-MEAL", advanceNo: "FOLK-ADV-209912-901", advanceDate: DATE, amountSatang: 100000, accountingPeriod: DATE.slice(0, 7), jobNo: sheet.ref, allowedCategories: ["entrance"], purpose: "Ticket advance" } });
  return { admin, sheet, adv };
}

async function startServer() {
  const nextBin = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, ["--require", join(appDir, "scripts/e2e/outbound-guard.cjs"), nextBin, "start", "-p", String(PORT)], {
    cwd: appDir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OUTBOUND_LOG: OUTBOUND, AUTH_TRUST_HOST: "true", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: process.env.AUTH_SECRET || "e2e-only-not-a-real-secret-0123456789", ADVANCE_WRITES_FROZEN: "", PEAK_ADVANCE_AUTO_SYNC: "" },
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return child; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  child.kill();
  throw new Error(`server did not start:\n${log.slice(-2000)}`);
}

async function sessionCookie(email) {
  const c = await fetch(`${BASE}/api/auth/csrf`);
  const jar = (c.headers.getSetCookie?.() ?? []).map((s) => s.split(";")[0]);
  const { csrfToken } = await c.json();
  const r = await fetch(`${BASE}/api/auth/callback/credentials`, { method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar.join("; ") },
    body: new URLSearchParams({ csrfToken, email, password: PASSWORD, json: "true" }) });
  const session = [...jar, ...(r.headers.getSetCookie?.() ?? []).map((s) => s.split(";")[0])].find((s) => /session-token=/.test(s));
  if (!session) throw new Error(`could not sign in as ${email} (${r.status})`);
  const at = session.indexOf("=");
  return { name: session.slice(0, at), value: session.slice(at + 1), domain: "localhost", path: "/" };
}

// ── the test ─────────────────────────────────────────────────────────────────
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const overflowOf = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const SHEET = `${BASE}/job-sheet?guideId=${G}&date=${DATE}&slotIdx=${SLOT}`;
const setPayer = (page, i, v) => page.evaluate((i, v) => { const s = [...document.querySelectorAll(".js-payer-select")][i]; s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }, i, v);
const clickSave = (page) => page.evaluate(() => { const b = [...document.querySelectorAll(".js-bar button")].find((x) => x.innerText.trim() === "Save"); b && b.click(); });
const data = await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 1400 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.setCookie(await sessionCookie("admin983@example.test"));
  await page.goto(SHEET, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-payer-select", { timeout: 20000 });

  await setPayer(page, 0, "advance");
  await page.waitForSelector(".js-advance-not-allowed", { timeout: 5000 }).catch(() => null);
  const btn = await page.$eval(".js-advance-allow-category", (b) => b.innerText.trim()).catch(() => "");
  check("1 · the meal row's warning carries a button to allow meals on the advance", /FOLK-ADV-209912-901/.test(btn) && /ค่าอาหาร/.test(btn), btn);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "allow-category-before.png") });

  await page.click(".js-advance-allow-category");
  await page.waitForFunction(() => !document.querySelector(".js-advance-not-allowed"), { timeout: 8000 }).catch(() => null);
  const adv = await prisma.guideAdvance.findUnique({ where: { id: data.adv.id } });
  const hist = await prisma.auditLog.count({ where: { action: "advance.categories_changed", entityId: data.adv.id } });
  const gone = (await page.$(".js-advance-not-allowed")) === null;
  const payerKept = await page.$eval(".js-payer-select", (s) => s.value);
  check("2 · pressing it allows meals (with a history entry) and the warning goes; the row keeps its new payer", JSON.stringify(adv?.allowedCategories) === JSON.stringify(["entrance", "meal"]) && hist === 1 && gone && payerKept === "advance", JSON.stringify({ cats: adv?.allowedCategories, hist, gone, payerKept }));

  await clickSave(page); await pause(2500);
  const row = (await prisma.jobSheet.findUnique({ where: { id: data.sheet.id } }))?.expenses?.[0];
  check("3 · Save keeps the meal row as paid from the advance", row?.paidBy === "advance" && row?.paidBySource === "operator", JSON.stringify(row));

  await page.goto(SHEET, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-payer-select", { timeout: 20000 });
  const title = await page.$eval(".js-review-adv-title", (h) => h.innerText).catch(() => "");
  check("4 · the advance panel's heading names what it covers", /Meals/.test(title) && /ค่าอาหาร/.test(title), title);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "allow-category-after.png") });

  await page.click(".js-advance-summary .js-advance-record").catch(() => null);
  await page.waitForSelector(".js-create-cat", { timeout: 5000 }).catch(() => null);
  const ticked = await page.$$eval(".js-create-cat", (xs) => xs.filter((x) => x.checked).map((x) => x.value));
  check("5 · a new advance on a food tour has Meals ticked from the start", ticked.includes("meal"), JSON.stringify(ticked));

  await page.setViewport({ width: 390, height: 844 });
  await pause(400);
  const o = await overflowOf(page);
  check("6 · at 390px the job sheet has no sideways scroll", o <= 0, `overflow ${o}px`);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "allow-category-phone.png"), fullPage: true });
  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 300));
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nadvance allow-category e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
