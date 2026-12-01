// Ticket money still to send, on the job sheet (owner, 1 Dec 2026), in a real browser.
//   A booking with tickets included arrives after the ticket advance went out. The ticket rows
//   follow the ticket-included guests, the advance line says "ต้องโอนเพิ่ม ฿…", and
//   + Record advance opens with that amount filled in. Nothing shows once the transfers cover
//   the tickets. Works at 1280 and 390 px, no sideways scroll.
// Run after `next build`:  node scripts/e2e/ticket-topup.mjs   All data invented.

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
const PORT = Number(process.env.E2E_PORT ?? 3994);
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

const DATE = new Date(Date.now() + 4 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const KEY = { guideId: "G-964", date: DATE, slotIdx: 2 };
let advN = 0;
const addAdvance = (amount) => { advN++; return prisma.guideAdvance.create({ data: {
  ...KEY, amount, paidAt: new Date(), method: "bank", txRef: `TX-TOPUP-E2E-${advN}`, advanceNo: `FOLK-ADV-209912-0${advN}`, advanceDate: DATE,
  amountSatang: amount * 100, accountingPeriod: DATE.slice(0, 7), jobNo: "FOLK-BKK-TOPUP-01", slipUrl: "https://example.test/slip", allowedCategories: ["entrance"], bankAccount: "sub-bank",
} }); };

async function seed() {
  const tables = ["AuditLog", "Notification", "ServiceStatus", "AdvancePeakDocumentLink", "AdvancePeakSync", "GuideAdvanceEntry", "GuideAdvanceRefund", "GuideAdvanceReceipt", "GuideAdvanceReturn", "GuideAdvance",
    "ExpenseAttachment", "ExpenseCertificate", "TourPayment", "JobSheet", "Booking", "Assignment", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-904", name: "Old Town Temples", time: "13:30", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  await prisma.user.create({ data: { email: "g-964@example.test", displayName: "Guide Example", fullName: "Guide Example", guideId: "G-964", role: "GUIDE", state: "ACTIVE", passwordHash: hash } });
  const op = await prisma.user.create({ data: { email: "op-964@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: hash } });
  await prisma.assignment.create({ data: { ...KEY, tourId: "T-904", pax: 4 } });
  // Two guests were on the job when ฿1,600 went out; two more were added later with tickets
  // included. The ticket rows still say 2 — the job sheet counts the included guests.
  await prisma.jobSheet.create({ data: { ref: "FOLK-BKK-TOPUP-01", ...KEY, tourId: "T-904", status: "Confirmed",
    bookings: [
      { name: "Guest One Example", bookingNo: "VIA-TU-1", bookedPax: 2, actualPax: null, tickets: "included", status: "" },
      { name: "Guest Two Example", bookingNo: "VIA-TU-2", bookedPax: 2, actualPax: null, tickets: "included", status: "" },
    ],
    expenses: [
      { rowId: "r_gp", description: "Grand Palace", expenseType: "entrance", price: 500, pax: 2, paidBy: "advance", paidBySource: "operator" },
      { rowId: "r_wp", description: "Wat Pho", expenseType: "entrance", price: 300, pax: 2, paidBy: "advance", paidBySource: "operator" },
    ] } });
  await addAdvance(1600);
  return { op };
}

async function startServer() {
  const nextBin = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, ["--require", join(appDir, "scripts/e2e/outbound-guard.cjs"), nextBin, "start", "-p", String(PORT)], {
    cwd: appDir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OUTBOUND_LOG: OUTBOUND, AUTH_TRUST_HOST: "true", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET, ADVANCE_WRITES_FROZEN: "", PEAK_ADVANCE_AUTO_SYNC: "" },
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
async function open(width) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900, isMobile: width < 500, hasTouch: width < 500 });
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.setCookie(await sessionCookie(data.op.email));
  await page.goto(SHEET_URL, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-advance-summary", { timeout: 20000 }).catch(() => {});
  await pause(800);
  return { page, errors };
}
const flat = (s) => (s ?? "").replace(/\s+/g, " ").trim();

try {
  for (const width of [1280, 390]) {
    const { page, errors } = await open(width);
    const line = flat(await page.$eval(".js-advance-topup", (x) => x.innerText).catch(() => ""));
    check(`${width}: the advance line says tickets ฿3,200 · sent ฿1,600 → ต้องโอนเพิ่ม ฿1,600`, /ค่าตั๋วที่ต้องใช้ ฿3,200\.00/.test(line) && /โอนแล้ว ฿1,600\.00/.test(line) && /ต้องโอนเพิ่ม ฿1,600\.00/.test(line), line);
    const label = flat(await page.$eval(".js-advance-summary .js-advance-record", (b) => b.innerText).catch(() => ""));
    check(`${width}: + Record advance names the amount`, label === "+ Record advance ฿1,600.00", label);
    await page.$eval(".js-advance-summary .js-advance-record", (b) => { b.scrollIntoView({ block: "center" }); b.click(); });
    await page.waitForSelector(".js-advance-form", { visible: true, timeout: 5000 }).catch(() => {});
    const amount = await page.$eval('.js-advance-form input[type="number"]', (i) => i.value).catch(() => "");
    check(`${width}: the form opens with ฿1,600 filled in (editable)`, amount === "1600", amount);
    check(`${width}: no sideways scroll`, (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
    check(`${width}: no page errors`, errors.length === 0, errors.join(" | ").slice(0, 200));
    if (SHOTS) { await page.$eval(".js-advance-summary", (x) => x.scrollIntoView({ block: "start" })); await page.screenshot({ path: join(SHOTS, `ticket-topup-${width}.png`) }); }
    await page.close();
  }
  // The second transfer arrives: nothing left to send, the line goes and the button is plain again.
  await addAdvance(1600);
  {
    const { page } = await open(1280);
    check("after a second ฿1,600 transfer: no top-up line, plain + Record advance",
      !(await page.$(".js-advance-topup")) && flat(await page.$eval(".js-advance-summary .js-advance-record", (b) => b.innerText).catch(() => "")) === "+ Record advance");
    await page.close();
  }
  check("nothing was written by viewing the sheet (two advances, rows unchanged)",
    (await prisma.guideAdvance.count()) === 2 && JSON.stringify(((await prisma.jobSheet.findFirstOrThrow()).expenses).map((e) => e.pax)) === "[2,2]");
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nticket top-up e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
