// A private tour's job sheet carries its own tour name (owner, 24 Dec 2026): "Private · <tour>",
// even at the same time as the join-in (Joint) group on the same tour.
//
// Proves, in a real browser against a real server and database:
//   1. the office opening the private guide's job sees "Private · <tour>"
//   2. the joint guide's job at the same time keeps the tour's own name
//   3. the private guide sees the Private name on their job sheet and in their tour list
//   4. at phone width (390px) the pages do not scroll sideways
//
// Run after `next build`:  node scripts/e2e/private-tour-name.mjs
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
const PORT = Number(process.env.E2E_PORT ?? 3986);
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
const J = "G-984", P = "G-985"; // joint guide, private guide
const DATE = new Date(Date.now() + 6 * 86400_000).toISOString().slice(0, 10);
const SLOT = 0; // 08:30
const TOUR = "Example Temple Walk";
async function seed() {
  const tables = ["AuditLog", "Notification", "GuideAdvance", "TourReport", "TourPayment", "JobSheet", "Booking", "Assignment", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-001", name: TOUR, time: "08.30 AM", durationMin: 300 } });
  const mkGuide = (g, n) => prisma.user.create({ data: { email: `${g.toLowerCase()}@example.test`, displayName: n, fullName: n, guideId: g, role: "GUIDE", state: "ACTIVE", passwordHash: bcrypt.hashSync(PASSWORD, 8) } });
  const joint = await mkGuide(J, "Kaew Example");
  const priv = await mkGuide(P, "Ploy Example");
  for (const [g, ref, pax, isPrivate] of [[J, "JOINT-E2E-01", 6, false], [P, "PRIV-E2E-01", 2, true]]) {
    await prisma.booking.create({ data: { source: "Folkpaths.com", externalRef: ref, confirmationCode: ref, productName: TOUR, tourId: "T-001", date: DATE, slotIdx: SLOT, pax, customerName: `Guest ${ref}`, status: "OFFERED", assignedGuideId: g, isPrivate } });
    await prisma.assignment.create({ data: { guideId: g, date: DATE, slotIdx: SLOT, tourId: "T-001", pax } });
  }
  const op = await prisma.user.create({ data: { email: "op984@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: bcrypt.hashSync(PASSWORD, 8) } });
  return { joint, priv, op };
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
const sheetUrl = (g) => `${BASE}/job-sheet?guideId=${g}&date=${DATE}&slotIdx=${SLOT}`;
const data = await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const op = await browser.newPage();
  await op.setViewport({ width: 1200, height: 1400 });
  const errors = [];
  op.on("pageerror", (e) => errors.push(String(e)));
  await op.setCookie(await sessionCookie(data.op.email));
  await op.goto(sheetUrl(P), { waitUntil: "networkidle0" });
  await op.waitForSelector(".js-exp-table", { timeout: 20000 });
  const pText = await op.evaluate(() => document.body.innerText);
  check("1 · the office sees the private job as \"Private · <tour>\"", pText.includes(`Private · ${TOUR}`), pText.slice(0, 200));
  if (SHOTS) await op.screenshot({ path: join(SHOTS, "private-name-office.png") });
  await op.setViewport({ width: 390, height: 844 });
  await pause(300);
  const o1 = await overflowOf(op);
  check("4 · at 390px the office page has no sideways scroll", o1 <= 0, `overflow ${o1}px`);
  if (SHOTS) await op.screenshot({ path: join(SHOTS, "private-name-office-phone.png") });
  await op.setViewport({ width: 1200, height: 1400 });
  await op.goto(sheetUrl(J), { waitUntil: "networkidle0" });
  await op.waitForSelector(".js-exp-table", { timeout: 20000 });
  const jText = await op.evaluate(() => document.body.innerText);
  check("2 · the joint job at the same time keeps the tour's own name", jText.includes(TOUR) && !jText.includes(`Private · ${TOUR}`), jText.slice(0, 200));
  check("no page errors (office)", errors.length === 0, errors.join(" | ").slice(0, 300));
  await op.close();

  const g = await browser.newPage();
  await g.setViewport({ width: 390, height: 844 });
  const gErrors = [];
  g.on("pageerror", (e) => gErrors.push(String(e)));
  await g.setCookie(await sessionCookie(data.priv.email));
  await g.goto(sheetUrl(P), { waitUntil: "networkidle0" });
  await pause(1000);
  const gText = await g.evaluate(() => document.body.innerText);
  check("3 · the private guide's job sheet shows the Private name", gText.includes(`Private · ${TOUR}`), gText.slice(0, 200));
  const o2 = await overflowOf(g);
  check("4 · at 390px the guide's job sheet has no sideways scroll", o2 <= 0, `overflow ${o2}px`);
  if (SHOTS) await g.screenshot({ path: join(SHOTS, "private-name-guide-phone.png") });
  const tours = await (await fetch(`${BASE}/api/schedule`, { headers: { cookie: `${(await g.cookies()).map((c) => `${c.name}=${c.value}`).join("; ")}` } }).catch(() => null))?.json?.().catch(() => null);
  const listName = JSON.stringify(tours ?? {});
  check("3 · and in their tour list", listName.includes(`Private · ${TOUR}`), listName.slice(0, 200));
  check("no page errors (guide)", gErrors.length === 0, gErrors.join(" | ").slice(0, 300));
  await g.close();
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nprivate tour name e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
