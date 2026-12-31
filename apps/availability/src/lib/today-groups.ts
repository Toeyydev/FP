import type { TourCard } from "@/lib/tours-today";

// The Today page shows a departure once — its time and tour — with each guide under it.
export type Phase = "live" | "next" | "done";
export type TourGroup = { key: string; time: string; tourName: string; phase: Phase; pax: number; cards: TourCard[] };

const over = (c: TourCard) => c.state === "COMPLETE" || c.state === "END";
const begun = (c: TourCard) => c.state === "START" || c.state === "ARRIVE" || over(c);

/** Cards at one time on one tour, together. Today: what is running now comes first, then what is
 *  still to come, then what has finished; a departure is finished only when every guide is. */
export function groupTours(cards: TourCard[], today: boolean): TourGroup[] {
  const by = new Map<string, TourCard[]>();
  for (const c of cards) { const k = `${c.date}|${c.slotIdx}|${c.tourName}`; by.set(k, [...(by.get(k) ?? []), c]); }
  const groups = [...by].map(([key, cs]): TourGroup => ({
    key, time: cs[0].time, tourName: cs[0].tourName, cards: cs, pax: cs.reduce((n, c) => n + c.pax, 0),
    phase: !today ? "next" : cs.every(over) ? "done" : cs.some(begun) ? "live" : "next",
  }));
  const rank: Record<Phase, number> = { live: 0, next: 1, done: 2 };
  return groups.map((g, i) => ({ g, i })).sort((a, b) => rank[a.g.phase] - rank[b.g.phase] || a.i - b.i).map((x) => x.g);
}
