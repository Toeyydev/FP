import { describe, it, expect } from "vitest";
import { defaultsOf, emptyJobOrder, jobOrderSheet, parseDefaults, formFromJob, jobOrderHtml, splitPrefix, totalGuests, type JobOrderFacts } from "./job-order-form";

const facts: JobOrderFacts = {
  ref: "FOLK-BKK-20990102-01", date: "2099-01-02", time: "08:30",
  guide: { name: "นางสาว ตัวอย่าง ทดสอบ", licenseNo: "9-999999" }, rate: 1000,
  tour: { name: "Riverside Temples", meetingPoint: "Pier A", itinerary: "Temple one\n\n Ferry \n" },
  bookings: [{ name: "Guest A", bookingNo: "E2E-1", pax: 2, nationality: "Testland" }, { name: "Guest B", bookingNo: "E2E-2", pax: 1, nationality: "" }],
};

describe("formFromJob", () => {
  it("gives every guest a line and leaves passports and unknown names to type", () => {
    const f = formFromJob(facts);
    expect(f.guests.map((g) => [g.name, g.idNo, g.nationality, g.note])).toEqual([["Guest A", "", "Testland", "E2E-1"], ["", "", "", "E2E-1"], ["Guest B", "", "", "E2E-2"]]);
    expect(totalGuests(f)).toBe("3");
  });
  it("starts the itinerary with the departure, then the tour's own lines", () => {
    expect(formFromJob(facts).stops.map((s) => [s.when, s.detail])).toEqual([["02/01/2099 08:30", "Riverside Temples · จุดนัดพบ Pier A"], ["", "Temple one"], ["", "Ferry"]]);
  });
  it("takes a title only when the name carries one", () => {
    expect(formFromJob(facts).guides[0]).toEqual({ prefix: "นางสาว", name: "ตัวอย่าง ทดสอบ", licenseNo: "9-999999" });
    expect(splitPrefix("Sample Guide")).toEqual({ prefix: "", name: "Sample Guide" });
  });
  it("never invents a fee", () => { expect(formFromJob({ ...facts, rate: null }).rate).toBe(""); });
});

describe("defaults", () => {
  it("keeps the office's details and nothing about the order", () => {
    const saved = JSON.stringify(defaultsOf({ ...formFromJob(facts), signatory: "Someone Else" }));
    expect(saved).not.toMatch(/Guest|ตัวอย่าง|9-999999|FOLK-BKK/);
    expect(parseDefaults(saved)).toMatchObject({ signatory: "Someone Else", withSignature: false });
  });
  it("ignores anything it did not write", () => {
    expect(parseDefaults(null)).toEqual({}); expect(parseDefaults("{broken")).toEqual({});
    expect(parseDefaults('{"signatory":5,"ref":"X"}')).toEqual({});
  });
});

describe("jobOrderHtml", () => {
  it("prints the five sections of the official form with the company filled in", () => {
    const h = jobOrderHtml(emptyJobOrder());
    for (const s of ["ใบสั่งงานมัคคุเทศก์", "๑.ชื่อผู้ประกอบธุรกิจนำเที่ยว <b>โฟลค์พาธส์ ทราเวล</b>", "<b>11/12700</b>", "๒.ขอมอบหมายให้", "๒.๓ นาย/นาง/นางสาว", "๓.ชื่อบริษัทนำเที่ยวจากต่างประเทศ", "๔.เดินทางจากประเทศ", "๕.รายการนำเที่ยว", "ประทับตรา (ถ้ามี)"]) expect(h).toContain(s);
    expect(h).not.toContain("operator-signature.png");
  });
  it("prints exactly what the preview shows", () => {
    const f = formFromJob(facts);
    expect(jobOrderHtml(f)).toContain(jobOrderSheet(f));
    expect(jobOrderHtml(f, "", false)).not.toContain('class="bar"');
  });
  it("escapes what staff type", () => {
    const h = jobOrderHtml({ ...emptyJobOrder(), ref: "<script>x</script>", stops: [{ when: "", detail: "<img src=x>", note: "\"><b>" }] });
    expect(h).not.toContain("<script>x"); expect(h).not.toContain("<img src=x>"); expect(h).toContain("&lt;img src=x&gt;");
  });
  it("ticks only the chosen way to travel and writes the date in Thai", () => {
    const h = jobOrderHtml({ ...emptyJobOrder(), arrive: { way: "plane", detail: "XX 123", date: "2099-12-05" } });
    expect(h.match(/☑/g)).toHaveLength(1);
    expect(h).toContain("☑ เครื่องบิน เที่ยวบินที่ <b>XX 123</b>");
    expect(h).toContain("วันที่ <b>5</b> เดือน <b>ธันวาคม</b> ปี <b>2099</b>");
  });
  it("leaves lines to write on only while the itinerary is empty", () => {
    const rows = (h: string) => h.split('<table class="stops">')[1].split("<tbody>")[1].split("</tbody>")[0].split("<tr>").length - 1;
    expect(rows(jobOrderHtml(emptyJobOrder()))).toBe(8);
    expect(rows(jobOrderHtml(formFromJob(facts)))).toBe(3);
  });
  it("keeps every guest of a large group", () => {
    const guests = Array.from({ length: 15 }, (_, i) => ({ name: `Guest ${i + 1}`, idNo: "", nationality: "", note: "" }));
    const h = jobOrderHtml({ ...emptyJobOrder(), guests });
    expect(h).toContain("Guest 15"); expect(h).toContain("ผู้ติดตาม");
  });
});
