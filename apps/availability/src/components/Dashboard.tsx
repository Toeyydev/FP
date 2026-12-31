"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AuthHeader } from "@/components/AuthHeader";
import { OperatorNav } from "@/components/OperatorNav";
import RecordPastTourDialog from "@/components/RecordPastTourDialog";
import { groupByDate } from "@/lib/past-unstaffed";
import { bangkokMinute, chipThai, todayView } from "@/lib/today-list";
import { Icon, type IconName } from "@/components/NewLook";
import { useLang } from "@/components/Providers";

type Report = { noShow: number; leftEarly: number; completedPax: number | null; comments: string | null };
type Tour = { date: string; slotIdx: number; time: string; tour: string; guideId: string; guide: string; pax: number | null; state: string; checkedAt: string | null; overdue: boolean; report: Report | null; ref?: string | null; expenseReported?: boolean; payStatus?: string | null };

type Unassigned = { date: string; slotIdx: number; time: string; tour: string; pax: number; count: number; need: number; offer?: "DECLINED" | "EXPIRED" | "OPEN" | null };
type Understaffed = { date: string; slotIdx: number; time: string; tour: string; pax: number; have: number; need: number };
type Conflict = { guideId: string; guide: string; date: string; slots: string[] };
type Orphaned = { date: string; slotIdx: number; time: string; tour: string; guideId: string; guide: string; pax: number; count: number };
type Leave = { id: string; guideId: string; guide: string; fromDate: string; toDate: string; reason: string | null };
type Finance = {
  expensesToReview: { count: number; total: number };
  guidePayable: { total: number; guides: number; tours: number };
  batches: { open: number; openTotal: number; latestOpenNo: string | null; paidWeekTotal: number; paidWeekCount: number };
  peak: { synced: number; pendingRef: number };
};
type PastUnstaffed = { date: string; slotIdx: number; time: string; tour: string; pax: number; count: number; daysAgo: number };
type Data = { today: string; todayTours: Tour[]; tomorrowTours: Tour[]; upcomingTours: Tour[]; unassigned: Unassigned[]; understaffed: Understaffed[]; pastUnstaffed?: PastUnstaffed[]; conflicts: Conflict[]; orphaned: Orphaned[]; leaveRequests: Leave[]; reportsPending?: number; finance?: Finance ; process?: { awaitingReview: number; awaitingTransfer: number; awaitingPeak: number }};

// Compact baht for the home page lines — whole-baht, no decimals (the tables keep 2dp via thb).
const thb0 = (v: number) => `฿${Math.round(v).toLocaleString("en-US")}`;

const dShort = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

// Google Drive connection — where job sheets + e-slips are saved. A visible button
// so the operator can (re)connect the company Drive account without hunting for a URL.
function DriveCard() {
  const [g, setG] = useState<{ enabled: boolean; connected: boolean; email: string | null } | null>(null);
  useEffect(() => { fetch("/api/google/status", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then(setG).catch(() => {}); }, []);
  if (!g || !g.enabled) return null;
  const ok = !!(g.connected && g.email);
  // Connected → a tiny footer status line (nav should dominate the sidebar);
  // NOT connected → keep the prominent connect button, since that's actionable.
  if (ok) {
    return (
      <div className="drive-card">
        <div className="dc-main">
          <b>Google Drive · <span style={{ color: "var(--green,#0E7A43)" }}>Connected</span></b>
          <span className="dc-status">{g.email} · <a href="/api/google/connect" style={{ color: "inherit" }}>switch</a></span>
        </div>
      </div>
    );
  }
  return (
    <div className="drive-card warn">
      <div className="dc-main">
        <b>☁ Google Drive</b>
        <span className="dc-status">Not connected — job sheets &amp; e-slips aren’t being saved to Drive</span>
      </div>
      <a className="btn sm primary" href="/api/google/connect">Connect Google Drive</a>
    </div>
  );
}

/** A past day with no guide on record stays with today's work this long, then moves to Older. */
const RECENT_DAYS = 14;

const TaskIcon = ({ name, hot }: { name: IconName; hot?: boolean }) => <span className={`nl-ic${hot ? " hot" : ""}`}><Icon name={name} /></span>;

export default function Dashboard() {
  const { lang } = useLang();
  const th = lang === "th";
  /** English or Thai, by the switch at the top of the page. */
  const L = (en: string, thai: string) => (th ? thai : en);
  const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(th ? "th-TH" : "en-GB", { weekday: "short", day: "numeric", month: "short" });
  const pax = (n: number) => L(`${n} pax`, `${n} คน`);
  const [d, setD] = useState<Data | null>(null);
  // "Record who guided" for one day that already happened (past unstaffed tours).
  const [recordDay, setRecordDay] = useState<string | null>(null);
  const acRef = useRef<AbortController | null>(null);
  // One dashboard fetch. Aborts any request still in flight before starting a new one,
  // so a manual refresh or the next poll can never overlap the previous call.
  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const r = await fetch("/api/dashboard", { cache: "no-store", signal: ac.signal });
      setD(await r.json());
    } catch { /* aborted or network blip — the next tick retries */ }
  }, []);
  useEffect(() => {
    // Self-scheduling poll: finish the previous response, wait the interval, THEN poll
    // again (setTimeout chain, not setInterval). Slow responses can't stack up and
    // hammer the server. Skips polling while the tab is hidden.
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      if (stopped) return;
      if (!document.hidden) await load();
      if (!stopped) timer = window.setTimeout(tick, 60000);
    };
    tick();
    return () => { stopped = true; if (timer) window.clearTimeout(timer); acRef.current?.abort(); };
  }, [load]);
  async function decideLeave(id: string, status: "APPROVED" | "REJECTED") {
    const r = await fetch("/api/leave", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, status }) });
    if (r.ok) load();
  }

  // Print-ready PDF of every tour that has bookings but no guide yet, so the
  // operator can work the list offline. Each row has an editable "Guide" field
  // (type a name or pick from the roster) that prints onto the saved PDF. Same
  // no-dependency approach as the job sheet — open an HTML doc, "Save as PDF".
  async function exportUnassignedPdf() {
    if (!d) return;
    const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
    const list = [...d.unassigned].sort((a, b) => `${a.date}-${String(a.slotIdx).padStart(2, "0")}`.localeCompare(`${b.date}-${String(b.slotIdx).padStart(2, "0")}`));
    if (list.length === 0) { alert("No unassigned tours — every tour with bookings has a guide."); return; }
    // Roster for the pick-or-type datalist (best-effort — typing still works without it).
    let guides: { guideId: string; name: string }[] = [];
    try { const gr = await fetch("/api/guides", { cache: "no-store" }); if (gr.ok) guides = ((await gr.json()).rows ?? []).map((g: { guideId: string; name: string }) => ({ guideId: g.guideId, name: g.name })); } catch { /* offline-friendly */ }
    const opts = guides.map((g) => `<option value="${esc(g.guideId)} ${esc(g.name)}"></option>`).join("");
    const totalPax = list.reduce((s, u) => s + (u.pax || 0), 0);
    const genDate = new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    const body = list.map((u) => `<tr><td>${esc(dShort(u.date))}</td><td>${esc(u.time)}</td><td>${esc(u.tour)}</td><td class="r">${esc(u.count)}</td><td class="r">${esc(u.pax)}</td><td class="r b">${esc(u.need)}</td><td class="gcell"><input class="g-in" list="guides" placeholder="type or choose…"></td></tr>`).join("");
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Folkpaths unassigned tours</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,"Helvetica Neue",Arial,"Noto Sans Thai",sans-serif;color:#2a2520;padding:28px 30px;font-size:13px}
  .toolbar{position:sticky;top:0;background:#7e3a2c;color:#fff;display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-radius:9px;margin-bottom:22px}
  .toolbar button{background:#fff;color:#7e3a2c;border:none;border-radius:7px;padding:8px 14px;font-weight:700;font-size:13px;cursor:pointer}
  h1{font-size:21px;font-weight:800}
  .meta{color:#6f665b;font-size:12.5px;margin:3px 0 18px}
  .summary{background:#fbf4e8;border:1px solid #ecd9bf;border-radius:10px;padding:12px 16px;margin-bottom:8px;display:flex;justify-content:space-between;font-weight:700}
  .summary .tot{color:#7e3a2c;font-size:16px}
  .hint{color:#6f665b;font-size:11.5px;margin:0 2px 18px}
  table{width:100%;border-collapse:collapse}
  th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #eee;font-size:12.5px;vertical-align:bottom}
  th{font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;color:#6f665b}
  .r{text-align:right}.b{font-weight:700}
  .gcell{width:170px}
  .g-in{width:100%;border:none;border-bottom:1px solid #b9ae9a;background:transparent;font:inherit;font-size:12.5px;color:#7e3a2c;font-weight:700;padding:2px 1px;outline:none}
  .g-in::placeholder{color:#c8bda9;font-weight:400}
  @media print{.toolbar{display:none}body{padding:0}.g-in{border-bottom:1px solid #999}.g-in::placeholder{color:transparent}}
</style></head>
<body>
  <div class="toolbar"><span>Unassigned tours</span><button onclick="window.print()">Save as PDF / Print</button></div>
  <h1>Folkpaths — Unassigned tours</h1>
  <div class="meta">Tours with bookings but no guide · generated ${esc(genDate)}</div>
  <div class="summary"><span>${list.length} unassigned tour${list.length === 1 ? "" : "s"}</span><span class="tot">${totalPax} pax waiting on a guide</span></div>
  <div class="hint">Assign a guide in the last column — type a name or pick from the roster, then Save as PDF / Print.</div>
  <table><thead><tr><th>Date</th><th>Time</th><th>Tour</th><th class="r">Bookings</th><th class="r">Pax</th><th class="r">Need</th><th>Assign guide</th></tr></thead><tbody>${body}</tbody></table>
  <datalist id="guides">${opts}</datalist>
</body></html>`;
    const w = window.open("", "_blank");
    if (!w) { alert("Please allow pop-ups to export the PDF."); return; }
    w.document.write(html); w.document.close();
  }

  // Broadcast a short message to every guide with an upcoming tour (in-app + push + LINE).
  const [bcOpen, setBcOpen] = useState(false);
  const [bcText, setBcText] = useState("");
  const [bcMsg, setBcMsg] = useState("");
  const [bcBusy, setBcBusy] = useState(false);
  // Collapsible dashboard sections — default shows Tomorrow, hides Today + Upcoming.
  const [hidden, setHidden] = useState<Set<string>>(new Set(["tomorrow", "upcoming", "money"]));
  const toggleSec = (k: string) => setHidden((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });
  async function sendBroadcast() {
    const message = bcText.trim();
    if (!message) return;
    setBcBusy(true); setBcMsg("");
    const r = await fetch("/api/broadcast", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message }) });
    const j = await r.json().catch(() => ({}));
    setBcBusy(false);
    if (r.ok) { setBcMsg(j.count ? `✅ Sent to ${j.count} guide${j.count === 1 ? "" : "s"}${j.lineSent ? ` · LINE ${j.lineSent}` : ""}` : "No guides have an upcoming tour."); setBcText(""); }
    else setBcMsg("Failed to send.");
  }

  return (
    <div className="wrap nl">
      <AuthHeader home={false} />
      <div className="op-layout">
        <OperatorNav active="dashboard">
          <DriveCard />
        </OperatorNav>
        <div className="op-main">

      {!d ? (
        <div className="dash">
          <div className="kpi-row">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="kpi skel" />)}</div>
          <section className="panel"><div style={{ padding: 14 }}>{Array.from({ length: 4 }).map((_, i) => <div key={i} className="skel-row" />)}</div></section>
        </div>
      ) : ((() => {
          const todayPax = d.todayTours.reduce((s, t) => s + (t.pax ?? 0), 0);
          const orphaned = d.orphaned ?? [];
          const past = d.pastUnstaffed ?? [];
          // The admin's later steps in the process (lib/job-process), each a row of its own.
          const proc = d.process ?? { awaitingReview: 0, awaitingTransfer: 0, awaitingPeak: 0 };
          const procRows = ([["AWAITING_REVIEW", proc.awaitingReview, "job sheet", "to review and approve", "รอตรวจและอนุมัติ"], ["AWAITING_TRANSFER", proc.awaitingTransfer, "approved job", "to pay — transfer and upload the slip", "รอโอนเงิน"], ["AWAITING_PEAK", proc.awaitingPeak, "paid job", "not in PEAK yet", "จ่ายแล้ว รอลง PEAK"]] as const).filter((r) => r[1] > 0);
          const attention = past.length + d.unassigned.length + d.understaffed.length + orphaned.length + d.leaveRequests.length + procRows.length;
          const moneyNeeds = !d.finance ? 0 : [(d.reportsPending ?? 0) > 0, d.finance.expensesToReview.count > 0, d.finance.guidePayable.total > 0 && !procRows.some((r) => r[0] === "AWAITING_TRANSFER"), d.finance.batches.open > 0, d.finance.peak.pendingRef > 0].filter(Boolean).length;
          const needs = attention + moneyNeeds;
          const recentPast = past.filter((u) => u.daysAgo <= RECENT_DAYS), olderPast = past.filter((u) => u.daysAgo > RECENT_DAYS);
          const olderDays = [...new Set(olderPast.map((u) => u.date))].sort().reverse();
          const payRows = procRows.filter((r) => r[0] === "AWAITING_TRANSFER"), paperRows = procRows.filter((r) => r[0] !== "AWAITING_TRANSFER");
          const payDirect = !!d.finance && d.finance.guidePayable.total > 0 && !payRows.length;
          const paperwork = paperRows.length + (d.reportsPending ? 1 : 0) + (d.finance ? [d.finance.expensesToReview.count, d.finance.batches.open, d.finance.peak.pendingRef].filter((n) => n > 0).length : 0);
          const noGuide = d.unassigned.length + d.understaffed.length;
          const TASK = { AWAITING_REVIEW: ["Review job sheets", "ตรวจและอนุมัติ Job Sheet", "doc"], AWAITING_TRANSFER: ["Pay guides — transfer and upload the slip", "โอนเงินไกด์และแนบสลิป", "money"], AWAITING_PEAK: ["Paid, not in PEAK yet", "จ่ายแล้ว รอลง PEAK", "check"] } as const;
          const procRow = ([stage, n]: (typeof procRows)[number]) => (
            <a key={stage} className="att-row js-proc-task" data-stage={stage} href={`/process?stage=${stage}`} title="Open these jobs on the Job process board · last 60 days">
              <TaskIcon name={TASK[stage][2]} hot={stage === "AWAITING_TRANSFER"} />
              <span className="dr-main"><b>{L(TASK[stage][0], TASK[stage][1])}</b><div className="dr-sub">{L(`${n} job${n === 1 ? "" : "s"}`, `${n} งาน`)}{stage === "AWAITING_TRANSFER" && d.finance && d.finance.guidePayable.total > 0 ? ` · ${thb0(d.finance.guidePayable.total)}` : ""}</div></span>
              <Icon name="chevron" size={18} />
            </a>
          );
          // One row per DAY: tours on the same day belong together, and the guide who ran one of
          // them often ran the others. Record opens that day's tours with a guide picker for each.
          const pastRow = (g: { date: string; items: PastUnstaffed[] }) => (
            <button key={`p${g.date}`} type="button" className="att-row att-past" onClick={() => setRecordDay(g.date)}
              title="These tours ran with no guide on the system — record who guided them, or close the bookings">
              <TaskIcon name="clock" />
              <span className="dr-main">
                <b>{day(g.date)}</b> · {g.items.length === 1 ? L("ran with no guide on record", "ไม่ได้บันทึกไกด์") : L(`${g.items.length} tours ran with no guide on record`, `${g.items.length} รอบไม่ได้บันทึกไกด์`)}
                {g.items.map((u, i) => <div key={i} className="dr-sub">{u.time} · {u.tour} · {pax(u.pax)}</div>)}
              </span>
              <span className="nl-pill line">{L("Record", "บันทึก")}</span>
            </button>
          );
          return (
        <div className="dash">
          {/* Operator home (owner 2026-10-16, "simpler"): one column — Needs you, Today, then
              one summary line each for tomorrow, the week and money. Three figures on
              top (owner, 31 Dec 2026); every other count is a line in Needs you. */}
          <div className="home-head">
            <h1 className="nl-title"><span>{L("Overview", "ภาพรวม")}</span> <small>{day(d.today)}</small></h1>
            <button className="btn ghost js-broadcast-open" aria-expanded={bcOpen} onClick={() => setBcOpen((o) => !o)}>{L("Broadcast", "ประกาศ")}</button>
            <a className="btn primary" href="/bookings">{L("+ New booking", "+ เพิ่มการจอง")}</a>
          </div>
          <div className="nl-stats">
            <a href="/today"><b>{d.todayTours.length}</b>{L("tours today", "รอบวันนี้")}</a>
            <a href="/today"><b>{todayPax}</b>{L("guests today", "ลูกค้าวันนี้")}</a>
            <a href="/bookings" className={noGuide ? "need" : ""}><b>{noGuide}</b>{L("need a guide", "รอไกด์")}</a>
          </div>
          {bcOpen && (
            <section className="panel home-bc">
              <div style={{ fontSize: 14, fontWeight: 650 }}>Broadcast to guides</div>
              <div className="dr-sub" style={{ marginTop: 2 }}>Send an update to guides with upcoming tours — in-app, push and LINE.</div>
              <textarea value={bcText} onChange={(e) => setBcText(e.target.value)} maxLength={500} rows={3} placeholder="e.g. Heavy rain expected today, please bring umbrellas for guests." className="search" style={{ width: "100%", resize: "vertical", font: "inherit", fontSize: 13, lineHeight: 1.5, marginTop: 8 }} />
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
                <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{bcText.length}/500</span>
                <button className="btn sm ghost" style={{ marginLeft: "auto" }} onClick={() => setBcOpen(false)}>Cancel</button>
                <button className="btn sm primary" disabled={bcBusy || !bcText.trim()} onClick={sendBroadcast}>{bcBusy ? "Sending…" : "Send"}</button>
              </div>
              {bcMsg && <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 6, color: bcMsg.startsWith("✅") ? "var(--green)" : "var(--danger)" }}>{bcMsg}</div>}
            </section>
          )}

          <div className="home-col">
            <div id="attention">
              <h2 className="nl-h2"><span>{L("Needs you", "ต้องทำ")}{needs > 0 ? ` · ${needs}` : ""}</span>{d.unassigned.length > 0 && <button className="btn sm ghost" onClick={exportUnassignedPdf} title="Print-ready list of tours that still need a guide — Save as PDF">PDF</button>}</h2>
              {needs === 0 && <section className="nl-card"><div className="op-empty" style={{ padding: 18 }}>{L("All on track ✓", "เรียบร้อยทุกอย่าง ✓")}</div></section>}

              {/* First: a tour that still needs someone, then money already owed. What can still
                  be put right before it happens outranks what is over (owner, 31 Dec 2026). */}
              {(d.unassigned.length + d.understaffed.length + orphaned.length + d.leaveRequests.length + recentPast.length + payRows.length > 0 || payDirect) && (
              <section className="nl-card dash-list js-need-first">
                {groupByDate(d.unassigned, "asc").map((g) => {
                  // Today's tours whose start time has passed drop out of the Inbox: name
                  // their guide here instead (the same dialog as a past day).
                  const nowMin = bangkokMinute();
                  const startedToday = g.date === d.today && g.items.some((u) => { const [h, m] = u.time.split(":").map(Number); return h * 60 + m <= nowMin; });
                  const body = (
                    <>
                      <TaskIcon name="user" hot />
                      <span className="dr-main"><b>{day(g.date)}</b> · {g.items.length > 1 ? L(`${g.items.length} tours need a guide`, `${g.items.length} รอบยังไม่มีไกด์`) : L("needs a guide", "ยังไม่มีไกด์")}
                        {g.items.map((u, i) => <div key={i} className="dr-sub">{u.time} · {u.tour} · {pax(u.pax)}{u.need > 1 ? L(` · needs ${u.need}`, ` · ต้องการ ${u.need} คน`) : ""}{u.offer === "DECLINED" ? <b className="js-offer-back" style={{ color: "var(--danger)" }}> · {L("offer declined — reassign", "ไกด์ปฏิเสธ — หาคนใหม่")}</b> : u.offer === "EXPIRED" ? <b className="js-offer-back" style={{ color: "var(--danger)" }}> · {L("offer expired — reassign", "ข้อเสนอหมดเวลา — หาคนใหม่")}</b> : u.offer === "OPEN" ? <span> · {L("offered, waiting for the guide", "เสนอแล้ว รอไกด์ตอบ")}</span> : null}</div>)}
                      </span>
                      <span className="nl-pill">{startedToday ? L("Record", "บันทึก") : L("Assign", "หาไกด์")}</span>
                    </>
                  );
                  return startedToday
                    ? <button key={`u${g.date}`} type="button" className="att-row" onClick={() => setRecordDay(g.date)} title="These tours have started with no guide — name who is guiding them">{body}</button>
                    : <a key={`u${g.date}`} className="att-row" href={`/bookings?date=${g.date}`} title="Open Bookings to dispatch this day's tours">{body}</a>;
                })}
                {d.understaffed.map((u, i) => (
                  <a key={`s${i}`} className="att-row" href={`/jobs?split=${u.date}&slot=${u.slotIdx}`} title="Open Dispatch and split this tour to add a guide to the remaining guests">
                    <TaskIcon name="user" hot />
                    <span className="dr-main"><b>{u.tour}</b><div className="dr-sub">{day(u.date)} {u.time} · {L(`${u.have}/${u.need} guides`, `ไกด์ ${u.have}/${u.need} คน`)}</div></span>
                    <span className="nl-pill">{L("Assign", "หาไกด์")}</span>
                  </a>
                ))}
                {orphaned.map((o, i) => (
                  <a key={`o${i}`} className="att-row" href={`/bookings?date=${o.date}`} title="Guests tagged to a guide with no assignment — re-dispatch them">
                    <TaskIcon name="user" hot />
                    <span className="dr-main"><b>{o.tour}</b><div className="dr-sub">{day(o.date)} {o.time} · {pax(o.pax)} {L("tagged to", "ผูกกับ")} {o.guide}</div></span>
                    <span className="nl-pill">{L("Fix", "แก้ไข")}</span>
                  </a>
                ))}
                {d.leaveRequests.map((l) => (
                  <div key={l.id} className="att-row">
                    <TaskIcon name="clock" />
                    <span className="dr-main"><b>{l.guide}</b> · {L("leave", "ขอลา")} {day(l.fromDate)}{l.toDate !== l.fromDate ? `–${day(l.toDate)}` : ""}<div className="dr-sub">{l.reason || L("leave request", "คำขอลา")}</div></span>
                    <span style={{ display: "flex", gap: 5 }}>
                      <button className="btn sm primary" aria-label={L("Approve", "อนุมัติ")} onClick={() => decideLeave(l.id, "APPROVED")}>✓</button>
                      <button className="btn sm ghost" aria-label={L("Reject", "ไม่อนุมัติ")} onClick={() => decideLeave(l.id, "REJECTED")}>✕</button>
                    </span>
                  </div>
                ))}
                {payRows.map(procRow)}
                {payDirect && d.finance && (
                  <a className="att-row js-need-pay" href="/payments"><TaskIcon name="money" hot /><span className="dr-main"><b>{L("Pay guides", "จ่ายเงินไกด์")} {thb0(d.finance.guidePayable.total)}</b><div className="dr-sub">{L(`${d.finance.guidePayable.guides} guide${d.finance.guidePayable.guides === 1 ? "" : "s"} · ${d.finance.guidePayable.tours} tour${d.finance.guidePayable.tours === 1 ? "" : "s"}`, `ไกด์ ${d.finance.guidePayable.guides} คน · ${d.finance.guidePayable.tours} รอบ`)}</div></span><Icon name="chevron" size={18} /></a>
                )}
                {groupByDate(recentPast).map(pastRow)}
              </section>
              )}

              {/* Paperwork: one line each, only when there is some. */}
              {paperwork > 0 && (
              <>
              <h3 className="nl-h3">{L("Paperwork", "งานเอกสาร")}</h3>
              <section className="nl-card dash-list js-need-paper">
                {paperRows.map(procRow)}
                {d.finance && d.finance.expensesToReview.count > 0 && (
                  <a className="att-row js-need-expenses" href="/expense-review"><TaskIcon name="doc" /><span className="dr-main"><b>{L("Review guide expenses", "ตรวจค่าใช้จ่ายไกด์")}</b><div className="dr-sub">{L(`${d.finance.expensesToReview.count} report${d.finance.expensesToReview.count === 1 ? "" : "s"}`, `${d.finance.expensesToReview.count} รายการ`)} · {thb0(d.finance.expensesToReview.total)}</div></span><Icon name="chevron" size={18} /></a>
                )}
                {(d.reportsPending ?? 0) > 0 && (
                  <a className="att-row js-need-reports" href="/tour-log"><TaskIcon name="clock" /><span className="dr-main"><b>{L("Tour reports not filed yet", "รายงานที่ยังไม่ส่ง")}</b><div className="dr-sub">{L(`${d.reportsPending} tour${d.reportsPending === 1 ? "" : "s"}`, `${d.reportsPending} รอบ`)}</div></span><Icon name="chevron" size={18} /></a>
                )}
                {d.finance && d.finance.batches.open > 0 && (
                  <a className="att-row js-need-batch" href="/payment-batches"><TaskIcon name="money" /><span className="dr-main"><b>{L("Open payment batches", "ชุดจ่ายเงินที่ยังเปิดอยู่")}</b><div className="dr-sub">{d.finance.batches.open} · {thb0(d.finance.batches.openTotal)}</div></span><Icon name="chevron" size={18} /></a>
                )}
                {d.finance && d.finance.peak.pendingRef > 0 && (
                  <a className="att-row js-need-peak" href="/payments"><TaskIcon name="check" /><span className="dr-main"><b>{L("PEAK refs missing", "ยังไม่มีเลข PEAK")}</b><div className="dr-sub">{L(`${d.finance.peak.pendingRef} payment${d.finance.peak.pendingRef === 1 ? "" : "s"}`, `${d.finance.peak.pendingRef} รายการ`)}</div></span><Icon name="chevron" size={18} /></a>
                )}
              </section>
              </>
              )}

              {/* Tours that already ran with nobody rostered never age out: each is a guide owed
                  money for work done, or a booking nobody honoured. The old ones fold to one line. */}
              {olderPast.length > 0 && (
                <details className="nl-card nl-older js-need-older">
                  <summary className="att-row"><TaskIcon name="clock" /><span className="dr-main"><b>{L("Older tours with no guide on record", "รอบเก่าที่ไม่ได้บันทึกไกด์")}</b><div className="dr-sub">{L(`${olderPast.length} tour${olderPast.length === 1 ? "" : "s"}`, `${olderPast.length} รอบ`)} · {day(olderDays[olderDays.length - 1])}{olderDays.length > 1 ? ` – ${day(olderDays[0])}` : ""}</div></span><Icon name="chevron" size={18} /></summary>
                  <div className="dash-list">{groupByDate(olderPast).map(pastRow)}</div>
                </details>
              )}
            </div>

            {/* Today — one plain line per tour: time, tour, guide · pax, and one status
                (lib/today-list). A tour past its start with no check-in turns red and
                says how late. Job no., expense and pay live on the job sheet it opens. */}
            {(() => {
              const nowMin = bangkokMinute();
              const late = d.todayTours.filter((a) => todayView(a, nowMin).kind === "LATE").length;
              return (
            <section className="panel" id="today">
              <div className="panel-head"><h2>{L("Today", "วันนี้")}</h2><span className="hint">{L(`${d.todayTours.length} tour${d.todayTours.length === 1 ? "" : "s"} · ${todayPax} guests`, `${d.todayTours.length} รอบ · ลูกค้า ${todayPax} คน`)}{late ? <b className="today-late-count"> · ⚠ {L(`${late} late`, `ช้า ${late} รอบ`)}</b> : null}</span></div>
              <div className="dash-list today-list">
                {d.todayTours.length === 0 ? <div className="op-empty">No tours today.</div> : d.todayTours.map((a) => {
                  const v = todayView(a, nowMin);
                  const chip = v.kind === "LATE" && v.rel !== "now" ? `⚠ ${v.rel}` : v.chip;
                  const r = a.report;
                  const note = r ? [r.noShow > 0 ? L(`${r.noShow} no-show`, `ไม่มา ${r.noShow}`) : "", r.leftEarly > 0 ? L(`${r.leftEarly} left early`, `กลับก่อน ${r.leftEarly}`) : ""].filter(Boolean).join(" · ") : "";
                  return (
                    <a key={`${a.guideId}|${a.slotIdx}`} className={`dash-row today-row k-${v.kind.toLowerCase()}`} href={`/job-sheet?guideId=${encodeURIComponent(a.guideId)}&date=${a.date}&slotIdx=${a.slotIdx}`} title={`Open the job sheet${a.ref ? ` · ${a.ref}` : ""}`}>
                      <span className="dr-time">{a.time}</span>
                      <span className="dr-main"><b>{a.tour}</b><div className="dr-sub">{a.guide}{a.pax != null ? ` · ${pax(a.pax)}` : ""}{note ? ` · ${note}` : ""}</div></span>
                      <span className={`today-ck t-${v.tone}`}>{th ? chipThai(chip) : chip}</span>
                    </a>
                  );
                })}
              </div>
            </section>
              );
            })()}

            {/* Tomorrow, the week and money: one summary line each; Show opens the detail. */}
            {(() => {
              const tomorrow = new Date(Date.parse(`${d.today}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
              const staffedTomorrow = !d.unassigned.some((u) => u.date === tomorrow) && !d.understaffed.some((u) => u.date === tomorrow);
              const fin = d.finance;
              const line = (key: string, title: string, sub: string) => (
                <button type="button" className={`home-line js-home-${key}`} aria-expanded={!hidden.has(key)} onClick={() => toggleSec(key)}>
                  <b>{title}</b><span>{sub}</span><em>{hidden.has(key) ? L("Show", "ดู") : L("Hide", "ซ่อน")}</em>
                </button>
              );
              return (
                <section className="panel home-summary">
                  {line("tomorrow", L("Tomorrow", "พรุ่งนี้"), th ? `${d.tomorrowTours.length} รอบ${d.tomorrowTours.length ? (staffedTomorrow ? " · มีไกด์ครบ" : " · ยังขาดไกด์") : ""}` : `${d.tomorrowTours.length} tour${d.tomorrowTours.length === 1 ? "" : "s"}${d.tomorrowTours.length ? (staffedTomorrow ? " · all have a guide" : " · some need a guide") : ""}`)}
                  <div id="tomorrow" className="dash-list" style={{ display: hidden.has("tomorrow") ? "none" : undefined }}>
                {d.tomorrowTours.length === 0 ? <div className="op-empty">No tours tomorrow.</div> : d.tomorrowTours.map((a, i) => (
                  <a key={i} className="dash-row" href={`/job-sheet?guideId=${encodeURIComponent(a.guideId)}&date=${a.date}&slotIdx=${a.slotIdx}`} title="Open this tour’s job sheet — full details"><span className="dr-time">{dShort(a.date)}<br /><small>{a.time}</small></span><span className="dr-main"><b>{a.tour}</b><div className="dr-sub">{a.guide}{a.pax != null ? ` · ${a.pax} pax` : ""}</div></span></a>
                ))}
                  </div>
                  {line("upcoming", L("Next 7 days", "7 วันข้างหน้า"), th ? `${d.upcomingTours.length} รอบ` : `${d.upcomingTours.length} tour${d.upcomingTours.length === 1 ? "" : "s"}`)}
                  <div id="upcoming" className="dash-list" style={{ display: hidden.has("upcoming") ? "none" : undefined }}>
                {d.upcomingTours.length === 0 ? <div className="op-empty">Nothing scheduled.</div> : d.upcomingTours.map((a, i) => (
                  <a key={i} className="dash-row" href={`/job-sheet?guideId=${encodeURIComponent(a.guideId)}&date=${a.date}&slotIdx=${a.slotIdx}`} title="Open this tour’s job sheet — full details"><span className="dr-time">{dShort(a.date)}<br /><small>{a.time}</small></span><span className="dr-main"><b>{a.tour}</b><div className="dr-sub">{a.guide}{a.pax != null ? ` · ${a.pax} pax` : ""}</div></span></a>
                ))}
                  </div>
                  {fin && line("money", L("Money & PEAK", "การเงินและ PEAK"), [fin.batches.open ? L(`${fin.batches.open} open batch${fin.batches.open === 1 ? "" : "es"}`, `ชุดจ่ายเปิดอยู่ ${fin.batches.open}`) : L("no open batch", "ไม่มีชุดจ่ายค้าง"), fin.batches.paidWeekCount ? L(`paid this week ${thb0(fin.batches.paidWeekTotal)}`, `จ่ายสัปดาห์นี้ ${thb0(fin.batches.paidWeekTotal)}`) : "", fin.peak.pendingRef ? L(`${fin.peak.pendingRef} PEAK refs missing`, `ขาดเลข PEAK ${fin.peak.pendingRef}`) : L("PEAK refs all recorded", "เลข PEAK ครบ")].filter(Boolean).join(" · "))}
                  {fin && (
                    <div className="home-money" style={{ display: hidden.has("money") ? "none" : undefined }}>
                      <div className="fin-row"><span>Expenses awaiting review</span><b>{fin.expensesToReview.count ? `${fin.expensesToReview.count} · ${thb0(fin.expensesToReview.total)}` : "0"}</b></div>
                      <div className="fin-row"><span>Guide payable</span><b>{thb0(fin.guidePayable.total)}{fin.guidePayable.guides ? ` · ${fin.guidePayable.guides} guide${fin.guidePayable.guides === 1 ? "" : "s"} · ${fin.guidePayable.tours} tour${fin.guidePayable.tours === 1 ? "" : "s"}` : ""}</b></div>
                      <div className="fin-row"><span>Payment batch</span><b>{fin.batches.open ? `${fin.batches.open} open · ${thb0(fin.batches.openTotal)}` : "No open batch"}</b></div>
                      <div className="fin-row"><span>Paid this week</span><b>{fin.batches.paidWeekCount ? thb0(fin.batches.paidWeekTotal) : "—"}</b></div>
                      <div className="fin-row"><span>PEAK refs</span><b>{fin.peak.pendingRef ? `${fin.peak.pendingRef} missing` : "All recorded"} · {fin.peak.synced} EXP this month</b></div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                        <a className="btn sm" href="/payments">Payments</a>
                        <a className="btn sm" href="/expense-review">Review expenses</a>
                        <a className="btn sm" href="/payment-batches">Batches</a>
                      </div>
                    </div>
                  )}
                </section>
              );
            })()}
          </div>
        </div>
        );
      })())}
        </div>
      </div>
      {recordDay && <RecordPastTourDialog date={recordDay} onClose={() => setRecordDay(null)} onChanged={() => load()} />}
    </div>
  );
}
