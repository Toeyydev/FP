import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

// Filing past jobs' Drive documents by Job No. Real database, a fake Drive. All data invented.
const authMock = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth", () => authMock);

import { prisma } from "@/lib/db";
import { requireTestDatabase, resetDatabase, seedGuide } from "@/test/db";
import type { DriveFiler } from "@/lib/google-drive";
import { filesOfJob, jobsToOrganize, organizeJob } from "@/lib/drive-organize";
import { POST } from "@/app/api/admin/organize-drive/route";

const G = "G-978", D = "2026-12-05", REF = "FOLK-BKK-20261205-91", REF2 = "FOLK-BKK-20261205-92";
type F = { id: string; name: string; parent: string; place: "my" | "shared" | "other"; modifiedTime?: string; trashed?: boolean };
let files: F[] = [];
let n = 0;
const link = (id: string) => `https://drive.google.com/file/d/${id}/view`;
const drive: DriveFiler = {
  async get(id) {
    if (id.startsWith("folder:")) return { id, name: id.split("/").pop()!, parents: [], trashed: false, place: "my" };
    const f = files.find((x) => x.id === id);
    return f ? { id, name: f.name, parents: [f.parent], trashed: !!f.trashed, place: f.place } : null;
  },
  async folder(path) { return `folder:${path.join("/")}`; },
  async list(folder) { return files.filter((f) => f.parent === folder && !f.trashed).map((f) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime })); },
  async move(id, _from, to) { files.find((f) => f.id === id)!.parent = to; },
  async copy(id, name, to) { const f = files.find((x) => x.id === id)!; files.push({ ...f, id: `copy-${++n}`, name, parent: to, place: "my" }); return `copy-${n}`; },
};
const MONTH = "folder:Folkpaths Job Sheets/2026/12 December";
const JOB = `${MONTH}/${REF}`;
const actor = { actorId: "admin", actorRole: "ADMIN" };
const saveSheet = vi.fn(async (_g: string, _d: string, _s: number): Promise<string | null> => "l");
const run = (id: string) => organizeJob(prisma, id, { drive, refreshToken: "r", today: "2026-12-25", saveSheet, issueVoucher: async () => "l" }, actor);
const sheet = (over: object = {}) => prisma.jobSheet.create({ data: { ref: REF, guideId: G, date: D, slotIdx: 0, tourId: "T-900", status: "Confirmed", bookings: [], guideFee: {}, expenses: [{ description: "Ticket", price: 1, pax: 1, receiptUrl: link("receipt-0001") }], ...over } });

beforeAll(requireTestDatabase);
beforeEach(async () => {
  await resetDatabase();
  await seedGuide(G, { email: "g978@example.test" });
  n = 0; saveSheet.mockClear();
  files = [
    { id: "receipt-0001", name: "ticket.jpg", parent: `${MONTH}/Receipts`, place: "my" },
    { id: "payslip-0001", name: `${REF} (+1 job) — guide pay slip.jpg`, parent: "folder:Folkpaths E-slips/2026/12 December", place: "my" },
    { id: "old-pdf-0001", name: `${REF} — Nok Example — ${D} — ${G} — slot 0.pdf`, parent: MONTH, place: "my" },
    { id: "loose-multi1", name: `${REF} (+1 job) — other.jpg`, parent: MONTH, place: "my" },
  ];
});

describe("filing a past job's documents by Job No.", () => {
  it("moves the job's own files, copies the shared pay slip to each job, and writes the sheet; a second run changes nothing", async () => {
    const a = await sheet();
    const b = await sheet({ ref: REF2, slotIdx: 2, expenses: [] });
    for (const slotIdx of [0, 2]) await prisma.tourPayment.create({ data: { guideId: G, date: D, slotIdx, tourId: "T-900", status: "PAID", eslipUrl: link("payslip-0001") } });

    const r = (await run(a.id))!;
    expect(r.items.filter((i) => i.result === "failed")).toEqual([]);
    expect(saveSheet).toHaveBeenCalledWith(G, D, 0);
    const at = (id: string) => files.find((f) => f.id === id)!.parent;
    expect(at("receipt-0001")).toBe(JOB);
    expect(at("old-pdf-0001")).toBe(JOB);
    expect(at("loose-multi1")).toBe(MONTH); // names two jobs: not this job's alone
    expect(at("payslip-0001")).toContain("E-slips"); // the one on record stays
    await run(b.id);
    expect(files.filter((f) => f.id.startsWith("copy-")).map((f) => f.parent)).toEqual([JOB, `${MONTH}/${REF2}`]);

    const before = JSON.stringify(files);
    const again = (await run(a.id))!;
    expect(JSON.stringify(files)).toBe(before);
    expect(again.items.filter((i) => i.result === "moved" || i.result === "copied")).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: "jobsheet.drive_organized", entityId: a.id } })).toBe(2);
  });

  it("leaves a current job sheet document alone, and rewrites an older one", async () => {
    const a = await sheet();
    const name = `${REF} — Nok Example — ${D} — ${G} — slot 0`;
    files.push({ id: "doc-current1", name, parent: JOB, place: "my", modifiedTime: "2999-01-01T00:00:00Z" });
    await run(a.id);
    expect(saveSheet).not.toHaveBeenCalled();
    files.find((f) => f.id === "doc-current1")!.modifiedTime = "2020-01-01T00:00:00Z";
    await run(a.id);
    expect(saveSheet).toHaveBeenCalledTimes(1);
  });

  it("copies rather than moves a file already in another job's folder, never touches a file elsewhere, and reports a missing one", async () => {
    files[0].parent = `${MONTH}/${REF2}`;
    files.push({ id: "private-0001", name: "p.pdf", parent: "folder:Private", place: "other" });
    const a = await sheet({ expenses: [{ description: "A", receiptUrl: link("receipt-0001") }, { description: "B", receiptUrl: link("private-0001") }, { description: "C", receiptUrl: link("gone-0000001") }] });
    const r = (await run(a.id))!;
    expect(files[0].parent).toBe(`${MONTH}/${REF2}`);
    expect(files.find((f) => f.id === "private-0001")!.parent).toBe("folder:Private");
    expect(r.items.filter((i) => i.what === "receipt").map((i) => i.result)).toEqual(["copied", "failed", "missing"]);
  });

  it("finds a slip on a PEAK payment document by the job's date and slot", async () => {
    const a = await sheet({ expenses: [] });
    await prisma.guidePaymentDocument.create({ data: { paymentRef: "FOLK-PAY-TEST-01", guideId: G, jobs: [{ date: D, slotIdx: 0, ref: REF, payout: 1 }], lines: [], total: 1, status: "PAID", slipUrl: link("payslip-0001") } });
    expect(await filesOfJob(prisma, { ...a, ref: REF })).toEqual([{ id: "payslip-0001", what: "guide pay slip", copy: true }]);
  });

  it("lists past jobs with a Job No. only, and only for an admin", async () => {
    await sheet();
    await sheet({ ref: null, slotIdx: 1 });
    await sheet({ ref: "FOLK-BKK-20261205-93", slotIdx: 3, status: "Cancelled" });
    await sheet({ ref: "FOLK-BKK-20991205-01", date: "2099-12-05" });
    expect((await jobsToOrganize(prisma, "2026-12-25")).map((j) => j.ref)).toEqual([REF]);

    const op = await prisma.user.create({ data: { email: "op-od@example.test", displayName: "Op Example", role: "OPERATOR", state: "ACTIVE" } });
    const call = () => POST(new Request("http://test.local/x", { method: "POST", body: JSON.stringify({ action: "list" }) }) as never);
    for (const role of ["OPERATOR", "ADMIN"]) { // a session claiming ADMIN is checked against the database
      authMock.auth.mockResolvedValue({ user: { id: op.id, role } });
      expect((await call()).status).toBe(403);
    }
  });
});
