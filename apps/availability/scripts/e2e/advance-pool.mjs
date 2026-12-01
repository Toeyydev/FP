// A job's ticket transfers as one pot, on the job sheet (owner, 1–2 Dec 2026), in a real browser.
//   Three transfers for one job (฿1,000 + ฿1,000 + ฿2,000), tickets ฿2,000 + ฿1,200 + ฿800.
//   No "Choose advance…" per row: each ticket row says it is taken from the job's advances
//   together; after Approve each row says which transfers paid for it — Grand Palace split
//   across the first two. Every transfer is used exactly. 1280 and 390 px, no sideways scroll.
// Run after `next build`:  node scripts/e2e/advance-pool.mjs   All data invented.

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
const PORT = Number(process.env.E2E_PORT ?? 3995);
const BASE = `http://localhost:${PORT}`;
const SHOTS = (process.env.E2E_SCREEN_DIR ?? "").trim();
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const OUTBOUND = join(appDir, ".e2e-outbound.log");
writeFileSync(OUTBOUND, "");
const PASSWORD = "e2e-password-not-real-1";
const AUTH_SECRET = process.env.AUTH_SECRET || "e2e-only-not-a-real-secret-0123456789";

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

const DATE = "2026-01-14"; // past: the tour has run, the sheet can be approved
const KEY = { guideId: "G-965", date: DATE, slotIdx: 2 };
const ADV = ["FOLK-ADV-202601-901", "FOLK-ADV-202601-902", "FOLK-ADV-202601-903"];

async function seed() {
  const tables = ["AuditLog", "Notification", "ServiceStatus", "AdvancePeakDocumentLink", "AdvancePeakSync", "GuideAdvanceEntry", "GuideAdvanceRefund", "GuideAdvanceReceipt", "GuideAdvanceReturn", "GuideAdvance",
    "ExpenseAttachment", "ExpenseCertificate", "TourPayment", "JobSheet", "Booking", "Assignment", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-905", name: "Old Town Temples", time: "13:30", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  await prisma.user.create({ data: { email: "g-965@example.test", displayName: "Guide Example", fullName: "Guide Example", guideId: "G-965", role: "GUIDE", state: "ACTIVE", passwordHash: hash } });
  const admin = await prisma.user.create({ data: { email: "admin-965@example.test", displayName: "Admin Example", fullName: "Admin Example", role: "ADMIN", state: "ACTIVE", passwordHash: hash } });
  await prisma.assignment.create({ data: { ...KEY, tourId: "T-905", pax: 4 } });
  await prisma.jobSheet.create({ data: { ref: "FOLK-BKK-POOL-01", ...KEY, tourId: "T-905", status: "Confirmed",
    bookings: [{ name: "Guest Example", bookingNo: "VIA-POOL-1", bookedPax: 4, actualPax: 4, tickets: "included", status: "" }],
    guideFee: { price: 1000, time: 1, whtPct: 3 },
    expenses: [
      { rowId: "r_gp", description: "Grand Palace", expenseType: "entrance", price: 500, pax: 4, paidBy: "advance", paidBySource: "operator", advancePool: true },
      { rowId: "r_wp", description: "Wat Pho", expenseType: "entrance", price: 300, pax: 4, paidBy: "advance", paidBySource: "operator", advancePool: true },
      { rowId: "r_wa", description: "Wat Arun", expenseType: "entrance", price: 200, pax: 4, paidBy: "advance", paidBySource: "operator", advancePool: true },
    ] } });
  const amounts = [1000, 1000, 2000];
  for (let i = 0; i < 3; i++) {
    await prisma.guideAdvance.create({ data: { ...KEY, amount: amounts[i], paidAt: new Date(`2026-01-1${i + 1}T03:00:00Z`), method: "bank", txRef: `TX-POOL-E2E-${i + 1}`, advanceNo: ADV[i], advanceDate: `2026-01-1${i + 1}`,
      amountSatang: amounts[i] * 100, accountingPeriod: "2026-01", jobNo: "FOLK-BKK-POOL-01", slipUrl: "https://example.test/slip", allowedCategories: ["entrance"], bankAccount: "sub-bank" } });
  }
  return { admin };
}

async function startServer() {
  const nextBin = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, ["--require", join(appDir, "scripts/e2e/outbound-guard.cjs"), nextBin, "start", "-p", String(PORT)], {
    cwd: appDir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OUTBOUND_LOG: OUTBOUND, AUTH_TRUST_HOST: "true", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET, ADVANCE_WRITES_FROZEN: "0", PEAK_ADVANCE_AUTO_SYNC: "0" },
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

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const data = await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const SHEET_URL = `${BASE}/job-sheet?guideId=${KEY.guideId}&date=${DATE}&slotIdx=${KEY.slotIdx}`;
const cookie = await sessionCookie(data.admin.email);
async function open(width) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900, isMobile: width < 500, hasTouch: width < 500 });
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.setCookie(cookie);
  await page.goto(SHEET_URL, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-payer-select", { timeout: 20000 }).catch(() => {});
  await pause(800);
  return { page, errors };
}
const flat = (s) => (s ?? "").replace(/\s+/g, " ").trim();
const pooledTexts = (page) => page.$$eval(".js-advance-pooled", (xs) => xs.map((x) => x.textContent.replace(/\s+/g, " ").trim()));

try {
  for (const width of [1280, 390]) {
    const { page, errors } = await open(width);
    const before = await pooledTexts(page);
    check(`${width}: each ticket row is taken from the job's advances together (฿4,000, 3 transfers)`, before.length === 3 && before.every((t) => /หักจาก ADV รวม ฿4,000\.00 \(3 ใบ\)/.test(t)), JSON.stringify(before));
    check(`${width}: no "Choose advance…" on any row`, (await page.$$(".js-advance-pick")).length === 0);
    check(`${width}: no sideways scroll`, (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
    check(`${width}: no page errors`, errors.length === 0, errors.join(" | ").slice(0, 200));
    await page.close();
  }
  // Approve (as the button does) — the settlement follows by itself.
  {
    const s = await prisma.jobSheet.findFirstOrThrow();
    const r = await fetch(`${BASE}/api/jobsheet/approve`, { method: "POST", headers: { "content-type": "application/json", cookie: `${cookie.name}=${cookie.value}` },
      body: JSON.stringify({ ...KEY, approve: true, reviewedUpdatedAt: s.updatedAt.toISOString() }) });
    const body = await r.json().catch(() => ({}));
    check("approve: every transfer settled exactly (1,000 · 1,000 · 2,000)", r.ok && JSON.stringify((body.advanceSettled ?? []).map((x) => [x.advanceNo, x.ok, x.amount])) === JSON.stringify([[ADV[0], true, 1000], [ADV[1], true, 1000], [ADV[2], true, 2000]]), JSON.stringify(body.advanceSettled ?? body).slice(0, 300));
  }
  for (const width of [1280, 390]) {
    const { page, errors } = await open(width);
    const after = await pooledTexts(page);
    check(`${width}: after Approve each row says which transfers paid it — Grand Palace split across the first two`,
      after[0] === `หักแล้ว: ${ADV[0]} ฿1,000.00 + ${ADV[1]} ฿1,000.00` && after[1] === `หักแล้ว: ${ADV[2]} ฿1,200.00` && after[2] === `หักแล้ว: ${ADV[2]} ฿800.00`, JSON.stringify(after));
    const sum = flat(await page.$eval(".js-advance-summary", (x) => x.innerText).catch(() => ""));
    check(`${width}: the advance line: given ฿4,000, used ฿4,000, nothing to return`, /Given ฿4,000\.00/.test(sum) && /Used ฿4,000\.00/.test(sum) && !/To return/.test(sum), sum.slice(0, 200));
    check(`${width}: no sideways scroll`, (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
    check(`${width}: no page errors`, errors.length === 0, errors.join(" | ").slice(0, 200));
    if (SHOTS) {
      await page.$eval(".js-advance-pooled", (x) => x.scrollIntoView({ block: "center" })).catch(() => {});
      await page.screenshot({ path: join(SHOTS, `advance-pool-${width}.png`) });
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nadvance pool e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
