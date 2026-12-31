import { isPrivateTourId, normTime } from "@/lib/bookings";

// How a tour reads in a picker: code, departure time, PRIVATE where it is one, then the name.
// Several tours share a name — the food tour has six join-in rounds and six private ones — so
// the time and the kind are what tell the lines apart (owner, 31 Dec 2026).
type T = { id: string; name: string; time?: string | null };
const PRIVATE_PREFIX = /^\s*private\s*[·\-–—:]\s*/i;
export const isPrivateTour = (t: Pick<T, "id" | "name">): boolean => isPrivateTourId(t.id) || /^\s*private\b/i.test(t.name);
export function tourPickLabel(t: T): string {
  const time = normTime(t.time ?? undefined);
  return [t.id, time, isPrivateTour(t) ? "PRIVATE" : null, t.name.replace(PRIVATE_PREFIX, "")].filter(Boolean).join(" · ");
}
