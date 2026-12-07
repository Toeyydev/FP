import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The office records a job's Extras cash as received (owner, 7 Dec 2026): the money is in the
// company account and the guide sent no slip. Confirmed in one step, the same PEAK bank clearing
// as a guide's hand-in. Every name, number and reference is invented.

import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import { seedUpsellProducts } from "./catalog";
import { addDays, bangkokToday } from "./products";
import { recordRouteExtensionSale } from "./sales";
import { chooseGuests } from "@/test/upsell-allocation";
import { SettlementError, handInView, recordReceivedByOffice, setReceivingAccount, uploadHandInSlip } from "./settlement";

const TODAY = bangkokToday();
const G = "G-971", TOUR = "T-005";
let guide = { userId: "", guideId: G };
let admin = { userId: "" }, operator = { userId: "" };
let jobId = "";
let n = 0;
const key = () => `test-key-${String(++n).padStart(4, "0")}-${Math.random().toString(36).slice(2, 10)}`;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
async function code(p: Promise<unknown>) {
  try { await p; return "OK"; } catch (e) { return e instanceof SettlementError ? e.code : `UNEXPECTED: ${String((e as Error).message).slice(0, 300)}`; }
}
async function evidence(uploadedBy?: string) {
  const x = Math.random().toString(36).slice(2, 12);
  return (await prisma.paymentEvidence.create({ data: { googleDriveFileId: `drive-${x}`, fileHash: `hash-${x}`, driveLink: `https://example.test/statement-${x}`, guideId: G, slipUploadedBy: uploadedBy ?? null } })).id;
}
async function sale(guests: number) {
  const v = await prisma.upsellProductVersion.findFirstOrThrow({ where: { product: { productCode: "RTE-WPWA" } }, orderBy: { version: "desc" } });
  return (await recordRouteExtensionSale(prisma, { requestKey: key(), jobSheetId: jobId, productVersionId: v.id, guests, expectedUnitPriceSatang: v.unitPriceSatang, ...(await chooseGuests(prisma, jobId, v.id, guests)) }, guide)).sale;
}
const received = async (over: Partial<Parameters<typeof recordReceivedByOffice>[2]> = {}, by = admin) =>
  recordReceivedByOffice(prisma, by, { jobSheetId: jobId, amountSatang: 20000, transferredAt: ago(60), bankRef: "INVREF0001", evidenceId: await evidence(), reason: "Guide paid in, sent no slip — seen on the statement", ...over });

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  vi.stubEnv("UPSELL_ENABLED", "1");
  vi.stubEnv("UPSELL_ROUTE_EXTENSION_ENABLED", "1");
  guide = { userId: (await seedGuide(G)).id, guideId: G };
  await prisma.user.update({ where: { id: guide.userId }, data: { peakContactId: "ct-guide-test" } });
  for (const [id, name] of [[TOUR, "Invented Palace Tour"], ["T-001", "Invented Three Temples"], ["T-002", "Invented Three Temples PM"]]) {
    await prisma.tour.upsert({ where: { id }, update: {}, create: { id, name, time: "14.00 PM" } });
  }
  admin = { userId: (await prisma.user.create({ data: { email: "admin-recv@example.test", displayName: "Admin Example", role: "ADMIN", state: "ACTIVE" } })).id };
  operator = { userId: (await prisma.user.create({ data: { email: "ops-recv@example.test", displayName: "Operator Example", role: "OPERATOR", state: "ACTIVE" } })).id };
  await seedUpsellProducts(prisma, TODAY);
  const v = await prisma.upsellProductVersion.findFirstOrThrow({ where: { product: { productCode: "RTE-WPWA" } } });
  await prisma.upsellProductVersion.update({ where: { id: v.id }, data: { eligibleSourceTourIds: [TOUR], activeFrom: new Date(`${addDays(TODAY, -1)}T00:00:00Z`) } });
  await prisma.upsellProduct.update({ where: { productCode: "RTE-WPWA" }, data: { active: true } });
  await prisma.assignment.create({ data: { guideId: G, date: TODAY, slotIdx: 2, tourId: TOUR } });
  await prisma.booking.create({ data: { source: "manual", externalId: `bk-${Math.random()}`, tourId: TOUR, date: TODAY, slotIdx: 2, pax: 4, status: "ASSIGNED", customerName: "Invented Guest" } });
  jobId = (await prisma.jobSheet.create({ data: { guideId: G, date: TODAY, slotIdx: 2, tourId: TOUR, bookings: [{ name: "Invented Guest", bookingNo: "INV-1", bookedPax: 4 }] } })).id;
  await setReceivingAccount(prisma, admin, { peakPaymentMethodId: "pm-4321", label: "Extras (example)", confirmSuitable: true },
    async (id) => ({ id, name: "Invented Bank", bankAccountKey: "ACC:9990004321", accountDisplay: "···4321" }));
});
afterEach(() => vi.unstubAllEnvs());

describe("the office records Extras cash as received, without a slip from the guide", () => {
  it("confirms it at once: nothing owed, one confirmed transfer, the PEAK bank clearing queued, audited with the reason", async () => {
    await sale(1);
    expect((await handInView(prisma, G, jobId)).heldSatang).toBe(20000);
    const s = await received();
    expect(s.status).toBe("CONFIRMED");
    const v = await handInView(prisma, G, jobId);
    expect(v.heldSatang).toBe(0);
    expect(v.status).toBe("CONFIRMED");
    expect(v.transfers.map((t) => [t.status, t.amountSatang, t.bankRef, t.toAccount])).toEqual([["CONFIRMED", 20000, "INVREF0001", "···4321"]]);
    const clearing = await prisma.upsellPeakEvent.findMany({ where: { eventKind: "BANK_CLEARING" } });
    expect(clearing).toHaveLength(1);
    expect(clearing[0].payload).toMatchObject({ settlementNo: s.settlementNo, totalSatang: 20000, guideId: G });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "upsell.hand_in_recorded_by_office" } });
    expect(audit.actorId).toBe(admin.userId);
    expect(audit.detail).toMatchObject({ amountSatang: 20000, bankRef: "INVREF0001", reason: expect.stringMatching(/no slip/) });
    expect(await prisma.auditLog.count({ where: { action: "upsell.hand_in_confirmed" } })).toBe(1);
  });

  it("works before the end-tour report is sent", async () => {
    await sale(1);
    expect(await prisma.tourReport.count()).toBe(0);
    expect(await code(received())).toBe("OK");
  });

  it("refuses a wrong amount, an operator, a missing reason or proof, and a second time", async () => {
    await sale(1);
    expect(await code(received({ amountSatang: 15000 }))).toBe("NOT_EXACT");
    expect(await code(received({}, operator))).toBe("ADMIN_ONLY");
    expect(await code(received({ reason: "x" }))).toBe("REASON");
    expect(await code(received({ evidenceId: "" }))).toBe("SLIP");
    expect(await code(received({ transferredAt: new Date(Date.now() + 3_600_000).toISOString() }))).toBe("TRANSFER_TIME");
    expect(await prisma.cashSettlementTransfer.count()).toBe(0);
    expect(await code(received())).toBe("OK");
    expect(await code(received({ bankRef: "INVREF0002" }))).toBe("NOTHING_OWED");
  });

  it("refuses when nothing is owed", async () => {
    expect(await code(received())).toBe("NOTHING_OWED");
  });

  it("leaves a hand-in the guide started with slips to Check slips", async () => {
    await sale(1);
    await prisma.tourReport.create({ data: { guideId: G, date: TODAY, slotIdx: 2, tourId: TOUR } });
    await uploadHandInSlip(prisma, guide, { jobSheetId: jobId, evidenceId: await evidence(guide.userId) });
    expect(await code(received())).toBe("SLIPS_IN_USE");
  });

  it("a bank reference already used elsewhere is refused", async () => {
    await sale(1);
    await received();
    // a second job of the same guide, same reference
    await prisma.assignment.create({ data: { guideId: G, date: TODAY, slotIdx: 3, tourId: TOUR } });
    await prisma.booking.create({ data: { source: "manual", externalId: `bk-${Math.random()}`, tourId: TOUR, date: TODAY, slotIdx: 3, pax: 2, status: "ASSIGNED", customerName: "Other Guest" } });
    jobId = (await prisma.jobSheet.create({ data: { guideId: G, date: TODAY, slotIdx: 3, tourId: TOUR, bookings: [{ name: "Other Guest", bookingNo: "INV-2", bookedPax: 2 }] } })).id;
    await sale(1);
    expect(await code(received())).toBe("BANK_TRANSFER_USED");
  });
});
