// A Private tour (owner, 2026-12-23): Bókun's "Private … your group only" rate on the palace
// tour is its own job — its own tour name on the job sheet even at the shared 08:30 / 13:30,
// and no entrance-ticket rows, because the guests pay at the gate themselves.
//
// Proves, in a real browser against a real server and database:
//   1. the office opening a Private departure sees the Private tour name
//   2. its new sheet has no Grand Palace / Wat Pho / Wat Arun rows, but keeps Water and Ferry
//   3. the guide's job sheet shows the Private name too
//   4. at phone width (390px) neither page scrolls sideways
//
// Run after `next build`:  node scripts/e2e/private-tour.mjs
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
const PORT = Number(process.env.E2E_PORT ?? 3987);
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
const DATE = new Date(Date.now() + 6 * 86400_000).toISOString().slice(0, 10);
const SLOT = 0; // 08:30
const NAME = "Private · Example Temple Walk";
async function seed() {
  const tables = ["AuditLog", "Notification", "GuideAdvance", "TourReport", "TourPayment", "JobSheet", "Booking", "Assignment", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-001", name: "Example Temple Walk", time: "08.30 AM", durationMin: 300 } });
  await prisma.tour.create({ data: { id: "T-010", name: NAME, time: "08.30 AM", durationMin: 300 } });
  const guide = await prisma.user.create({ data: { email: "g983@example.test", displayName: "Ploy Example", fullName: "Ploy Example", guideId: G, role: "GUIDE", state: "ACTIVE", passwordHash: bcrypt.hashSync(PASSWORD, 8) } });
  await prisma.assignment.create({ data: { guideId: G, date: DATE, slotIdx: SLOT, tourId: "T-010", pax: 2 } });
  await prisma.booking.create({ data: { source: "Folkpaths.com", externalRef: "PRIV-E2E-01", confirmationCode: "PRIV-E2E-01", productName: "Example Temple Walk", rateTitle: "Private only your group no entrance tickets",
    tourId: "T-010", date: DATE, slotIdx: SLOT, pax: 2, customerName: "Guest Example", status: "OFFERED", assignedGuideId: G } });
  const op = await prisma.user.create({ data: { email: "op983@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: bcrypt.hashSync(PASSWORD, 8) } });
  return { guide, op };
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

// ── the test ─────────────────────────────────────────────────────────────────
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const overflowOf = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const data = await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const SHEET = `${BASE}/job-sheet?guideId=${G}&date=${DATE}&slotIdx=${SLOT}`;
try {
  // 1, 2 — the office opens the Private departure
  const op = await browser.newPage();
  await op.setViewport({ width: 1200, height: 1600 });
  const errors = [];
  op.on("pageerror", (e) => errors.push(String(e)));
  await op.setCookie(await sessionCookie(data.op.email));
  await op.goto(SHEET, { waitUntil: "networkidle0" });
  await op.waitForSelector(".js-exp-table", { timeout: 20000 });
  const body = await op.evaluate(() => document.body.innerText + " " + [...document.querySelectorAll("input")].map((x) => x.value).join(" "));
  check("1 · the office sees the Private tour name", body.includes(NAME), body.slice(0, 300));
  const lines = await op.$$eval(".js-exp-table input, .js-exp-table select", (xs) => xs.map((x) => x.value).filter((v) => v && Number.isNaN(Number(v))));
  check("2 · no entrance-ticket rows — the guests pay at the gate", !lines.some((v) => /Grand Palace|Wat Pho|Wat Arun/.test(v)), JSON.stringify(lines));
  check("2 · Water and Ferry are still there", lines.includes("Water (Inc. Guide)") && lines.includes("Ferry (Inc. Guide)"), JSON.stringify(lines));
  if (SHOTS) await op.screenshot({ path: join(SHOTS, "private-office.png"), fullPage: true });
  await op.setViewport({ width: 390, height: 844 });
  await pause(300);
  const o1 = await overflowOf(op);
  check("4 · at 390px the office page has no sideways scroll", o1 <= 0, `overflow ${o1}px`);
  if (SHOTS) await op.screenshot({ path: join(SHOTS, "private-office-phone.png") });
  check("no page errors (office)", errors.length === 0, errors.join(" | ").slice(0, 300));
  await op.close();

  // 3 — the guide
  const g = await browser.newPage();
  await g.setViewport({ width: 390, height: 844 });
  const gErrors = [];
  g.on("pageerror", (e) => gErrors.push(String(e)));
  await g.setCookie(await sessionCookie(data.guide.email));
  await g.goto(SHEET, { waitUntil: "networkidle0" });
  await pause(1000);
  const gBody = await g.evaluate(() => document.body.innerText);
  check("3 · the guide's job sheet shows the Private name", gBody.includes(NAME), gBody.slice(0, 300));
  const o2 = await overflowOf(g);
  check("4 · at 390px the guide page has no sideways scroll", o2 <= 0, `overflow ${o2}px`);
  if (SHOTS) await g.screenshot({ path: join(SHOTS, "private-guide-phone.png") });
  check("no page errors (guide)", gErrors.length === 0, gErrors.join(" | ").slice(0, 300));
  await g.close();
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nprivate tour e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
