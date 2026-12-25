// A tour with no duration set takes the one Bókun sends with its bookings (owner, 26 Dec
// 2026: a 4-hour tour showed 08:30–11:30 on the guide's job sheet because every tour fell back
// to 180 minutes). Only an EMPTY duration is filled — a value set on the Tours page is never
// touched — and only when the bookings agree: a booking mapped to the wrong tour (a 1½-hour
// product filed under the 4-hour tour by its time) must not set it.
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isValidDurationMin } from "@/lib/tour-duration";

/** Bókun's activity duration in minutes (durationHours + durationMinutes), or null. */
export function bokunDurationMin(activity: unknown): number | null {
  const a = (activity ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const min = Math.round(n(a.durationDays) * 1440 + n(a.durationHours) * 60 + n(a.durationMinutes));
  return isValidDurationMin(min) ? min : null;
}

export const DURATION_MIN_BOOKINGS = 3;
export const DURATION_MIN_SHARE = 0.6;

/** The duration most of a tour's bookings carry: at least 3 of them and 60% of all. Else null. */
export function agreedDuration(counts: { minutes: number; n: number }[]): number | null {
  const valid = counts.filter((c) => isValidDurationMin(c.minutes) && c.n > 0);
  const total = valid.reduce((s, c) => s + c.n, 0);
  const top = [...valid].sort((a, b) => b.n - a.n)[0];
  if (!top || top.n < DURATION_MIN_BOOKINGS || top.n / total < DURATION_MIN_SHARE) return null;
  return top.minutes;
}

let lastRunAt = 0;
const MIN_GAP_MS = 60 * 60_000;
const LOOKBACK_DAYS = 120;

/** Fill every tour that has no duration from its recent Bókun bookings. Hourly at most per
 *  process unless forced; never throws. Returns the tours it filled. */
export async function fillTourDurationsFromBokun(force = false): Promise<{ tourId: string; minutes: number }[]> {
  const now = Date.now();
  if (!force && now - lastRunAt < MIN_GAP_MS) return [];
  lastRunAt = now;
  const filled: { tourId: string; minutes: number }[] = [];
  try {
    const empty = await prisma.tour.findMany({ where: { durationMin: null }, select: { id: true } });
    if (!empty.length) return filled;
    const since = new Date(now - LOOKBACK_DAYS * 86400_000);
    const rows = await prisma.$queryRaw<{ tourId: string; h: string | null; m: string | null; d: string | null; n: number }[]>`
      select "tourId", raw->'activityBookings'->0->'activity'->>'durationHours' h, raw->'activityBookings'->0->'activity'->>'durationMinutes' m,
             raw->'activityBookings'->0->'activity'->>'durationDays' d, count(*)::int n
      from "Booking"
      where "tourId" = any(${empty.map((t) => t.id)}) and status <> 'IGNORED' and "createdAt" >= ${since} and raw is not null
      group by 1, 2, 3, 4`;
    for (const t of empty) {
      const counts = new Map<number, number>();
      for (const r of rows.filter((x) => x.tourId === t.id)) {
        const min = bokunDurationMin({ durationHours: r.h, durationMinutes: r.m, durationDays: r.d });
        if (min != null) counts.set(min, (counts.get(min) ?? 0) + r.n);
      }
      const list = [...counts].map(([minutes, n]) => ({ minutes, n }));
      const minutes = agreedDuration(list);
      if (minutes == null) continue;
      const hit = await prisma.tour.updateMany({ where: { id: t.id, durationMin: null }, data: { durationMin: minutes } });
      if (!hit.count) continue;
      filled.push({ tourId: t.id, minutes });
      await audit({ action: "tour.duration_from_bokun", entityType: "Tour", entityId: t.id, detail: { minutes, bookings: list.sort((a, b) => b.n - a.n), lookbackDays: LOOKBACK_DAYS } });
    }
  } catch { /* the tour keeps its fallback; the next run tries again */ }
  // The guides' calendar events were made with the old end time. This sweep also runs in the
  // background worker, which has no Google connection: pushing from there marked 20 events
  // FAILED (26 Dec 2026) and left them to the retry backoff. So the events are only marked
  // PENDING here, and the web process's five-minute calendar beat (lib/sync-loop
  // retryTourCalendarEvents), which has the connection, sends them. Never undoes a duration.
  if (filled.length) {
    try {
      const today = new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
      await prisma.tourCalendarEvent.updateMany({ where: { tourId: { in: filled.map((f) => f.tourId) }, date: { gte: today }, state: "ACTIVE", createdInGoogle: true }, data: { syncStatus: "PENDING", nextAttemptAt: null } });
    } catch { /* the events catch up at their next change */ }
  }
  return filled;
}
