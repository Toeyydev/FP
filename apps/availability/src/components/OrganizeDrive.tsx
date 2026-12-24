"use client";

import { useEffect, useRef, useState } from "react";
import OperatorNav from "@/components/OperatorNav";
import type { Filed, JobResult } from "@/lib/drive-organize";

// Files the Drive documents of past jobs in each job's own folder, one job at a time so
// progress shows and it can be stopped and run again (lib/drive-organize).

type Job = { id: string; ref: string; date: string };
const RESULTS: Filed["result"][] = ["written", "moved", "copied", "already", "missing", "failed"];

export default function OrganizeDrive() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [month, setMonth] = useState("");
  const [done, setDone] = useState<Record<string, JobResult | string>>({});
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const stop = useRef(false);

  const call = async (body: object) => {
    const r = await fetch("/api/admin/organize-drive", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((d.reasons ?? []).join(" ") || `HTTP ${r.status}`);
    return d;
  };
  useEffect(() => { call({ action: "list" }).then((d) => setJobs(d.jobs), (e) => setMsg((e as Error).message)); }, []);

  const months = [...new Set((jobs ?? []).map((j) => j.date.slice(0, 7)))];
  const chosen = (jobs ?? []).filter((j) => !month || j.date.startsWith(month));
  const run = async () => {
    setRunning(true); setMsg(null); stop.current = false;
    for (const j of chosen) {
      if (stop.current) break;
      let r: JobResult | string;
      try { r = (await call({ action: "job", id: j.id })).job; } catch (e) { r = (e as Error).message || "failed"; }
      setDone((d) => ({ ...d, [j.id]: r }));
    }
    setRunning(false);
    setMsg(stop.current ? "Stopped. Run it again to carry on — jobs already filed are left as they are." : "Finished.");
  };

  const tally = (list: Job[]) => {
    const n = Object.fromEntries(RESULTS.map((k) => [k, 0])) as Record<Filed["result"], number>;
    let finished = 0;
    for (const j of list) {
      const r = done[j.id];
      if (r === undefined) continue;
      finished++;
      if (typeof r === "string") n.failed++; else for (const i of r.items) n[i.result]++;
    }
    return { n, finished };
  };
  const problems = (jobs ?? []).flatMap((j) => {
    const r = done[j.id];
    if (r === undefined) return [];
    if (typeof r === "string") return [{ ref: j.ref, what: "whole job", name: "", why: r }];
    return r.items.filter((i) => i.result === "failed" || i.result === "missing").map((i) => ({ ref: j.ref, what: i.what, name: i.name, why: i.why ?? i.result }));
  });

  return (
    <div className="op-layout">
      <OperatorNav active="organize-drive" />
      <div className="op-main">
        <section className="panel" style={{ padding: 16 }}>
          <div className="panel-head" style={{ padding: 0, marginBottom: 10 }}><h2>Drive folders by job · จัดไฟล์ตามเลข Job</h2>
            <span className="hint">Puts the job sheet, ADV, RTN, CERT, receipts and guide pay slips of past jobs in one Drive folder per Job No. Nothing is deleted for good and no amount changes.</span>
          </div>
          {msg && <div className="banner" role="status" style={{ marginBottom: 10 }}>{msg}</div>}
          {jobs && (
            <>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
                <select aria-label="Month" value={month} disabled={running} onChange={(e) => setMonth(e.target.value)}>
                  <option value="">All months</option>
                  {months.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <button className="btn primary js-organize-run" disabled={running || chosen.length === 0} onClick={run}>{running ? "Filing…" : `File ${chosen.length} job${chosen.length === 1 ? "" : "s"}`}</button>
                {running && <button className="btn ghost" onClick={() => { stop.current = true; }}>Stop</button>}
              </div>
              <div className="tablewrap"><table className="adv-table js-organize-months">
                <thead><tr><th>Month</th><th>Jobs done</th>{RESULTS.map((k) => <th key={k}>{k}</th>)}</tr></thead>
                <tbody>{months.map((m) => {
                  const list = jobs.filter((j) => j.date.startsWith(m));
                  const { n, finished } = tally(list);
                  return <tr key={m}><td>{m}</td><td>{finished} / {list.length}</td>{RESULTS.map((k) => <td key={k}>{n[k]}</td>)}</tr>;
                })}</tbody>
              </table></div>
              {problems.length > 0 && (
                <div className="tablewrap js-organize-problems" style={{ marginTop: 12 }}><table className="adv-table">
                  <thead><tr><th>Job No.</th><th>Document</th><th>Why it was not filed</th></tr></thead>
                  <tbody>{problems.map((p, i) => <tr key={i}><td className="mono">{p.ref}</td><td>{p.what} {p.name}</td><td>{p.why}</td></tr>)}</tbody>
                </table></div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
