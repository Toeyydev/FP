// The guide's notes at the top of the operator's job sheet (owner, 2 Dec 2026), in a real browser.
//   Everything the guide wrote about the job — end-of-tour report, expense-report note, a "no
//   receipt" reason — in one box, each with where and when. "อ่านแล้ว" per note, kept after a
//   reload (audited); the count says how many are unread. A guide cannot read the office's list.
//   1280 and 390 px, no sideways scroll.
// Run after `next build`:  node scripts/e2e/guide-notes.mjs   All data invented.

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
const PORT = Number(process.env.E2E_PORT ?? 3996);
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

const DATE = "2026-01-20";
const KEY = { guideId: "G-966", date: DATE, slotIdx: 2 };

async function seed() {
  const tables = ["AuditLog", "Notification", "ServiceStatus", "GuideAdvanceEntry", "GuideAdvanceReceipt", "GuideAdvance", "ExpenseAttachment", "ExpenseCertificate", "TourPayment", "TourReport", "JobSheet", "Booking", "Assignment", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-906", name: "Old Town Temples", time: "13:30", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const guide = await prisma.user.create({ data: { email: "g-966@example.test", displayName: "Guide Example", fullName: "Guide Example", guideId: "G-966", role: "GUIDE", state: "ACTIVE", passwordHash: hash } });
  const op = await prisma.user.create({ data: { email: "op-966@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: hash } });
  await prisma.assignment.create({ data: { ...KEY, tourId: "T-906", pax: 4 } });
  await prisma.jobSheet.create({ data: { ref: "FOLK-BKK-NOTES-01", ...KEY, tourId: "T-906", status: "Confirmed",
    bookings: [{ name: "Guest Example", bookingNo: "VIA-NOTES-1", bookedPax: 4, actualPax: 4, tickets: "included", status: "" }],
    guideExpensesNote: "Ferry fare went up to 6 (example)", guideExpensesAt: new Date(`${DATE}T11:02:00Z`),
    expenses: [{ rowId: "r_wa", description: "Wat Arun", expenseType: "entrance", price: 200, pax: 4, paidBy: "advance", paidBySource: "operator", noReceipt: { reason: "วัดรับเงินสด ไกด์ไม่ได้เก็บตั๋ว", by: guide.id, role: "GUIDE", at: `${DATE}T11:03:00Z` } }] } });
  await prisma.tourReport.create({ data: { ...KEY, tourId: "T-906", comments: "2 guests booked the palace only and added the three temples, +200 each in cash (example)", submittedAt: new Date(`${DATE}T10:10:00Z`) } });
  return { guide, op };
}

async function startServer() {
  const nextBin = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, ["--require", join(appDir, "scripts/e2e/outbound-guard.cjs"), nextBin, "start", "-p", String(PORT)], {
    cwd: appDir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OUTBOUND_LOG: OUTBOUND, AUTH_TRUST_HOST: "true", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET },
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
async function open(email, width) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900, isMobile: width < 500, hasTouch: width < 500 });
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.setCookie(await sessionCookie(email));
  await page.goto(SHEET_URL, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-guide-notes", { timeout: 15000 }).catch(() => {});
  await pause(500);
  return { page, errors };
}
const notesOn = (page) => page.$$eval(".js-guide-note", (xs) => xs.map((x) => ({ source: x.getAttribute("data-source"), read: x.getAttribute("data-read"), text: x.querySelector(".js-guide-note-text")?.textContent ?? "", sale: !!x.querySelector(".js-guide-note-sale") })));
const count = (page) => page.$eval(".js-guide-notes-count", (x) => x.textContent).catch(() => "");

try {
  {
    const { page, errors } = await open(data.op.email, 1280);
    const notes = await notesOn(page);
    check("1280: the guide's notes are in one box at the top — report, expense note, no-receipt reason, oldest first",
      JSON.stringify(notes.map((n) => n.source)) === JSON.stringify(["TOUR_REPORT", "EXPENSE_REPORT", "NO_RECEIPT"]) && /three temples, \+200 each/.test(notes[0].text), JSON.stringify(notes));
    check("1280: the count says 3 unread", (await count(page)) === "(ยังไม่อ่าน 3)", await count(page));
    check("1280: the guide's free-text notes offer บันทึกขายเพิ่ม; the no-receipt reason does not", notes[0].sale && notes[1].sale && !notes[2].sale);
    await page.$$eval(".js-guide-note-read", (xs) => xs[0].click());
    await page.waitForFunction(() => document.querySelector(".js-guide-notes-count")?.textContent === "(ยังไม่อ่าน 2)", { timeout: 10000 }).catch(() => {});
    check("1280: ticking one → 2 unread", (await count(page)) === "(ยังไม่อ่าน 2)", await count(page));
    await page.reload({ waitUntil: "networkidle0" }); await page.waitForSelector(".js-guide-notes"); await pause(500);
    const after = await notesOn(page);
    const audit = await prisma.auditLog.count({ where: { action: "jobsheet.guide_note_read", actorId: data.op.id } });
    check("1280: the tick is kept after a reload, with who ticked it", after[0].read === "1" && after[1].read === "0" && audit === 1, JSON.stringify({ after: after.map((n) => n.read), audit }));
    await page.$$eval(".js-guide-note-sale", (xs) => xs[0].click());
    // No form on the page: the reason is fetched (lib/upsell/sales officeExtras.reason) before it is said.
    await page.waitForFunction(() => /Extras is not open/.test(document.querySelector('.js-guide-notes [role="alert"]')?.textContent ?? "") || !!document.querySelector(".js-office-sale-form"), { timeout: 10000 }).catch(() => {});
    const said = await page.$eval('.js-guide-notes [role="alert"]', (x) => x.textContent).catch(() => "");
    const form = await page.$(".js-office-sale-form, .js-extras-staff");
    check("1280: บันทึกขายเพิ่ม goes to the office's Extras form — or says why Extras is not open for this job", !!form || /Extras is not open on this job — (Extras is switched off|.+ was not on sale|No Extras product|No guest on this job)/.test(said), said);
    check("1280: no page errors", errors.length === 0, errors.join(" | ").slice(0, 200));
    if (SHOTS) { await page.$eval(".js-guide-notes", (x) => x.scrollIntoView({ block: "start" })); await page.screenshot({ path: join(SHOTS, "guide-notes-1280.png") }); }
    await page.close();
  }
  {
    const { page, errors } = await open(data.op.email, 390);
    check("390: the box is there and nothing scrolls sideways", (await notesOn(page)).length === 3 && (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
    check("390: no page errors", errors.length === 0, errors.join(" | ").slice(0, 200));
    if (SHOTS) { await page.$eval(".js-guide-notes", (x) => x.scrollIntoView({ block: "start" })); await page.screenshot({ path: join(SHOTS, "guide-notes-390.png") }); }
    await page.close();
  }
  {
    const c = await sessionCookie(data.guide.email);
    const r = await fetch(`${BASE}/api/jobsheet/guide-notes?guideId=${KEY.guideId}&date=${DATE}&slotIdx=${KEY.slotIdx}`, { headers: { cookie: `${c.name}=${c.value}` } });
    check("server: a guide cannot read or tick the office's list", r.status === 403, String(r.status));
  }
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nguide notes e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
