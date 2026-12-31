// The departure times in a real browser (26 Dec 2026: 07:00, 09:30, 10:30, 12:30, 14:30 added at the END
// of lib/slots): every list shows them in the order of the day, a guide can take a whole day
// off, and a private 12:30 tour stands at 12:30. Run after `next build`:
//   node scripts/e2e/new-times.mjs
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

const BKK = (ms) => new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
const TODAY = BKK(Date.now());
const TOMORROW = BKK(Date.now() + 24 * 3600 * 1000);
const DAY3 = BKK(Date.now() + 48 * 3600 * 1000);
async function seed() {
  const tables = ["AuditLog", "Notification", "Availability", "Booking", "Assignment", "Checkin", "JobSheet", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-900", name: "Riverside Temples", time: "08:30", durationMin: 180 } });
  await prisma.tour.create({ data: { id: "T-901", name: "Old Town Walk", time: "13:30", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const op = await prisma.user.create({ data: { email: "op-t@example.test", displayName: "Op Example", fullName: "Op Example", role: "OPERATOR", state: "ACTIVE", passwordHash: hash } });
  const guide = await prisma.user.create({ data: { email: "g995@example.test", displayName: "Nok Example", fullName: "Nok Example", guideId: "G-995", role: "GUIDE", state: "ACTIVE", passwordHash: hash } });
  await prisma.user.create({ data: { email: "g996@example.test", displayName: "Lek Example", fullName: "Lek Example", guideId: "G-996", role: "GUIDE", state: "ACTIVE" } });
  // Saved before the four times existed: a whole day off, eight long.
  await prisma.availability.create({ data: { guideId: "G-996", date: TODAY, slots: Array(8).fill(true) } });
  await prisma.assignment.create({ data: { guideId: "G-995", date: TODAY, slotIdx: 11, tourId: "T-901", pax: 4 } });
  await prisma.assignment.create({ data: { guideId: "G-995", date: TODAY, slotIdx: 0, tourId: "T-900", pax: 2 } });
  await prisma.booking.create({ data: { source: "manual", tourId: "T-901", date: TODAY, slotIdx: 11, startTime: "12:30", pax: 4, customerName: "Guest A", externalRef: "E2E-NT-1", status: "ASSIGNED", isPrivate: true } });
  await prisma.booking.create({ data: { source: "manual", tourId: "T-900", date: TOMORROW, slotIdx: 9, startTime: "09:30", pax: 3, customerName: "Guest B", externalRef: "E2E-NT-2", status: "PENDING" } });
  // The guide's guest rebooked from 08:30 (cancelled) under one number; and one number live twice.
  await prisma.booking.create({ data: { source: "GetYourGuide", tourId: "T-900", date: TODAY, slotIdx: 0, startTime: "08:30", pax: 4, customerName: "Guest A", externalRef: "E2E-NT-1", status: "CANCELLED" } });
  for (const slotIdx of [9, 10]) await prisma.booking.create({ data: { source: "manual", tourId: "T-900", date: TOMORROW, slotIdx, pax: 1, customerName: "Guest T", externalRef: "E2E-NT-TWIN", status: "PENDING" } });
  // 08:30 the day after: a private party and a join-in group, nobody assigned.
  await prisma.tour.create({ data: { id: "T-001", name: "Example Three Temples", time: "08:30", durationMin: 240 } });
  await prisma.tour.create({ data: { id: "T-010", name: "Private · Example Three Temples", time: "08:30", durationMin: 240 } });
  for (const [ref, tourId, isPrivate] of [["E2E-NT-PRIV", "T-010", true], ["E2E-NT-JOIN", "T-001", false]])
    await prisma.booking.create({ data: { source: "GetYourGuide", tourId, date: DAY3, slotIdx: 0, startTime: "08:30", pax: 2, customerName: `Guest ${ref}`, externalRef: ref, status: "PENDING", isPrivate } });
  return { op, guide };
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
const data = await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const DAY = ["07:00", "08:30", "09:30", "10:00", "10:30", "12:30", "13:30", "14:00", "14:30", "15:00", "16:00", "16:30", "17:00", "17:30", "18:00", "18:30"];
  const open = async (email, path, width, height = 844) => {
    const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
    await page.setViewport({ width, height });
    const errors = []; // #418 on the board is older than this: Node writes "Saturday, 26 December", Chrome "Saturday 26 December".
    page.on("pageerror", (e) => { if (!/error #418/.test(String(e))) errors.push(String(e)); });
    await page.setCookie(await sessionCookie(email));
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle2" });
    return { page, errors, close: () => ctx.close() };
  };
  const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const shot = (page, name) => (SHOTS ? page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }) : null);

  for (const width of [390, 1280]) {
    const { page, errors, close } = await open(data.op.email, "/board", width);
    await page.waitForSelector("table.grid tbody tr", { timeout: 20000 });
    const head = await page.$$eval("table.grid thead th", (t) => t.slice(1).map((x) => x.textContent.trim()));
    check(`board ${width}: the times are in the order of the day`, JSON.stringify(head) === JSON.stringify(DAY), head.join(" "));
    const row = await page.$$eval("table.grid tbody tr", (rs) => rs.map((r) => [r.cells[0].textContent, [...r.cells].slice(1).map((c) => c.className.split(" ")[1])]));
    const of = (g) => row.find((r) => r[0].includes(g))?.[1] ?? [];
    check(`board ${width}: the jobs stand at 08:30 and 12:30`, DAY.filter((_, i) => of("G-995")[i] === "assigned").join() === "08:30,12:30", of("G-995").join());
    check(`board ${width}: a day off saved before the times existed is still a whole day off`, of("G-996").length === DAY.length && of("G-996").every((c) => c === "busy"), of("G-996").join());
    check(`board ${width}: no sideways page scroll, no error`, (await wide(page)) && !errors.length, errors.join(" | "));
    await shot(page, `board-${width}`); await close();
  }
  {
    const { page, errors, close } = await open(data.op.email, "/today", 390);
    await page.waitForSelector(".js-tours-day", { timeout: 20000 });
    const text = await page.$eval(".js-tours-day", (x) => x.innerText.replace(/\s+/g, " "));
    check("today: 08:30, then the private tour at 12:30", text.indexOf("08:30") >= 0 && text.indexOf("08:30") < text.indexOf("12:30"), text);
    check("today: no error", !errors.length, errors.join(" | ")); await shot(page, "today-390"); await close();
  }
  {
    const { page, errors, close } = await open(data.op.email, "/bookings", 390);
    await page.waitForFunction(() => document.body.innerText.includes("Guest B") || document.body.innerText.includes("Riverside"), { timeout: 15000 }).catch(() => {});

    await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /Add booking/.test(b.textContent))?.click());
    await page.waitForFunction(() => [...document.querySelectorAll("option")].some((o) => o.textContent.trim() === "12:30"), { timeout: 10000 }).catch(() => {});
    const opts = await page.$$eval("select", (ss) => ss.map((s) => [...s.options].map((o) => o.textContent.trim())).filter((o) => o.includes("12:30")));
    check("bookings: the time pickers list the day in order", opts.length > 0 && opts.every((o) => o.filter((t) => /^\d\d:\d\d$/.test(t)).join() === DAY.join()), `${opts.length} pickers`);
    check("bookings: no sideways scroll, no error", (await wide(page)) && !errors.length, errors.join(" | ")); await shot(page, "bookings-390"); await close();
  }
  for (const width of [390, 1280]) {
    const { page, errors, close } = await open(data.op.email, "/bookings", width);
    const label = new Date(`${DAY3}T00:00:00Z`).getUTCDate();
    await page.waitForFunction(() => document.querySelectorAll("button b").length > 0, { timeout: 15000 });
    await page.evaluate((day) => [...document.querySelectorAll("button")].filter((b) => new RegExp(`^\\S*\\s*\\w{3} ${day} `).test(b.innerText)).forEach((b) => b.click()), label);
    await page.waitForFunction(() => document.body.innerText.includes("E2E-NT-PRIV"), { timeout: 10000 }).catch(() => {});
    const cards = await page.$$eval(".op-toolbar", (cs) => cs.map((c) => c.innerText.replace(/\s+/g, " ")).filter((t) => /E2E-NT-(PRIV|JOIN)/.test(t)));
    check(`bookings ${width}: private and join-in at 08:30 are two cards, each asking for its own guide`, cards.length === 2 && cards.some((c) => /Private · Example/.test(c) && !/JOIN/.test(c)) && cards.every((c) => /Needs a guide/i.test(c) && /Add a guide/.test(c)), cards.map((c) => c.slice(0, 160)).join(" || "));
    check(`bookings ${width}: no sideways scroll, no error (two cards)`, (await wide(page)) && !errors.length, errors.join(" | "));
    await shot(page, `two-cards-${width}`); await close();
  }
  // Owner, 27 Dec 2026: the office must see the bookings the guide sees.
  for (const width of [390, 1280]) {
    const { page, errors, close } = await open(data.op.email, "/bookings", width);
    await page.waitForFunction(() => /Upcoming tours/.test(document.body.innerText) && document.querySelector(".op-toolbar"), { timeout: 15000 });
    await page.evaluate(() => [...document.querySelectorAll("button")].filter((b) => /^▸/.test(b.innerText.trim()) && b.querySelector("span")?.style.transform === "none").forEach((b) => b.click()));
    // A guide's own bookings sit under their line (owner, 31 Dec 2026): open every one.
    await page.evaluate(() => document.querySelectorAll("details.nl-job").forEach((d) => { d.open = true; }));
    await page.waitForFunction(() => document.querySelector(".js-twin"), { timeout: 10000 }).catch(() => {});
    const cards = await page.$$eval(".op-toolbar", (cs) => cs.map((c) => c.innerText.replace(/\s+/g, " ")));
    const mine = cards.filter((c) => c.includes("E2E-NT-1 "));
    const top = await page.$$eval(".nl-card", (cs) => cs.map((c) => c.innerText.replace(/\s+/g, " ")).filter((t) => t.includes("E2E-NT-1 ")));
    check(`bookings ${width}: a booking a guide has is listed, named Private, with the guide and the job sheet`, mine.length === 1 && top.length === 1 && /^12:30 Private · Old Town Walk/.test(top[0]) && /Nok/.test(mine[0]) && /G-995 · 1 booking/.test(mine[0]) && /Job sheet/.test(mine[0]) && !/Offer all/.test(mine[0]), JSON.stringify(mine));
    check(`bookings ${width}: one number live at two times says so on both`, cards.filter((c) => /E2E-NT-TWIN/.test(c) && /ซ้ำกับ/.test(c)).length === 2, cards.filter((c) => /TWIN/.test(c)).join(" || "));
    check(`bookings ${width}: a day says how many tours still need a guide`, (await page.$$(".js-day-need")).length > 0);
    check(`bookings ${width}: no sideways scroll, no error (all tours)`, (await wide(page)) && !errors.length, errors.join(" | "));
    await shot(page, `office-sees-${width}`);
    await page.evaluate(() => [...document.querySelectorAll("button.subtab")].find((b) => /All bookings/.test(b.textContent)).click());
    await page.waitForFunction(() => document.querySelector("table.acct-table tbody tr"), { timeout: 10000 });
    await page.waitForFunction(() => /E2E-NT-1/.test(document.querySelector("table.acct-table tbody").innerText), { timeout: 10000 }).catch(() => {});
    const rows = await page.$$eval("table.acct-table tbody tr", (rs) => rs.map((r) => r.innerText.replace(/\s+/g, " ")).filter((t) => /E2E-NT-1 /.test(t)));
    check(`all bookings ${width}: the rebooked guest is one row, 12:30, with the guide`, rows.length === 1 && /12:30/.test(rows[0]) && /Nok/.test(rows[0]), JSON.stringify(rows));
    await close();
  }
  {
    const { page, close } = await open(data.op.email, "/today", 390);
    await page.waitForSelector(".js-tours-day", { timeout: 20000 });
    check("today: the private job is called Private there too", /Private · Old Town Walk/.test(await page.$eval(".js-tours-day", (x) => x.innerText)));
    await close();
  }
  {
    const { page, errors, close } = await open(data.guide.email, "/?view=week", 390);
    await page.waitForSelector(".pills", { timeout: 20000 });
    const pills = await page.$$eval(".pills", (ps) => ps.map((p) => [...p.querySelectorAll(".pill")].map((x) => x.textContent.trim()))).catch(() => []);
    check("guide week: every free day lists the times in order", pills.length === 7 && pills.some((p) => p.join() === DAY.join()), JSON.stringify(pills[6] ?? page.url()));
    check("guide week: no sideways scroll, no error", (await wide(page)) && !errors.length, errors.join(" | ")); await shot(page, "guide-week-390"); await close();
  }
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nnew times e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
