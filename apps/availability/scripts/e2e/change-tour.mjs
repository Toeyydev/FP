// Change tour (admin only) on the job sheet page, in a real browser against a real server
// and database.
//
// Proves, on the page:
//   1. an operator sees no Change tour link; an admin does
//   2. the dialog offers the tour that departs at the job's time first and lists the job's booking
//   3. it cannot be sent without a reason
//   4. the change moves the sheet, the assignment and the booking (pinned), with the history
//   5. at phone width (390px) the dialog fits without sideways scroll
//   6. on an approved job the link is greyed out and says why
//
// Run after `next build`:  node scripts/e2e/change-tour.mjs
// Needs DATABASE_URL (a THROWAWAY database — it truncates), the managed browser and
// AUTH_SECRET. Screenshots go to E2E_SCREEN_DIR if set.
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
const PORT = Number(process.env.E2E_PORT ?? 3996);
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
const G = "G-986";
const DATE = new Date(Date.now() + 7 * 3600_000 + 2 * 86400_000).toISOString().slice(0, 10);
const SLOT = 4; // 15:00
const KEY = { guideId_date_slotIdx: { guideId: G, date: DATE, slotIdx: SLOT } };
async function seed() {
  const tables = ["AuditLog", "Notification", "TourPayment", "JobSheet", "Booking", "Assignment", "JobOffer", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-901", name: "Example Palace Tour", time: "08.30 AM", durationMin: 240 } });
  await prisma.tour.create({ data: { id: "T-902", name: "Example Temple Walk", time: "15.00 PM", durationMin: 180 } });
  await prisma.tour.create({ data: { id: "T-903", name: "Example Canal Ride", time: "10.00 AM", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: hash } });
  const admin = await prisma.user.create({ data: { email: "admin@example.test", displayName: "Admin Example", fullName: "Admin Example", role: "ADMIN", state: "ACTIVE", passwordHash: hash } });
  await prisma.user.create({ data: { email: "g986@example.test", displayName: "Nok Example", fullName: "Nok Example", guideId: G, role: "GUIDE", state: "ACTIVE" } });
  await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: SLOT, tourId: "T-901", pax: 2 } });
  await prisma.booking.create({ data: { source: "GETYOURGUIDE", externalId: "GYG-E2E-CT1", externalRef: "GYG-E2E-CT1", tourId: "T-901", date: DATE, slotIdx: SLOT, pax: 2, status: "ASSIGNED", customerName: "Anna Example", productName: "Example: Temple Walk No Tickets Included" } });
  await prisma.jobSheet.create({ data: { ref: "FOLK-TEST-CT-E2E", guideId: G, date: DATE, slotIdx: SLOT, tourId: "T-901", status: "Confirmed",
    bookings: [{ name: "Anna Example", bookingNo: "GYG-E2E-CT1", bookedPax: 2, actualPax: null, tickets: "", status: "" }],
    expenses: [], guideFee: { price: 1000, time: 1, whtPct: 3 } } });
  return { op, admin };
}

async function startServer() {
  const nextBin = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, ["--require", join(appDir, "scripts/e2e/outbound-guard.cjs"), nextBin, "start", "-p", String(PORT)], {
    cwd: appDir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OUTBOUND_LOG: OUTBOUND, AUTH_TRUST_HOST: "true", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: process.env.AUTH_SECRET || "e2e-only-not-a-real-secret-0123456789" },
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

// ── helpers ──────────────────────────────────────────────────────────────────
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const SHEET = `/job-sheet?guideId=${G}&date=${DATE}&slotIdx=${SLOT}`;
const title = (page) => page.$eval(".js-title b", (x) => x.innerText);

// ── the test ─────────────────────────────────────────────────────────────────
const data = await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const errors = [];
  // 1 — operator
  const opPage = await browser.newPage();
  opPage.on("pageerror", (e) => errors.push(String(e)));
  await opPage.setViewport({ width: 1200, height: 1200 });
  await opPage.setCookie(await sessionCookie(data.op.email));
  await opPage.goto(`${BASE}${SHEET}`, { waitUntil: "networkidle0" });
  await opPage.waitForSelector(".js-bar", { timeout: 20000 });
  check("1 · an operator sees no Change tour link", !(await opPage.$(".js-change-tour-link")));
  await opPage.close();

  // 1 — admin
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewport({ width: 1200, height: 1200 });
  await page.setCookie(await sessionCookie(data.admin.email));
  await page.goto(`${BASE}${SHEET}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-change-tour-link", { timeout: 20000 });
  check("1 · an admin sees Change tour next to the tour name", (await title(page)).includes("Example Palace Tour"));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "change-tour-header.png") });

  // 2
  await page.click(".js-change-tour-link");
  await page.waitForSelector(".js-change-tour #ct-tour", { timeout: 10000 });
  const first = await page.$eval("#ct-tour", (s) => s.options[s.selectedIndex].text);
  check("2 · the 15:00 tour is offered first", first.startsWith("Example Temple Walk"), first);
  const text = await page.$eval(".js-change-tour", (x) => x.innerText);
  check("2 · the dialog lists the job's booking", text.includes("GYG-E2E-CT1") && text.includes("2 pax"), text.slice(0, 300));

  // 3
  check("3 · it cannot be sent without a reason", await page.$eval(".js-change-tour-submit", (b) => b.disabled));

  // 5 — phone width, dialog open
  await page.setViewport({ width: 390, height: 844 });
  await pause(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("5 · at 390px the dialog fits with no sideways scroll", overflow <= 0, `overflow ${overflow}px`);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "change-tour-phone.png") });
  await page.setViewport({ width: 1200, height: 1200 });
  await pause(200);

  // 4
  await page.type("#ct-why", "Booked as the temple walk");
  if (SHOTS) await (await page.$(".js-change-tour")).screenshot({ path: join(SHOTS, "change-tour-dialog.png") });
  await page.click(".js-change-tour-submit");
  await page.waitForFunction(() => !document.querySelector(".js-change-tour"), { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector(".js-title b")?.innerText.includes("Example Temple Walk"), { timeout: 15000 }).catch(() => {});
  check("4 · the header now shows the new tour", (await title(page)).includes("Example Temple Walk"), await title(page));
  const sheet = await prisma.jobSheet.findUniqueOrThrow({ where: KEY });
  const job = await prisma.assignment.findUniqueOrThrow({ where: KEY });
  const b = await prisma.booking.findFirstOrThrow({ where: { externalRef: "GYG-E2E-CT1" } });
  check("4 · sheet, assignment and booking moved; the booking is pinned", sheet.tourId === "T-902" && job.tourId === "T-902" && b.tourId === "T-902" && b.datePinned, JSON.stringify([sheet.tourId, job.tourId, b.tourId, b.datePinned]));
  const log = await prisma.auditLog.findFirst({ where: { action: "jobsheet.tour_changed" } });
  check("4 · the history names the admin, the reason and before/after", log?.actorId === data.admin.id && log?.detail?.reason === "Booked as the temple walk" && log?.detail?.before?.tourId === "T-901", JSON.stringify(log?.detail ?? null).slice(0, 200));

  // 6
  await prisma.jobSheet.update({ where: KEY, data: { approvalStatus: "APPROVED" } });
  await page.goto(`${BASE}${SHEET}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-change-tour-link", { timeout: 20000 });
  const locked = await page.$eval(".js-change-tour-link", (x) => x.disabled);
  const lockText = await page.$eval(".js-change-tour-lock", (x) => x.innerText).catch(() => "");
  check("6 · an approved job: the link is greyed out and says why", locked && lockText.includes("undo the approval"), lockText);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "change-tour-approved.png") });

  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 300));
  await page.close();
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nchange tour e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
