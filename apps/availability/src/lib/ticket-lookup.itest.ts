import { describe, it, expect, beforeAll, beforeEach } from "vitest";

// Scan a guest's ticket (a guide's request, 29 Dec 2026): whose guest is this? Real database.
// Every name and number here is invented.
import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { lookupTicket } from "@/lib/ticket-lookup";

const A = "G-971", B = "G-972";
const TODAY = "2099-06-10", TOMORROW = "2099-06-11";
const NOW = new Date(`${TODAY}T01:00:00Z`).getTime(); // 08:00 in Bangkok
const scan = (text: string, viewerGuideId: string | null = A, typed = false) => lookupTicket({ text, typed, viewerGuideId }, NOW);
const booking = (data: Record<string, unknown>) => prisma.booking.create({ data: { source: "GetYourGuide", tourId: "T-900", date: TODAY, slotIdx: 0, pax: 2, status: "ASSIGNED", ...data } as never });

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide(A, { displayName: "Anong Example" });
  await seedGuide(B, { displayName: "Boon Example" });
  await prisma.tour.create({ data: { id: "T-901", name: "Old Town Food Walk", time: "08:30", durationMin: 180 } });
  // Two guides at 08:30 today, each on a tour of their own.
  await prisma.assignment.create({ data: { guideId: A, date: TODAY, slotIdx: 0, tourId: "T-900", pax: 4 } });
  await prisma.assignment.create({ data: { guideId: B, date: TODAY, slotIdx: 0, tourId: "T-901", pax: 2 } });
  await booking({ externalRef: "GYGTESTA7K2P", confirmationCode: "FOLK-T900000001", externalId: "900000001", customerName: "Anna Sample", pax: 4, assignedGuideId: A, phone: "+10000000001", email: "anna@example.test" });
  // The same booking's hidden copy, as Bókun's search delivers it.
  await booking({ externalRef: "GYGTESTA7K2P", confirmationCode: "GET-900000001", customerName: "Anna Sample", pax: 4, status: "IGNORED" });
  await booking({ externalRef: "GYGTESTB9X4M", confirmationCode: "FOLK-T900000002", customerName: "David Example", tourId: "T-901", assignedGuideId: B });
});

describe("a guide scanning a guest's ticket", () => {
  it("is told the guest is theirs — by the OTA number, by Bókun's code, and by the hidden copy's", async () => {
    for (const code of ["GYGTESTA7K2P", "gygtesta7k2p", "FOLK-T900000001", "GET-900000001", "https://tickets.example.test/v/GYGTESTA7K2P?x=1"]) {
      expect(await scan(code), code).toEqual([{ kind: "MINE", name: "Anna Sample", ref: "GYGTESTA7K2P", pax: 4, date: TODAY, time: "08:30", tour: "Riverside Temples", guide: null }]);
    }
  });

  it("is told whose guest it is when not theirs, and the other guide is told it is theirs", async () => {
    expect(await scan("GYGTESTB9X4M")).toEqual([expect.objectContaining({ kind: "OTHER", name: "David Example", guide: "Boon Example", tour: "Old Town Food Walk" })]);
    expect(await scan("GYGTESTB9X4M", B)).toEqual([expect.objectContaining({ kind: "MINE", guide: null })]);
  });

  it("names the guide to the office", async () => {
    expect(await scan("GYGTESTA7K2P", null)).toEqual([expect.objectContaining({ kind: "ASSIGNED", guide: "Anong Example" })]);
  });

  it("never carries the guest's phone or email", async () => {
    const text = JSON.stringify([...(await scan("GYGTESTA7K2P")), ...(await scan("GYGTESTA7K2P", B))]);
    expect(text).not.toMatch(/10000000001|example\.test/);
  });

  it("says nobody has a booking still waiting in the inbox", async () => {
    await prisma.tour.create({ data: { id: "T-902", name: "Evening Canal Boat", time: "17:30", durationMin: 120 } });
    await booking({ externalRef: "GYGTESTC2B6T", confirmationCode: "FOLK-T900000003", customerName: "Emma Demo", pax: 3, tourId: "T-902", slotIdx: 6, status: "PENDING" });
    expect(await scan("GYGTESTC2B6T")).toEqual([expect.objectContaining({ kind: "WAITING", name: "Emma Demo", time: "17:30", guide: null })]);
  });

  it("says a ticket is for another day, or cancelled", async () => {
    await booking({ externalRef: "GYGTESTD0001", confirmationCode: "FOLK-T900000004", customerName: "Farid Sample", date: TOMORROW });
    await booking({ externalRef: "GYGTESTE0002", confirmationCode: "FOLK-T900000005", customerName: "Gina Sample", status: "CANCELLED" });
    expect(await scan("GYGTESTD0001")).toEqual([expect.objectContaining({ kind: "OTHER_DAY", date: TOMORROW, guide: null })]);
    expect(await scan("GYGTESTE0002")).toEqual([expect.objectContaining({ kind: "CANCELLED" })]);
  });

  it("finds nothing for a code no booking carries", async () => {
    expect(await scan("GYGNOSUCH999")).toEqual([]);
    expect(await scan("https://example.test/some/long/unrelated/link")).toEqual([]);
  });
});

describe("typing instead of scanning", () => {
  it("finds today's booking by the last four of its number, or part of the name", async () => {
    expect(await scan("7k2p", A, true)).toEqual([expect.objectContaining({ kind: "MINE", ref: "GYGTESTA7K2P" })]);
    expect(await scan("david", A, true)).toEqual([expect.objectContaining({ kind: "OTHER", name: "David Example", guide: "Boon Example" })]);
  });

  it("lists each of several matches once — the hidden copy is not a second guest", async () => {
    const found = await scan("ample", A, true);
    expect(found.map((a) => `${a.kind} ${a.name}`)).toEqual(["MINE Anna Sample", "OTHER David Example"]);
    expect((await scan("GYGTEST", A, true))).toEqual([]); // the middle of a number matches nothing
    expect((await scan("a", A, true))).toEqual([]); // too short to search
  });

  it("searches by name among today's bookings only, and a scanned barcode never by name", async () => {
    await booking({ externalRef: "GYGTESTD0001", confirmationCode: "FOLK-T900000004", customerName: "Farid Sample", date: TOMORROW });
    expect(await scan("farid", A, true)).toEqual([]);
    expect(await scan("David Example", A, false)).toEqual([]);
  });
});
