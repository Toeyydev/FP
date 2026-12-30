import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// The private combined tour has its own code per round (owner, 26 Dec 2026): T-010 08:30,
// T-011 10:30, T-012 12:30, T-013 14:30. A private party and the join-in group at one time are
// then two tours, each with its own guide. Real database, real routes; every message channel
// mocked. All data invented — this repo is public.
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);
vi.mock("@/lib/push", async (orig) => ({ ...(await orig<typeof import("@/lib/push")>()), sendPushToUser: vi.fn(async () => 0) }));
vi.mock("@/lib/line", async (orig) => ({ ...(await orig<typeof import("@/lib/line")>()), lineEnabled: false }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/tour-calendar-sync", async (orig) => ({ ...(await orig<typeof import("@/lib/tour-calendar-sync")>()), removeTourEvents: vi.fn(async () => {}), pushTourToCalendars: vi.fn(async () => {}) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { GET, POST } from "@/app/api/bookings/route";
import { POST as PLACE } from "@/app/api/bookings/place/route";
import { SLOT_TIMES } from "@/lib/slots";
import { importParsed, reconcileAssignedBookings } from "@/lib/booking-import";
import { productKey } from "@/lib/bookings";

const DATE = new Date(Date.now() + 6 * 86400_000 + 7 * 3600_000).toISOString().slice(0, 10);
const at = (t: string) => SLOT_TIMES.indexOf(t);
const NAME = "Example : Grand Palace , Wat Pho & Wat Arun";
const req = (url: string, body: unknown) => new NextRequest(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const update = async (body: Record<string, unknown>) => { const r = await POST(req("http://test.local/api/bookings", { action: "update", ...body })); return { status: r.status, body: await r.json() }; };
const place = async (id: string, guideId: string) => { const r = await PLACE(req("http://test.local/api/bookings/place", { bookingIds: [id], guideId, addGuide: true })); return { status: r.status, body: await r.json() }; };
const inbox = async () => (await (await GET(new NextRequest("http://test.local/api/bookings"))).json()).bookings as { externalRef: string; guideId: string | null; needsGuide: unknown[] | null; otherTourGuide?: unknown }[];
const arrive = (ref: string, t: string, isPrivate: boolean, pax = 2) => importParsed(
  { externalId: `EX-${ref}`, externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, pax, productName: NAME, rateTitle: isPrivate ? "Private only your group - excluded entrance tickets" : "Standard rate", startTime: t, slotIdx: at(t) },
  { source: "GetYourGuide", cancelled: false, via: "webhook" });
const row = (ref: string) => prisma.booking.findFirstOrThrow({ where: { externalRef: ref } });
const jobs = async () => (await prisma.assignment.findMany({ where: { date: DATE }, orderBy: { guideId: "asc" } })).map((a) => [a.guideId, a.tourId, SLOT_TIMES[a.slotIdx]]);
const sheetRefs = async (guideId: string) => ((await prisma.jobSheet.findFirstOrThrow({ where: { guideId, date: DATE } })).bookings as { bookingNo: string }[]).map((b) => b.bookingNo);

beforeAll(requireTestDatabase);
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await seedGuide("G-961", { displayName: "Nok Example" });
  await seedGuide("G-962", { displayName: "Lek Example" });
  for (const id of ["T-001", "T-002", "T-005", "T-010", "T-011", "T-012", "T-013"]) await prisma.tour.create({ data: { id, name: `Example ${id}`, time: "", durationMin: 240 } });
  await prisma.productMap.deleteMany({});
  await prisma.productMap.create({ data: { productKey: productKey(NAME), productName: NAME, tourId: "T-001" } });
  const op = await prisma.user.create({ data: { email: "op@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
  authMock.auth.mockResolvedValue({ user: { id: op.id, role: "OPERATOR" } });
});

describe("the code follows the round", () => {
  it("each private round arrives with its own code, and a sync keeps it", async () => {
    for (const [t, id] of [["08:30", "T-010"], ["10:30", "T-011"], ["12:30", "T-012"], ["14:30", "T-013"]]) {
      await arrive(`EX${t}`, t, true); await arrive(`EX${t}`, t, true);
      expect(await row(`EX${t}`)).toMatchObject({ tourId: id, isPrivate: true, startTime: t });
    }
    await arrive("EXJOIN", "08:30", false);
    expect((await row("EXJOIN")).tourId).toBe("T-001");
  });
  it("a waiting one filed before the codes existed gets its code from the sweep; a guide's job keeps its own", async () => {
    const base = { source: "GetYourGuide", date: DATE, slotIdx: at("10:30"), tourId: "T-001", pax: 2, isPrivate: true };
    await prisma.booking.create({ data: { ...base, externalRef: "EXWAIT", status: "PENDING" } });
    await prisma.assignment.create({ data: { guideId: "G-961", date: DATE, slotIdx: at("12:30"), tourId: "T-001", pax: 2 } });
    await prisma.booking.create({ data: { ...base, slotIdx: at("12:30"), externalRef: "EXHELD", status: "OFFERED", assignedGuideId: "G-961" } });
    await reconcileAssignedBookings(true);
    expect((await row("EXWAIT")).tourId).toBe("T-011");
    expect(await row("EXHELD")).toMatchObject({ tourId: "T-001", assignedGuideId: "G-961" });
  });
  // Owner, 27 Dec 2026: 08:30, 10:30, 12:30 and 14:30 are the private rounds. The join-in group
  // leaves at 08:30 too, so there the Rate decides; the other three are private whatever it says.
  it("10:30, 12:30 and 14:30 are private whatever the Rate says; 08:30 and 13:30 join-ins stay join-in; an untick is kept", async () => {
    for (const [t, id] of [["10:30", "T-011"], ["12:30", "T-012"], ["14:30", "T-013"]]) {
      await arrive(`EXSTD${t}`, t, false);
      expect(await row(`EXSTD${t}`)).toMatchObject({ isPrivate: true, tourId: id });
    }
    for (const t of ["08:30", "13:30"]) { await arrive(`EXSTD${t}`, t, false); expect((await row(`EXSTD${t}`)).isPrivate).toBe(false); }
    const b = await row("EXSTD12:30");
    await update({ id: b.id, tourId: "T-012", isPrivate: false });
    await reconcileAssignedBookings(true);
    expect((await row("EXSTD12:30")).isPrivate).toBe(false);
  });
  it("a private round's job is locked: the next booking there never flows into it", async () => {
    for (const t of ["08:30", "10:30", "12:30", "14:30"]) {
      await arrive(`EXFIRST${t}`, t, true);
      const first = await row(`EXFIRST${t}`);
      await prisma.assignment.create({ data: { guideId: "G-961", date: DATE, slotIdx: at(t), tourId: first.tourId!, pax: 2 } });
      await prisma.booking.update({ where: { id: first.id }, data: { status: "OFFERED", assignedGuideId: "G-961" } });
      await arrive(`EXNEXT${t}`, t, false);
      await reconcileAssignedBookings(true);
      expect(await row(`EXNEXT${t}`)).toMatchObject({ status: "PENDING", assignedGuideId: null });
      expect((await prisma.assignment.findFirstOrThrow({ where: { guideId: "G-961", date: DATE, slotIdx: at(t) } })).pax).toBe(2);
    }
  });
  it("an operator's edits: another round, and no longer private; the product stays mapped to the join-in tour", async () => {
    await arrive("EXEDIT", "10:30", true);
    const b = await row("EXEDIT");
    expect((await update({ id: b.id, tourId: "T-011", slotIdx: at("12:30"), isPrivate: true })).status).toBe(200);
    expect(await row("EXEDIT")).toMatchObject({ tourId: "T-012", startTime: "12:30" });
    await update({ id: b.id, tourId: "T-012", isPrivate: false });
    expect((await row("EXEDIT")).tourId).toBe("T-002");
    expect((await prisma.productMap.findFirstOrThrow({ where: { productKey: productKey(NAME) } })).tourId).not.toMatch(/T-01[0-3]/);
  });
  it("the hidden second copy of a live booking cannot be brought back", async () => {
    const mk = (status: "PENDING" | "IGNORED") => prisma.booking.create({ data: { source: "GetYourGuide", externalRef: "EXTWIN", date: DATE, slotIdx: at("13:30"), tourId: "T-002", pax: 4, status } });
    await mk("PENDING"); const hidden = await mk("IGNORED");
    expect(await update({ id: hidden.id, status: "PENDING", slotIdx: at("12:30") })).toMatchObject({ status: 409, body: { error: "copy-of-live" } });
    expect(await prisma.booking.findUniqueOrThrow({ where: { id: hidden.id } })).toMatchObject({ status: "IGNORED", slotIdx: at("13:30") });
  });
});

describe("private and join-in at 08:30", () => {
  for (const first of ["private", "join-in"]) it(`${first} given a guide first: two jobs, two guides, each with their own guests`, async () => {
    await arrive("EXPRIV", "08:30", true); await arrive("EXJOIN", "08:30", false);
    expect((await inbox()).map((b) => b.needsGuide)).toEqual([[], []]);
    const order = first === "private" ? [["EXPRIV", "G-961"], ["EXJOIN", "G-962"]] : [["EXJOIN", "G-962"], ["EXPRIV", "G-961"]];
    for (const [ref, g] of order) { const r = await place((await row(ref)).id, g); expect(r.status, JSON.stringify(r.body)).toBe(200); }
    expect(await jobs()).toEqual([["G-961", "T-010", "08:30"], ["G-962", "T-001", "08:30"]]);
    expect([await sheetRefs("G-961"), await sheetRefs("G-962")]).toEqual([["EXPRIV"], ["EXJOIN"]]);
    await reconcileAssignedBookings(true);
    expect([await sheetRefs("G-961"), await sheetRefs("G-962")]).toEqual([["EXPRIV"], ["EXJOIN"]]);
  });
  it("a private party moved here from another round, still marked Assigned with no guide, gets its own guide", async () => {
    await arrive("EXJOIN", "08:30", false);
    await prisma.assignment.create({ data: { guideId: "G-962", date: DATE, slotIdx: at("08:30"), tourId: "T-001", pax: 2 } });
    await prisma.booking.update({ where: { id: (await row("EXJOIN")).id }, data: { status: "OFFERED" } });
    await arrive("EXPRIV", "10:30", true);
    // The office moves it to 08:30; it carries a stale "Assigned" and no guide.
    await prisma.booking.update({ where: { id: (await row("EXPRIV")).id }, data: { slotIdx: at("08:30"), tourId: "T-010", status: "ASSIGNED", datePinned: true } });
    const card = (await inbox()).find((b) => b.externalRef === "EXPRIV");
    expect(card, "offered its own guide, not the whole-time buttons").toMatchObject({ guideId: null, needsGuide: [], otherTourGuide: null });
    const r = await place((await row("EXPRIV")).id, "G-961");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await jobs()).toEqual([["G-961", "T-010", "08:30"], ["G-962", "T-001", "08:30"]]);
    expect(await sheetRefs("G-961")).toEqual(["EXPRIV"]);
    expect(await row("EXJOIN"), "the join-in guide keeps their guest").toMatchObject({ assignedGuideId: "G-962" });
  });
  it("a join-in booking arriving later goes to the join-in guide, never the private one", async () => {
    await arrive("EXPRIV", "08:30", true); await arrive("EXJOIN", "08:30", false);
    await place((await row("EXPRIV")).id, "G-961"); await place((await row("EXJOIN")).id, "G-962");
    await arrive("EXLATE", "08:30", false, 3);
    expect(await sheetRefs("G-961")).toEqual(["EXPRIV"]);
    expect((await sheetRefs("G-962")).sort()).toEqual(["EXJOIN", "EXLATE"]);
  });
});

// Owner, 27 Dec 2026: "Rate Only for you คือ Private". The product was new, so nobody had mapped it.
describe("the Rate Only for you", () => {
  const NEW = "Example: Private Grand Palace, Wat Pho & Wat Arun Walk";
  const only = (ref: string, t: string, productName = NEW) => importParsed(
    { externalId: `EX-${ref}`, externalRef: ref, confirmationCode: `CODE-${ref}`, customerName: `Guest ${ref}`, date: DATE, pax: 4, productName, rateTitle: "Only for you", startTime: t, slotIdx: at(t) },
    { source: "GetYourGuide", cancelled: false, via: "webhook" });
  const alerts = () => prisma.notification.count({ where: { message: { contains: "is not mapped to a tour" } } });
  it("arrives private, with the code of its round and no mapping to wait for", async () => {
    for (const [t, id] of [["08:30", "T-010"], ["10:30", "T-011"], ["12:30", "T-012"], ["14:30", "T-013"], ["13:30", "T-002"]]) {
      await only(`EX${t}`, t);
      expect(await row(`EX${t}`)).toMatchObject({ tourId: id, isPrivate: true, status: "PENDING" });
    }
    expect(await alerts()).toBe(0);
  });
  it("is private when only the channel's name came with it", async () => {
    await prisma.productMap.create({ data: { productKey: productKey("GetYourGuide"), productName: "GetYourGuide", tourId: "T-001" } });
    await only("EXCHANNEL", "08:30", "GetYourGuide");
    expect(await row("EXCHANNEL")).toMatchObject({ tourId: "T-010", isPrivate: true });
  });
  it("one already waiting without a tour is filed by the sweep; another product still asks to be mapped", async () => {
    await prisma.booking.create({ data: { source: "GetYourGuide", externalRef: "EXOLD", date: DATE, slotIdx: at("08:30"), pax: 4, productName: NEW, rateTitle: "Only for you", isPrivate: true, status: "PENDING" } });
    await only("EXOTHER", "08:30", "Example Private River Walk");
    await reconcileAssignedBookings(true);
    expect((await row("EXOLD")).tourId).toBe("T-010");
    expect(await row("EXOTHER")).toMatchObject({ tourId: null, isPrivate: true });
    expect(await alerts()).toBe(1);
  });
});

// Owner, 27 Dec 2026: the guide saw a booking the office could not find.
describe("the office sees what the guide sees", () => {
  const all = async (qs: string) => (await (await GET(new NextRequest(`http://test.local/api/bookings?view=all&${qs}`))).json()).bookings as { status: string; slotIdx: number; guideId: string | null }[];
  it("All bookings names no guide for a booking that still waits beside another guide's job", async () => {
    await prisma.booking.create({ data: { source: "GetYourGuide", externalRef: "EXJOIN", date: DATE, slotIdx: at("13:30"), tourId: "T-002", pax: 2, status: "OFFERED" } });
    await prisma.assignment.create({ data: { guideId: "G-961", date: DATE, slotIdx: at("13:30"), tourId: "T-002", pax: 2 } });
    await arrive("EXPRIV", "13:30", true);
    expect(await row("EXPRIV")).toMatchObject({ status: "PENDING", assignedGuideId: null });
    expect((await all("q=EXPRIV"))[0].guideId).toBeNull();
    expect((await all("q=EXJOIN"))[0].guideId).toBe("G-961");
  });
  it("All bookings lists a rebooked guest once: the live booking, with its guide; the old rows on request", async () => {
    const base = { source: "GetYourGuide", externalRef: "EXREBOOK", date: DATE, pax: 3 };
    await prisma.booking.create({ data: { ...base, slotIdx: at("08:30"), tourId: "T-001", status: "CANCELLED" } });
    await prisma.booking.create({ data: { ...base, slotIdx: at("13:30"), status: "IGNORED" } });
    await prisma.booking.create({ data: { ...base, slotIdx: at("13:30"), tourId: "T-002", status: "OFFERED", assignedGuideId: "G-961" } });
    await prisma.assignment.create({ data: { guideId: "G-961", date: DATE, slotIdx: at("13:30"), tourId: "T-002", pax: 3 } });
    const rows = await all("q=EXREBOOK");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "OFFERED", slotIdx: at("13:30"), guideId: "G-961" });
    expect(await all("q=EXREBOOK&status=CANCELLED")).toHaveLength(1);
    // A cancelled booking with no live one behind it is still listed.
    await prisma.booking.create({ data: { source: "GetYourGuide", externalRef: "EXGONE", date: DATE, slotIdx: 0, pax: 1, status: "CANCELLED" } });
    expect(await all("q=EXGONE")).toHaveLength(1);
  });
  // 27 Dec 2026: the last guest to join beside a private party stayed untagged until the next one
  // arrived, so the guide had no phone number for them.
  it("a guest who joins beside a private party is tagged to the guide at once; one left untagged before is tagged by the sweep", async () => {
    await arrive("EXPRIV", "08:30", true);
    expect((await place((await row("EXPRIV")).id, "G-962")).status).toBe(200);
    await arrive("EXJOIN1", "08:30", false);
    expect((await place((await row("EXJOIN1")).id, "G-961")).status).toBe(200);
    await arrive("EXJOIN2", "08:30", false);
    expect(await row("EXJOIN2")).toMatchObject({ status: "OFFERED", assignedGuideId: "G-961" });
    expect(await sheetRefs("G-961")).toEqual(["EXJOIN1", "EXJOIN2"]);
    await prisma.booking.updateMany({ where: { externalRef: "EXJOIN2" }, data: { assignedGuideId: null } });
    await reconcileAssignedBookings(true);
    expect((await row("EXJOIN2")).assignedGuideId).toBe("G-961");
    expect((await row("EXPRIV")).assignedGuideId).toBe("G-962");
    // Nothing left to do: the sweep does not run the departure again.
    const at0 = (await prisma.jobSheet.findFirstOrThrow({ where: { guideId: "G-961", date: DATE } })).updatedAt;
    await reconcileAssignedBookings(true);
    expect((await prisma.jobSheet.findFirstOrThrow({ where: { guideId: "G-961", date: DATE } })).updatedAt).toEqual(at0);
  });
  it("the inbox keeps today's tour after it starts while a guide has it", async () => {
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const early = at("07:00");
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${today}T03:00:00Z`) }); // 10:00 in Bangkok
    try {
      await prisma.assignment.create({ data: { guideId: "G-961", date: today, slotIdx: early, tourId: "T-005", pax: 2 } });
      await prisma.booking.create({ data: { source: "manual", externalRef: "EXRUN", date: today, slotIdx: early, tourId: "T-005", pax: 2, status: "OFFERED" } });
      await prisma.booking.create({ data: { source: "manual", externalRef: "EXMISSED", date: today, slotIdx: 0, tourId: "T-005", pax: 2, status: "PENDING" } });
      const refs = (await inbox()).map((b) => b.externalRef);
      expect(refs).toContain("EXRUN");
      expect(refs).not.toContain("EXMISSED");
    } finally { vi.useRealTimers(); }
  });
});
