// The Job Order (ใบสั่งงานมัคคุเทศก์) as a form the office fills in: its fields, how a FolkOPS
// job fills them, and the printed page — the Department of Tourism's layout, section by section.
// Pure: the page runs it in the browser, so what staff type (passport numbers included) is never
// sent to the server or stored.
import { JOB_ORDER_OPERATOR } from "@/lib/job-order-operator";

export const PREFIXES = ["นาย", "นาง", "นางสาว"] as const;
export const TRAVEL_WAYS = [
  { key: "plane", label: "เครื่องบิน", detail: "เที่ยวบินที่" },
  { key: "car", label: "รถ", detail: "ทะเบียนเลขที่" },
  { key: "boat", label: "เรือ", detail: "ชื่อเรือ" },
  { key: "other", label: "อื่นๆ", detail: "" },
] as const;
export type TravelWay = "" | (typeof TRAVEL_WAYS)[number]["key"];

export type Travel = { way: TravelWay; detail: string; date: string };
export type OrderGuide = { prefix: string; name: string; licenseNo: string };
export type OrderGuest = { name: string; idNo: string; nationality: string; note: string };
export type OrderStop = { when: string; detail: string; note: string };
export type JobOrderForm = {
  ref: string;
  date: string; // YYYY-MM-DD
  operatorName: string;
  operatorLicense: string;
  guides: OrderGuide[]; // always 3, as the official form has
  rate: string;
  foreignCompany: string;
  fromCountry: string;
  arrive: Travel;
  depart: Travel;
  adults: string;
  children: string;
  companions: string;
  guests: OrderGuest[];
  stops: OrderStop[];
  signatory: string;
  withSignature: boolean;
};

export const emptyGuest = (): OrderGuest => ({ name: "", idNo: "", nationality: "", note: "" });
export const emptyStop = (): OrderStop => ({ when: "", detail: "", note: "" });
const emptyGuide = (): OrderGuide => ({ prefix: "", name: "", licenseNo: "" });
const emptyTravel = (): Travel => ({ way: "", detail: "", date: "" });

export function emptyJobOrder(): JobOrderForm {
  return {
    ref: "", date: "",
    operatorName: JOB_ORDER_OPERATOR.name, operatorLicense: JOB_ORDER_OPERATOR.license,
    guides: [emptyGuide(), emptyGuide(), emptyGuide()],
    rate: "", foreignCompany: "", fromCountry: "",
    arrive: emptyTravel(), depart: emptyTravel(),
    adults: "", children: "", companions: "",
    guests: [emptyGuest()], stops: [emptyStop()],
    signatory: JOB_ORDER_OPERATOR.signatory, withSignature: false,
  };
}

/** What FolkOPS knows about one job (GET /api/job-order?guideId&date&slotIdx). */
export type JobOrderFacts = {
  ref: string; date: string; time: string;
  guide: { name: string; licenseNo: string };
  rate: number | null;
  tour: { name: string; meetingPoint: string; itinerary: string };
  bookings: { name: string; bookingNo: string; pax: number; nationality: string }[];
};

export function splitPrefix(full: string): { prefix: string; name: string } {
  const s = full.trim();
  // Longest first: "นางสาว" also starts with "นาง".
  for (const p of ["นางสาว", "นาง", "นาย"]) if (s.startsWith(p) && s.length > p.length) return { prefix: p, name: s.slice(p.length).trim() };
  return { prefix: "", name: s };
}

// Every guest gets a line: the name FolkOPS has goes on the booking's first line, the others are
// left to type. Ages are not known here, so every head is counted as an adult until staff say.
export function formFromJob(f: JobOrderFacts): JobOrderForm {
  const guests = f.bookings.flatMap((b) => Array.from({ length: Math.max(1, b.pax) }, (_, i) =>
    ({ ...emptyGuest(), ...(i === 0 ? { name: b.name, nationality: b.nationality } : {}), note: b.bookingNo })));
  const heads = f.bookings.reduce((s, b) => s + Math.max(1, b.pax), 0);
  const stops: OrderStop[] = [
    { when: [dmy(f.date), f.time].filter(Boolean).join(" "), detail: [f.tour.name, f.tour.meetingPoint && `จุดนัดพบ ${f.tour.meetingPoint}`].filter(Boolean).join(" · "), note: "" },
    ...f.tour.itinerary.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((detail) => ({ ...emptyStop(), detail })),
  ];
  return {
    ...emptyJobOrder(),
    ref: f.ref, date: f.date,
    guides: [{ ...splitPrefix(f.guide.name), licenseNo: f.guide.licenseNo }, emptyGuide(), emptyGuide()],
    rate: f.rate == null ? "" : String(f.rate),
    adults: heads ? String(heads) : "",
    guests: guests.length ? guests : [emptyGuest()],
    stops,
  };
}

/** รวม — the three counts added up; blank while none of them is filled in. */
export function totalGuests(f: Pick<JobOrderForm, "adults" | "children" | "companions">): string {
  const v = [f.adults, f.children, f.companions].map((x) => x.trim());
  return v.some(Boolean) ? String(v.reduce((s, x) => s + (parseInt(x, 10) || 0), 0)) : "";
}

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const ymd = (d: string) => /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
const dmy = (d: string) => { const m = ymd(d); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
/** A filled value, or the dotted blank of the official form so it can be completed by hand. */
const val = (v: string, dots: number) => v.trim() ? `<b>${esc(v.trim())}</b>` : ".".repeat(dots);

function travelHtml(word: string, t: Travel): string {
  const box = (k: TravelWay) => {
    const w = TRAVEL_WAYS.find((x) => x.key === k)!;
    const on = t.way === k;
    return `<span class="way">${on ? "☑" : "☐"} ${w.label} ${w.detail} ${val(on ? t.detail : "", k === "other" ? 30 : 20)}</span>`;
  };
  const m = ymd(t.date);
  return `<div>ช่องทางที่คณะนักท่องเที่ยวเดินทาง${word} เดินทางโดย</div>
<div>${box("plane")} ${box("car")} ${box("boat")}</div>
<div>${box("other")} <span class="way">วันที่เดินทาง${word} วันที่ ${val(m ? String(Number(m[3])) : "", 8)} เดือน ${val(m ? MONTHS[Number(m[2]) - 1] ?? "" : "", 16)} ปี ${val(m ? m[1] : "", 14)}</span></div>`;
}

const filled = (r: Record<string, string>) => Object.values(r).some((v) => v.trim());
/** Filled rows, padded with blank ones for handwriting up to `min`. */
function padded<T extends Record<string, string>>(rows: T[], min: number, blank: () => T): T[] {
  const kept = rows.filter(filled);
  return [...kept, ...Array.from({ length: Math.max(0, min - kept.length) }, blank)];
}

/** What "Save as my defaults" keeps: the office's own details, never anything about one order. */
export type JobOrderDefaults = Pick<JobOrderForm, "operatorName" | "operatorLicense" | "signatory" | "withSignature">;
export const defaultsOf = (f: JobOrderForm): JobOrderDefaults =>
  ({ operatorName: f.operatorName, operatorLicense: f.operatorLicense, signatory: f.signatory, withSignature: f.withSignature });
/** Saved defaults read back; anything that is not what defaultsOf wrote is ignored. */
export function parseDefaults(raw: string | null): Partial<JobOrderDefaults> {
  let j: unknown = null;
  try { j = JSON.parse(raw ?? "null"); } catch { return {}; }
  if (!j || typeof j !== "object") return {};
  const d = j as Record<string, unknown>, out: Partial<JobOrderDefaults> = {};
  for (const k of ["operatorName", "operatorLicense", "signatory"] as const) if (typeof d[k] === "string") out[k] = d[k];
  if (typeof d.withSignature === "boolean") out.withSignature = d.withSignature;
  return out;
}

/** The order itself, without the page around it: the live preview shows exactly what prints. */
export function jobOrderSheet(f: JobOrderForm, base = ""): string {
  const counts: [string, string][] = [["ผู้ใหญ่", f.adults], ["เด็ก", f.children], ["ผู้ติดตาม", f.companions], ["รวม", totalGuests(f)]];
  const guests = padded(f.guests, 4, emptyGuest);
  // Blank lines to write on only when no itinerary was typed: a filled one-day order stays on one page.
  const stops = padded(f.stops, f.stops.some(filled) ? 0 : 8, emptyStop);
  const line = (v: string) => v.trim() ? esc(v.trim()).replace(/\r?\n/g, "<br>") : '<i class="dots"></i>';
  return `<div class="page">
<h1>ใบสั่งงานมัคคุเทศก์</h1>
<div class="box">
<div>ใบสั่งงานเลขที่ ${val(f.ref, 34)} &nbsp; วันที่ ${val(dmy(f.date), 34)}</div>
<div>๑.ชื่อผู้ประกอบธุรกิจนำเที่ยว ${val(f.operatorName, 90)}</div>
<div>ใบอนุญาตประกอบธุรกิจนำเที่ยวเลขที่ ${val(f.operatorLicense, 44)}</div>
<div>๒.ขอมอบหมายให้</div>
${f.guides.map((g, i) => `<div>๒.${"๑๒๓"[i]} ${esc(g.prefix || "นาย/นาง/นางสาว")} ${val(g.name, 54)} ใบอนุญาตเป็นมัคคุเทศก์เลขที่ ${val(g.licenseNo, 24)}</div>`).join("\n")}
<div>ปฏิบัติหน้าที่เป็นมัคคุเทศก์เพื่อให้บริการแก่นักท่องเที่ยวคณะนี้ ในอัตราค่าตอบแทนวันละ ${val(f.rate, 18)} บาท รายละเอียดดังนี้</div>
</div>
<div class="box">๓.ชื่อบริษัทนำเที่ยวจากต่างประเทศ ${val(f.foreignCompany, 80)}</div>
<div class="box"><div>๔.เดินทางจากประเทศ ${val(f.fromCountry, 40)}</div>
${travelHtml("มาถึง", f.arrive)}
${travelHtml("กลับ", f.depart)}</div>
<table class="guests"><colgroup><col style="width:13%"><col style="width:6%"><col style="width:7%"><col style="width:26%"><col style="width:24%"><col style="width:11%"><col style="width:13%"></colgroup>
<thead><tr><th colspan="7">รายชื่อนักท่องเที่ยว</th></tr>
<tr><th colspan="2">จำนวนนักท่องเที่ยว<br>(คน)</th><th>ลำดับ</th><th>ชื่อ-สกุล</th><th>บัตรประจำตัวประชาชนหรือ<br>หมายเลขหนังสือเดินทาง</th><th>สัญชาติ</th><th>หมายเหตุ</th></tr></thead>
<tbody>${guests.map((g, i) => `<tr><td>${counts[i]?.[0] ?? ""}</td><td class="c">${counts[i] ? val(counts[i][1], 3) : ""}</td><td class="c">${filled(g) ? i + 1 : ""}</td><td>${line(g.name)}</td><td class="c">${line(g.idNo)}</td><td class="c">${line(g.nationality)}</td><td>${esc(g.note)}</td></tr>`).join("")}</tbody></table>
<div class="sec">๕.รายการนำเที่ยว</div>
<table class="stops"><colgroup><col style="width:20%"><col style="width:66%"><col style="width:14%"></colgroup>
<thead><tr><th>กำหนด<br>วัน/เดือน/ปี และเวลา<br>นำเที่ยวแต่ละรายการ</th><th>รายละเอียดการจัดนำเที่ยว ประกอบด้วย ลักษณะและประเภทของยานพาหนะที่ใช้<br>ในการเดินทางจุดหมายปลายทางและที่แวะพัก รวมทั้งสถานที่สำคัญในการนำเที่ยว<br>ลักษณะและประเภทของที่พัก และการจัดบริการอาหาร</th><th>หมายเหตุ</th></tr></thead>
<tbody>${stops.map((s) => `<tr><td>${filled(s) ? esc(s.when) : line("")}</td><td>${line(s.detail)}</td><td>${esc(s.note)}</td></tr>`).join("")}</tbody></table>
<div class="end">
<div class="sign">${f.withSignature ? `<img src="${esc(base)}/operator-signature.png" alt="ลายเซ็นผู้ประกอบการ">` : ""}
ลงชื่อ.......................................................<br>( ${val(f.signatory, 50)} )<br>ประทับตรา (ถ้ามี)</div>
<div class="remark"><b>หมายเหตุ</b>: ในการลงลายมือชื่อและประทับตราของผู้ประกอบธุรกิจนำเที่ยว ให้กระทำ<u>ในกรณีที่มิอาจ</u>จัดทำใบสั่งงานมัคคุเทศก์ (Job Order) นี้ โดยวิธีการทางอิเล็กทรอนิกส์ในระบบเครือข่ายสารสนเทศของกรมการท่องเที่ยวได้</div>
</div>
</div>`;
}

/** The finished order as a page of its own, ready to print or save as PDF. `bar` adds the button. */
export function jobOrderHtml(f: JobOrderForm, base = "", bar = true): string {
  const title = f.ref.trim() ? `Job Order ${f.ref.trim()}` : "Job Order";
  return `<!DOCTYPE html>
<html lang="th"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;600&family=Noto+Sans+Thai:wght@400;600&display=swap" rel="stylesheet">
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font-family:"Sarabun","Noto Sans Thai",sans-serif; color:#000; background:#fff; font-size:13px; line-height:1.62; margin:0; }
  b { font-weight:600; }
  .bar { background:#7e3a2c; color:#fff; padding:9px 16px; display:flex; gap:12px; justify-content:space-between; align-items:center; }
  .bar button { background:#fff; color:#7e3a2c; border:0; border-radius:7px; padding:8px 14px; font:inherit; font-weight:600; cursor:pointer; white-space:nowrap; }
  .page { max-width:780px; margin:14px auto; padding:0 14px; }
  h1 { text-align:center; font-size:18px; margin:0 0 12px; }
  .box { border:1px solid #000; border-bottom:0; padding:5px 9px; overflow-wrap:anywhere; }
  .way { display:inline-block; margin-right:10px; }
  table { width:100%; border-collapse:collapse; table-layout:fixed; }
  th,td { border:1px solid #000; padding:3px 6px; font-weight:400; overflow-wrap:anywhere; }
  th { text-align:center; vertical-align:middle; line-height:1.45; font-size:12px; }
  td { border-top:0; border-bottom:0; vertical-align:top; }
  tbody tr:last-child td { border-bottom:1px solid #000; }
  tr { break-inside:avoid; }
  .c { text-align:center; }
  .dots { display:block; border-bottom:1px dotted #000; height:1.25em; }
  .sec { margin:14px 0 5px; break-after:avoid; }
  .end { break-inside:avoid; }
  .sign { width:330px; max-width:100%; margin:34px 0 0 auto; text-align:center; position:relative; }
  .sign img { position:absolute; left:50%; transform:translateX(-50%); top:-24px; height:46px; }
  .remark { margin:22px 24px 0; }
  @media print { .bar { display:none; } .page { max-width:none; margin:0; padding:0; } }
</style></head>
<body>
${bar ? `<div class="bar"><span>${esc(title)}</span><button type="button" onclick="window.print()">Print / Save PDF</button></div>` : ""}
${jobOrderSheet(f, base)}
</body></html>`;
}
