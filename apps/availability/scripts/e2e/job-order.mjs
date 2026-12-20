// Operations → Job order (/job-order) in a real browser, against a real server and database:
// an operator picks a job, corrects what it filled in, adds a passport, sees the document follow,
// and saves the ใบสั่งงานมัคคุเทศก์ as PDF. Run after `next build`:
//   node scripts/e2e/job-order.mjs
// Needs DATABASE_URL (a THROWAWAY database — it truncates). All data invented — this repo is public.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

const DAY = "2099-01-02";
async function seed() {
  const tables = ["AuditLog", "Notification", "Booking", "Assignment", "Checkin", "JobSheet", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-900", name: "Riverside Temples", time: "08:30", durationMin: 180, meetingPoint: "Pier A", itinerary: "Temple one\nFerry to temple two" } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  await prisma.user.create({ data: { email: "op-jo@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: hash } });
  await prisma.user.create({ data: { email: "g994@example.test", displayName: "Nok Example", fullName: "Nok Example", fullNameThai: "นางสาว ตัวอย่าง ทดสอบ", licenseNo: "9-999999", guideId: "G-994", role: "GUIDE", state: "ACTIVE", passwordHash: hash } });
  await prisma.assignment.create({ data: { guideId: "G-994", date: DAY, slotIdx: 0, tourId: "T-900", pax: 3 } });
  await prisma.booking.create({ data: { source: "manual", tourId: "T-900", date: DAY, slotIdx: 0, pax: 2, customerName: "Guest A", nationality: "Testland", externalRef: "E2E-JO-1", status: "ASSIGNED" } });
  await prisma.booking.create({ data: { source: "manual", tourId: "T-900", date: DAY, slotIdx: 0, pax: 1, customerName: "Guest B", externalRef: "E2E-JO-2", status: "ASSIGNED" } });
}

// ── server ───────────────────────────────────────────────────────────────────
async function startServer() {
  const nextBin = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, ["--require", join(appDir, "scripts/e2e/outbound-guard.cjs"), nextBin, "start", "-p", String(PORT)], {
    cwd: appDir, stdio: ["ignore", "pipe", "pipe"],
    // Attaching to PEAK switched on, so the admin's button is on the page — opening it must still send nothing.
    env: { ...process.env, CERTIFICATE_PEAK_ATTACH: "1", OUTBOUND_LOG: OUTBOUND, AUTH_TRUST_HOST: "true", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: process.env.AUTH_SECRET || "e2e-only-not-a-real-secret-0123456789" },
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
await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  const dialogs = []; page.on("dialog", (d) => { dialogs.push(d.type()); void d.accept(); });
  const sent = []; page.on("request", (r) => { if (r.method() !== "GET") sent.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ""}`); });
  await page.setCookie(await sessionCookie("op-jo@example.test"));
  const val = (label) => page.$eval(`[aria-label="${label}"]`, (e) => e.value);
  const field = (text) => page.evaluateHandle((t) => [...document.querySelectorAll(".jo-f")].find((l) => l.innerText.includes(t))?.querySelector("input,select"), text);
  const fieldVal = async (t) => (await field(t)).evaluate((e) => e.value);
  const retype = async (h, text) => { await h.click({ clickCount: 3 }); await h.type(text); };

  await page.goto(`${BASE}/job-order?date=${DAY}`, { waitUntil: "networkidle0" });
  check("the tab is in the menu, under Operations", await page.$eval('.op-nav a[href="/job-order"]', (a) => a.textContent.trim() === "Job order" && a.getAttribute("aria-current") === "page"));
  const pick = await field("Fill from a job");
  check("the day's job is offered", /08:30 · Riverside Temples · Nok Example/.test(await pick.evaluate((e) => e.innerText)));
  await pick.select("G-994|0");
  await page.waitForFunction(() => document.querySelector('[aria-label="Guest 1 name"]')?.value === "Guest A", { timeout: 10000 });
  check("guide's Thai name, title and licence filled in", (await fieldVal("Guide 1 name")) === "ตัวอย่าง ทดสอบ" && (await fieldVal("Title")) === "นางสาว" && (await fieldVal("Licence no.")) === "9-999999");
  check("a line for each of the 3 guests; nationality from the booking", (await page.$$(".jo-row.guest")).length === 3 && (await val("Guest 1 nationality")) === "Testland" && (await val("Guest 3 name")) === "Guest B");
  check("itinerary from the tour", (await val("Stop 1 date and time")) === "02/01/2099 08:30" && (await val("Stop 3 details")) === "Ferry to temple two");

  await retype(await page.$('[aria-label="Guest 1 ID or passport"]'), "TEST-0001");
  await retype(await page.$('[aria-label="Guest 2 name"]'), "Guest Typed");
  await retype(await field("Adults"), "2");
  await retype(await field("Children"), "1");
  check("the total follows the counts", (await page.$eval(".jo-total", (e) => e.textContent)) === "3");
  await (await field("Arrival by")).select("boat");
  await retype(await field("ชื่อเรือ"), "Test Boat");
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "+ Add guest").click());
  await page.waitForSelector('[aria-label="Guest 4 name"]');
  await retype(await page.$('[aria-label="Guest 4 name"]'), "Guest Added");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "job-order-1280.png"), fullPage: true });

  const preview = () => page.$eval(".jo-paper iframe", (f) => ({ text: f.contentDocument.body.innerText.replace(/\s+/g, " "), right: Math.round(f.getBoundingClientRect().right), left: f.getBoundingClientRect().left }));
  const live = await preview();
  check("the document beside the form follows the typing", ["TEST-0001", "Guest Typed", "Guest Added", "Test Boat"].every((t) => live.text.includes(t)), live.text.slice(0, 120));
  check("the whole page width is in view, beside the form", live.right <= 1280 && live.left > 600, `${live.left}–${live.right}`);

  await retype(await field("Signed by"), "Signer Example");
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Save as my defaults").click());
  const kept = await page.evaluate(() => localStorage.getItem("folkops-job-order-defaults"));
  check("defaults keep the office's details only", /Signer Example/.test(kept) && !/Guest|TEST-0001|FOLK-BKK/.test(kept), kept);

  const popup = new Promise((r) => page.once("popup", r));
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Save as PDF").click());
  const paper = await popup;
  await paper.waitForSelector(".sign");
  const text = await paper.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
  for (const want of ["ใบสั่งงานมัคคุเทศก์", "โฟลค์พาธส์ ทราเวล", "11/12700", "นางสาว ตัวอย่าง ทดสอบ", "9-999999", "TEST-0001", "Guest Typed", "Guest Added", "☑ เรือ ชื่อเรือ Test Boat", "Ferry to temple two", "๕.รายการนำเที่ยว"]) check(`printed: ${want}`, text.includes(want));
  await paper.evaluate(() => document.fonts.ready);
  const pdf = await paper.pdf({ preferCSSPageSize: true, printBackground: true });
  if (SHOTS) writeFileSync(join(SHOTS, "job-order.pdf"), pdf);
  const pages = (Buffer.from(pdf).toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
  check("a one-day order prints on one page, signature included", pages === 1, `${pages} page(s)`);
  await paper.close();
  check("what was typed stays in the browser", sent.every((s) => !/TEST-0001|Guest Typed/.test(s)), sent.join(" | ").slice(0, 200));

  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "New order").click());
  await page.waitForFunction(() => document.querySelectorAll(".jo-row.guest").length === 1);
  check("a new order asks before it clears typed work", dialogs.length === 1);
  check("a new order starts with the saved defaults", (await fieldVal("Signed by")) === "Signer Example");
  check("the preview is emptied too", !/Guest Typed|TEST-0001/.test((await preview()).text));

  await page.setViewport({ width: 390, height: 844 });
  await page.goto(`${BASE}/job-order?guideId=G-994&date=${DAY}&slotIdx=0`, { waitUntil: "networkidle0" });
  check("opened from a job sheet, the job is already filled in", (await val("Guest 1 name")) === "Guest A" && (await fieldVal("Fill from a job")) === "G-994|0");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "job-order-390.png"), fullPage: true });
  check("no page error", errors.length === 0, errors.join(" | ").slice(0, 200));

  const asGuide = await sessionCookie("g994@example.test");
  const refused = await fetch(`${BASE}/api/job-order?date=${DAY}`, { headers: { cookie: `${asGuide.name}=${asGuide.value}` } });
  check("a guide cannot read the office tool's data", refused.status === 403, String(refused.status));
  await page.close();
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\njob order e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
