"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import OperatorNav from "@/components/OperatorNav";
import { PREFIXES, TRAVEL_WAYS, defaultsOf, emptyGuest, emptyJobOrder, emptyStop, formFromJob, jobOrderHtml, jobOrderSheet, parseDefaults, totalGuests, type JobOrderForm, type Travel, type TravelWay } from "@/lib/job-order-form";

// Operations → Job order: the official guide job order (ใบสั่งงานมัคคุเทศก์) as a form beside the
// document itself, which follows every keystroke. Picking a job fills in what FolkOPS knows; every
// field can be typed over. Nothing about an order is saved or sent — only the office's own details,
// in this browser, when asked ("Save as my defaults").

const DEFAULTS_KEY = "folkops-job-order-defaults";
const savedDefaults = () => { try { return parseDefaults(localStorage.getItem(DEFAULTS_KEY)); } catch { return {}; } };
const PAPER = 794; // A4 at 96 dpi

type Job = { guideId: string; slotIdx: number; time: string; tour: string; guide: string };
const keyOf = (j: { guideId: string; slotIdx: number }) => `${j.guideId}|${j.slotIdx}`;
const today = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

function F({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className={`jo-f${wide ? " wide" : ""}`}><span>{label}</span>{children}</label>;
}

// The printed page, live. A frame keeps its styles apart from FolkOPS's; it is drawn at paper size
// and scaled to the room there is. Only the sheet is replaced on a change, so it does not flash.
function Preview({ form }: { form: JobOrderForm }) {
  const box = useRef<HTMLDivElement>(null), frame = useRef<HTMLIFrameElement>(null);
  const [shell] = useState(() => jobOrderHtml(emptyJobOrder(), "", false));
  const [width, setWidth] = useState(PAPER);
  const [height, setHeight] = useState(1123);
  const draw = useCallback(() => {
    const d = frame.current?.contentDocument;
    if (!d?.querySelector(".page")) return;
    d.body.innerHTML = jobOrderSheet(form, window.location.origin);
    const fit = () => setHeight(Math.max(1123, Math.ceil((d.querySelector(".page")?.getBoundingClientRect().height ?? 0) + 76)));
    fit(); void d.fonts.ready.then(fit);
  }, [form]);
  useEffect(draw, [draw]);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    if (box.current) o.observe(box.current);
    return () => o.disconnect();
  }, []);
  const scale = Math.min(1, width / PAPER);
  return (
    <div ref={box} className="jo-paper" style={{ height: height * scale }}>
      <iframe ref={frame} title="Job order preview" srcDoc={shell} onLoad={draw} tabIndex={-1} style={{ width: PAPER, height, transform: `scale(${scale})` }} />
    </div>
  );
}

export default function JobOrderTool() {
  const params = useSearchParams();
  const [form, setForm] = useState<JobOrderForm>(emptyJobOrder);
  const [dirty, setDirty] = useState(false);
  const [date, setDate] = useState(() => { const d = params.get("date") ?? ""; return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : today(); });
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [picked, setPicked] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(""), 4000); return () => clearTimeout(t); }, [note]);
  // After the first paint: the server has no saved defaults, so it cannot draw them.
  useEffect(() => setForm((f) => ({ ...f, ...savedDefaults() })), []);

  const edit = (p: Partial<JobOrderForm>) => { setForm((f) => ({ ...f, ...p })); setDirty(true); };
  const editRow = <K extends "guides" | "guests" | "stops">(k: K, i: number, p: Partial<JobOrderForm[K][number]>) =>
    edit({ [k]: form[k].map((r, n) => (n === i ? { ...r, ...p } : r)) } as Partial<JobOrderForm>);

  useEffect(() => {
    let ok = true;
    setJobs(null);
    if (!date) { setJobs([]); return; }
    fetch(`/api/job-order?date=${date}`, { cache: "no-store" })
      .then(async (r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then((d) => { if (ok) setJobs(d.jobs); })
      .catch(() => { if (ok) { setJobs([]); setMsg("Could not load the jobs of that day. You can still fill in the form."); } });
    return () => { ok = false; };
  }, [date]);

  // The last job asked for wins, however slowly an earlier answer comes back.
  const asked = useRef("");
  const load = useCallback(async (d: string, guideId: string, slotIdx: number) => {
    const key = keyOf({ guideId, slotIdx });
    asked.current = `${d}|${key}`;
    setPicked(key); setMsg(null);
    const r = await fetch(`/api/job-order?${new URLSearchParams({ date: d, guideId, slotIdx: String(slotIdx) })}`, { cache: "no-store" }).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    if (asked.current !== `${d}|${key}`) return;
    if (!j?.facts) { setPicked(""); setMsg("Could not load that job. The form was not changed."); return; }
    setForm({ ...formFromJob(j.facts), ...savedDefaults() }); setDirty(false);
  }, []);

  // Opened from a job sheet: start with that job.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const g = params.get("guideId"), s = params.get("slotIdx");
    if (g && s && /^\d+$/.test(s) && params.get("date")) void load(params.get("date")!, g, Number(s));
  }, [params, load]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const mayReplace = () => !dirty || window.confirm("Replace what you typed on this form?");
  const savePdf = () => {
    const w = window.open("", "_blank");
    if (!w) { setMsg("Your browser blocked the new tab. Allow pop-ups for FolkOPS and try again."); return; }
    w.document.write(jobOrderHtml(form, window.location.origin));
    w.document.close();
    // The print dialog once the Thai font is in; the tab keeps its own button if it was dismissed.
    void w.document.fonts.ready.then(() => { w.focus(); w.print(); });
  };
  const newOrder = () => {
    if (!mayReplace()) return;
    asked.current = "";
    setForm({ ...emptyJobOrder(), ...savedDefaults() }); setPicked(""); setDirty(false); setMsg(null); setNote("Ready for a new order.");
  };
  const saveDefaults = () => {
    try { localStorage.setItem(DEFAULTS_KEY, JSON.stringify(defaultsOf(form))); setNote("Saved. New orders start with this company name, licence and signature."); }
    catch { setMsg("Could not save in this browser."); }
  };

  const travel = (k: "arrive" | "depart", title: string) => {
    const t = form[k];
    const set = (p: Partial<Travel>) => edit({ [k]: { ...t, ...p } } as Partial<JobOrderForm>);
    const way = TRAVEL_WAYS.find((w) => w.key === t.way);
    return (
      <div className="jo-grid">
        <F label={`${title} by`}><select value={t.way} onChange={(e) => set({ way: e.target.value as TravelWay })}>
          <option value="">—</option>{TRAVEL_WAYS.map((w) => <option key={w.key} value={w.key}>{w.label}</option>)}
        </select></F>
        <F label={way?.detail || "Detail · รายละเอียด"}><input value={t.detail} disabled={!t.way} onChange={(e) => set({ detail: e.target.value })} /></F>
        <F label={`${title} date`}><input type="date" value={t.date} onChange={(e) => set({ date: e.target.value })} /></F>
      </div>
    );
  };

  return (
    <div className="op-layout">
      <OperatorNav active="job-order" />
      <div className="op-main">
        <div className="jo">
        <section className="panel jo-form">
          <div className="jo-bar">
            <h2>Job order · ใบสั่งงานมัคคุเทศก์</h2>
            <div className="jo-btns">
              <button type="button" className="btn sm primary" onClick={savePdf}>Save as PDF</button>
              <button type="button" className="btn sm" onClick={newOrder}>New order</button>
              <button type="button" className="btn sm" onClick={saveDefaults}>Save as my defaults</button>
            </div>
            <div className="jo-note" role="status">{note || "Orders are not kept here: save the PDF."}</div>
          </div>

          <div className="jo-body">
            <div className="jo-grid">
              <F label="Tour date"><input type="date" value={date} onChange={(e) => { setDate(e.target.value); setPicked(""); }} /></F>
              <F label="Fill from a job" wide><select value={picked} disabled={!jobs?.length} onChange={(e) => {
                const j = jobs?.find((x) => keyOf(x) === e.target.value);
                if (j && mayReplace()) void load(date, j.guideId, j.slotIdx);
              }}>
                <option value="">{jobs === null ? "Loading…" : jobs.length ? "Choose a job" : "No jobs on this day"}</option>
                {jobs?.map((j) => <option key={keyOf(j)} value={keyOf(j)}>{`${j.time} · ${j.tour} · ${j.guide}`}</option>)}
              </select></F>
            </div>
            {msg && <div role="alert" className="jo-msg">{msg}</div>}

            <h3>Order</h3>
            <div className="jo-grid">
              <F label="Order no. · เลขที่"><input value={form.ref} onChange={(e) => edit({ ref: e.target.value })} /></F>
              <F label="Order date · วันที่"><input type="date" value={form.date} onChange={(e) => edit({ date: e.target.value })} /></F>
              <F label="Daily fee, baht · ค่าตอบแทนวันละ"><input inputMode="decimal" value={form.rate} onChange={(e) => edit({ rate: e.target.value })} /></F>
            </div>

            <h3>Guides · มัคคุเทศก์</h3>
            {form.guides.map((g, i) => (
              <div className="jo-grid guide" key={i}>
                <F label="Title"><select value={g.prefix} onChange={(e) => editRow("guides", i, { prefix: e.target.value })}>
                  <option value="">—</option>{PREFIXES.map((p) => <option key={p}>{p}</option>)}
                </select></F>
                <F label={`Guide ${i + 1} name · ชื่อ-สกุล`}><input value={g.name} onChange={(e) => editRow("guides", i, { name: e.target.value })} /></F>
                <F label="Licence no. · ใบอนุญาต"><input value={g.licenseNo} onChange={(e) => editRow("guides", i, { licenseNo: e.target.value })} /></F>
              </div>
            ))}

            <h3>Group and travel · การเดินทาง</h3>
            <div className="jo-grid">
              <F label="Overseas tour company"><input value={form.foreignCompany} onChange={(e) => edit({ foreignCompany: e.target.value })} /></F>
              <F label="Travelling from · ประเทศ"><input value={form.fromCountry} onChange={(e) => edit({ fromCountry: e.target.value })} /></F>
            </div>
            {travel("arrive", "Arrival")}
            {travel("depart", "Departure")}

            <h3>Guests · นักท่องเที่ยว</h3>
            <div className="jo-grid counts">
              <F label="Adults · ผู้ใหญ่"><input inputMode="numeric" value={form.adults} onChange={(e) => edit({ adults: e.target.value })} /></F>
              <F label="Children · เด็ก"><input inputMode="numeric" value={form.children} onChange={(e) => edit({ children: e.target.value })} /></F>
              <F label="Companions · ผู้ติดตาม"><input inputMode="numeric" value={form.companions} onChange={(e) => edit({ companions: e.target.value })} /></F>
              <div className="jo-f"><span>Total · รวม</span><b className="jo-total">{totalGuests(form) || "—"}</b></div>
            </div>
            {form.guests.map((g, i) => (
              <div className="jo-row guest" key={i}>
                <b className="jo-n">{i + 1}</b>
                <input aria-label={`Guest ${i + 1} name`} placeholder="Full name" value={g.name} onChange={(e) => editRow("guests", i, { name: e.target.value })} />
                <input aria-label={`Guest ${i + 1} ID or passport`} placeholder="ID or passport no." autoComplete="off" value={g.idNo} onChange={(e) => editRow("guests", i, { idNo: e.target.value })} />
                <input aria-label={`Guest ${i + 1} nationality`} placeholder="Nationality" value={g.nationality} onChange={(e) => editRow("guests", i, { nationality: e.target.value })} />
                <input aria-label={`Guest ${i + 1} note`} placeholder="Note" value={g.note} onChange={(e) => editRow("guests", i, { note: e.target.value })} />
                <button type="button" className="btn sm ghost" aria-label={`Remove guest ${i + 1}`} onClick={() => edit({ guests: form.guests.filter((_, n) => n !== i) })}>×</button>
              </div>
            ))}
            <button type="button" className="btn sm" onClick={() => edit({ guests: [...form.guests, emptyGuest()] })}>+ Add guest</button>

            <h3>Itinerary · รายการนำเที่ยว</h3>
            <p className="fieldhelp">Include the transport used, stops and meals.</p>
            {form.stops.map((s, i) => (
              <div className="jo-row stop" key={i}>
                <input aria-label={`Stop ${i + 1} date and time`} placeholder="Date and time" value={s.when} onChange={(e) => editRow("stops", i, { when: e.target.value })} />
                <textarea aria-label={`Stop ${i + 1} details`} placeholder="Details" rows={2} value={s.detail} onChange={(e) => editRow("stops", i, { detail: e.target.value })} />
                <input aria-label={`Stop ${i + 1} note`} placeholder="Note" value={s.note} onChange={(e) => editRow("stops", i, { note: e.target.value })} />
                <button type="button" className="btn sm ghost" aria-label={`Remove stop ${i + 1}`} onClick={() => edit({ stops: form.stops.filter((_, n) => n !== i) })}>×</button>
              </div>
            ))}
            <button type="button" className="btn sm" onClick={() => edit({ stops: [...form.stops, emptyStop()] })}>+ Add stop</button>

            <h3>Company and signature</h3>
            <div className="jo-grid">
              <F label="Tour operator · ผู้ประกอบธุรกิจ"><input value={form.operatorName} onChange={(e) => edit({ operatorName: e.target.value })} /></F>
              <F label="Operator licence · ใบอนุญาต"><input value={form.operatorLicense} onChange={(e) => edit({ operatorLicense: e.target.value })} /></F>
              <F label="Signed by · ผู้ลงนาม"><input value={form.signatory} onChange={(e) => edit({ signatory: e.target.value })} /></F>
            </div>
            <label className="jo-check"><input type="checkbox" checked={form.withSignature} onChange={(e) => edit({ withSignature: e.target.checked })} /> Add the company signature image</label>
          </div>
        </section>
        <section className="jo-preview" aria-label="Preview"><Preview form={form} /></section>
        </div>
      </div>
    </div>
  );
}
