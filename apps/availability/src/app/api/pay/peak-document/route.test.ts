import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

// All data here is invented (fictional month and amounts) — this repo is public.
//
// Mocked at the seams only — the database, Drive, PEAK's network calls and auth. The
// loader, the claim transaction, the paid/failed writes and the document builder are
// the REAL ones, so these tests check the actual queries that lock the jobs and point
// every one of them at the same document.

type Row = Record<string, any>;
type Where = Record<string, any>;

const db = vi.hoisted(() => ({
  users: [] as Row[], sheets: [] as Row[], assigns: [] as Row[], pays: [] as Row[], payrolls: [] as Row[], docs: [] as Row[], tours: [] as Row[], audits: [] as Row[],
  payments: [] as Row[], paymentJobs: [] as Row[], paymentAdjustments: [] as Row[],
  // Company advances on record (lib/advances/coverage): { guideId, date, slotIdx, reversedAt, amountSatang, allowedCategories }.
  advances: [] as Row[],
}));

const prismaMock = vi.hoisted(() => {
  const matchValue = (v: any, cond: any): boolean => {
    if (cond === null) return v === null || v === undefined;
    if (cond && typeof cond === "object" && !Array.isArray(cond)) {
      if ("not" in cond) return cond.not === null ? v !== null && v !== undefined : v !== cond.not;
      if ("in" in cond) return cond.in.includes(v);
      if ("startsWith" in cond) return typeof v === "string" && v.startsWith(cond.startsWith);
      if ("gte" in cond || "lte" in cond) return (cond.gte === undefined || v >= cond.gte) && (cond.lte === undefined || v <= cond.lte);
    }
    return v === cond;
  };
  const matches = (row: Row, where: Where = {}): boolean =>
    Object.entries(where).every(([k, cond]) => {
      if (k === "OR") return (cond as Where[]).some((w) => matches(row, w));
      if (k === "guideId_date_slotIdx") return row.guideId === cond.guideId && row.date === cond.date && row.slotIdx === cond.slotIdx;
      return matchValue(row[k], cond);
    });
  const table = (rows: () => Row[]) => ({
    findMany: vi.fn(async ({ where }: { where?: Where } = {}) => rows().filter((r) => matches(r, where)).map((r) => ({ ...r }))),
    findUnique: vi.fn(async ({ where }: { where: Where }) => { const r = rows().find((x) => matches(x, where)); return r ? { ...r } : null; }),
    findFirst: vi.fn(async ({ where }: { where?: Where } = {}) => { const r = rows().find((x) => matches(x, where)); return r ? { ...r } : null; }),
    count: vi.fn(async ({ where }: { where?: Where } = {}) => rows().filter((r) => matches(r, where)).length),
    create: vi.fn(async ({ data }: { data: Row }) => {
      if (data.paymentRef && rows().some((r) => r.paymentRef === data.paymentRef)) throw Object.assign(new Error("unique"), { code: "P2002" });
      const r = { id: `id_${rows().length}`, createdAt: new Date(), updatedAt: new Date(), ...data }; rows().push(r); return { ...r };
    }),
    update: vi.fn(async ({ where, data }: { where: Where; data: Row }) => {
      const r = rows().find((x) => matches(x, where)); if (!r) throw new Error("not found"); Object.assign(r, data, { updatedAt: new Date() }); return { ...r };
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Where; data: Row }) => {
      const hit = rows().filter((x) => matches(x, where)); hit.forEach((r) => Object.assign(r, data, { updatedAt: new Date() })); return { count: hit.length };
    }),
    upsert: vi.fn(async ({ where, create, update }: { where: Where; create: Row; update: Row }) => {
      const r = rows().find((x) => matches(x, where));
      if (r) { Object.assign(r, update); return { ...r }; }
      const n = { status: "PENDING", peakPaymentRef: null, peakDocumentId: null, peakRef: null, eslipUrl: null, slips: null, ...create };
      rows().push(n); return { ...n };
    }),
  });
  const client: Row = {
    user: table(() => db.users),
    jobSheet: table(() => db.sheets),
    assignment: table(() => db.assigns),
    booking: { findMany: vi.fn(async () => []) },
    tourPayment: table(() => db.pays),
    payrollStatus: table(() => db.payrolls),
    guidePaymentDocument: table(() => db.docs),
    // Payments v2: a settled document records a real payment (FOLK-PMT-…) through the
    // canonical service, so these tables take part in stage 2.
    guidePayment: {
      ...table(() => db.payments),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const { jobs, adjustments, ...rest } = data;
        const row = { id: `gp_${db.payments.length}`, createdAt: new Date(), ...rest };
        db.payments.push(row);
        for (const j of jobs?.create ?? []) db.paymentJobs.push({ id: `gpj_${db.paymentJobs.length}`, paymentId: row.id, active: true, ...j });
        for (const a of adjustments?.create ?? []) db.paymentAdjustments.push({ id: `gpa_${db.paymentAdjustments.length}`, paymentId: row.id, ...a });
        return { ...row };
      }),
    },
    guidePaymentJob: table(() => db.paymentJobs),
    guideAdvance: table(() => db.advances),
    guidePaymentAdjustment: table(() => db.paymentAdjustments),
    tour: table(() => db.tours),
    auditLog: table(() => db.audits),
    // Supplemental payments — none in these cases.
    supplementalPayment: table(() => []),
    guidePaymentSupplementLine: table(() => []),
    guidePaymentTransfer: table(() => []),
  };
  client.$transaction = vi.fn(async (arg: any) => (typeof arg === "function" ? arg(client) : Promise.all(arg)));
  // The bank registry's read-only precheck (Postgres triggers, covered by lib/bank-transactions.itest.ts): no transfer yet.
  client.$queryRaw = vi.fn(async () => []);
  return client;
});

const authMock = vi.hoisted(() => vi.fn());
const peak = vi.hoisted(() => ({ create: vi.fn(), attach: vi.fn(), get: vi.fn(), pay: vi.fn(), methods: vi.fn() }));
const drive = vi.hoisted(() => ({ save: vi.fn() }));

vi.mock("@prisma/client", () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error { code = ""; } } }));
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/roles", () => ({ isAdmin: (r?: string) => r === "ADMIN", isOps: (r?: string) => r === "OPERATOR" || r === "ADMIN", canViewFinance: (r?: string) => ["OPERATOR", "ADMIN", "ACCOUNTANT"].includes(r ?? "") }));
vi.mock("@/lib/jobsheet-send", () => ({ sendPaymentNotice: vi.fn(async () => {}) }));
vi.mock("@/lib/google-drive", () => ({ googleDriveEnabled: true, folkpathsDriveToken: async () => "refresh-token", saveBufferToDrive: drive.save }));
vi.mock("@/lib/peak-api", () => ({
  peakEnabled: true,
  createExpenseAllInOne: peak.create,
  insertExpenseFile: peak.attach,
  getExpense: peak.get,
  payExistingExpense: peak.pay,
  getPaymentMethods: peak.methods,
  sanitizePeakError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
vi.mock("@/lib/peak-account-map", () => ({
  peakAccountMap: async () => ({ entrance: { code: "510104" }, transport: { code: "510104" }, meal: { code: "510104" }, other: { code: "510104" } }),
  guideFeeAccount: async () => ({ code: "510111" }),
  reviewRewardAccount: async () => ({ code: "510110" }),
}));

import { POST, PATCH } from "./route";
import { POST as PAY } from "./pay/route";
import { POST as SYNC } from "../../jobsheet/peak-sync/route";
import { POST as PREVIEW } from "./preview/route";
import { GET as READY } from "./ready/route";
import { GET as PAYMENTS } from "../../payments/route";
import { NextRequest } from "next/server";
import { POST as MARK_VOIDED } from "../../jobsheet/peak-voided/route";
import { audit } from "@/lib/audit";
import { sendPaymentNotice } from "@/lib/jobsheet-send";

const GUIDE = "G-TEST";
const FEE = (price: number) => ({ price, time: 1, whtPct: 3 });
const J1 = { date: "2030-05-06", slotIdx: 0 };
const J2 = { date: "2030-05-06", slotIdx: 1 };
const J3 = { date: "2030-05-12", slotIdx: 0 };
const OTHER = { date: "2030-05-20", slotIdx: 0 }; // unpaid, not selected

function seed() {
  db.users = [{ guideId: GUIDE, peakContactId: "contact-guide-a", fullName: "Guide A", displayName: "Guide A" }];
  const sheet = (j: typeof J1, ref: string, price: number, expenses: Row[] = []) =>
    ({ guideId: GUIDE, ...j, tourId: "T-001", ref, expenses, guideFee: FEE(price), origin: "NORMAL", createdAt: new Date("2030-05-01"), peakDocumentNo: null, peakDocumentId: null, approvalStatus: "APPROVED" });
  db.sheets = [
    sheet(J1, "FOLK-BKK-20300506-01", 1200),
    sheet(J2, "FOLK-BKK-20300506-02", 1200),
    sheet(J3, "FOLK-BKK-20300512-01", 1800, [{ description: "Offering flowers", price: 95, pax: 1, expenseType: "other", paidBy: "guide" }]),
    sheet(OTHER, "FOLK-BKK-20300520-01", 1200),
  ];
  db.assigns = [J1, J2, J3, OTHER].map((j) => ({ guideId: GUIDE, ...j, tourId: "T-001", createdAt: new Date("2030-05-01") }));
  db.pays = [];
  db.payrolls = [];
  db.docs = [];
  db.payments = []; db.paymentJobs = []; db.paymentAdjustments = []; db.advances = [];
  db.tours = [{ id: "T-001", name: "Test Temple Tour" }];
  db.audits = [];
}

// Stage 1: create the document. JSON — nothing about a payment is sent.
const create = (jobs: { date: string; slotIdx: number }[]) =>
  POST(new Request("https://ops.folkpaths.com/api/pay/peak-document", { method: "POST", body: JSON.stringify({ guideId: GUIDE, jobs }), headers: { "content-type": "application/json" } }) as unknown as Parameters<typeof POST>[0]);
// Stage 2: record the payment against an existing document.
const payDoc = (over: Record<string, string> = {}) => {
  const fd = new FormData();
  fd.append("paymentRef", over.paymentRef ?? "FOLK-PAY-203005-01");
  fd.append("documentNo", over.documentNo ?? "EXP-TEST-0042");
  fd.append("paymentDate", over.paymentDate ?? "2030-05-13");
  fd.append("paymentMethodId", over.paymentMethodId ?? "pm-test");
  fd.append("paymentMethodName", "Test bank account");
  // The transfer's own evidence: the bank's reference and the amount read off the slip.
  if (over.noBankRef !== "1") fd.append("bankRef", over.bankRef ?? "KB203005131234");
  if (over.noSlipAmount !== "1") fd.append("slipAmount", over.slipAmount ?? "4169");
  // A person states they checked the amount and the reference against the slip.
  if (over.noVerify !== "1") fd.append("verifiedFromSlip", "1");
  if (over.noFile !== "1") fd.append("file", new Blob([new Uint8Array([137, 80, 78, 71])], { type: over.mime ?? "image/png" }), over.fileName ?? "slip.png");
  return PAY(new Request("https://ops.folkpaths.com/api/pay/peak-document/pay", { method: "POST", body: fd }) as unknown as Parameters<typeof PAY>[0]);
};
// PEAK's read-back of the created document: approved, unpaid, owing the gross with the withholding apart.
const peakExpense = (over: Row = {}) => ({ ok: true, expense: { id: "peak-doc-42", code: "EXP-TEST-0042", reference: "FOLK-PAY-203005-01", contactId: "contact-guide-a", status: "Approve", statusId: 3, isVoid: false, netAmount: 4295, whtAmount: 126, paymentAmount: 0, remainAmount: 4295, remainWhtAmount: 126, documentLink: "https://peak.example/42", payments: 0, ...over } });
const resolve = (body: unknown) =>
  PATCH(new Request("https://ops.folkpaths.com/api/pay/peak-document", { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }) as unknown as Parameters<typeof PATCH>[0]);

const payOf = (j: { date: string; slotIdx: number }) => db.pays.find((p) => p.date === j.date && p.slotIdx === j.slotIdx);

beforeEach(() => {
  vi.clearAllMocks();
  seed();
  // The tours ran in May 2030; this is the week after.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-05-20T03:00:00Z"));
  authMock.mockResolvedValue({ user: { id: "op_1", role: "OPERATOR" } });
  drive.save.mockResolvedValue({ id: "file-1", link: "https://drive.example/slip-1" });
  // PEAK knows the account the money leaves from; its number is the account's identity.
  peak.methods.mockResolvedValue({ ok: true, methods: [{ id: "pm-test", name: "Test bank account", bankName: "Test Bank", accountNumber: "123-4-56789-0" }] });
  peak.create.mockResolvedValue({ ok: true, code: "EXP-TEST-0042", id: "peak-doc-42", link: "https://peak.example/42" });
  peak.attach.mockResolvedValue({ ok: true, desc: "Success" });
  peak.get.mockResolvedValue(peakExpense());
  peak.pay.mockResolvedValue({ ok: true, code: "200", remainPaymentAmount: 0, remainWhtAmount: 0 });
});
afterEach(() => { vi.useRealTimers(); });

describe("stage 1 — POST /api/pay/peak-document creates ONE unpaid document", () => {
  it("creates exactly one PEAK expense, with no payment in it, and returns its EXP", async () => {
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, status: "AWAITING_PAYMENT", paymentRef: "FOLK-PAY-203005-01", documentNo: "EXP-TEST-0042", documentLink: "https://peak.example/42", gross: 4295, wht: 126, total: 4169, lineCount: 4 });
    expect(peak.create).toHaveBeenCalledTimes(1);
    const expense = peak.create.mock.calls[0][0];
    expect(expense).not.toHaveProperty("paidPayments");
    // Dated when the last tour ran, due the day it is created — so PEAK does not show it overdue at once.
    expect(expense.issuedDate).toBe("20300512");
    expect(expense.dueDate).toBe("20300520");
    expect(expense.reference).toBe("FOLK-PAY-203005-01");
    // PEAK's printed form has no withholding column, so the WHT is written into the text too.
    expect(expense.remark).toBe("Folkpaths guide payment FOLK-PAY-203005-01 · G-TEST · 3 jobs · WHT ฿126.00 · transfer ฿4,169.00");
    expect(expense.contact).toEqual({ id: "contact-guide-a" });
    expect(expense.products.map((p: Row) => [p.description, p.accountCode, p.price, p.withHoldingTaxAmount])).toEqual([
      ["Guide fee - FOLK-BKK-20300506-01 · WHT 3% ฿36.00", "510111", 1200, 36],
      ["Guide fee - FOLK-BKK-20300506-02 · WHT 3% ฿36.00", "510111", 1200, 36],
      ["Guide fee - FOLK-BKK-20300512-01 · WHT 3% ฿54.00", "510111", 1800, 54],
      ["Reimbursement / Other Tour Cost - FOLK-BKK-20300512-01", "510104", 95, 0],
    ]);
  });

  it("stores the document as AWAITING_PAYMENT and locks the jobs to it — none paid, no slip, no attachment, no notice", async () => {
    await create([J1, J2, J3]);
    expect(db.docs).toHaveLength(1);
    expect(db.docs[0]).toMatchObject({ paymentRef: "FOLK-PAY-203005-01", status: "AWAITING_PAYMENT", peakDocumentNo: "EXP-TEST-0042", peakDocumentId: "peak-doc-42", total: 4169 });
    expect(db.docs[0].paymentDate ?? null).toBeNull();
    expect(db.docs[0].paymentMethodId ?? null).toBeNull();
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PENDING", peakPaymentRef: "FOLK-PAY-203005-01", peakRef: null, eslipUrl: null });
    expect(payOf(OTHER)).toBeUndefined();
    expect(drive.save).not.toHaveBeenCalled();
    expect(peak.attach).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
    expect(sendPaymentNotice).not.toHaveBeenCalled();
  });

  it("asked twice for the same jobs, answers with the same document — never a second EXP", async () => {
    expect((await create([J1, J2, J3])).status).toBe(200);
    const again = await create([J1, J2, J3]);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ existing: true, documentNo: "EXP-TEST-0042", status: "AWAITING_PAYMENT" });
    expect(peak.create).toHaveBeenCalledTimes(1);
    expect(db.docs).toHaveLength(1);
  });

  it("a different selection that overlaps a live document is refused, not merged into a new EXP", async () => {
    await create([J1, J2, J3]);
    const res = await create([J3, OTHER]);
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("EXP-TEST-0042");
    expect(peak.create).toHaveBeenCalledTimes(1);
  });

  it("one transfer, one document: a second document for the same month is refused while the first is unpaid", async () => {
    await create([J1, J2, J3]);
    const res = await create([OTHER]); // not in the first document, same month
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("open-document-this-month");
    expect(body.reasons.join(" ")).toContain("already has EXP-TEST-0042");
    expect(peak.create).toHaveBeenCalledTimes(1);
  });

  it("releases the jobs when PEAK refuses — no document stands", async () => {
    peak.create.mockResolvedValue({ ok: false, desc: "Invalid accountCode" });
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("peak-refused");
    expect(db.docs[0]).toMatchObject({ status: "FAILED", error: "Invalid accountCode" });
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PENDING", peakPaymentRef: null });
    // Released means a new document can be created.
    peak.create.mockResolvedValue({ ok: true, code: "EXP-TEST-0043", id: "peak-doc-43" });
    expect((await create([J1, J2, J3])).status).toBe(200);
  });

  it("keeps the jobs locked when PEAK may have created the document — no automatic retry, a second press creates nothing", async () => {
    peak.create.mockResolvedValue({ ok: false, uncertain: true, desc: "PEAK did not respond within 30s" });
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("peak-uncertain");
    expect(db.docs[0].status).toBe("CREATE_UNCERTAIN");
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PENDING", peakPaymentRef: "FOLK-PAY-203005-01" });
    const again = await create([J1, J2, J3]);
    expect(again.status).toBe(409);
    expect(peak.create).toHaveBeenCalledTimes(1);
  });

  it("refuses a job whose sheet already posted its own PEAK document, before calling PEAK", async () => {
    db.sheets.find((s) => s.date === J3.date && s.slotIdx === J3.slotIdx)!.peakDocumentNo = "EXP-TEST-0001";
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("EXP-TEST-0001");
    expect(peak.create).not.toHaveBeenCalled();
    expect(db.docs).toHaveLength(0);
  });

  it("the job-sheet Sync to PEAK is refused while the combined document holds the job", async () => {
    await create([J1, J2, J3]);
    const res = await SYNC(new Request("https://ops.folkpaths.com/api/jobsheet/peak-sync", { method: "POST", body: JSON.stringify({ guideId: GUIDE, ...J1 }), headers: { "content-type": "application/json" } }) as unknown as Parameters<typeof SYNC>[0]);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("paid-in-payment-document");
    expect(body.reason).toContain("Included in combined PEAK document EXP-TEST-0042");
    expect(body.reason).toContain("Awaiting payment");
    expect(peak.create).toHaveBeenCalledTimes(1);
  });
});

describe("stage 2 — POST /api/pay/peak-document/pay records the payment against the same EXP", () => {
  it("pays the existing EXP — no second document — marks all jobs paid with the same EXP, attaches the slip and tells the guide once", async () => {
    await create([J1, J2, J3]);
    const res = await payDoc();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "PAID", paymentRef: "FOLK-PAY-203005-01", documentNo: "EXP-TEST-0042", amount: 4169, paymentDate: "2030-05-13", notified: true });
    expect(peak.create).toHaveBeenCalledTimes(1);
    expect(peak.get).toHaveBeenCalledWith({ id: "peak-doc-42", code: "EXP-TEST-0042" });
    expect(peak.pay).toHaveBeenCalledTimes(1);
    expect(peak.pay.mock.calls[0][0]).toEqual({ documentNo: "EXP-TEST-0042", documentId: "peak-doc-42", paymentDate: "20300513", paymentMethodId: "pm-test", amount: 4169, withholdingTaxAmount: 126 });
    for (const j of [J1, J2, J3]) {
      expect(payOf(j)).toMatchObject({ status: "PAID", peakPaymentRef: "FOLK-PAY-203005-01", peakRef: "EXP-TEST-0042", peakDocumentId: "peak-doc-42", eslipUrl: "https://drive.example/slip-1" });
      expect(payOf(j)!.paidAt.toISOString()).toBe("2030-05-13T05:00:00.000Z");
    }
    expect(payOf(OTHER)).toBeUndefined();
    expect(db.docs).toHaveLength(1);
    expect(db.docs[0]).toMatchObject({ status: "PAID", paymentDate: "2030-05-13", paymentMethodId: "pm-test", slipUrl: "https://drive.example/slip-1", attachmentStatus: "ATTACHED" });
    expect(drive.save).toHaveBeenCalledTimes(1 + 3); // the slip on record, and a copy in each job's folder
    expect(peak.attach).toHaveBeenCalledTimes(1);
    expect(peak.attach.mock.calls[0][0]).toMatchObject({ transactionId: "peak-doc-42", transactionCode: "EXP-TEST-0042" });
    expect(sendPaymentNotice).toHaveBeenCalledTimes(1);
  });

  it("pays when PEAK owes the gross with no withholding open yet but the document carries it — the layout PEAK returned in production", async () => {
    await create([J1, J2, J3]);
    peak.get.mockResolvedValue(peakExpense({ remainAmount: 4295, remainWhtAmount: 0, whtAmount: 126, lineWhtAmount: 126 }));
    const res = await payDoc();
    expect(res.status).toBe(200);
    expect(peak.pay.mock.calls[0][0]).toMatchObject({ documentId: "peak-doc-42", amount: 4169, withholdingTaxAmount: 126 });
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PAID");
    expect(peak.create).toHaveBeenCalledTimes(1);
  });

  it("refuses to pay before a document exists", async () => {
    const res = await payDoc();
    expect(res.status).toBe(404);
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("refuses a document whose PEAK creation is not confirmed", async () => {
    peak.create.mockResolvedValue({ ok: false, uncertain: true, desc: "timeout" });
    await create([J1, J2, J3]);
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("no PEAK document awaiting payment");
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("refuses to pay an already-paid EXP again", async () => {
    await create([J1, J2, J3]);
    expect((await payDoc()).status).toBe(200);
    const again = await payDoc();
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "already-paid" });
    expect(peak.pay).toHaveBeenCalledTimes(1);
    expect(sendPaymentNotice).toHaveBeenCalledTimes(1);
  });

  it("refuses the wrong EXP for the document", async () => {
    await create([J1, J2, J3]);
    const res = await payDoc({ documentNo: "EXP-TEST-0099" });
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("is for EXP-TEST-0042, not EXP-TEST-0099");
    expect(peak.get).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("reads the EXP back from PEAK and pays nothing — no slip upload — if PEAK shows it is a draft", async () => {
    await create([J1, J2, J3]);
    peak.get.mockResolvedValue(peakExpense({ status: "Draft" }));
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "peak-check-failed" });
    expect(drive.save).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
    expect(db.docs[0]).toMatchObject({ status: "AWAITING_PAYMENT" });
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PENDING");
  });

  it("keeps the jobs unpaid when PEAK may have recorded the payment — no retry, no notice", async () => {
    await create([J1, J2, J3]);
    peak.pay.mockResolvedValue({ ok: false, uncertain: true, desc: "PEAK did not respond within 30s" });
    const res = await payDoc();
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "peak-uncertain" });
    expect(db.docs[0].status).toBe("PAYMENT_UNCERTAIN");
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PENDING", peakPaymentRef: "FOLK-PAY-203005-01" });
    expect(sendPaymentNotice).not.toHaveBeenCalled();
    expect((await payDoc()).status).toBe(409);
    expect(peak.pay).toHaveBeenCalledTimes(1);
  });

  it("when PEAK refuses the payment the document awaits payment again, and the jobs stay unpaid", async () => {
    await create([J1, J2, J3]);
    peak.pay.mockResolvedValue({ ok: false, code: "347", desc: "Transaction must be Waiting Payment Status." });
    const res = await payDoc();
    expect(res.status).toBe(502);
    expect(db.docs[0]).toMatchObject({ status: "AWAITING_PAYMENT", error: "Transaction must be Waiting Payment Status.", paymentDate: null });
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PENDING");
    peak.pay.mockResolvedValue({ ok: true, code: "200", remainPaymentAmount: 0, remainWhtAmount: 0 });
    expect((await payDoc()).status).toBe(200);
    expect(peak.create).toHaveBeenCalledTimes(1);
  });

  it("a job whose figures changed after the EXP was created stops the payment — no PEAK call, no new document", async () => {
    await create([J1, J2, J3]);
    db.sheets.find((s) => s.date === J3.date && s.slotIdx === J3.slotIdx)!.expenses = [{ description: "Offering flowers", price: 120, pax: 1, expenseType: "other", paidBy: "guide" }];
    const res = await payDoc();
    expect(res.status).toBe(409);
    const reasons = (await res.json()).reasons.join(" ");
    expect(reasons).toContain("FOLK-BKK-20300512-01 now pays ฿1,866.00, but EXP-TEST-0042 was created for ฿1,841.00");
    expect(reasons).toContain("Nothing was paid");
    expect(peak.get).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
    expect(peak.create).toHaveBeenCalledTimes(1);
    expect(db.docs[0].status).toBe("AWAITING_PAYMENT");
  });

  it("a job that lost its approval between the stages stops the payment", async () => {
    await create([J1, J2, J3]);
    db.sheets.find((s) => s.date === J2.date && s.slotIdx === J2.slotIdx)!.approvalStatus = null;
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("FOLK-BKK-20300506-02 is no longer approved");
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("needs a slip", async () => {
    await create([J1, J2, J3]);
    expect((await payDoc({ noFile: "1" })).status).toBe(400);
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("keeps the payment when only the slip attachment fails — the money is recorded", async () => {
    await create([J1, J2, J3]);
    peak.attach.mockResolvedValue({ ok: false, desc: "file too large" });
    const res = await payDoc();
    expect(res.status).toBe(200);
    expect((await res.json()).attachment).toEqual({ ok: false, reason: "file too large" });
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PAID");
    expect(db.docs[0]).toMatchObject({ status: "PAID", attachmentStatus: "FAILED" });
  });
});

describe("a billed expense with no Paid By stops the document before PEAK", () => {
  const unset = () => {
    const j3 = db.sheets.find((s) => s.date === J3.date && s.slotIdx === J3.slotIdx)!;
    j3.expenses = [{ description: "Offering flowers", price: 95, pax: 1, expenseType: "other" }]; // Paid By missing
  };

  it("the preview refuses, naming the job sheet and row", async () => {
    unset();
    const res = await PREVIEW(new Request("https://ops.folkpaths.com/api/pay/peak-document/preview", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ guideId: GUIDE, jobs: [J1, J2, J3] }),
    }) as unknown as Parameters<typeof PREVIEW>[0]);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.reasons.join(" ")).toContain('FOLK-BKK-20300512-01 row 1 "Offering flowers": Paid By is not set');
  });

  it("creating the document refuses with 409 — no PEAK document, no payment record, nothing paid", async () => {
    unset();
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain('FOLK-BKK-20300512-01 row 1 "Offering flowers": Paid By is not set');
    expect(peak.create).not.toHaveBeenCalled();
    expect(db.docs).toHaveLength(0);
    expect(db.pays.filter((p) => p.status === "PAID" || p.peakPaymentRef)).toHaveLength(0);
  });
});

describe("PATCH /api/pay/peak-document — settling what PEAK did not confirm", () => {
  it("a document found in PEAK is recorded as awaiting payment — NOT paid", async () => {
    peak.create.mockResolvedValue({ ok: false, uncertain: true, desc: "timeout" });
    await create([J1, J2, J3]);
    db.docs[0].updatedAt = new Date(Date.now() - 10 * 60_000); // past the in-flight window
    const res = await resolve({ paymentRef: "FOLK-PAY-203005-01", resolution: "found", documentNo: "EXP-TEST-0044" });
    expect(res.status).toBe(200);
    expect(db.docs[0]).toMatchObject({ status: "AWAITING_PAYMENT", peakDocumentNo: "EXP-TEST-0044" });
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PENDING", peakPaymentRef: "FOLK-PAY-203005-01" });
    expect(sendPaymentNotice).not.toHaveBeenCalled();
  });

  it("a document not in PEAK releases the jobs", async () => {
    peak.create.mockResolvedValue({ ok: false, uncertain: true, desc: "timeout" });
    await create([J1, J2, J3]);
    db.docs[0].updatedAt = new Date(Date.now() - 10 * 60_000);
    expect((await resolve({ paymentRef: "FOLK-PAY-203005-01", resolution: "not-found" })).status).toBe(200);
    expect(db.docs[0].status).toBe("FAILED");
    for (const j of [J1, J2, J3]) expect(payOf(j)!.peakPaymentRef).toBeNull();
  });

  it("a payment found in PEAK marks the jobs paid and tells the guide once", async () => {
    await create([J1, J2, J3]);
    peak.pay.mockResolvedValue({ ok: false, uncertain: true, desc: "timeout" });
    await payDoc();
    db.docs[0].updatedAt = new Date(Date.now() - 10 * 60_000);
    expect((await resolve({ paymentRef: "FOLK-PAY-203005-01", resolution: "payment-found" })).status).toBe(200);
    expect(db.docs[0].status).toBe("PAID");
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PAID", peakRef: "EXP-TEST-0042" });
    expect(sendPaymentNotice).toHaveBeenCalledTimes(1);
  });

  it("no payment in PEAK returns the document to awaiting payment", async () => {
    await create([J1, J2, J3]);
    peak.pay.mockResolvedValue({ ok: false, uncertain: true, desc: "timeout" });
    await payDoc();
    db.docs[0].updatedAt = new Date(Date.now() - 10 * 60_000);
    expect((await resolve({ paymentRef: "FOLK-PAY-203005-01", resolution: "payment-not-found" })).status).toBe(200);
    expect(db.docs[0]).toMatchObject({ status: "AWAITING_PAYMENT", paymentDate: null });
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PENDING");
    expect(sendPaymentNotice).not.toHaveBeenCalled();
  });

  it("a document voided in PEAK before payment releases its jobs; the EXP stays on the document record", async () => {
    await create([J1, J2, J3]);
    expect((await resolve({ paymentRef: "FOLK-PAY-203005-01", resolution: "voided" })).status).toBe(200);
    expect(db.docs[0]).toMatchObject({ status: "VOIDED", peakDocumentNo: "EXP-TEST-0042" });
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PENDING", peakPaymentRef: null });
  });

  // Payments v2, the invariant the whole model rests on: a PEAK document is bookkeeping,
  // a GuidePayment is a real bank transfer. Voiding the first must never undo the second.
  it("a document voided in PEAK AFTER its payment leaves the real payment standing — the jobs stay paid, only the EXP goes", async () => {
    await create([J1, J2, J3]);
    expect((await payDoc()).status).toBe(200);
    const payment = { ...db.payments[0] };
    const paidAtBefore = [J1, J2, J3].map((j) => payOf(j)!.paidAt.toISOString());
    expect(payment).toMatchObject({ status: "RECORDED", source: "PEAK_DOCUMENT", peakPaymentRef: "FOLK-PAY-203005-01" });

    expect((await resolve({ paymentRef: "FOLK-PAY-203005-01", resolution: "voided" })).status).toBe(200);

    // The document is voided and keeps its number as the record of what PEAK held.
    expect(db.docs[0]).toMatchObject({ status: "VOIDED", peakDocumentNo: "EXP-TEST-0042" });
    // The payment itself is untouched: no reversal, no second payment, no history removed.
    expect(db.payments).toHaveLength(1);
    expect(db.payments[0]).toMatchObject({ id: payment.id, paymentNo: payment.paymentNo, status: "RECORDED", amountTransferred: payment.amountTransferred, paymentDate: "2030-05-13" });
    expect(db.payments[0].reversedAt ?? null).toBeNull();
    expect(db.paymentJobs).toHaveLength(3);
    expect(db.paymentJobs.every((j) => j.paymentId === payment.id && j.active === true)).toBe(true);
    // Each job stays paid by that transfer, with its date and its slip; only the PEAK
    // linkage is cleared, because that document no longer exists in PEAK.
    [J1, J2, J3].forEach((j, i) => {
      expect(payOf(j)).toMatchObject({ status: "PAID", guidePaymentId: payment.id, eslipUrl: "https://drive.example/slip-1", peakRef: null, peakDocumentId: null, peakPaymentRef: null });
      expect(payOf(j)!.paidAt.toISOString()).toBe(paidAtBefore[i]);
    });
    // Nothing was reversed and no legacy undo ran.
    const actions = vi.mocked(audit).mock.calls.map((c) => c[0].action);
    expect(actions).toContain("pay.peak_document_voided");
    expect(actions.filter((a) => /revers|pay\.pending/.test(a))).toEqual([]);
  });

  it("will not resolve a document that may still be in flight", async () => {
    peak.create.mockImplementation(() => new Promise(() => {})); // never answers
    void create([J1, J2, J3]);
    await vi.waitFor(() => expect(db.docs[0]?.status).toBe("CREATING"));
    const res = await resolve({ paymentRef: "FOLK-PAY-203005-01", resolution: "not-found" });
    expect(res.status).toBe(409);
  });
});

describe("already in PEAK from the job sheet — the Payments count and the server agree", () => {
  const J4 = { date: "2030-05-21", slotIdx: 0 };
  const preview = (jobs: { date: string; slotIdx: number }[]) => PREVIEW(new Request("https://ops.folkpaths.com/api/pay/peak-document/preview", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ guideId: GUIDE, paymentDate: "2030-05-28", jobs }),
  }) as unknown as Parameters<typeof PREVIEW>[0]);
  const payments = async () => {
    const res = await PAYMENTS(new NextRequest("https://ops.folkpaths.com/api/payments?period=2030-05"));
    return (await res.json()).rows.find((r: Row) => r.guideId === GUIDE).jobs as Row[];
  };

  beforeEach(() => {
    // Payments counts only tours that have already run; these ran in May 2030.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-06-02T03:00:00Z"));
    db.sheets.push({ guideId: GUIDE, ...J4, tourId: "T-001", ref: "FOLK-BKK-20300521-01", expenses: [], guideFee: FEE(1200), origin: "NORMAL", createdAt: new Date("2030-05-01"), peakDocumentNo: null, peakDocumentId: null, approvalStatus: "APPROVED" });
    db.assigns.push({ guideId: GUIDE, ...J4, tourId: "T-001", createdAt: new Date("2030-05-01") });
    // Two of the five were synced to PEAK one at a time from their own job sheets.
    Object.assign(db.sheets.find((x) => x.date === J1.date && x.slotIdx === J1.slotIdx)!, { peakDocumentNo: "EXP-TEST-0027", peakDocumentId: "peak-doc-27", peakSyncStatus: "SYNCED" });
    Object.assign(db.sheets.find((x) => x.date === OTHER.date && x.slotIdx === OTHER.slotIdx)!, { peakDocumentNo: "EXP-TEST-0026", peakDocumentId: "peak-doc-26", peakSyncStatus: "SYNCED" });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("GET /api/payments counts 3 payable together, keeps all 5 listed, and names each job's own document", async () => {
    const jobs = await payments();
    expect(jobs).toHaveLength(5);
    expect(jobs.filter((j) => !j.paid && j.combinable).map((j) => j.ref)).toEqual(["FOLK-BKK-20300506-02", "FOLK-BKK-20300512-01", "FOLK-BKK-20300521-01"]);
    const inPeak = jobs.filter((j) => j.combinedBlock?.code === "in-peak-from-sheet");
    expect(inPeak.map((j) => [j.ref, j.sheetPeakDocumentNo, j.combinable])).toEqual([
      ["FOLK-BKK-20300506-01", "EXP-TEST-0027", false],
      ["FOLK-BKK-20300520-01", "EXP-TEST-0026", false],
    ]);
  });

  it("the preview accepts exactly the jobs the page offers", async () => {
    const offered = (await payments()).filter((j) => !j.paid && j.combinable).map((j) => ({ date: j.date, slotIdx: j.slotIdx }));
    const body = await (await preview(offered)).json();
    // 1,164 + (1,746 + 95) + 1,164 — each fee net of 3% withholding, plus the reimbursement.
    expect(body).toMatchObject({ ok: true, total: 4169 });
    expect(body.jobs.map((j: Row) => j.ref)).toEqual(["FOLK-BKK-20300506-02", "FOLK-BKK-20300512-01", "FOLK-BKK-20300521-01"]);
  });

  it("and refuses the ones it does not, naming both documents and nothing else", async () => {
    const all = (await payments()).map((j) => ({ date: j.date, slotIdx: j.slotIdx }));
    const body = await (await preview(all)).json();
    expect(body.ok).toBe(false);
    expect(body.reasons).toHaveLength(2);
    expect(body.reasons[0]).toContain("FOLK-BKK-20300506-01");
    expect(body.reasons[0]).toContain("EXP-TEST-0027");
    expect(body.reasons[1]).toContain("FOLK-BKK-20300520-01");
    expect(body.reasons[1]).toContain("EXP-TEST-0026");
  });

  it("creating refuses the same set before any write — no PEAK call, no payment record", async () => {
    const res = await create([J1, J2, J3, J4, OTHER]);
    expect(res.status).toBe(409);
    expect(drive.save).not.toHaveBeenCalled();
    expect(peak.create).not.toHaveBeenCalled();
    expect(db.docs).toHaveLength(0);
    expect(db.pays).toHaveLength(0);
  });

  it("a sheet posted between loading and claiming is still refused inside the claim", async () => {
    const j4 = db.sheets.find((x) => x.date === J4.date && x.slotIdx === J4.slotIdx)!;
    // The loader reads every sheet with findMany, clean. The claim re-reads each one
    // inside its transaction — by then this one has been synced on its own.
    const real = prismaMock.jobSheet.findUnique.getMockImplementation()!;
    prismaMock.jobSheet.findUnique.mockImplementation(async (arg: any) => {
      if (arg?.where?.guideId_date_slotIdx?.date === J4.date) j4.peakDocumentNo = "EXP-TEST-0031";
      return real(arg);
    });
    try {
      const res = await create([J2, J4]);
      expect(res.status).toBe(409);
      expect((await res.json()).reasons.join(" ")).toContain("EXP-TEST-0031");
      expect(drive.save).not.toHaveBeenCalled();
      expect(peak.create).not.toHaveBeenCalled();
      expect(db.docs).toHaveLength(0);
      expect(db.pays).toHaveLength(0);
    } finally {
      prismaMock.jobSheet.findUnique.mockImplementation(real);
    }
  });
});

describe("a combined PEAK payment takes approved job sheets only", () => {
  const sheetOf = (j: { date: string; slotIdx: number }) => db.sheets.find((x) => x.date === j.date && x.slotIdx === j.slotIdx)!;
  const preview = (jobs: { date: string; slotIdx: number }[]) => PREVIEW(new Request("https://ops.folkpaths.com/api/pay/peak-document/preview", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ guideId: GUIDE, paymentDate: "2030-05-13", jobs }),
  }) as unknown as Parameters<typeof PREVIEW>[0]);

  it("approved: the preview builds the document and it can be created", async () => {
    expect((await (await preview([J1, J2, J3])).json()).ok).toBe(true);
    expect((await create([J1, J2, J3])).status).toBe(200);
  });

  it("unapproved: the preview names exactly that job, and only that job", async () => {
    sheetOf(J2).approvalStatus = null; // e.g. still "Review: no-show", never signed off
    const body = await (await preview([J1, J2, J3])).json();
    expect(body.ok).toBe(false);
    expect(body.reasons).toEqual(["FOLK-BKK-20300506-02 is not approved — approve the job sheet before paying it in a PEAK document"]);
  });

  it("a mixed batch with one unapproved job is refused whole — no slip, no PEAK write, no payment rows, no notice, no audit", async () => {
    sheetOf(J3).approvalStatus = null;
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    expect((await res.json()).reasons).toEqual([expect.stringContaining("FOLK-BKK-20300512-01 is not approved")]);
    expect(drive.save).not.toHaveBeenCalled();
    expect(peak.create).not.toHaveBeenCalled();
    expect(peak.attach).not.toHaveBeenCalled();
    expect(db.docs).toHaveLength(0);
    expect(db.pays).toHaveLength(0);
    expect(sendPaymentNotice).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("approval withdrawn after the jobs were loaded is caught inside the claim, before anything is written", async () => {
    const real = prismaMock.jobSheet.findUnique.getMockImplementation()!;
    prismaMock.jobSheet.findUnique.mockImplementation(async (arg: any) => {
      const k = arg?.where?.guideId_date_slotIdx;
      if (k?.date === J2.date && k?.slotIdx === J2.slotIdx) sheetOf(J2).approvalStatus = null;
      return real(arg);
    });
    try {
      const res = await create([J1, J2, J3]);
      expect(res.status).toBe(409);
      expect((await res.json()).reasons.join(" ")).toContain("FOLK-BKK-20300506-02 is no longer approved");
      expect(drive.save).not.toHaveBeenCalled();
      expect(peak.create).not.toHaveBeenCalled();
      expect(db.docs).toHaveLength(0);
      expect(db.pays).toHaveLength(0);
    } finally {
      prismaMock.jobSheet.findUnique.mockImplementation(real);
    }
  });

  it("Payments does not count an unapproved job as payable together", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-06-02T03:00:00Z"));
    try {
      sheetOf(J2).approvalStatus = null;
      const res = await PAYMENTS(new NextRequest("https://ops.folkpaths.com/api/payments?period=2030-05"));
      const jobs = (await res.json()).rows[0].jobs as Row[];
      expect(jobs.find((j) => j.ref === "FOLK-BKK-20300506-02")).toMatchObject({ combinable: false, combinedBlock: { code: "not-approved" } });
      expect(jobs.filter((j) => j.combinable).map((j) => j.ref)).toEqual(["FOLK-BKK-20300506-01", "FOLK-BKK-20300512-01", "FOLK-BKK-20300520-01"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the preview lists every row with no expense category, including on a job waiting for approval", () => {
  const sheetOf = (j: { date: string; slotIdx: number }) => db.sheets.find((x) => x.date === j.date && x.slotIdx === j.slotIdx)!;
  const preview = (jobs: { date: string; slotIdx: number }[]) => PREVIEW(new Request("https://ops.folkpaths.com/api/pay/peak-document/preview", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ guideId: GUIDE, paymentDate: "2030-05-13", jobs }),
  }) as unknown as Parameters<typeof PREVIEW>[0]);
  const noCategory = (): Row[] => [
    { description: "Water (Inc. Guide)", price: 10, pax: 3, paidBy: "guide" },
    { description: "Ferry (Inc. Guide)", price: 16, pax: 3, paidBy: "guide" },
    { description: "Bus (Inc. Guide)", price: 15, pax: 3, paidBy: "guide" },
  ];

  beforeEach(() => {
    for (const j of [J1, J2, J3]) sheetOf(j).expenses = noCategory();
    sheetOf(J1).approvalStatus = null; // still under review
  });

  it("all nine rows, with job number, row, description and amount — and the approval refusal alongside", async () => {
    const body = await (await preview([J1, J2, J3])).json();
    expect(body.ok).toBe(false);
    expect(body.reasons).toContain("FOLK-BKK-20300506-01 is not approved — approve the job sheet before paying it in a PEAK document");
    expect(body.missingCategories).toHaveLength(9);
    expect(body.missingCategories.map((r: Row) => [r.jobRef, r.rowNo, r.description, r.amount])).toEqual([
      ["FOLK-BKK-20300506-01", 1, "Water (Inc. Guide)", 30], ["FOLK-BKK-20300506-01", 2, "Ferry (Inc. Guide)", 48], ["FOLK-BKK-20300506-01", 3, "Bus (Inc. Guide)", 45],
      ["FOLK-BKK-20300506-02", 1, "Water (Inc. Guide)", 30], ["FOLK-BKK-20300506-02", 2, "Ferry (Inc. Guide)", 48], ["FOLK-BKK-20300506-02", 3, "Bus (Inc. Guide)", 45],
      ["FOLK-BKK-20300512-01", 1, "Water (Inc. Guide)", 30], ["FOLK-BKK-20300512-01", 2, "Ferry (Inc. Guide)", 48], ["FOLK-BKK-20300512-01", 3, "Bus (Inc. Guide)", 45],
    ]);
  });

  it("creating still refuses — listing the rows — and writes nothing, even once everything is approved", async () => {
    sheetOf(J1).approvalStatus = "APPROVED";
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    expect((await res.json()).missingCategories).toHaveLength(9);
    expect(drive.save).not.toHaveBeenCalled();
    expect(peak.create).not.toHaveBeenCalled();
    expect(db.docs).toHaveLength(0);
    expect(db.pays).toHaveLength(0);
    expect(db.sheets.flatMap((x) => x.expenses).every((e: Row) => !e.expenseType || e.description === "Offering flowers")).toBe(true);
  });

  it("once the categories are set on the sheets, the same jobs preview as one document", async () => {
    sheetOf(J1).approvalStatus = "APPROVED";
    // Setting the category is the operator's pass over the sheet; a meal's payer is
    // theirs to choose at the same time, so it carries their label.
    for (const j of [J1, J2, J3]) sheetOf(j).expenses = noCategory().map((e) => (e.description.startsWith("Water")
      ? { ...e, expenseType: "meal", paidBySource: "operator" }
      : { ...e, expenseType: "transport" }));
    const body = await (await preview([J1, J2, J3])).json();
    expect(body).toMatchObject({ ok: true });
    expect(body.missingCategories).toBeUndefined();
  });
});

describe("Voided in PEAK: a job-sheet document voided in PEAK can be paid together again", () => {
  const sheetOf = (j: { date: string; slotIdx: number }) => db.sheets.find((x) => x.date === j.date && x.slotIdx === j.slotIdx)!;
  const preview = (jobs: { date: string; slotIdx: number }[]) => PREVIEW(new Request("https://ops.folkpaths.com/api/pay/peak-document/preview", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ guideId: GUIDE, paymentDate: "2030-05-13", jobs }),
  }) as unknown as Parameters<typeof PREVIEW>[0]);
  const markVoided = (documentNo: string) => MARK_VOIDED(new Request("https://ops.folkpaths.com/api/jobsheet/peak-voided", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ guideId: GUIDE, ...J1, documentNo, confirmVoidedInPeak: true }),
  }) as unknown as Parameters<typeof MARK_VOIDED>[0]);

  beforeEach(() => {
    Object.assign(sheetOf(J1), { id: "js_j1", peakSyncStatus: "SYNCED", peakDocumentNo: "EXP-TEST-0027", peakDocumentId: "peak-doc-27", syncedAt: new Date("2030-05-07T04:00:00Z"), lastPayloadHash: "h27" });
  });

  it("refused before, one document after — and the old number is still in the job's history", async () => {
    const before = await (await preview([J1, J2, J3])).json();
    expect(before.ok).toBe(false);
    expect(before.reasons.join(" ")).toContain("EXP-TEST-0027");

    authMock.mockResolvedValue({ user: { id: "admin_1", role: "ADMIN" } });
    expect((await markVoided("EXP-TEST-0027")).status).toBe(200);

    const after = await (await preview([J1, J2, J3])).json();
    expect(after).toMatchObject({ ok: true, total: 4169 });
    expect(db.audits.filter((a) => a.action === "jobsheet.peak_voided")).toEqual([
      expect.objectContaining({ entityId: "js_j1", actorId: "admin_1", detail: expect.objectContaining({ previousDocumentNo: "EXP-TEST-0027", previousDocumentId: "peak-doc-27" }) }),
    ]);
    // Voiding touched no payment record and called nothing.
    expect(db.pays).toHaveLength(0);
    expect(peak.create).not.toHaveBeenCalled();
  });

  it("a guide or an accountant cannot do it", async () => {
    for (const role of ["GUIDE", "ACCOUNTANT"]) {
      authMock.mockResolvedValue({ user: { id: "u_1", role } });
      expect((await markVoided("EXP-TEST-0027")).status).toBe(403);
    }
    expect(sheetOf(J1).peakDocumentNo).toBe("EXP-TEST-0027");
    expect(db.audits).toHaveLength(0);
  });
});

// ── The PEAK reference comes first, and the transfer answers to it ────────────
//
// A guide's money used to leave the bank and pick up an accounting document afterwards,
// if anyone remembered. These are the rules that reverse that order, and the evidence the
// transfer has to come back with. All data invented.
describe("no transfer without a document, and no document settled without evidence", () => {
  it("stores what PEAK answered, when it answered, and the fingerprint of what was sent", async () => {
    await create([J1, J2, J3]);
    const doc = db.docs[0];
    expect(doc).toMatchObject({ peakDocumentNo: "EXP-TEST-0042", peakDocumentId: "peak-doc-42", peakDocumentStatus: "OPEN" });
    expect(doc.peakPostedAt).toBeInstanceOf(Date);
    // Written with the claim, before PEAK was called — so a document whose answer is lost
    // still knows what it asked for.
    expect(doc.peakPayloadHash).toMatch(/^[0-9a-f]{8}$/);
  });

  it("will not record a transfer with no bank reference", async () => {
    await create([J1, J2, J3]);
    const res = await payDoc({ noBankRef: "1" });
    expect(res.status).toBe(400);
    expect((await res.json()).reasons.join(" ")).toContain("bank reference");
    expect(drive.save).not.toHaveBeenCalled();
    expect(peak.get).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
    expect(db.docs[0].status).toBe("AWAITING_PAYMENT");
  });

  it("will not record a transfer whose slip amount was never entered", async () => {
    await create([J1, J2, J3]);
    const res = await payDoc({ noSlipAmount: "1" });
    expect(res.status).toBe(400);
    expect((await res.json()).reasons.join(" ")).toContain("amount printed on the slip");
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("refuses a slip for a different amount, naming both figures — nothing is uploaded or paid", async () => {
    await create([J1, J2, J3]);
    const res = await payDoc({ slipAmount: "4000" });
    expect(res.status).toBe(400);
    const why = (await res.json()).reasons.join(" ");
    expect(why).toContain("4,000");
    expect(why).toContain("4,169");
    expect(drive.save).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PENDING");
  });

  it("keeps the bank reference on the document and on the payment it becomes", async () => {
    await create([J1, J2, J3]);
    expect((await payDoc()).status).toBe(200);
    expect(db.docs[0]).toMatchObject({ bankRef: "KB203005131234", slipAmount: 4169, peakDocumentStatus: "PAID" });
    expect(db.docs[0].slipUploadedAt).toBeInstanceOf(Date);
    // payments-v2 holds it too, where a second transfer cannot reuse the same reference.
    expect(db.payments[0]).toMatchObject({ bankRef: "KB203005131234" });
  });

  it("files the slip under the job, the document, the payment, the guide, the amount and the bank reference", async () => {
    await create([J1, J2, J3]);
    await payDoc();
    expect(drive.save).toHaveBeenCalledTimes(1 + 3);
    expect(drive.save.mock.calls[1][0]).toMatchObject({ name: drive.save.mock.calls[0][0].name, folderPath: ["Folkpaths Job Sheets", "2030", "05 May", "FOLK-BKK-20300506-01"] });
    expect(drive.save.mock.calls[0][0]).toMatchObject({
      name: "FOLK-BKK-20300506-01-PLUS2_EXP-TEST-0042_FOLK-PAY-203005-01_G-TEST_4169.00_KB203005131234.png",
      folderPath: ["Folkpaths E-slips", "2030", "05 May"],
    });
  });

  it("a document PEAK has voided cannot be paid, whatever FolkOPS still stores", async () => {
    await create([J1, J2, J3]);
    peak.get.mockResolvedValue(peakExpense({ isVoid: true }));
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("voided in PEAK");
    expect(peak.pay).not.toHaveBeenCalled();
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PENDING");
  });

  it("a document PEAK cannot find cannot be paid", async () => {
    await create([J1, J2, J3]);
    peak.get.mockResolvedValue({ ok: true, notFound: true });
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("not found in PEAK");
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("money the company advanced is not the guide's money coming back — it is in no line and in no total", async () => {
    // A ticket the company funded sits on the sheet like any row, but the guide is not
    // owed it, so it belongs in neither the document nor the transfer.
    db.sheets.find((s) => s.date === J3.date && s.slotIdx === J3.slotIdx)!.expenses.push(
      { description: "Temple tickets", price: 500, pax: 2, expenseType: "entrance", paidBy: "advance" },
    );
    // …and the advance that bought it is on record for that job.
    db.advances.push({ guideId: GUIDE, ...J3, reversedAt: null, amountSatang: 100000, allowedCategories: ["entrance"] });
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ total: 4169, gross: 4295 });
    const lines = peak.create.mock.calls[0][0].products as Row[];
    expect(lines.some((l) => String(l.description).includes("Temple tickets"))).toBe(false);
    expect(lines.reduce((t: number, l: Row) => t + Number(l.price), 0)).toBe(4295);
  });
});

// ── "Ready to transfer" is an answer, not a stored value ─────────────────────
describe("GET /api/pay/peak-document/ready", () => {
  const ready = (paymentRef = "FOLK-PAY-203005-01") =>
    READY(new NextRequest(`https://ops.folkpaths.com/api/pay/peak-document/ready?paymentRef=${paymentRef}`));

  it("gives the bank note and the amount once it has re-read PEAK and found nothing moved", async () => {
    await create([J1, J2, J3]);
    const body = await (await ready()).json();
    expect(body).toMatchObject({
      ok: true, stage: "READY_TO_TRANSFER", label: "Ready to transfer", canTransfer: true,
      bankNote: "EXP-TEST-0042 FOLK-PAY-203005-01", reasons: [],
    });
    expect(body.figures).toEqual({ gross: 4295, reimbursement: 95, whtBase: 4200, wht: 126, net: 4169 });
    // Reading is free and creates nothing.
    expect(peak.create).toHaveBeenCalledTimes(1);
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("gives no bank note when a job sheet moved under the document", async () => {
    await create([J1, J2, J3]);
    db.sheets.find((s) => s.date === J3.date && s.slotIdx === J3.slotIdx)!.guideFee = FEE(1900);
    const body = await (await ready()).json();
    expect(body).toMatchObject({ stage: "PEAK_DRIFT", label: "PEAK drift", canTransfer: false, bankNote: null });
    expect(body.reasons.join(" ")).toContain("EXP-TEST-0042 was created for");
  });

  it("gives no bank note when PEAK has voided the document", async () => {
    await create([J1, J2, J3]);
    peak.get.mockResolvedValue(peakExpense({ isVoid: true }));
    const body = await (await ready()).json();
    expect(body).toMatchObject({ stage: "PEAK_VOIDED", canTransfer: false, bankNote: null, peakStatus: "VOID" });
  });

  it("says so when there is no such payment", async () => {
    expect((await ready("FOLK-PAY-209912-99")).status).toBe(404);
  });
});

// ── The evidence a transfer has to come back with ────────────────────────────
describe("a person checked the slip, and the record says so", () => {
  it("will not record a transfer nobody says they checked", async () => {
    await create([J1, J2, J3]);
    const res = await payDoc({ noVerify: "1" });
    expect(res.status).toBe(400);
    expect((await res.json()).reasons.join(" ")).toContain("checked the amount and the reference against the slip");
    expect(peak.get).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
    expect(db.docs[0].status).toBe("AWAITING_PAYMENT");
  });

  it("keeps who checked it, when, and that a person did it — never a claim a machine did", async () => {
    await create([J1, J2, J3]);
    expect((await payDoc()).status).toBe(200);
    const doc = db.docs[0];
    expect(doc).toMatchObject({ verificationSource: "USER_VERIFIED_SLIP", slipVerifiedById: "op_1", slipAmount: 4169 });
    expect(doc.slipVerifiedAt).toBeInstanceOf(Date);
  });

  it("writes the evidence into the audit trail, and never the file", async () => {
    await create([J1, J2, J3]);
    await payDoc();
    const written = vi.mocked(audit).mock.calls.map((c) => c[0] as { action: string; detail?: Record<string, unknown> });
    const claimed = written.find((a) => a.action === "pay.peak_payment_claimed");
    const recorded = written.find((a) => a.action === "pay.peak_payment_recorded");
    expect(claimed!.detail).toMatchObject({ oldStatus: "AWAITING_PAYMENT", newStatus: "PAYING", bankRef: "KB203005131234", slipAmount: 4169, verificationSource: "USER_VERIFIED_SLIP" });
    expect(recorded!.detail).toMatchObject({ oldStatus: "PAYING", newStatus: "PAID", bankRef: "KB203005131234", verificationSource: "USER_VERIFIED_SLIP" });
    // A slip is a file; a file does not belong in an audit row.
    const everything = JSON.stringify(written);
    expect(everything).not.toContain("base64");
    expect(everything).not.toContain("iVBOR");
    expect(everything.toLowerCase()).not.toContain("ocr");
  });

  it("one reference typed in any case or spacing is one transfer", async () => {
    await create([J1, J2, J3]);
    expect((await payDoc({ bankRef: " kb 2030 0513 1234 " })).status).toBe(200);
    // Stored as typed for a human to read, and normalised for the database to compare.
    expect(db.docs[0]).toMatchObject({ bankRef: "KB 2030 0513 1234", bankRefNormalized: "KB203005131234" });
    expect(db.payments[0]).toMatchObject({ bankRef: "KB203005131234" });
  });

  it("will not record a transfer with no account for the money to have left from", async () => {
    // The bank reference is only ever stored beside the account it came from, because a
    // reference is only unique within a bank. So a payment without one never gets that far.
    await create([J1, J2, J3]);
    const res = await payDoc({ paymentMethodId: "" });
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("Paid By");
    expect(db.docs[0].status).toBe("AWAITING_PAYMENT");
    expect(db.docs[0].bankRefNormalized ?? null).toBeNull();
  });

  it("names the payment a bank reference already settles, before writing anything", async () => {
    await create([J1, J2, J3]);
    await payDoc();
    // A second document, and the same transfer reference typed again.
    db.docs.push({ ...db.docs[0], id: "doc-2", paymentRef: "FOLK-PAY-203005-02", status: "AWAITING_PAYMENT", bankRef: null, bankRefNormalized: null, jobs: [] });
    const res = await payDoc({ paymentRef: "FOLK-PAY-203005-02", bankRef: "kb 2030 0513 1234" });
    expect(res.status).toBe(409);
    const why = (await res.json()).reasons.join(" ");
    expect(why).toContain("FOLK-PAY-203005-01");
    expect(why).toContain("EXP-TEST-0042");
    expect(why).toContain("one transfer settles one document");
  });

  it("records which bank account the money left from, asked of PEAK — not of the page", async () => {
    await create([J1, J2, J3]);
    expect((await payDoc()).status).toBe(200);
    // PEAK's payment method is a channel; its account number is the account's identity.
    expect(db.docs[0]).toMatchObject({ paymentMethodId: "pm-test", bankAccountKey: "ACC:1234567890" });
  });

  it("fails closed when PEAK cannot say which account that is", async () => {
    await create([J1, J2, J3]);
    peak.methods.mockResolvedValue({ ok: false, desc: "timeout" });
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("Could not read the payment accounts from PEAK");
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("refuses an account PEAK has never heard of", async () => {
    await create([J1, J2, J3]);
    peak.methods.mockResolvedValue({ ok: true, methods: [{ id: "pm-other", name: "Another account" }] });
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("does not have the account");
    expect(db.docs[0].bankAccountKey ?? null).toBeNull();
  });

  it("will not move a claimed payment to another account", async () => {
    await create([J1, J2, J3]);
    db.docs[0].status = "PAYING"; // claimed, PEAK not yet answered
    const res = await payDoc({ paymentMethodId: "pm-other" });
    expect(res.status).toBe(409);
    expect(db.docs[0].paymentMethodId ?? null).not.toBe("pm-other");
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("will not move a recorded payment to another account", async () => {
    await create([J1, J2, J3]);
    await payDoc();
    peak.methods.mockResolvedValue({ ok: true, methods: [{ id: "pm-other", name: "Another account", accountNumber: "999-9-99999-9" }] });
    const res = await payDoc({ paymentMethodId: "pm-other", bankRef: "KBOTHER1" });
    expect(res.status).toBe(409);
    expect(db.docs[0]).toMatchObject({ status: "PAID", paymentMethodId: "pm-test", bankAccountKey: "ACC:1234567890", bankRef: "KB203005131234" });
  });

  it("keeps the slip's real extension — a PDF is filed as a PDF", async () => {
    await create([J1, J2, J3]);
    await payDoc({ fileName: "statement.pdf", mime: "application/pdf" });
    expect(drive.save.mock.calls[0][0].name).toBe("FOLK-BKK-20300506-01-PLUS2_EXP-TEST-0042_FOLK-PAY-203005-01_G-TEST_4169.00_KB203005131234.pdf");
  });

  it("gives back the bank reference when PEAK refuses the payment — the document settles nothing", async () => {
    await create([J1, J2, J3]);
    peak.pay.mockResolvedValue({ ok: false, desc: "PEAK refused" });
    expect((await payDoc()).status).toBe(502);
    expect(db.docs[0]).toMatchObject({ status: "AWAITING_PAYMENT", bankRef: null, bankRefNormalized: null, slipAmount: null, verificationSource: null });
  });

  it("fails closed when PEAK cannot be read at all — a timeout is not a yes", async () => {
    await create([J1, J2, J3]);
    peak.get.mockResolvedValue({ ok: false, desc: "timeout" });
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("Could not read");
    expect(peak.pay).not.toHaveBeenCalled();
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PENDING");
  });

  it("reads PEAK again at the moment of paying — an earlier ready answer is not trusted", async () => {
    await create([J1, J2, J3]);
    // Ready said yes...
    expect((await (await READY(new NextRequest("https://ops.folkpaths.com/api/pay/peak-document/ready?paymentRef=FOLK-PAY-203005-01"))).json()).canTransfer).toBe(true);
    // …and the document was voided in PEAK in the meantime.
    peak.get.mockResolvedValue(peakExpense({ isVoid: true }));
    expect((await payDoc()).status).toBe(409);
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("a payment already recorded keeps what it was recorded with — it is never re-refused", async () => {
    await create([J1, J2, J3]);
    await payDoc();
    const snapshot = { ...db.docs[0] };
    // Everything that would block a new payment is now true: the sheet has changed and
    // PEAK shows the document paid. A settled payment does not reopen.
    db.sheets.find((s) => s.date === J3.date && s.slotIdx === J3.slotIdx)!.guideFee = FEE(9999);
    peak.get.mockResolvedValue(peakExpense({ isVoid: true }));
    const body = await (await READY(new NextRequest("https://ops.folkpaths.com/api/pay/peak-document/ready?paymentRef=FOLK-PAY-203005-01"))).json();
    expect(body).toMatchObject({ stage: "PAID", label: "Paid", canTransfer: false, reasons: [] });
    expect(body.figures).toEqual({ gross: 4295, reimbursement: 95, whtBase: 4200, wht: 126, net: 4169 });
    expect(db.docs[0]).toMatchObject({ status: "PAID", bankRef: snapshot.bankRef, slipAmount: snapshot.slipAmount });
    for (const j of [J1, J2, J3]) expect(payOf(j)!.status).toBe("PAID");
  });

  it("the withholding the screen shows is the withholding PEAK was given", async () => {
    await create([J1, J2, J3]);
    const body = await (await READY(new NextRequest("https://ops.folkpaths.com/api/pay/peak-document/ready?paymentRef=FOLK-PAY-203005-01"))).json();
    const lines = peak.create.mock.calls[0][0].products as Row[];
    expect(body.figures.wht).toBe(lines.reduce((t: number, l: Row) => t + Number(l.withHoldingTaxAmount ?? 0), 0));
    expect(body.figures.whtBase).toBe(lines.filter((l: Row) => Number(l.withHoldingTaxAmount) > 0).reduce((t: number, l: Row) => t + Number(l.price), 0));
    expect(body.figures.gross - body.figures.wht).toBe(body.figures.net);
  });
});

// ── The two changes together, on one worked example ──────────────────────────
//
// #251 puts the review incentive into the withholding base; #253 makes the PEAK document
// come before the transfer. This is the example the owner set, checked end to end:
//
//   Guide fee            1,500
//   Review incentive       100
//   Reimbursement          324      (meals 90 + transport 234 — the guide's own money)
//   ──────────────────────────
//   Gross                1,924
//   WHT base             1,600      = fee + review incentive
//   WHT 3%                  48
//   Net                  1,876      ← what the bank sends, and what the slip must say
//
// All data invented.
describe("฿1,924: the review incentive is withheld on, and the transfer answers to the EXP", () => {
  const JOB = { date: "2030-05-06", slotIdx: 0 };
  const REF = "FOLK-PAY-203005-01";
  const readyOf = () => READY(new NextRequest(`https://ops.folkpaths.com/api/pay/peak-document/ready?paymentRef=${REF}`));

  beforeEach(() => {
    db.sheets = [{
      guideId: GUIDE, ...JOB, tourId: "T-001", ref: "FOLK-BKK-20300506-01",
      expenses: [
        { description: "Review reward", price: 100, pax: 1 },
        { description: "Lunch", price: 45, pax: 2, expenseType: "meal", paidBy: "guide", paidBySource: "operator" },
        { description: "Van", price: 117, pax: 2, expenseType: "transport", paidBy: "guide" },
      ],
      guideFee: FEE(1500), origin: "NORMAL", createdAt: new Date("2030-05-01"),
      peakDocumentNo: null, peakDocumentId: null, approvalStatus: "APPROVED",
    }];
    db.assigns = [{ guideId: GUIDE, ...JOB, tourId: "T-001", createdAt: new Date("2030-05-01") }];
    // PEAK holds the document unpaid, owing the gross with the withholding apart.
    peak.get.mockResolvedValue({ ok: true, expense: { id: "peak-doc-42", code: "EXP-TEST-0042", reference: REF, contactId: "contact-guide-a", status: "Approve", statusId: 3, isVoid: false, netAmount: 1924, whtAmount: 48, paymentAmount: 0, remainAmount: 1924, remainWhtAmount: 48, documentLink: "https://peak.example/42", payments: 0 } });
  });

  const pay = (over: Record<string, string> = {}) => payDoc({ slipAmount: "1876", ...over });

  it("PEAK is given the fee, the incentive and the reimbursements — and withholds on the first two", async () => {
    const res = await create([JOB]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ gross: 1924, wht: 48, total: 1876 });
    const lines = (peak.create.mock.calls[0][0].products as Row[]).map((l) => [l.accountCode, l.price, l.withHoldingTaxAmount]);
    expect(lines).toEqual([
      ["510111", 1500, 45],  // guide fee
      ["510110", 100, 3],    // review incentive — withheld on, as of #251
      ["510104", 90, 0],     // meals, reimbursed whole
      ["510104", 234, 0],    // transport, reimbursed whole
    ]);
    // What PEAK is asked to book and what the guide is owed differ by exactly the tax.
    expect(lines.reduce((t, l) => t + Number(l[1]), 0)).toBe(1924);
    expect(lines.reduce((t, l) => t + Number(l[2]), 0)).toBe(48);
  });

  it("there is no bank note until the EXP exists", async () => {
    expect((await readyOf()).status).toBe(404);
    await create([JOB]);
    const body = await (await readyOf()).json();
    expect(body).toMatchObject({ stage: "READY_TO_TRANSFER", canTransfer: true, bankNote: `EXP-TEST-0042 ${REF}` });
    expect(body.figures).toEqual({ gross: 1924, reimbursement: 324, whtBase: 1600, wht: 48, net: 1876 });
  });

  it("the slip has to say 1,876 — not the gross, not the fee", async () => {
    await create([JOB]);
    for (const wrong of ["1924", "1500", "1879"]) {
      const res = await pay({ slipAmount: wrong });
      expect(res.status).toBe(400);
      expect((await res.json()).reasons.join(" ")).toContain("1,876");
    }
    expect(peak.pay).not.toHaveBeenCalled();
  });

  it("records the payment when everything is there, and pays exactly the net after the tax", async () => {
    await create([JOB]);
    const res = await pay();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "PAID", amount: 1876 });
    expect(peak.pay.mock.calls[0][0]).toMatchObject({ amount: 1876, withholdingTaxAmount: 48 });
    expect(payOf(JOB)).toMatchObject({ status: "PAID", peakRef: "EXP-TEST-0042" });
    expect(db.docs[0]).toMatchObject({ status: "PAID", slipAmount: 1876, verificationSource: "USER_VERIFIED_SLIP", bankAccountKey: "ACC:1234567890" });
    expect(drive.save.mock.calls[0][0].name).toBe(`FOLK-BKK-20300506-01_EXP-TEST-0042_${REF}_G-TEST_1876.00_KB203005131234.png`);
  });

  it("a fee changed after the EXP was made is drift — no bank note, and nothing paid", async () => {
    await create([JOB]);
    db.sheets[0].guideFee = FEE(1600);
    const body = await (await readyOf()).json();
    expect(body).toMatchObject({ stage: "PEAK_DRIFT", canTransfer: false, bankNote: null });
    const res = await pay();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toContain("void");
    expect(peak.pay).not.toHaveBeenCalled();
    expect(payOf(JOB)!.status).toBe("PENDING");
  });

  it("a review incentive added after the EXP was made is drift too — the tax would be wrong", async () => {
    await create([JOB]);
    db.sheets[0].expenses.push({ description: "Review reward", price: 100, pax: 1 });
    const body = await (await readyOf()).json();
    expect(body).toMatchObject({ stage: "PEAK_DRIFT", canTransfer: false });
    expect((await pay()).status).toBe(409);
    expect(peak.pay).not.toHaveBeenCalled();
  });
});

// ── Issue #206: "From company advance" on a job with no advance on record ────
// All figures invented. J3's sheet gets a ฿1,000 ticket row marked Company Advance.
describe("a Company Advance row with no advance on record holds the job — document, transfer and payment", () => {
  const TICKET = { description: "Temple tickets", price: 500, pax: 2, expenseType: "entrance", paidBy: "advance", paidBySource: "operator" };
  const j3 = () => db.sheets.find((s) => s.date === J3.date && s.slotIdx === J3.slotIdx)!;
  const tag = () => { j3().expenses = [...j3().expenses, { ...TICKET }]; };
  const record = (over: Row = {}) => db.advances.push({ guideId: GUIDE, ...J3, reversedAt: null, amountSatang: 100000, allowedCategories: ["entrance"], ...over });
  const preview = (jobs: { date: string; slotIdx: number }[]) => PREVIEW(new Request("https://ops.folkpaths.com/api/pay/peak-document/preview", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: GUIDE, jobs }),
  }) as unknown as Parameters<typeof PREVIEW>[0]);
  const ready = () => READY(new NextRequest("https://ops.folkpaths.com/api/pay/peak-document/ready?paymentRef=FOLK-PAY-203005-01"));
  const BLOCK = { code: "ADVANCE_NOT_RECORDED", jobNo: "FOLK-BKK-20300512-01", date: J3.date, slotIdx: J3.slotIdx, amount: 1000 };

  it("the preview refuses, in words and as a code with the amount", async () => {
    tag();
    const body = await (await preview([J1, J2, J3])).json();
    expect(body.ok).toBe(false);
    expect(body.reasons.join(" ")).toMatch(/FOLK-BKK-20300512-01 has ฿1,000\.00 of expenses \(1 row\) marked "From company advance", but no advance is recorded for this job/);
    expect(body.blocks).toHaveLength(1);
    expect(body.blocks[0]).toMatchObject(BLOCK);
    expect(body.blocks[0].rows).toEqual([expect.objectContaining({ description: "Temple tickets", amount: 1000 })]);
  });

  it("creating the document is refused whole (409): no PEAK call, no document, no job locked, no audit", async () => {
    tag();
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("not-payable");
    expect(body.blocks).toEqual([expect.objectContaining(BLOCK)]);
    expect(peak.create).not.toHaveBeenCalled();
    expect(peak.pay).not.toHaveBeenCalled();
    expect(peak.attach).not.toHaveBeenCalled();
    expect(db.docs).toHaveLength(0);
    expect(db.pays.filter((p) => p.status === "PAID" || p.peakPaymentRef)).toHaveLength(0);
    expect(db.payments).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
    expect(db.audits).toHaveLength(0);
  });

  it("the other jobs can still go without it", async () => {
    tag();
    const res = await create([J1, J2]);
    expect(res.status).toBe(200);
    expect(db.docs).toHaveLength(1);
  });

  it("with the advance on record the document is created as before — the ticket in no line", async () => {
    tag(); record();
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ total: 4169, gross: 4295 });
    expect((peak.create.mock.calls[0][0].products as Row[]).some((l) => String(l.description).includes("Temple"))).toBe(false);
  });

  it("a reversed advance is not an advance on record", async () => {
    tag();
    record({ reversedAt: new Date("2030-05-13T00:00:00Z") });
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    expect((await res.json()).blocks).toEqual([expect.objectContaining(BLOCK)]);
    expect(peak.create).not.toHaveBeenCalled();
  });

  it("an advance for another job, or another guide, does not cover this one", async () => {
    tag();
    record({ ...J1 }); record({ guideId: "G-OTHER" });
    expect((await create([J1, J2, J3])).status).toBe(409);
    expect(peak.create).not.toHaveBeenCalled();
  });

  it("an advance too small for the tickets, or one that is not for tickets, does not cover them — refused, no PEAK call", async () => {
    tag(); record({ amountSatang: 40000 });
    let res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    expect((await res.json()).blocks).toEqual([expect.objectContaining({ code: "ADVANCE_NOT_RECORDED", amount: 600, excess: 600, issued: 400, rows: [] })]);
    db.advances = []; record({ allowedCategories: ["meal"] });
    res = await create([J1, J2, J3]);
    expect(res.status).toBe(409);
    expect((await res.json()).blocks[0]).toMatchObject({ amount: 1000, rows: [{ why: "CATEGORY_NOT_ALLOWED" }] });
    expect(peak.create).not.toHaveBeenCalled();
    expect(db.docs).toHaveLength(0);
  });

  it("payer corrected to the guide: the ticket is a reimbursement line and the document is ฿1,000 larger", async () => {
    j3().expenses = [...j3().expenses, { ...TICKET, paidBy: "guide" }];
    const res = await create([J1, J2, J3]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ total: 5169, gross: 5295 });
    expect(vi.mocked(audit).mock.calls.some(([a]) => (a as { action: string }).action === "pay.peak_document_claimed")).toBe(true);
  });

  it("a document made while the advance was on record is not offered for transfer once that advance is reversed", async () => {
    tag(); record();
    await create([J1, J2, J3]);
    db.advances[0].reversedAt = new Date("2030-05-19T00:00:00Z");
    const body = await (await ready()).json();
    expect(body.canTransfer).toBe(false);
    expect(body.bankNote).toBeNull();
    expect(body.reasons.join(" ")).toMatch(/FOLK-BKK-20300512-01 has ฿1,000\.00 .* no advance is recorded for this job/);
  });

  it("…and its payment is refused BEFORE PEAK is asked to record anything: nothing paid, no payment record, no notice", async () => {
    tag(); record();
    await create([J1, J2, J3]);
    db.advances[0].reversedAt = new Date("2030-05-19T00:00:00Z");
    const audits = vi.mocked(audit).mock.calls.length;
    const res = await payDoc();
    expect(res.status).toBe(409);
    expect((await res.json()).reasons.join(" ")).toMatch(/no advance is recorded for this job/);
    expect(peak.pay).not.toHaveBeenCalled();
    expect(peak.attach).not.toHaveBeenCalled();
    expect(db.docs[0].status).toBe("AWAITING_PAYMENT");
    expect(db.pays.filter((p) => p.status === "PAID")).toHaveLength(0);
    expect(db.payments).toHaveLength(0);
    expect(db.paymentJobs).toHaveLength(0);
    expect(vi.mocked(audit).mock.calls).toHaveLength(audits); // nothing audited as paid or attempted
    expect(sendPaymentNotice).not.toHaveBeenCalled();
  });

  it("with the advance still on record the payment is recorded as before", async () => {
    tag(); record();
    await create([J1, J2, J3]);
    const res = await payDoc();
    expect(res.status).toBe(200);
    expect(peak.pay).toHaveBeenCalledTimes(1);
    expect(db.payments).toHaveLength(1);
    for (const j of [J1, J2, J3]) expect(payOf(j)).toMatchObject({ status: "PAID" });
  });
});
