"use client";
import { useCallback, useEffect, useState } from "react";
import { AuthHeader } from "@/components/AuthHeader";
import { OperatorNav } from "@/components/OperatorNav";
import { Avatar, DepartureTop, Icon } from "@/components/NewLook";
import { groupTours, type TourGroup } from "@/lib/today-groups";
import type { TourCard } from "@/lib/tours-today";

const hhmm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }) : "");
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("th-TH", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** One guide on a departure (or the gap where one is missing), and where they are now. */
function GuideLine({ c, today }: { c: TourCard; today: boolean }) {
  const href = c.guideId ? `/job-sheet?guideId=${encodeURIComponent(c.guideId)}&date=${c.date}&slotIdx=${c.slotIdx}` : `/bookings?date=${c.date}`;
  if (!c.guideId) return (
    <a href={href} className="nl-row js-tour-card">
      <Avatar name={null} /><span className="nl-main"><b>ไม่มีไกด์</b><small>{c.pax} คน</small></span><span className="nl-pill">หาไกด์</span>
    </a>
  );
  const where = !today ? ""
    : c.state === "COMPLETE" ? `จบทัวร์ ${hhmm(c.checkedAt)}`
    : c.state === "END" ? `เช็คเอาท์ ${hhmm(c.checkedAt)}`
    : c.state === "START" ? "กำลังนำทัวร์"
    : c.state === "ARRIVE" ? `เช็คอิน ${hhmm(c.checkedAt)}`
    : c.overdue ? "ยังไม่เช็คอิน" : "ยังไม่เริ่ม";
  const came = today && c.arrived != null && c.pax > 0 && c.state ? { all: c.arrived >= c.pax, text: `มาแล้ว ${c.arrived}/${c.pax}` } : null;
  return (
    <a href={href} className="nl-row js-tour-card" title={c.guideId}>
      <Avatar name={c.guideName} />
      <span className="nl-main"><b>{c.guideName}</b><small>{c.pax} คน</small></span>
      {came ? <span className={`nl-st ${came.all ? "ok" : "warn"}`}>{came.text}<small>{where}</small></span>
        : where ? <span className={`nl-st${c.overdue ? " bad" : ""}`}>{where}</span> : <Icon name="chevron" size={18} />}
    </a>
  );
}

function Departure({ g, today }: { g: TourGroup; today: boolean }) {
  const staffed = g.cards.filter((c) => c.guideId).length;
  const sub = [today ? { live: "กำลังนำทัวร์", next: "", done: "จบแล้ว" }[g.phase] : "", staffed > 1 ? `ไกด์ ${staffed} คน · ลูกค้า ${g.pax} คน` : ""].filter(Boolean).join(" · ");
  return (
    <section className={`nl-card${today && g.phase === "live" ? " out" : ""}`}>
      <DepartureTop time={g.time} tour={g.tourName} sub={sub} />
      {g.cards.map((c, i) => <GuideLine key={i} c={c} today={today} />)}
    </section>
  );
}

export default function ToursToday() {
  const [data, setData] = useState<{ today: string; tomorrow: string; cards: TourCard[] } | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    const r = await fetch("/api/ops/tours-today", { cache: "no-store" }).catch(() => null);
    if (!r || !r.ok) { setErr("โหลดไม่ได้ ลองใหม่"); return; }
    setErr(""); setData(await r.json());
  }, []);
  useEffect(() => { load(); const id = window.setInterval(load, 30000); return () => window.clearInterval(id); }, [load]);

  const day = (d: string, title: string, isToday: boolean) => {
    const cs = (data?.cards ?? []).filter((c) => c.date === d);
    return (
      <section className="js-tours-day nl-day">
        <h2 className={isToday ? "nl-title" : "nl-h2"}><span>{title} · {dayLabel(d)}</span> <small>{cs.length} รอบ · ลูกค้า {cs.reduce((n, c) => n + c.pax, 0)} คน</small></h2>
        {cs.length ? groupTours(cs, isToday).map((g) => <Departure key={g.key} g={g} today={isToday} />) : <p className="nl-none">ไม่มีทัวร์</p>}
      </section>
    );
  };
  return (
    <div className="wrap nl">
      <AuthHeader home={false} />
      <div className="op-layout">
        <OperatorNav active="today" />
        <div className="op-main" style={{ maxWidth: 640 }}>
          {err && <div className="panel" style={{ color: "var(--danger)" }}>{err}</div>}
          {!data ? <div className="panel">Loading…</div> : (<>
            {day(data.today, "วันนี้", true)}
            {day(data.tomorrow, "พรุ่งนี้", false)}
          </>)}
        </div>
      </div>
    </div>
  );
}
