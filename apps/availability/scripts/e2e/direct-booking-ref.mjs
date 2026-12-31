// A direct booking gets its number from FolkOPS — in a real browser against a real server
// and database.
//
// Proves: with Direct chosen, the Booking # field on Add booking cannot be typed in and says
// the number comes on saving; saving shows FOLK-DIR-<tour date>-001 with a Copy button; the
// next one that date is 002; the number is on the Bookings list and found by searching it; in
// the booking's details it cannot be edited; another channel still types its own number.
//
// Run after `next build`:  node scripts/e2e/direct-booking-ref.mjs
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
const NEXT = new Date(Date.now() + 7 * 3600 * 1000 + 3 * 86400_000).toISOString().slice(0, 10);
const REF = (n) => `FOLK-DIR-${NEXT.replace(/-/g, "")}-${n}`;
const AUTH_SECRET = process.env.AUTH_SECRET || "e2e-only-not-a-real-secret-0123456789";
const DRIVE_LOG = join(appDir, ".e2e-drive.log");
writeFileSync(DRIVE_LOG, "");
const PEAK_CONFIG = "";
async function seed() {
  const tables = ["AuditLog", "Notification", "GuidePaymentJob", "GuidePayment", "TourPayment", "JobSheet", "JobOffer", "Booking", "Assignment", "RefreshToken", "User", "Tour", "DirectBookingRefCounter"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-900", name: "Riverside Temples", time: "08:30", durationMin: 180 } });
  await prisma.tour.create({ data: { id: "T-017", name: "Private · Example Night Food Walk", time: "16:00", durationMin: 180 } });
  await prisma.tour.create({ data: { id: "T-014", name: "Example Night Food Walk", time: "16.00 PM", durationMin: 180 } });
  await prisma.user.create({ data: { email: "op-dir@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: bcrypt.hashSync(PASSWORD, 8) } });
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
  // The headless browser has no clipboard to grant; record what the page hands it instead.
  await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } }); });
  await page.setViewport({ width: 390, height: 844 });
  await page.setCookie(await sessionCookie("op-dir@example.test"));
  await page.goto(`${BASE}/bookings`, { waitUntil: "networkidle0" });

  const clickText = (text) => page.evaluate((t) => { const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === t); b?.click(); return !!b; }, text);
  const setDate = (v) => page.$eval('input[title="Tour date"]', (el, val) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
  }, v);
  const openAdd = async () => { await page.evaluate(() => [...document.querySelectorAll("button")].find((x) => /\+ Add booking|\+ เพิ่มการจอง/.test(x.innerText))?.click()); await page.waitForSelector(".js-add-ref", { timeout: 15000 }); };
  const addDirect = async (name, pax) => {
    await openAdd();
    await setDate(NEXT);
    await page.type('input[placeholder="pax"]', String(pax));
    await page.type('input[placeholder="Guest name"]', name);
    await page.type(".js-add-stripe", `pi_EXAMPLE000${pax}`);
    await pause(150);
  };

  // 1 — Direct: the number is FolkOPS's to give.
  await addDirect("Guest One Example", 2);
  const field = await page.$eval(".js-add-ref", (el) => ({ ro: el.readOnly, ph: el.placeholder, v: el.value }));
  check("with Direct chosen, Booking # cannot be typed in and says it comes on saving", field.ro && field.ph === "Auto-generated upon saving" && field.v === "", JSON.stringify(field));
  const picks = await page.$$eval(".op-toolbar select option", (o) => o.map((x) => x.textContent).filter((t) => /^T-/.test(t)));
  check("the tour picker says each tour's time and which one is private", picks.join(" | ") === "T-014 · 16:00 · Example Night Food Walk | T-017 · 16:00 · PRIVATE · Example Night Food Walk | T-900 · 08:30 · Riverside Temples", picks.join(" | "));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "direct-ref-form.png"), fullPage: true });
  check("the form fits a phone screen", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await clickText("Add booking");
  await page.waitForSelector(".js-added-ref", { timeout: 20000 });
  check("saving shows the new number at once", (await page.$eval(".js-added-ref", (el) => el.innerText)).includes(REF("001")));
  await page.$eval(".js-added-ref button", (b) => b.click());
  await page.waitForFunction(() => /Copied/.test(document.querySelector(".js-added-ref")?.innerText ?? ""), { timeout: 5000 }).catch(() => {});
  const clip = await page.evaluate(() => ({ text: window.__copied, said: document.querySelector(".js-added-ref button").innerText }));
  check("Copy hands the number to the clipboard and says so", clip.text === REF("001") && /Copied/.test(clip.said), JSON.stringify(clip));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "direct-ref-added.png"), fullPage: true });
  check("the notice fits a phone screen", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.waitForFunction((r) => document.body.innerText.split(r).length > 2, { timeout: 20000 }, REF("001"));
  check("the Bookings list shows it on the booking", true);

  // 2 — the next one that date, a private tour.
  await addDirect("Guest Two Example", 3);
  await page.evaluate(() => { const c = [...document.querySelectorAll('.op-toolbar input[type="checkbox"]')][0]; c?.click(); });
  await clickText("Add booking");
  await page.waitForFunction((r) => (document.querySelector(".js-added-ref")?.innerText ?? "").includes(r), { timeout: 20000 }, REF("002"));
  const rows = await prisma.booking.findMany({ orderBy: { createdAt: "asc" }, select: { source: true, confirmationCode: true, isPrivate: true, date: true, status: true } });
  check("two direct bookings, 001 and 002, the second private", rows.length === 2 && rows[0].confirmationCode === REF("001") && rows[1].confirmationCode === REF("002") && rows[1].isPrivate && rows.every((r) => r.source === "direct" && r.date === NEXT), JSON.stringify(rows));

  check("each keeps its Stripe number, apart from the booking number", (await prisma.booking.findMany({ orderBy: { createdAt: "asc" }, select: { paymentRef: true } })).map((r) => r.paymentRef).join() === "pi_EXAMPLE0002,pi_EXAMPLE0003");

  // 3 — another channel still types its own number.
  await openAdd();
  await page.select(".op-toolbar select", "viator");
  await pause(150);
  const other = await page.$eval(".js-add-ref", (el) => ({ ro: el.readOnly, ph: el.placeholder, stripe: !!document.querySelector(".js-add-stripe") }));
  check("another channel still types its own booking number, and has no Stripe field", !other.ro && other.ph === "Booking #" && !other.stripe, JSON.stringify(other));
  await setDate(NEXT);
  await page.type(".js-add-ref", "EX-1440000009");
  await clickText("Add booking");
  await page.waitForFunction(() => document.body.innerText.includes("EX-1440000009"), { timeout: 20000 });
  check("and keeps it; no direct number was used up", (await prisma.booking.findFirstOrThrow({ where: { source: "viator" } })).confirmationCode === "EX-1440000009" && Number((await prisma.directBookingRefCounter.findUniqueOrThrow({ where: { date: NEXT } })).lastSeq) === 2);

  // 3b — the booking's details: the number is locked, the Stripe number is there to edit.
  await page.evaluate((r) => [...document.querySelectorAll('button[title="Details"]')].find((b) => b.innerText.includes(r)).click(), REF("001"));
  await page.waitForSelector(".js-detail-stripe", { timeout: 15000 });
  const det = await page.evaluate(() => ({ stripe: document.querySelector(".js-detail-stripe").value, locked: [...document.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith("Booking #")).querySelector("input").readOnly }));
  check("details show the Stripe number, and the booking number cannot be edited", det.stripe === "pi_EXAMPLE0002" && det.locked, JSON.stringify(det));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "direct-ref-details.png") });
  check("details fit a phone screen", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Close")?.click());
  await pause(300);

  // 4 — All bookings: found by its number.
  await page.evaluate(() => [...document.querySelectorAll("button.subtab")][1].click());
  await page.waitForFunction((r) => document.body.innerText.includes(r), { timeout: 20000 }, REF("002"));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "direct-ref-table.png"), fullPage: true });
  check("All bookings lists the direct numbers", await page.evaluate((a, b) => document.body.innerText.includes(a) && document.body.innerText.includes(b), REF("001"), REF("002")));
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
