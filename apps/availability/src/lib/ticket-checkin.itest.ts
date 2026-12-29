import { describe, it, expect, beforeAll, beforeEach } from "vitest";

// Scan a ticket, check the guest in, on the guide's own open job (FolkOPS Mobile). Real
// database. Every name and number here is invented.
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { checkInTicket, scanShape, undoCheckIn, type CheckinMethod } from "@/lib/ticket-checkin";
import { guideTourDetails } from "@/lib/guide-schedule";

const A = "G-971", B = "G-972";
const DAY = "2099-06-10", NEXT = "2099-06-11";
const AT = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+07:00`).getTime();
const BEFORE = AT("08:15"), AFTER_START = AT("08:40"), CLOSED = AT("09:05");
const booking = (data: Record<string, unknown>) => prisma.booking.create({ data: { source: "GetYourGuide", tourId: "T-900", date: DAY, slotIdx: 0, pax: 1, status: "ASSIGNED", ...data } as never });
const scan = (text: string, o: { guideId?: string; presentPax?: number; method?: CheckinMethod; auto?: boolean; at?: number; slotIdx?: number; date?: string } = {}) =>
  checkInTicket({ guideId: o.guideId ?? A, guideName: o.guideId === B ? "Boon Example" : "Anong Example", date: o.date ?? DAY, slotIdx: o.slotIdx ?? 0, text, method: o.method ?? "scan", presentPax: o.presentPax, auto: o.auto ?? true, actorId: null, actorRole: "GUIDE" }, o.at ?? BEFORE);
const answer = async (...a: Parameters<typeof scan>) => { const r = await scan(...a); if (!r.ok) throw new Error(r.error); return r.answer; };
const arrived = async (code: string) => (await prisma.booking.findFirst({ where: { confirmationCode: code } }))?.arrivedAt ?? null;
const arrive = (guideId: string, slotIdx = 0) => prisma.checkin.create({ data: { guideId, date: DAY, slotIdx, tourId: "T-900", type: "ARRIVE", at: new Date(AT("08:10")) } as never });

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide(A, { displayName: "Anong Example" });
  await seedGuide(B, { displayName: "Boon Example" });
  await prisma.tour.create({ data: { id: "T-901", name: "Old Town Food Walk", time: "08:30", durationMin: 180 } });
  await prisma.assignment.create({ data: { guideId: A, date: DAY, slotIdx: 0, tourId: "T-900", pax: 5 } });
  await prisma.assignment.create({ data: { guideId: A, date: DAY, slotIdx: 2, tourId: "T-900", pax: 1 } });
  await prisma.assignment.create({ data: { guideId: B, date: DAY, slotIdx: 0, tourId: "T-901", pax: 2 } });
  // A's 08:30: one single ticket (GetYourGuide), one group of four (Viator).
  await booking({ externalRef: "GYGTESTA7K2P", confirmationCode: "FOLK-T900000001", externalId: "900000001", customerName: "Anna Sample", phone: "+10000000001", email: "anna@example.test" });
  await booking({ externalRef: "GYGTESTA7K2P", confirmationCode: "GET-900000001", customerName: "Anna Sample", status: "IGNORED" }); // Bókun's second copy
  await booking({ source: "Viator", externalRef: "1300000042", confirmationCode: "FOLK-T900000003", externalId: "900000003", customerName: "Carlos Example", pax: 4 });
  // B's guest at the same time, A's own guest at 13:30, and a cancelled booking.
  await booking({ externalRef: "GYGTESTB9X4M", confirmationCode: "FOLK-T900000002", customerName: "David Example", tourId: "T-901", pax: 2 });
  await booking({ externalRef: "GYGTESTC1L8Q", confirmationCode: "FOLK-T900000004", customerName: "Erin Example", slotIdx: 2 });
  await booking({ externalRef: "GYGTESTD5W3R", confirmationCode: "FOLK-T900000005", customerName: "Fay Example", status: "CANCELLED" });
  await arrive(A);
});

describe("a guide scanning a ticket on their open job", () => {
  it("checks a one-guest ticket in at once — by the product code, the OTA number, Bókun's own code and a link", async () => {
    for (const code of ["FOLK-T900000001", "gygtesta7k2p", "GET-900000001", "https://tickets.example.test/v/GYGTESTA7K2P?x=1"]) {
      await prisma.booking.updateMany({ data: { arrivedAt: null } });
      const a = await answer(code);
      expect(a, code).toMatchObject({ kind: "CHECKED_IN", presentPax: 1, noShowPax: 0, guest: { bookingNo: "GYGTESTA7K2P", name: "Anna Sample", pax: 1, tour: "Riverside Temples", date: DAY, time: "08:30", guide: "Anong Example" } });
      expect(await arrived("FOLK-T900000001")).toEqual(new Date(BEFORE));
      expect(await arrived("GET-900000001"), "the hidden copy is left alone").toBeNull();
    }
  });

  it("finds a booking by the number inside Bókun's code when only one copy exists", async () => {
    expect(await answer("VIA-900000003", { presentPax: 4 })).toMatchObject({ kind: "CHECKED_IN", guest: { name: "Carlos Example" } });
  });

  it("never sends a phone or an email", async () => {
    expect(JSON.stringify(await answer("FOLK-T900000001"))).not.toMatch(/\+1000|example\.test"/);
  });

  it("asks how many came for a group voucher, then saves the count", async () => {
    expect(await answer("1300000042")).toMatchObject({ kind: "CONFIRM", guest: { name: "Carlos Example", pax: 4, arrivedAt: null } });
    expect(await arrived("FOLK-T900000003")).toBeNull();
    expect(await answer("1300000042", { presentPax: 4 })).toMatchObject({ kind: "CHECKED_IN", presentPax: 4, noShowPax: 0, partialSaved: true });
    expect(await arrived("FOLK-T900000003")).not.toBeNull();
  });

  it("records the absent guests of a group as a partial no-show once the tour has started", async () => {
    await prisma.jobSheet.create({ data: { guideId: A, date: DAY, slotIdx: 0, tourId: "T-900", status: "Confirmed", bookings: [{ name: "Carlos Example", bookingNo: "1300000042", bookedPax: 4, actualPax: null, tickets: "", status: "" }], expenses: [], guideFee: {} } as never });
    expect(await answer("1300000042", { presentPax: 3, at: AFTER_START })).toMatchObject({ kind: "CHECKED_IN", presentPax: 3, noShowPax: 1, partialSaved: true });
    const b = await prisma.booking.findFirst({ where: { confirmationCode: "FOLK-T900000003" } });
    expect([b?.noShowPax, b?.noShow]).toEqual([1, true]);
    const sheet = await prisma.jobSheet.findFirst({ where: { guideId: A, slotIdx: 0 } });
    expect((sheet?.bookings as { actualPax: number; status: string }[])[0]).toMatchObject({ actualPax: 3, status: "partial" });
  });

  it("before the start, checks the group in and tells the app the absent count is not saved yet", async () => {
    expect(await answer("1300000042", { presentPax: 3 })).toMatchObject({ kind: "CHECKED_IN", presentPax: 3, noShowPax: 1, partialSaved: false });
    expect((await prisma.booking.findFirst({ where: { confirmationCode: "FOLK-T900000003" } }))?.noShowPax).toBe(0);
  });

  it("refuses a count of none or more than booked", async () => {
    expect(await scan("1300000042", { presentPax: 5 })).toEqual({ ok: false, status: 400, error: "bad-count" });
    expect(await arrived("FOLK-T900000003")).toBeNull();
  });

  it("says already checked in, with the first time, and never counts a ticket twice", async () => {
    await answer("FOLK-T900000001");
    const again = await answer("GYGTESTA7K2P", { at: AFTER_START });
    expect(again).toMatchObject({ kind: "ALREADY", guest: { arrivedAt: new Date(BEFORE).toISOString() } });
    expect(await arrived("FOLK-T900000001")).toEqual(new Date(BEFORE));
    expect(await prisma.auditLog.count({ where: { action: "booking.arrived" } })).toBe(1);
  });

  it("two phones reading the same ticket at once check it in once", async () => {
    const both = await Promise.all([answer("FOLK-T900000001"), answer("FOLK-T900000001")]);
    expect(both.map((a) => a.kind).sort()).toEqual(["ALREADY", "CHECKED_IN"]);
    expect(await prisma.auditLog.count({ where: { action: "booking.arrived" } })).toBe(1);
  });

  it("refuses another guide's guest and says which guide has them — no phone, no email", async () => {
    await prisma.booking.updateMany({ where: { externalRef: "GYGTESTB9X4M" }, data: { assignedGuideId: B, phone: "+10000000002", email: "david@example.test" } });
    const a = await answer("GYGTESTB9X4M");
    expect(a).toEqual({ kind: "WRONG", where: { name: "David Example", pax: 2, tour: "Old Town Food Walk", date: DAY, time: "08:30", guide: "Boon Example", yours: false } });
    expect(await arrived("FOLK-T900000002")).toBeNull();
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { action: "booking.scan_refused" } }))).not.toMatch(/David|GYGTESTB9X4M/);
  });

  it("refuses the guide's own guest from another departure, and says it is theirs at the other time", async () => {
    expect(await answer("GYGTESTC1L8Q")).toEqual({ kind: "WRONG", where: expect.objectContaining({ name: "Erin Example", time: "13:30", yours: true, guide: null }) });
    expect(await arrived("FOLK-T900000004")).toBeNull();
  });

  it("rejects a cancelled booking and an unknown code, keeping only the code's shape", async () => {
    expect(await answer("GYGTESTD5W3R")).toEqual({ kind: "CANCELLED" });
    expect(await answer("https://tickets.example.test/x/ZZ99-unknown")).toEqual({ kind: "UNKNOWN" });
    const log = await prisma.auditLog.findFirst({ where: { action: "booking.scan_refused" }, orderBy: { createdAt: "desc" } });
    expect(log?.detail).toMatchObject({ result: "UNKNOWN", shape: "link tickets.example.test · 43 chars" });
  });

  it("rejects a booking cancelled a moment before the scan lands", async () => {
    await prisma.booking.updateMany({ where: { confirmationCode: "FOLK-T900000001" }, data: { status: "CANCELLED" } });
    expect(await answer("FOLK-T900000001")).toEqual({ kind: "CANCELLED" });
  });

  it("does not check anyone in before the guide has checked in, or after the window closes", async () => {
    await prisma.checkin.deleteMany({});
    expect(await answer("FOLK-T900000001")).toMatchObject({ kind: "NOT_OPEN", why: "before-checkin", guest: { name: "Anna Sample" } });
    await arrive(A);
    expect(await answer("FOLK-T900000001", { at: CLOSED })).toMatchObject({ kind: "NOT_OPEN", why: "closed" });
    expect(await arrived("FOLK-T900000001")).toBeNull();
  });

  it("with automatic check-in off, even a one-guest ticket waits for the guide's tap", async () => {
    expect(await answer("FOLK-T900000001", { auto: false })).toMatchObject({ kind: "CONFIRM" });
    expect(await arrived("FOLK-T900000001")).toBeNull();
    expect(await answer("FOLK-T900000001", { auto: false, presentPax: 1 })).toMatchObject({ kind: "CHECKED_IN" });
  });

  it("is refused for a departure the guide is not on", async () => {
    expect(await scan("FOLK-T900000001", { date: NEXT })).toEqual({ ok: false, status: 404, error: "not-assigned" });
    expect(await scan("FOLK-T900000001", { guideId: B, slotIdx: 2 })).toEqual({ ok: false, status: 404, error: "not-assigned" });
  });
});

describe("looking a guest up by hand", () => {
  it("finds the guide's own guest by the end of the number or part of the name, and asks before checking in", async () => {
    expect(await answer("7K2P", { method: "typed" })).toMatchObject({ kind: "CONFIRM", guest: { name: "Anna Sample" } });
    expect(await answer("carlos", { method: "typed" })).toMatchObject({ kind: "CONFIRM", guest: { name: "Carlos Example" } });
    expect(await arrived("FOLK-T900000001")).toBeNull();
  });

  it("offers a choice when several of the guide's guests fit, and never another guide's", async () => {
    const a = await answer("ple", { method: "typed" });
    expect(a.kind === "CHOOSE" && a.guests.map((g) => g.name)).toEqual(["Anna Sample", "Carlos Example"]);
    expect(await answer("David", { method: "typed" })).toEqual({ kind: "UNKNOWN" });
    expect(await answer("9X4M", { method: "typed" }), "a typed fragment never reaches another guide's list").toEqual({ kind: "UNKNOWN" });
  });

  it("a manual tick writes the same arrival, marked manual", async () => {
    expect(await answer("GYGTESTA7K2P", { method: "manual", presentPax: 1 })).toMatchObject({ kind: "CHECKED_IN" });
    const log = await prisma.auditLog.findFirst({ where: { action: "booking.arrived" } });
    expect(log?.detail).toMatchObject({ method: "manual", guideId: A, presentPax: 1 });
  });
});

describe("unticking and the guest list", () => {
  it("unticks the guide's own guest, and not another guide's", async () => {
    await answer("FOLK-T900000001");
    expect(await undoCheckIn({ guideId: A, date: DAY, slotIdx: 0, bookingNo: "GYGTESTA7K2P", actorId: null, actorRole: "GUIDE" }, BEFORE)).toEqual({ ok: true });
    expect(await arrived("FOLK-T900000001")).toBeNull();
    expect(await undoCheckIn({ guideId: A, date: DAY, slotIdx: 0, bookingNo: "GYGTESTB9X4M", actorId: null, actorRole: "GUIDE" }, BEFORE)).toMatchObject({ ok: false, error: "booking-not-found" });
  });

  it("the job screen's guest list carries each guest's check-in time", async () => {
    await answer("FOLK-T900000001");
    const d = await guideTourDetails(A, DAY, 0, { ownShareOnly: true });
    expect(d?.bookings.map((b) => [b.customerName, b.arrivedAt]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))).toEqual([["Anna Sample", new Date(BEFORE).toISOString()], ["Carlos Example", null]]);
  });
});

describe("the shape kept of an unreadable code", () => {
  it("masks every letter and digit", () => {
    expect(scanShape("AB-12cd")).toBe("AA-99aa · 7 chars");
  });
});
