import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
const audit = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/google-drive", () => ({ saveBufferToDrive: save }));
vi.mock("@/lib/audit", () => ({ audit }));

import { copyPaySlipToJobFolders, jobSheetFolder } from "./job-folder";

const file = { name: "slip.jpg", base64: "AA==", mimeType: "image/jpeg" };
beforeEach(() => { vi.clearAllMocks(); save.mockResolvedValue({ id: "f1", link: "l" }); });

describe("one Drive folder per job", () => {
  it("files the job sheet in the job's folder, or the month while it has no Job No.", () => {
    expect(jobSheetFolder({ ref: "FOLK-BKK-20991219-03", date: "2099-12-19" })).toEqual(["Folkpaths Job Sheets", "2099", "12 December", "FOLK-BKK-20991219-03"]);
    expect(jobSheetFolder({ ref: null, date: "2099-12-19" })).toEqual(["Folkpaths Job Sheets", "2099", "12 December"]);
  });

  it("copies a pay slip to every job it pays, by tour month, once each", async () => {
    await copyPaySlipToJobFolders({ refreshToken: "r", file, jobs: [
      { ref: "J-1", date: "2099-11-30" }, { ref: "J-2", date: "2099-12-01" }, { ref: "J-2", date: "2099-12-01" }, { ref: null, date: "2099-12-02" },
    ] });
    expect(save.mock.calls.map((c) => c[0].folderPath)).toEqual([
      ["Folkpaths Job Sheets", "2099", "11 November", "J-1"], ["Folkpaths Job Sheets", "2099", "12 December", "J-2"],
    ]);
  });

  it("one failed copy is audited, does not throw, and does not stop the next", async () => {
    save.mockRejectedValueOnce(new Error("drive-upload 500"));
    await copyPaySlipToJobFolders({ refreshToken: "r", file, jobs: [{ ref: "J-1", date: "2099-12-01" }, { ref: "J-2", date: "2099-12-01" }] });
    expect(save).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls.map((c) => (c as unknown as [{ action: string }])[0].action)).toEqual(["payment.slip_job_copy_failed", "payment.slip_job_copy_saved"]);
  });
});
