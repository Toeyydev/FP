// Scan a guest's ticket (a guide's request, 29 Dec 2026) in a real browser, against a real
// server and database, at 390 px.
//
//  • Home has the Scan button; it opens /scan, and the site allows itself the camera.
//  • The camera (Chrome's fake one, showing a QR code made here) reads the ticket with the
//    app's own reader — the one iPhones use — and the screen says "ลูกค้าของคุณ" with the guest.
//  • Typing the last four of another guide's booking says whose it is; an unknown number says
//    it is not in the system; "สแกนคนต่อไป" scans again.
//  • With no live camera a photo of the barcode is read instead.
//  • The server calls nothing off this machine.
//
// Run after `next build`:  node scripts/e2e/scan-ticket.mjs
// Needs DATABASE_URL (a THROWAWAY database — it truncates). All data invented — this repo is public.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import QRCode from "qrcode";

const appDir = fileURLToPath(new URL("../..", import.meta.url));
const url = process.env.DATABASE_URL ?? "";
if (!url || (/railway|amazonaws|supabase|\.com\b/i.test(url) && !/test/i.test(url))) {
  console.error("refusing to run: DATABASE_URL must be a throwaway test database (this truncates tables)");
  process.exit(2);
}
const PORT = Number(process.env.E2E_PORT ?? 3989);
const BASE = `http://localhost:${PORT}`;
const SHOTS = (process.env.E2E_SCREEN_DIR ?? "").trim();
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const OUTBOUND = join(appDir, ".e2e-outbound.log");
writeFileSync(OUTBOUND, "");
const PASSWORD = "e2e-password-not-real-1";
const MINE = "GYGTESTA7K2P", THEIRS = "GYGTESTB9X4M";
// The check-in scenario: a one-guest ticket and a group of three on the guide's own job.
const SOLO = "GYGTESTC3N7T", SOLO_CODE = "FOLK-T900000011", GROUP = "GYGTESTD8V2K";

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

// ── what the fake camera sees: one still frame with a QR code on white (Y4M, 640×480) ──
function cameraFilm(text, file) {
  const W = 640, H = 480, cell = 9;
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = qr.modules.size, left = Math.floor((W - n * cell) / 2), top = Math.floor((H - n * cell) / 2);
  const y = Buffer.alloc(W * H, 235);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.modules.get(r, c)) continue;
    for (let dy = 0; dy < cell; dy++) y.fill(16, (top + r * cell + dy) * W + left + c * cell, (top + r * cell + dy) * W + left + (c + 1) * cell);
  }
  const frame = Buffer.concat([Buffer.from("FRAME\n"), y, Buffer.alloc((W * H) / 2, 128)]);
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), frame, frame]));
}
const work = mkdtempSync(join(tmpdir(), "scan-ticket-"));
const FILM = join(work, "ticket.y4m"), PHOTO = join(work, "ticket.png");
cameraFilm(MINE, FILM);
// A second camera, for the job sheet: it sees the ticket as Bókun prints it (the product code).
const FILM2 = join(work, "ticket2.y4m");
cameraFilm(SOLO_CODE, FILM2);
await QRCode.toFile(PHOTO, MINE, { width: 700, margin: 4 });

// ── data (invented) ──────────────────────────────────────────────────────────
const TODAY = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
// Tomorrow's job, already checked in: arrivals are open whatever time this test runs.
const TOMORROW = new Date(Date.now() + 31 * 3600 * 1000).toISOString().slice(0, 10);
async function seed() {
  const tables = ["AuditLog", "Notification", "Booking", "Assignment", "Checkin", "JobSheet", "RefreshToken", "User", "Tour"];
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.tour.create({ data: { id: "T-900", name: "Riverside Temples", time: "08:30", durationMin: 180 } });
  await prisma.tour.create({ data: { id: "T-901", name: "Old Town Food Walk", time: "08:30", durationMin: 180 } });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const guide = (n, displayName) => prisma.user.create({ data: { email: `g${n}@example.test`, displayName, fullName: displayName, guideId: `G-${n}`, role: "GUIDE", state: "ACTIVE", passwordHash: hash, consentAt: new Date(), claimedAt: new Date() } });
  await guide(971, "Anong Example");
  await guide(972, "Boon Example");
  await prisma.assignment.create({ data: { guideId: "G-971", date: TODAY, slotIdx: 0, tourId: "T-900", pax: 4 } });
  await prisma.assignment.create({ data: { guideId: "G-972", date: TODAY, slotIdx: 0, tourId: "T-901", pax: 2 } });
  await prisma.booking.create({ data: { source: "GetYourGuide", tourId: "T-900", date: TODAY, slotIdx: 0, pax: 4, customerName: "Anna Sample", externalRef: MINE, confirmationCode: "FOLK-T900000001", status: "ASSIGNED", assignedGuideId: "G-971" } });
  await prisma.booking.create({ data: { source: "GetYourGuide", tourId: "T-901", date: TODAY, slotIdx: 0, pax: 2, customerName: "David Example", externalRef: THEIRS, confirmationCode: "FOLK-T900000002", status: "ASSIGNED", assignedGuideId: "G-972" } });
  await prisma.assignment.create({ data: { guideId: "G-971", date: TOMORROW, slotIdx: 0, tourId: "T-900", pax: 4 } });
  await prisma.checkin.create({ data: { guideId: "G-971", date: TOMORROW, slotIdx: 0, tourId: "T-900", type: "ARRIVE" } });
  await prisma.booking.create({ data: { source: "GetYourGuide", tourId: "T-900", date: TOMORROW, slotIdx: 0, pax: 1, customerName: "Chai Sample", externalRef: SOLO, confirmationCode: SOLO_CODE, status: "ASSIGNED", assignedGuideId: "G-971", phone: "+10000000011" } });
  await prisma.booking.create({ data: { source: "Viator", tourId: "T-900", date: TOMORROW, slotIdx: 0, pax: 3, customerName: "Dara Sample", externalRef: GROUP, confirmationCode: "FOLK-T900000012", status: "ASSIGNED", assignedGuideId: "G-971" } });
}

// ── server ───────────────────────────────────────────────────────────────────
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
await seed();
const server = await startServer();
const browser = await puppeteer.launch({ executablePath: browserPath(), headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${FILM}`] });
const answer = (page, kind) => page.waitForSelector(`.js-scan-answer[data-kind="${kind}"]`, { timeout: 30000 }).then((el) => el.evaluate((x) => x.innerText.replace(/\s+/g, " ")));
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
try {
  const cookie = await sessionCookie("g971@example.test");
  const errors = [];
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewport({ width: 390, height: 844 });
  await page.setCookie(cookie);
  // The app's own reader on every machine — the one phones without a built-in reader use.
  await page.evaluateOnNewDocument(() => { try { delete window.BarcodeDetector; } catch {} });

  // Home → the Scan button.
  await page.goto(`${BASE}/`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".js-scan-open", { timeout: 20000 });
  const open = await page.$eval(".js-scan-open", (a) => ({ href: a.getAttribute("href"), h: a.getBoundingClientRect().height }));
  check("Home: a Scan button a thumb can hit, opening /scan", open.href === "/scan" && open.h >= 44, JSON.stringify(open));

  await page.evaluate(() => [...document.querySelectorAll(".modal button")].find((b) => /Got it|เข้าใจแล้ว/.test(b.innerText))?.click());
  await new Promise((r) => setTimeout(r, 300));
  check("Home with the button fits a phone", await fits(page));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "scan-home-390.png"), fullPage: true });

  // The camera reads the ticket.
  const res = await page.goto(`${BASE}/scan`, { waitUntil: "domcontentloaded" });
  check("the site allows itself the camera, and nobody else", /camera=\(self\)/.test(res.headers()["permissions-policy"] ?? ""), res.headers()["permissions-policy"]);
  const mine = await answer(page, "MINE");
  check("camera: the guide's own guest → ลูกค้าของคุณ, with name, party and time", /ลูกค้าของคุณ/.test(mine) && /Anna Sample/.test(mine) && /4 คน · 08:30/.test(mine) && mine.includes(MINE), mine);
  check("…and no other guide is named", (await page.$(".js-scan-guide")) === null);
  check("answer fits a phone", await fits(page));
  const sizes = await page.evaluate(() => ({ head: parseFloat(getComputedStyle(document.querySelector(".scan-head")).fontSize), name: parseFloat(getComputedStyle(document.querySelector(".scan-name")).fontSize), btn: document.querySelector(".js-scan-next").getBoundingClientRect().height }));
  check("large type: answer ≥ 26 px, name ≥ 30 px, button ≥ 48 px", sizes.head >= 26 && sizes.name >= 30 && sizes.btn >= 48, JSON.stringify(sizes));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "scan-mine-390.png"), fullPage: true });

  // Typed: another guide's guest, by the last four.
  await page.type("#scan-q", THEIRS.slice(-4).toLowerCase());
  await page.click(".js-scan-find");
  const other = await answer(page, "OTHER");
  check("typed last four: another guide's guest → ไม่ใช่ลูกค้าของคุณ, with that guide's name", /ไม่ใช่ลูกค้าของคุณ/.test(other) && /David Example/.test(other) && /อยู่กับไกด์ ?Boon Example/.test(other), other);
  check("…fits a phone", await fits(page));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "scan-other-390.png"), fullPage: true });

  // Typed: a number no booking carries.
  await page.$eval("#scan-q", (i) => { i.value = ""; });
  await page.click("#scan-q", { clickCount: 3 });
  await page.keyboard.press("Backspace");
  await page.type("#scan-q", "NOSUCH77");
  await page.click(".js-scan-find");
  const none = await answer(page, "NOT_FOUND");
  check("an unknown number → ไม่พบในระบบ, showing what was read", /ไม่พบในระบบ/.test(none) && /NOSUCH77/.test(none), none);

  // Scan the next guest.
  await page.click(".js-scan-next");
  check("สแกนคนต่อไป: the camera reads again", /Anna Sample/.test(await answer(page, "MINE")));
  check("the bottom bar does not light Availability on this page", (await page.$$eval(".bottomnav .bn-item.on", (xs) => xs.length)) === 0);
  check("no page error", errors.length === 0, errors.join(" | ").slice(0, 300));
  await page.close();

  // No live camera: a photo of the barcode is read instead.
  {
    const p2 = await browser.newPage();
    const errs = [];
    p2.on("pageerror", (e) => errs.push(String(e)));
    await p2.setViewport({ width: 390, height: 844 });
    await p2.setCookie(cookie);
    await p2.evaluateOnNewDocument(() => {
      try { delete window.BarcodeDetector; } catch {}
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
    });
    await p2.goto(`${BASE}/scan`, { waitUntil: "domcontentloaded" });
    await p2.waitForSelector(".js-scan-nocam", { timeout: 20000 });
    check("camera refused: says so, and offers a photo", /ถ่ายรูปบาร์โค้ด/.test(await p2.$eval(".scan", (x) => x.innerText)));
    if (SHOTS) await p2.screenshot({ path: join(SHOTS, "scan-no-camera-390.png"), fullPage: true });
    await (await p2.$("#scan-photo")).uploadFile(PHOTO);
    check("a photo of the barcode is read → ลูกค้าของคุณ", /ลูกค้าของคุณ/.test(await answer(p2, "MINE")));
    check("no page error without a camera", errs.length === 0, errs.join(" | ").slice(0, 300));
    await p2.close();
  }

  // ── Check-in from the job sheet: the scanner opens over the sheet, the ticket is checked
  //    against this departure, and the sheet's own list shows the tick. ──
  {
    const b2 = await puppeteer.launch({ executablePath: browserPath(), headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${FILM2}`] });
    try {
      const p3 = await b2.newPage();
      const errs = [];
      p3.on("pageerror", (e) => errs.push(String(e)));
      await p3.setViewport({ width: 390, height: 844 });
      await p3.setCookie(cookie);
      await p3.evaluateOnNewDocument(() => { try { delete window.BarcodeDetector; } catch {} });
      const sheetUrl = `${BASE}/job-sheet?guideId=G-971&date=${TOMORROW}&slotIdx=0`;
      await p3.goto(sheetUrl, { waitUntil: "networkidle0" });
      await p3.waitForSelector(".js-scan-open", { timeout: 20000 });
      const btn = await p3.$eval(".js-scan-open", (x) => ({ tag: x.tagName, text: x.innerText, h: x.getBoundingClientRect().height }));
      check("job sheet: a Scan button in the guest list, not a link to another page", btn.tag === "BUTTON" && /สแกนตั๋วเช็กอิน/.test(btn.text), JSON.stringify(btn));
      const arrivedOf = (name) => p3.evaluate((n) => { const li = [...document.querySelectorAll(".gs-cust li")].find((x) => x.innerText.includes(n)); const l = li?.querySelector("label.js-arrived"); return l ? { on: l.querySelector("input").checked, text: l.innerText.replace(/\s+/g, " ") } : null; }, name);
      const count0 = await p3.$eval(".js-arrived-count", (x) => x.textContent);

      // 1. The camera reads a one-guest ticket (Bókun's product code).
      await p3.click(".js-scan-open");
      const confirm = await answer(p3, "CONFIRM");
      check("scan: own guest → name, booking number, tour, date and time, party size, guide", /Chai Sample/.test(confirm) && confirm.includes(SOLO) && /Riverside Temples/.test(confirm) && /1 คน/.test(confirm) && /08:30/.test(confirm) && /Anong Example/.test(confirm), confirm);
      check("…and no phone number", !/\+1000/.test(confirm));
      check("the scanner is an overlay on the same page", p3.url() === sheetUrl && (await p3.$eval(".scan", (x) => getComputedStyle(x).position)) === "fixed");
      check("automatic check-in is off: nothing saved until the guide confirms", (await prisma.booking.findFirst({ where: { externalRef: SOLO } }))?.arrivedAt === null);
      check("confirm step fits a phone", await fits(p3));
      if (SHOTS) await p3.screenshot({ path: join(SHOTS, "checkin-confirm-390.png") });
      await p3.click(".js-scan-confirm");
      const done = await answer(p3, "CHECKED_IN");
      check("confirmed → green เช็กอินแล้ว", /เช็กอินแล้ว/.test(done) && /Chai Sample/.test(done), done);
      if (SHOTS) await p3.screenshot({ path: join(SHOTS, "checkin-done-390.png") });
      await p3.waitForSelector(".scan", { hidden: true, timeout: 8000 });
      const solo = await arrivedOf("Chai Sample");
      check("the scanner closes itself and the list shows the tick with its time", !!solo?.on && /\d{2}:\d{2}/.test(solo.text), JSON.stringify(solo));
      const count1 = await p3.$eval(".js-arrived-count", (x) => x.textContent);
      check("the arrived count moved without leaving the page", count0 !== count1 && p3.url() === sheetUrl, `${count0} → ${count1}`);
      const row = await prisma.booking.findFirst({ where: { externalRef: SOLO } });
      const log = await prisma.auditLog.findFirst({ where: { action: "booking.arrived" }, orderBy: { createdAt: "desc" } });
      check("saved on the booking, with guide, time and method in the audit log", !!row?.arrivedAt && log?.detail?.method === "scan" && log?.detail?.by === "web-scan" && log?.detail?.guideId === "G-971", JSON.stringify(log?.detail));

      // 2. The same ticket again.
      await p3.click(".js-scan-open");
      const again = await answer(p3, "ALREADY");
      check("the same ticket again → orange เช็กอินไปแล้ว with the first time", /เช็กอินไปแล้ว/.test(again) && /\d{2}:\d{2}/.test(again), again);
      const tone = await p3.$eval('.js-scan-answer[data-kind="ALREADY"] .scan-head', (x) => getComputedStyle(x).backgroundColor);
      check("…in orange", tone === "rgb(201, 101, 15)", tone);
      check("…and the booking still has its first time", (await prisma.booking.findFirst({ where: { externalRef: SOLO } }))?.arrivedAt?.getTime() === row?.arrivedAt?.getTime());
      check("…once in the audit log", (await prisma.auditLog.count({ where: { action: "booking.arrived" } })) === 1);
      if (SHOTS) await p3.screenshot({ path: join(SHOTS, "checkin-already-390.png") });

      // 3. Manual lookup of a group, two of three present.
      await p3.type("#scan-q", "dara");
      await p3.click(".js-scan-find");
      const group = await answer(p3, "CONFIRM");
      check("typed name: a group asks how many came", /มากี่คน/.test(group) && /Dara Sample/.test(group) && (await p3.$eval(".js-scan-present", (x) => x.textContent)) === "3", group);
      await p3.click(".js-scan-less");
      await p3.click(".js-scan-confirm");
      const part = await answer(p3, "CHECKED_IN");
      check("two of three checked in; the one absent is named as not saved before the start", /มา ?2 คน/.test(part) && /ไม่มา 1 คน/.test(part) && (await p3.$(".js-scan-partial")) !== null, part);
      if (SHOTS) await p3.screenshot({ path: join(SHOTS, "checkin-group-390.png") });
      await p3.waitForSelector(".scan", { hidden: true, timeout: 8000 });
      check("the group is ticked in the list", !!(await arrivedOf("Dara Sample"))?.on);

      // 4. Another guide's guest, by its whole number.
      await p3.click(".js-scan-open");
      await answer(p3, "ALREADY"); // the camera still sees the first ticket
      await p3.type("#scan-q", THEIRS);
      await p3.click(".js-scan-find");
      const wrong = await answer(p3, "WRONG");
      const screen = await p3.$eval(".scan", (x) => x.innerText);
      check("another guide's guest → red, refused, and told whose guest it is", /ไม่ใช่ลูกค้าของรอบนี้/.test(wrong) && /แขกของไกด์ ?Boon Example/.test(wrong) && /David Example/.test(wrong) && /ยังไม่ได้เช็กอิน/.test(wrong) && !/\+1000/.test(screen), wrong);
      check("…and that booking is untouched", (await prisma.booking.findFirst({ where: { externalRef: THEIRS } }))?.arrivedAt === null);
      if (SHOTS) await p3.screenshot({ path: join(SHOTS, "checkin-wrong-390.png") });

      // 5. No answer from the server: nothing is confirmed.
      await p3.setOfflineMode(true);
      await p3.$eval("#scan-q", (i) => { i.value = ""; });
      await p3.click("#scan-q", { clickCount: 3 });
      await p3.keyboard.press("Backspace");
      await p3.type("#scan-q", "anything");
      await p3.click(".js-scan-find");
      await p3.waitForSelector(".scan-note", { timeout: 15000 });
      const off = await p3.$eval(".scan", (x) => x.innerText);
      check("offline: says not checked in, offers retry, shows no green", /ยังไม่ได้เช็กอิน/.test(off) && (await p3.$('.js-scan-answer[data-kind="CHECKED_IN"]')) === null && (await p3.$(".js-scan-retry")) !== null, off.replace(/\s+/g, " ").slice(0, 200));
      await p3.setOfflineMode(false);
      await p3.click(".js-scan-close");
      await p3.waitForSelector(".scan", { hidden: true, timeout: 5000 });
      check("กลับ closes the scanner and leaves the guide on the sheet", p3.url() === sheetUrl);
      check("no page error on the job sheet", errs.length === 0, errs.join(" | ").slice(0, 300));
    } finally {
      await b2.close();
    }
  }

  const outbound = readFileSync(OUTBOUND, "utf8").trim();
  check("the server called nothing off this machine", outbound === "", outbound.slice(0, 200));
} finally {
  await browser.close();
  server.kill();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nscan ticket e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
