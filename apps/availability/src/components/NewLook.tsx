// The pieces the main office pages share in their new look (owner, 31 Dec 2026): one card per
// departure time — the time and tour once, then a line per guide — and a line icon for a task.
import type { ReactNode } from "react";

const PATHS = {
  user: "M12 11.6a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2z|M5 20c.8-4 3.5-5.5 7-5.5s6.2 1.5 7 5.5",
  money: "M5.5 6h13A2.5 2.5 0 0 1 21 8.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 15.5v-7A2.5 2.5 0 0 1 5.5 6z|M12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z",
  doc: "M7 3h7l4 4v14H7z|M10 12h5M10 16h5",
  check: "M5 12.5l4.5 4.5L19 7.5",
  clock: "M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16z|M12 7.5V12l3 2",
  search: "M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z|M16 16l4 4",
  chevron: "M9 6l6 6-6 6",
  more: "M5 12h.01|M12 12h.01|M19 12h.01",
} as const;
export type IconName = keyof typeof PATHS;
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg className={`nl-i nl-i-${name}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name].split("|").map((d) => <path key={d} d={d} />)}</svg>;
}

export function Avatar({ name }: { name: string | null }) {
  return <span className={`nl-av${name ? "" : " none"}`} aria-hidden="true">{name ? [...name.trim()][0]?.toUpperCase() ?? "?" : "?"}</span>;
}

/** The top of a card: when, what, and one quiet line under it. */
export function DepartureTop({ time, tour, sub }: { time: string; tour: string; sub?: ReactNode }) {
  return <div className="nl-top"><b className="nl-time">{time}</b><span className="nl-tour"><b>{tour}</b>{sub ? <small>{sub}</small> : null}</span></div>;
}
