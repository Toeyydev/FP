// An outside guide (not in FolkOPS) on every kind of job with no guide — in a real browser
// against a real server and database.
//
// Proves: on Bookings a tour still to come is given to an outside guide typed on the card
// (no offer, nobody notified); in Record who guided a tour that ran with two guides takes an
// outside guide as the second one. Each gets a guide number, no login, and their own job.
//
// Run after `next build`:  node scripts/e2e/outside-guide.mjs
// Needs DATABASE_URL (a THROWAWAY database — it truncates), the managed browser and AUTH_SECRET.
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
const PORT = Number(process.env.E2E_PORT ?? 3997);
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

// ── data (invented) ──────────────────────────────────────────────────────────
const NEXT = new Date(Date.now() + 7 * 3600 * 1000 + 2 * 86400_000).toISOString().slice(0, 10);
const DAY = new Date(Date.now() + 7 * 3600 * 1000 - 3 * 86400_000).toISOString().slice(0, 10);
const AUTH_SECRET = process.env.AUTH_SECRET || "e2e-only-not-a-real-secret-0123456789";
const DRIVE_LOG = join(appDir, ".e2e-drive.log");
writeFileSync(DRIVE_LOG, "");
const PEAK_CONFIG = "";
async function seed() {
  const tables = ["AuditLog", "Notification", "GuidePaymentJob", "GuidePayment", "TourPayment", "JobSheet", "JobOffer", "Booking", "Assignment", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-900", name: "Riverside Temples", time: "08:30", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  await prisma.user.create({ data: { email: "op-out@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: hash } });
  for (const [g, n] of [["G-971", "Nok Example"], ["G-972", "Ploy Example"], ["G-973", "Mai Example"]]) await prisma.user.create({ data: { email: `${g.toLowerCase()}@example.test`, displayName: n, fullName: n, guideId: g, role: "GUIDE", state: "ACTIVE", passwordHash: hash } });
  const mk = (ref, date, slotIdx, pax) => prisma.booking.create({ data: { source: "Example OTA", externalRef: ref, confirmationCode: ref, customerName: `Guest ${ref}`, date, slotIdx, tourId: "T-900", pax, status: "PENDING" } });
  await mk("E2E-OUT-NEXT", NEXT, 0, 5);           // a tour still to come, no guide
  await mk("E2E-OUT-A", DAY, 0, 4); await mk("E2E-OUT-B", DAY, 0, 3); // a tour that ran with two guides
}

async function startServer(extraEnv = {}) {
  const nextBin = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, ["--require", join(appDir, "scripts/e2e/outbound-guard.cjs"), "--require", join(appDir, "scripts/e2e/drive-fake.cjs"), nextBin, "start", "-p", String(PORT)], {
    cwd: appDir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OUTBOUND_LOG: OUTBOUND, AUTH_TRUST_HOST: "true", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET,
      GOOGLE_CLIENT_ID: "e2e-client", GOOGLE_CLIENT_SECRET: "e2e-secret", FAKE_DRIVE_LOG: DRIVE_LOG, PEAK_ADVANCE_CONFIG: PEAK_CONFIG, ADVANCE_WRITES_FROZEN: "", PEAK_ADVANCE_AUTO_SYNC: "", ADVANCE_EXISTING_PEAK_LINKS_ENABLED: "1", ...extraEnv },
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
await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const errors = [];
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  const asked = [];
  page.on("dialog", (d) => { asked.push(d.message()); d.accept(); });
  await page.setViewport({ width: 390, height: 844 });
  await page.setCookie(await sessionCookie("op-out@example.test"));

  // 1 — Bookings: a tour still to come goes to an outside guide typed on the card.
  await page.goto(`${BASE}/bookings`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.body.innerText.includes("E2E-OUT-NEXT"), { timeout: 20000 });
  const inCard = (fn, arg) => page.evaluate((src, a) => {
    const card = [...document.querySelectorAll(".op-toolbar")].find((x) => x.innerText.includes("E2E-OUT-NEXT"));
    return new Function("card", "a", `return (${src})(card, a)`)(card, a);
  }, fn.toString(), arg);
  check("the guide list on the card ends with the outside-guide choice", await inCard((card) => !!card.querySelector("select option[value='__new']")));
  await inCard((card) => { const s = [...card.querySelectorAll("select")].find((x) => x.querySelector("option[value='__new']")); s.value = "__new"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForSelector(".js-outside-guide");
  check("an outside guide is never sent an offer, and needs a name first", await inCard((card) => !/Offer to guide/.test(card.innerText) && card.querySelector(".js-assign-direct").disabled));
  await page.type(".js-outside-guide input[aria-label^=\"Outside guide's full name\"]", "Somchai Example");
  await page.type(".js-outside-guide input[aria-label^=\"Outside guide's phone\"]", "0800000000");
  await pause(200);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "outside-guide-bookings.png") });
  check("the card fits a phone screen", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await inCard((card) => card.querySelector(".js-assign-direct").click());
  await page.waitForFunction(() => /Assigned G-974 · Somchai Example/.test(document.body.innerText), { timeout: 20000 });
  const out = await prisma.user.findUnique({ where: { guideId: "G-974" } });
  check("they got a guide number, no login, and are never offered work", !!out && out.external && out.offerBlocked && !out.passwordHash && out.phone === "0800000000");
  const a = await prisma.assignment.findMany({ where: { date: NEXT, slotIdx: 0 } });
  check("they hold the tour, with its booking and a job sheet", a.length === 1 && a[0].guideId === "G-974"
    && (await prisma.booking.findFirstOrThrow({ where: { externalRef: "E2E-OUT-NEXT" } })).status !== "PENDING"
    && (await prisma.jobSheet.count({ where: { guideId: "G-974", date: NEXT, slotIdx: 0 } })) === 1, JSON.stringify(a.map((x) => x.guideId)));
  check("the office was asked once, and told there is no offer or message", asked.length === 1 && /outside guide Somchai Example/.test(asked[0]) && /No offer and no message/.test(asked[0]), asked.join(" | "));
  check("no offer was made and nobody was notified", (await prisma.jobOffer.count()) === 0 && (await prisma.notification.count({ where: { userId: out.id } })) === 0);

  // 2 — Record who guided: a past tour with two guides, the second an outside guide.
  await page.goto(`${BASE}/dashboard`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".att-past", { timeout: 20000 });
  await page.$eval(".att-past", (b) => b.click());
  await page.waitForSelector('select[aria-label="Guide for 08:30"]', { timeout: 15000 });
  await page.select('select[aria-label="Guide for 08:30"]', "G-971");
  await page.$eval(".js-record", (b) => b.click());
  await page.waitForSelector(".js-share-open", { timeout: 20000 });
  await page.$eval(".js-share-open", (b) => b.click());
  await page.waitForSelector(".js-share-form", { timeout: 20000 });
  await page.select('select[aria-label="Guide 2 for 08:30"]', "__new");
  await page.waitForSelector(".js-share-form .js-outside-guide");
  check("two guides cannot be recorded before the outside guide has a name", await page.$eval(".js-share-confirm", (b) => b.disabled));
  await page.type(".js-share-form input[aria-label^=\"Outside guide's full name\"]", "Malee Example");
  await page.select('select[aria-label="Guide for booking E2E-OUT-B"]', "1");
  await pause(200);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "outside-guide-shared.png") });
  check("the two-guide form fits a phone screen", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.$eval(".js-share-confirm", (b) => b.click());
  await page.waitForFunction(() => /08:30 is now shared by G-971 Nok Example and G-975 Malee Example/i.test(document.querySelector(".modal")?.innerText ?? ""), { timeout: 20000 });
  const jobs = (await prisma.assignment.findMany({ where: { date: DAY, slotIdx: 0 }, orderBy: { guideId: "asc" } })).map((x) => `${x.guideId}:${x.pax}`).join();
  check("each has their own job: G-971 with 4 guests, the outside guide with 3", jobs === "G-971:4,G-975:3", jobs);
  check("the second outside guide is one-off too", (await prisma.user.findUniqueOrThrow({ where: { guideId: "G-975" } })).external);
  check("no guide was sent anything", (await prisma.notification.count({ where: { user: { role: "GUIDE" } } })) === 0);
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("run", false, String(e?.stack ?? e).slice(0, 600));
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
