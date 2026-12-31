"use client";

import { tourPickLabel } from "@/lib/tour-label";
import { NEW_GUIDE, OUTSIDE_LABEL, OutsideGuideFields, createOutsideGuide, outsideReady, type OutsideDraft } from "@/components/OutsideGuide";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { AuthHeader } from "@/components/AuthHeader";
import { Avatar, Icon } from "@/components/NewLook";
import { useLang } from "@/components/Providers";
import { OperatorNav } from "@/components/OperatorNav";
import { SLOTS, SLOTS_BY_TIME, bySlot } from "@/lib/slots";
import { isPrivateTourId } from "@/lib/bookings";
import { isOnline } from "@/lib/presence";
import { DOW, MON, parseYMD } from "@/lib/dates";
import BookingsTable from "@/components/BookingsTable";
import RecordPastTourDialog from "@/components/RecordPastTourDialog";
import JoinDepartureDialog from "@/components/JoinDepartureDialog";
import { bookingRef, DIRECT_SOURCE, isDirectRef } from "@/lib/booking-ref";
import { jobTourName } from "@/lib/private-tour";
import { PAX_PER_GUIDE, MAX_GUIDES_PER_TOUR } from "@/lib/capacity";

const CAP = PAX_PER_GUIDE; // per-guide seat cap (single source: lib/capacity)

type Booking = {
  id: string; source: string; confirmationCode: string | null; externalRef: string | null; productName: string | null;
  tourId: string | null; date: string | null; startTime: string | null; slotIdx: number | null;
  pax: number | null; customerName: string | null; status: string; isPrivate?: boolean;
  guideId?: string | null; guide?: string | null;
  /** A guide at the same time on ANOTHER tour — not this booking's guide (api/bookings). */
  otherTourGuide?: { guideId: string; guide: string; tourId: string } | null;
  /** Several guides run this tour and none has this booking yet: who, with their pax (api/bookings). */
  groupFull?: boolean;
  needsGuide?: { guideId: string; guide: string; pax: number; isPrivate?: boolean }[] | null;
};
type Tour = { id: string; name: string; time: string };

async function post(body: unknown) {
  const r = await fetch("/api/bookings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

export default function BookingsInbox() {
  const { lang } = useLang();
  const th = lang === "th";
  const L = (en: string, thai: string) => (th ? thai : en);
  // Find a guest or a number in the Inbox, or see only what waits for a guide or is private.
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "need" | "private">("all");
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [tours, setTours] = useState<Tour[]>([]);
  const [msg, setMsg] = useState("");
  const [importing, setImporting] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [dur, setDur] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [tab, setTab] = useState<"inbox" | "all">("inbox");
  // ?date=YYYY-MM-DD opens the full history on that month. The Inbox deliberately
  // hides anything before today, so a link to a PAST tour — which is exactly what
  // the dashboard's "Record" on an unstaffed past tour is — landed on a list that
  // could never contain it. It looked like the button did nothing.
  const [monthFilter, setMonthFilter] = useState(""); // YYYY-MM filter for the inbox
  const [guides, setGuides] = useState<{ guideId: string; displayName: string; online: boolean; languages: string; external: boolean }[]>([]);
  const [grpGuide, setGrpGuide] = useState<Record<string, string>>({});
  // An outside guide typed in on a card (key = the card's key, or the first waiting booking's id).
  const [outside, setOutside] = useState<Record<string, OutsideDraft>>({});
  const [addPick, setAddPick] = useState<Record<string, string>>({}); // first waiting booking id -> guide to add
  const [availMap, setAvailMap] = useState<Record<string, string[]>>({}); // "date|slot" -> available guideIds
  const [openDates, setOpenDates] = useState<Record<string, boolean>>({});
  const [deepMonth, setDeepMonth] = useState("");
  // "Record who guided" for a past day chosen in the All bookings table.
  const [recordDay, setRecordDay] = useState<string | null>(null);
  const [tableRefresh, setTableRefresh] = useState(0);
  useEffect(() => {
    const d = new URLSearchParams(window.location.search).get("date") || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    if (d < today) {
      // Past tour (the dashboard's "Record"): only the All tab can show it.
      setDeepMonth(d.slice(0, 7));
      setTab("all");
    } else {
      // A tour still to come (the dashboard's "Assign"). It belongs on the Inbox,
      // where each tour has its own guide picker with "Offer to guide" / "Assign
      // now". The All tab lists bookings flat and its only bulk action is a
      // broadcast to every free guide — which is not what Assign means. Open the
      // day's group so the tour is on screen rather than behind a collapsed date.
      setOpenDates((x) => ({ ...x, [d]: true }));
    }
  }, []);
  // Load the guide list (presence) and rank best-match first: online before offline,
  // then more tours (the API already returns guides ordered by tour count).
  useEffect(() => {
    fetch("/api/guides", { cache: "no-store" }).then((r) => r.json()).then((d) => {
      const rows = (d.rows ?? []) as { guideId: string; name: string; lastSeenAt: string | null; languages: string | string[]; external?: boolean }[];
      const list = rows.map((g) => ({ guideId: g.guideId, displayName: g.name, online: isOnline(g.lastSeenAt), languages: Array.isArray(g.languages) ? g.languages.join(", ") : (g.languages ?? ""), external: !!g.external }));
      list.sort((a, b) => Number(b.online) - Number(a.online));
      setGuides(list);
    }).catch(() => {});
  }, []);

  const jsRef = useRef<HTMLInputElement>(null);
  // Import filled FOLKPATHS job-sheet .xlsx files (non-Bokun tours) — each becomes
  // a booking + assignment + job sheet. Supports selecting many at once.
  async function archiveStale() {
    if (!confirm("Archive all PAST unassigned bookings?\n\nThese are already-passed tours that were never assigned to a guide. They'll be hidden from the inbox and Reports. Upcoming and dispatched bookings are NOT touched.")) return;
    setMsg("Archiving past unassigned bookings…");
    const r = await fetch("/api/bookings/archive-stale", { method: "POST" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg("Archive failed."); return; }
    setMsg(d.count ? `Archived ${d.count} past unassigned booking${d.count === 1 ? "" : "s"}.` : "Nothing to archive — no past unassigned bookings.");
    await load();
  }
  async function importJobSheets(files: FileList) {
    setImporting(true);
    setMsg(`Importing ${files.length} job sheet${files.length === 1 ? "" : "s"}…`);
    try {
      const fd = new FormData();
      for (const f of Array.from(files)) fd.append("file", f);
      const r = await fetch("/api/jobsheet/import", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg(d.hint || d.detail || `Import failed (${r.status}).`); return; }
      const lines = (d.results || []).map((x: { ok: boolean; file: string; detail: string }) => `${x.ok ? "✓" : "✗"} ${x.detail}`);
      setMsg(`Job sheets: ${d.imported} imported${d.failed ? `, ${d.failed} failed` : ""}. ` + lines.join(" | "));
      await load();
    } catch { setMsg("Job-sheet import failed — network error."); }
    finally { setImporting(false); }
  }


  const [syncing, setSyncing] = useState(false);
  // Subtle live-sync status pill in the header (the big "silent for N days" banner was
  // removed — auto-sync keeps bookings current, and a real sync failure alerts ops).
  const [wh, setWh] = useState<{ lastWebhookAt: string | null; webhookEvents7d: number } | null>(null);
  useEffect(() => {
    fetch("/api/bokun/health", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => d && setWh({ lastWebhookAt: d.lastWebhookAt ?? null, webhookEvents7d: d.webhookEvents7d ?? 0 })).catch(() => {});
  }, []);
  // Pull historical bookings from Bokun into the inbox (one-off backfill).
  async function syncBokun() {
    setSyncing(true); setMsg("Syncing from Bokun…");
    try {
      const r = await fetch("/api/bokun/sync", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setMsg(d.error === "not-configured" ? "Bokun API keys not set on the server yet." : `Sync failed (${d.status ?? r.status}). ${d.detail ?? ""}`.slice(0, 160));
      else { setMsg(`Synced: ${d.created} new, ${d.updated} updated, ${d.skipped} skipped (${d.fetched} checked).`); await load(); }
    } catch { setMsg("Sync failed — network error."); }
    setSyncing(false);
  }

  // Over-capacity split editor: assign each booking to a guide, ≤ CAP pax per guide.
  const [splitFor, setSplitFor] = useState<{ date: string; slotIdx: number; tourId: string; items: Booking[] } | null>(null);
  const [joinFor, setJoinFor] = useState<{ date: string; slotIdx: number; tourId: string | null; items: Booking[] } | null>(null);
  const [splitMap, setSplitMap] = useState<Record<string, string>>({});
  function openSplit(items: Booking[]) {
    setSplitFor({ date: items[0].date!, slotIdx: items[0].slotIdx!, tourId: groupTourId(items), items });
    setSplitMap({});
  }
  const splitPax = (guideId: string) => splitFor ? splitFor.items.filter((b) => splitMap[b.id] === guideId).reduce((s, b) => s + (b.pax ?? 0), 0) : 0;
  async function submitSplit() {
    if (!splitFor) return;
    const unassigned = splitFor.items.filter((b) => !splitMap[b.id]);
    if (unassigned.length) { setMsg("Assign every booking to a guide first."); return; }
    const byGuide: Record<string, string[]> = {};
    for (const b of splitFor.items) (byGuide[splitMap[b.id]] ??= []).push(b.id);
    const groups = Object.entries(byGuide).map(([guideId, bookingIds]) => ({ guideId, bookingIds }));
    const r = await fetch("/api/bookings/split", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: splitFor.date, slotIdx: splitFor.slotIdx, tourId: splitFor.tourId, groups }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg(d.error === "over-cap" ? `A group exceeds ${CAP} pax — rebalance.` : d.detail ?? "Split failed."); return; }
    setSplitFor(null); setMsg(`✅ Split into ${d.groups} guide job(s).`); await load();
  }

  // Delete a whole incoming job (all its bookings) in one action.
  async function deleteGroup(items: Booking[]) {
    if (!confirm(`Delete this job and its ${items.length} booking(s)? This permanently removes them and cannot be undone.`)) return;
    const r = await post({ action: "delete", ids: items.map((b) => b.id) });
    if (r.ok) { setMsg(`Deleted ${items.length} booking(s).`); await load(); }
    else setMsg("Delete failed.");
  }

  // Put the chosen guide on this tour DIRECTLY — no offer to accept. For a job agreed
  // by phone, or when the guide's Accept on LINE is not reaching FolkOPS. The server
  // still refuses a clash, leave, a blocked day or a slot someone already has.
  // A tour several guides share: give its waiting bookings to one of them (owner, 22 Nov 2026).
  const [placing, setPlacing] = useState("");
  /** The outside guide typed on a card gets a guide number and joins the list, chosen. */
  async function makeOutside(k: string): Promise<{ guideId: string; name: string } | null> {
    const c = await createOutsideGuide(outside[k]);
    if (!c.ok) { setMsg(`Not assigned: ${c.reason}`); return null; }
    setGuides((g) => [...g, { guideId: c.guideId, displayName: c.name, online: false, languages: "", external: true }]);
    return c;
  }

  async function placeGroup(items: Booking[], guideId: string, name: string, addGuide = false, overTo = 0) {
    // Over the seat cap is the office's call (owner, 25 Dec 2026) — asked once, then sent as such.
    if (overTo && !confirm(`${guideId} ${name} จะดูแล ${overTo} pax — เกิน ${CAP} คนต่อไกด์\n\nยืนยันให้ลูกค้ากลุ่มนี้กับ ${name}?`)) return;
    const isNew = guideId === NEW_GUIDE;
    let isOutside = isNew || guides.find((g) => g.guideId === guideId)?.external === true;
    if (isNew) name = (outside[items[0].id]?.fullName ?? "").trim();
    if (addGuide && !confirm(isOutside
      ? `Add the outside guide ${name} to this tour as one more guide, with ${items.reduce((s, b) => s + (b.pax ?? 0), 0)} pax?\n\nNo offer and no message — an outside guide has no FolkOPS account.`
      : `Add ${guideId} ${name} to this tour as one more guide, with ${items.reduce((s, b) => s + (b.pax ?? 0), 0)} pax?\n\nNo offer to accept — use this when the guide has agreed. They get the tour in their schedule and are told.`)) return;
    setPlacing(guideId);
    if (isNew) {
      const c = await makeOutside(items[0].id);
      if (!c) { setPlacing(""); return; }
      guideId = c.guideId; name = c.name; isOutside = true;
      setAddPick((x) => ({ ...x, [items[0].id]: c.guideId }));
    }
    const r = await fetch("/api/bookings/place", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bookingIds: items.map((b) => b.id), guideId, ...(addGuide ? { addGuide: true } : {}), ...(addGuide && isOutside ? { outside: true } : {}), ...(overTo ? { overCap: true } : {}) }) });
    const d = await r.json().catch(() => ({}));
    setPlacing("");
    if (!r.ok) { setMsg(`Not given: ${d.detail ?? `error ${r.status}`}`); return; }
    setMsg(`✓ ${addGuide ? "Added" : "Given to"} ${guideId} · ${name} — now ${d.pax} pax.${d.detail ? ` ${d.detail}` : ""}`);
    if (addGuide) setAddPick((x) => { const n = { ...x }; delete n[items[0].id]; return n; });
    await load();
  }

  async function assignGroup(key: string, items: Booking[], guideId: string) {
    const date = items[0].date!; const slotIdx = items[0].slotIdx!; const tourId = groupTourId(items);
    const pax = items.reduce((s, b) => s + (b.pax ?? 0), 0) || undefined;
    let g = guides.find((x) => x.guideId === guideId);
    const isNew = guideId === NEW_GUIDE;
    const isOutside = isNew || g?.external === true;
    const who = isNew ? `the outside guide ${(outside[key]?.fullName ?? "").trim()}` : `${guideId}${g ? ` ${g.displayName}` : ""}`;
    if (!confirm(`Assign ${who} to ${SLOTS[slotIdx]?.start ?? ""} on ${date} directly?\n\n${isOutside ? "No offer and no message — an outside guide has no FolkOPS account." : "No offer is sent to accept — use this when the guide has already agreed. They get the tour in their schedule."}${(pax ?? 0) > CAP ? `\n\n${pax} pax is over the ${CAP}-pax cap.` : ""}`)) return;
    if (isNew) {
      const c = await makeOutside(key);
      if (!c) return;
      guideId = c.guideId; g = { guideId: c.guideId, displayName: c.name, online: false, languages: "", external: true };
      setGrpGuide((x) => ({ ...x, [key]: c.guideId }));
    }
    const note = `${items.length} booking(s): ${items.map((b) => bookingRef(b.externalRef, b.confirmationCode) || b.customerName || "—").join(", ")}`.slice(0, 280);
    const r = await fetch("/api/assignments", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId, date, slotIdx, tourId, pax: pax && pax <= 50 ? pax : undefined, note, direct: true, ...(isOutside ? { outside: true } : {}) }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg(Array.isArray(d.reasons) && d.reasons.length ? `Not assigned: ${d.reasons.join(" · ")}` : "Assign failed."); return; }
    setMsg(`✓ Assigned ${guideId}${g ? ` · ${g.displayName}` : ""} — ${SLOTS[slotIdx]?.start ?? ""} ${date}.`);
    setGrpGuide((x) => { const n = { ...x }; delete n[key]; return n; });
    await load();
  }

  const [detailErr, setDetailErr] = useState("");
  async function openDetail(id: string) {
    setDetailErr("");
    const r = await fetch(`/api/bookings?id=${id}`, { cache: "no-store" });
    if (r.ok) setDetail((await r.json()).booking);
  }
  const setField = (k: string, v: unknown) => setDetail((p) => (p ? { ...p, [k]: v } : p));
  const str = (v: unknown) => (v == null ? "" : String(v));
  // The Stripe number belongs to bookings sold directly; shown on any booking that has one.
  const showStripe = (d: Record<string, unknown>) => d.source === DIRECT_SOURCE || !!d.paymentRef;
  async function saveDetail() {
    if (!detail) return;
    const d = detail;
    const r = await post({
      action: "update", id: d.id, status: d.status, paymentStatus: d.paymentStatus, isPrivate: d.isPrivate === true,
      confirmationCode: str(d.confirmationCode) || undefined, customerName: str(d.customerName) || undefined,
      nationality: str(d.nationality) || undefined, email: str(d.email) || undefined, phone: str(d.phone) || undefined,
      specialRequests: str(d.specialRequests) || undefined, notes: str(d.notes) || undefined,
      ...(showStripe(d) ? { paymentRef: str(d.paymentRef) } : {}),
      tourId: str(d.tourId) || undefined, date: str(d.date) || undefined,
      slotIdx: d.slotIdx != null ? Number(d.slotIdx) : undefined, pax: d.pax != null && d.pax !== "" ? Number(d.pax) : undefined,
    });
    if (r.ok) { setDetail(null); setDetailErr(""); await load(); return; }
    // Say why. A failed save used to leave the dialog open with nothing on screen.
    const e = (r.data as { error?: string })?.error;
    setDetailErr(e === "reserved-ref" ? "Not saved — FOLK-DIR numbers are given by FolkOPS to direct bookings only."
      : e === "bad-body" ? "Not saved — a field is too long or not valid. Check the values and try again."
      : e === "copy-of-live" ? "Not saved — this is a hidden copy of a booking that is already live. Edit the live one."
      : e === "forbidden" ? "Not saved — your account can't edit bookings."
      : "Not saved — the server refused the change. Try again; if it keeps failing, tell the system designer.");
  }
  // Delete a booking — confirm twice before it's gone for good.
  async function removeBooking(id: string, label: string) {
    if (!confirm(`Delete this booking?\n${label}`)) return;
    if (!confirm("Are you sure? This permanently removes it and cannot be undone.")) return;
    await post({ action: "delete", id });
    setDetail(null);
    await load();
  }
  // manual-add form
  const [m, setM] = useState({ tourId: "", date: "", slotIdx: 0, pax: "", confirmationCode: "", customerName: "", source: "direct",
    nationality: "", email: "", phone: "", specialRequests: "", notes: "", bookingDate: "", paymentStatus: "unpaid", isPrivate: false, paymentRef: "" });

  // The number FolkOPS just gave a direct booking — shown until dismissed, with a Copy button.
  const [addedRef, setAddedRef] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/bookings", { cache: "no-store" });
    if (!r.ok) { setMsg("Operator only."); return; }
    const d = await r.json();
    setBookings(d.bookings); setTours(d.tours);
    if (!m.tourId && d.tours[0]) setM((x) => ({ ...x, tourId: d.tours[0].id }));
  }, [m.tourId]);
  useEffect(() => { load(); }, [load]);

  // Keep an open inbox current: re-read it every 2 minutes and on coming back to the tab.
  // Not while a form or dialog is open, so nothing moves under the operator's hands.
  const editing = showAdd || !!detail || !!splitFor || !!joinFor || !!recordDay || !!placing || syncing || importing;
  useEffect(() => {
    if (tab !== "inbox" || editing) return;
    const again = () => { if (!document.hidden) load().catch(() => {}); };
    const id = window.setInterval(again, 120_000);
    document.addEventListener("visibilitychange", again);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", again); };
  }, [load, tab, editing]);

  // For each unassigned slot in the inbox, fetch who is actually free — so the
  // per-group picker can hide guides who blocked that slot (or are on leave/taken).
  useEffect(() => {
    const open = bookings.filter((b) => b.status !== "OFFERED" && b.tourId && b.slotIdx != null && b.date && !b.guideId);
    const slots = [...new Map(open.map((b) => [`${b.date}|${b.slotIdx}`, { date: b.date!, slotIdx: b.slotIdx! }])).values()];
    if (!slots.length) { setAvailMap({}); return; }
    fetch("/api/offers/candidates", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slots }) })
      .then((r) => (r.ok ? r.json() : { map: {} }))
      .then((d) => setAvailMap(d.map ?? {}))
      .catch(() => {});
  }, [bookings]);

  const tourName = (id: string | null) => tours.find((t) => t.id === id)?.name ?? id ?? "—";
  // The tour for a slot-group: the most common tourId among its bookings.
  const groupTourId = (items: Booking[]) => {
    const c: Record<string, number> = {};
    for (const b of items) if (b.tourId) c[b.tourId] = (c[b.tourId] || 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] ?? items[0]?.tourId ?? "";
  };
  const needMap = bookings.filter((b) => b.status !== "OFFERED" && (!b.tourId || b.slotIdx == null || !b.date));
  // Every upcoming tour, with a guide or not (owner, 27 Dec 2026: the office must see the guests
  // the guide sees — a booking used to leave this list the moment a guide had it).
  const ready = bookings.filter((b) => b.tourId && b.slotIdx != null && b.date);

  // The same booking number live at another time: one guest, two guides (27 Dec 2026).
  const twinOf = (b: Booking): string | null => {
    const t = b.externalRef ? bookings.find((x) => x.id !== b.id && x.externalRef === b.externalRef) : undefined;
    return t ? `${t.date !== b.date ? `${t.date} ` : ""}${t.slotIdx != null ? SLOTS[t.slotIdx]?.start ?? "" : ""}${t.guide ? ` ${t.guide}` : ""}`.trim() || "another booking" : null;
  };

  // Group ready bookings by date + slot ONLY — everything at the same time slot is
  // ONE job for one guide (regardless of tour/channel) — except the private tour, which has its
  // own code and its own guide (lib/bookings PRIVATE_TOURS): a card of its own. Guests a guide
  // has are that guide's card; the ones nobody has yet are another.
  const groups: Record<string, Booking[]> = {};
  for (const b of ready) { const k = `${b.date}|${b.slotIdx}${b.guideId ? `|${b.guideId}` : isPrivateTourId(b.tourId) ? "|private" : ""}`; (groups[k] ??= []).push(b); }

  // Modern inbox: group the slot-jobs by DATE so the operator sees one collapsible
  // row per tour-day (only days that actually have tours appear).
  const byDate: Record<string, [string, Booking[]][]> = {};
  for (const [key, items] of Object.entries(groups)) { const d = items[0].date!; (byDate[d] ??= []).push([key, items]); }
  for (const d of Object.keys(byDate)) byDate[d].sort(([, a], [, b]) => bySlot(a[0].slotIdx ?? 0, b[0].slotIdx ?? 0));
  const needsOne = (items: Booking[]) => !items.some((b) => b.guideId) && !items.every((b) => b.status === "OFFERED" && !b.needsGuide);
  const term = q.trim().toLowerCase();
  const narrowed = !!term || show !== "all";
  if (narrowed) for (const d of Object.keys(byDate)) {
    byDate[d] = byDate[d].filter(([, items]) => (show === "all" || (show === "need" ? needsOne(items) : items.some((b) => b.isPrivate)))
      && (!term || items.some((b) => [b.customerName, b.externalRef, b.confirmationCode, b.guide].some((v) => (v ?? "").toLowerCase().includes(term)))));
    if (!byDate[d].length) delete byDate[d];
  }
  const readyDates = Object.keys(byDate).sort();
  // Month summaries so the inbox can break a long list into "June 2026" sections.
  const monthSummary: Record<string, { tours: number; pax: number }> = {};
  for (const d of readyDates) {
    const m = d.slice(0, 7);
    (monthSummary[m] ??= { tours: 0, pax: 0 });
    monthSummary[m].tours += byDate[d].length;
    monthSummary[m].pax += byDate[d].reduce((sum, [, items]) => sum + items.reduce((a, b) => a + (b.pax ?? 0), 0), 0);
  }
  const readyMonths = [...new Set(readyDates.map((d) => d.slice(0, 7)))].sort();
  const shownDates = monthFilter ? readyDates.filter((d) => d.slice(0, 7) === monthFilter) : readyDates;
  const fmtDay = (d: string) => { const dt = parseYMD(d); return `${DOW[(dt.getDay() + 6) % 7]} ${dt.getDate()} ${MON[dt.getMonth()].slice(0, 3)} ${dt.getFullYear()}`; };

  // Open this slot's job sheet as a print-ready PDF (Save as PDF in the dialog).
  // Works before the tour is assigned — the route fills it from live bookings.
  function openJobSheetPdf(items: Booking[], guideId?: string) {
    const date = items[0].date!, slotIdx = items[0].slotIdx!, tourId = groupTourId(items);
    const qs = new URLSearchParams({ date, slotIdx: String(slotIdx) });
    if (tourId) qs.set("tourId", tourId);
    if (guideId) qs.set("guideId", guideId);
    window.open(`/api/jobsheet/pdf?${qs.toString()}`, "_blank");
  }

  async function offerGroup(key: string, items: Booking[], guideId?: string) {
    const date = items[0].date!; const slotIdx = items[0].slotIdx!; const tourId = groupTourId(items);
    const pax = items.reduce((s, b) => s + (b.pax ?? 0), 0) || undefined;
    const durMin = dur[key] && Number(dur[key]) > 0 ? Math.round(Number(dur[key]) * 60) : undefined;
    const note = `${items.length} booking(s): ${items.map((b) => bookingRef(b.externalRef, b.confirmationCode) || b.customerName || "—").join(", ")}`.slice(0, 280);
    const send = (replacesGuideId?: string) => fetch("/api/offers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tourId, date, slotIdx, pax: pax && pax <= 50 ? pax : undefined, durationMin: durMin, note, ...(guideId ? { guideId } : {}), ...(replacesGuideId ? { replacesGuideId } : {}) }) });
    let r = await send();
    let d = await r.json().catch(() => ({}));
    // The tour already has a guide: offering it again means replacing them — asked, never assumed.
    if (r.status === 409 && d.error === "slot-staffed") {
      const staffed = (d.staffed ?? []) as { guideId: string; name: string }[];
      if (staffed.length !== 1) { setMsg(`⚠️ ${(d.reasons ?? []).join(" ")} Change who guides it on Jobs.`); return; }
      const cur = staffed[0];
      if (!confirm(`${date} · this tour already has a guide: ${cur.guideId} ${cur.name}.\n\nReplace ${cur.name}? They come off the job — and are told — only when the new guide accepts. Until then ${cur.name} keeps it.\n\nTo add a second guide instead, Cancel and use Split on Jobs.`)) { setMsg(`Not offered — ${cur.guideId} ${cur.name} keeps the tour.`); return; }
      r = await send(cur.guideId);
      d = await r.json().catch(() => ({}));
    }
    if (!r.ok) { setMsg(d.reasons?.length ? `⚠️ ${d.reasons.join(" ")}` : "Offer failed."); return; }
    if (!d.candidates) { setMsg(guideId ? "⚠️ That guide isn\u2019t available for this slot." : "⚠️ No available guides for that slot."); return; }
    await post({ action: "markOffered", ids: items.map((b) => b.id) });
    setMsg(guideId ? `\ud83d\udce8 Offered to ${guideId} \u2014 they accept or pass.` : `\ud83d\udce3 Offer sent \u2014 ${d.candidates} guide(s), LINE ${d.lineSent}.`);
    await load();
  }

  // Guides on one tour at one time share a card; bookings nobody has keep a card of their own.
  const departures = (list: [string, Booking[]][]): [string, Booking[]][][] => {
    const cards = new Map<string, [string, Booking[]][]>();
    for (const g of list) {
      const b = g[1][0];
      const k = g[1].some((x) => x.guideId) ? `${b.slotIdx}|${jobTourName(tourName(groupTourId(g[1])), g[1].every((x) => x.isPrivate))}` : `open|${g[0]}`;
      cards.set(k, [...(cards.get(k) ?? []), g]);
    }
    return [...cards.values()];
  };
  const bookingChip = (b: Booking) => (
    <span key={b.id} className="nl-chip">
      <button type="button" onClick={() => openDetail(b.id)} title="Details">{bookingRef(b.externalRef, b.confirmationCode) || b.customerName || "—"} ×{b.pax ?? "?"}{b.isPrivate ? " · ส่วนตัว" : ""}</button>
      {twinOf(b) && <span className="js-twin" title="The same booking number is live at another time too — set the wrong one to IGNORED in its Details">⚠ ซ้ำกับ {twinOf(b)}</span>}
      {!b.guideId && <button type="button" className="x" title="Delete" aria-label="Delete" onClick={() => removeBooking(b.id, bookingRef(b.externalRef, b.confirmationCode) || b.customerName || "—")}>×</button>}
    </span>
  );
  // One guide's share of a departure: a line that opens to their bookings and job sheet. What is
  // wrong with it — over the cap, a number live twice — is said on the line, never folded away.
  const guideJob = (key: string, items: Booking[]) => {
    const guideId = items.find((b) => b.guideId)!.guideId!, name = items.find((b) => b.guide)?.guide || guideId;
    const n = items.reduce((t, b) => t + (b.pax ?? 0), 0), twins = items.filter((b) => twinOf(b)).length;
    return (
      <details key={key} className="nl-job op-toolbar" data-guide={guideId}>
        <summary className="nl-row" title="This tour is already with a guide — open for the bookings and the job sheet">
          <Avatar name={name} />
          <span className="nl-main"><b>{name}</b><small>{name !== guideId ? `${guideId} · ` : ""}{L(`${items.length} booking${items.length === 1 ? "" : "s"} · ${n} pax`, `${items.length} การจอง · ${n} คน`)}</small>
            {n > CAP && <small className="bad">{L(`over ${CAP} — split into separate jobs`, `เกิน ${CAP} คน ควรแยกไกด์`)}</small>}
            {twins > 0 && <small className="bad">{L("a booking number is live twice", "มีเลขจองซ้ำอีกรอบ")}</small>}</span>
          <Icon name="chevron" size={18} />
        </summary>
        <div className="nl-jobin">
          <div className="nl-refs">{items.map(bookingChip)}</div>
          <div className="nl-acts">
            <a className="btn sm primary" href={`/job-sheet?guideId=${guideId}&date=${items[0].date}&slotIdx=${items[0].slotIdx}`}>Job sheet</a>
            <button type="button" className="btn sm" title="Export this tour's job sheet as a PDF (Save as PDF in the print dialog)" onClick={() => openJobSheetPdf(items, guideId)}>PDF</button>
          </div>
        </div>
      </details>
    );
  };

  return (
    <div className="wrap nl nl-bookings">
      <AuthHeader home={false} />
      <div className="op-layout">
        <OperatorNav active="bookings" />
        <div className="op-main">
      <div className="home-head">
        <h1 className="nl-title"><span>{L("Bookings", "การจอง")}</span></h1>
        {tab === "inbox" && <>
          <details className="nl-menu">
            <summary className="btn ghost" aria-label={L("More actions", "เมนูเพิ่มเติม")} title={L("More actions", "เมนูเพิ่มเติม")}><Icon name="more" /></summary>
            <div onClick={(e) => { if ((e.target as HTMLElement).closest("button")) (e.currentTarget.parentElement as HTMLDetailsElement).open = false; }}>
              <button className="btn sm" disabled={syncing} onClick={syncBokun}>{syncing ? L("Syncing…", "กำลังดึงข้อมูล…") : L("Sync from Bokun", "ดึงข้อมูลจาก Bókun")}</button>
              <button className="btn sm" disabled={importing} onClick={() => jsRef.current?.click()} title="Upload one or more filled FOLKPATHS job-sheet .xlsx files at once (non-Bokun tours) — saved immediately, no refresh needed">{importing ? L("Importing…", "กำลังนำเข้า…") : L("Import job sheets", "นำเข้า Job Sheet")}</button>
              <button className="btn sm" onClick={archiveStale} title="Hide past unassigned bookings (already-passed tours that were never dispatched) from the inbox + reports">{L("Archive past unassigned", "เก็บรอบเก่าที่ไม่มีไกด์")}</button>
            </div>
          </details>
          <button className="btn primary" onClick={() => setShowAdd((v) => !v)}>{L("+ Add booking", "+ เพิ่มการจอง")}</button>
        </>}
      </div>
      <input ref={jsRef} type="file" accept=".xlsx" multiple hidden onChange={(e) => { const fl = e.target.files; if (fl && fl.length) importJobSheets(fl); e.target.value = ""; }} />
      <div id="appBar"><div className="subtabs">
        <button className={`subtab ${tab === "inbox" ? "active" : ""}`} onClick={() => setTab("inbox")}>{L("Inbox", "รอบที่จะถึง")}</button>
        <button className={`subtab ${tab === "all" ? "active" : ""}`} onClick={() => setTab("all")}>{L("All bookings", "ทั้งหมด")}</button>
      </div></div>

      {tab === "all" && <BookingsTable onOpen={openDetail} initialMonth={deepMonth} onRecordPast={setRecordDay} refreshKey={tableRefresh} />}
      {recordDay && <RecordPastTourDialog date={recordDay} onClose={() => setRecordDay(null)} onChanged={() => setTableRefresh((n) => n + 1)} />}

      {tab === "inbox" && (
      <section>
        {msg && <p className="nl-msg" role="status">{msg}</p>}
        {addedRef && (
          <p className="nl-msg js-added-ref" role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>Booking added · <b style={{ userSelect: "all" }}>{addedRef}</b></span>
            <button type="button" className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(addedRef); setCopied(true); } catch { setCopied(false); } }}>{copied ? "Copied ✓" : "Copy"}</button>
            <button type="button" className="btn sm ghost" aria-label="Dismiss" onClick={() => setAddedRef(null)}>×</button>
          </p>
        )}
        <div>
          {showAdd && (
            <div className="op-toolbar" style={{ borderRadius: 12, border: "1.5px solid var(--line)", marginBottom: 14, flexWrap: "wrap", gap: 8 }}>
              <select className="search" style={{ flex: "none", width: 130 }} value={m.source} onChange={(e) => setM({ ...m, source: e.target.value })}>
                <option value="direct">Direct</option><option value="agent">Agent</option><option value="referral">Referral</option>
                <option value="viator">Viator</option><option value="gyg">GetYourGuide</option><option value="klook">Klook</option><option value="manual">Other</option>
              </select>
              <select className="search" style={{ flex: "none", width: 180 }} value={m.tourId} onChange={(e) => setM({ ...m, tourId: e.target.value })}>
                <option value="">Tour…</option>
                {tours.map((t) => <option key={t.id} value={t.id}>{tourPickLabel(t)}</option>)}
              </select>
              <input className="search" style={{ flex: "none", width: 140 }} type="date" title="Tour date" value={m.date} onChange={(e) => setM({ ...m, date: e.target.value })} />
              <select className="search" style={{ flex: "none", width: 90 }} value={m.slotIdx} onChange={(e) => setM({ ...m, slotIdx: Number(e.target.value) })}>
                {SLOTS_BY_TIME.map((s) => <option key={s.idx} value={s.idx}>{s.start}</option>)}
              </select>
              <input className="search" style={{ flex: "none", width: 70 }} type="number" min={1} placeholder="pax" value={m.pax} onChange={(e) => setM({ ...m, pax: e.target.value })} />
              {m.source === DIRECT_SOURCE
                ? <input className="search js-add-ref" style={{ flex: "none", width: 210 }} readOnly aria-label="Booking reference" title="FolkOPS gives a direct booking its number when you save: FOLK-DIR-date-number" placeholder="Auto-generated upon saving" value="" />
                : <input className="search js-add-ref" style={{ flex: "none", width: 130 }} placeholder="Booking #" value={m.confirmationCode} onChange={(e) => setM({ ...m, confirmationCode: e.target.value })} />}
              <input className="search" style={{ flex: "none", width: 150 }} placeholder="Guest name" value={m.customerName} onChange={(e) => setM({ ...m, customerName: e.target.value })} />
              <input className="search" style={{ flex: "none", width: 110 }} placeholder="Nationality" value={m.nationality} onChange={(e) => setM({ ...m, nationality: e.target.value })} />
              <input className="search" style={{ flex: "none", width: 170 }} placeholder="Email" value={m.email} onChange={(e) => setM({ ...m, email: e.target.value })} />
              <input className="search" style={{ flex: "none", width: 130 }} placeholder="Phone" value={m.phone} onChange={(e) => setM({ ...m, phone: e.target.value })} />
              <select className="search" style={{ flex: "none", width: 120 }} title="Payment" value={m.paymentStatus} onChange={(e) => setM({ ...m, paymentStatus: e.target.value })}>
                <option value="unpaid">Unpaid</option><option value="deposit">Deposit</option><option value="paid">Paid</option>
              </select>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600 }} title="A private tour gets its own guide, never with a joint group"><input type="checkbox" style={{ width: "auto" }} checked={m.isPrivate} onChange={(e) => setM({ ...m, isPrivate: e.target.checked })} />ส่วนตัว · Private</label>
              <input className="search" style={{ minWidth: 180, flex: 1 }} placeholder="Special requests" value={m.specialRequests} onChange={(e) => setM({ ...m, specialRequests: e.target.value })} />
              {m.source === DIRECT_SOURCE && <input className="search js-add-stripe" style={{ flex: "none", width: 210 }} aria-label="Stripe payment number" title="The payment's number in Stripe, if the guest paid by Stripe" placeholder="Stripe no. · เลข Stripe" value={m.paymentRef} onChange={(e) => setM({ ...m, paymentRef: e.target.value })} />}
              <input className="search" style={{ minWidth: 160, flex: 1 }} placeholder="Notes" value={m.notes} onChange={(e) => setM({ ...m, notes: e.target.value })} />
              <button className="btn sm primary" onClick={async () => {
                if (!m.tourId || !/^\d{4}-\d{2}-\d{2}$/.test(m.date)) { setMsg("Pick tour + date."); return; }
                const r = await post({ action: "add", tourId: m.tourId, date: m.date, slotIdx: m.slotIdx, pax: m.pax ? Number(m.pax) : undefined, confirmationCode: m.source === DIRECT_SOURCE ? undefined : m.confirmationCode || undefined, paymentRef: m.source === DIRECT_SOURCE ? m.paymentRef.trim() || undefined : undefined, customerName: m.customerName || undefined, source: m.source, nationality: m.nationality || undefined, email: m.email || undefined, phone: m.phone || undefined, specialRequests: m.specialRequests || undefined, notes: m.notes || undefined, paymentStatus: m.paymentStatus, isPrivate: m.isPrivate });
                if (!r.ok) { setMsg((r.data as { error?: string })?.error === "reserved-ref" ? "Not added — FOLK-DIR numbers are given by FolkOPS to direct bookings only." : "Not added — check the values and try again."); return; }
                const made = (r.data as { booking?: { confirmationCode?: string | null } })?.booking?.confirmationCode;
                setAddedRef(isDirectRef(made) ? made! : null); setCopied(false);
                if (r.ok) { setShowAdd(false); setM({ ...m, pax: "", paymentRef: "", confirmationCode: "", customerName: "", nationality: "", email: "", phone: "", specialRequests: "", notes: "", isPrivate: false }); await load(); }
              }}>Add booking</button>
            </div>
          )}

          {/* Connect tour (one-time per product) */}
          {needMap.length > 0 && (
            <>
              <h3 style={{ fontSize: 14, margin: "4px 0 8px" }}>🔗 Connect tour ({needMap.length}) <span style={{ fontWeight: 400, color: "var(--ink-soft)" }}>— one-time per product; future bookings auto-connect</span></h3>
              <table className="acct-table">
                <thead><tr><th>Source</th><th>Ref / Customer</th><th>Date</th><th>Tour</th><th>Slot</th><th /></tr></thead>
                <tbody>
                  {needMap.map((b) => (
                    <tr key={b.id}>
                      <td><span className="badge">{b.source}</span></td>
                      <td>{bookingRef(b.externalRef, b.confirmationCode) || b.customerName || "—"}</td>
                      <td><input type="date" className="search" style={{ width: 140 }} defaultValue={b.date ?? ""} onBlur={(e) => e.target.value && post({ action: "update", id: b.id, date: e.target.value }).then(load)} /></td>
                      <td>
                        <select className="search" defaultValue={b.tourId ?? ""} onChange={(e) => post({ action: "update", id: b.id, tourId: e.target.value }).then(load)}>
                          <option value="">— tour —</option>
                          {tours.map((t) => <option key={t.id} value={t.id}>{tourPickLabel(t)}</option>)}
                        </select>
                      </td>
                      <td>
                        <select className="search" defaultValue={b.slotIdx ?? ""} onChange={(e) => post({ action: "update", id: b.id, slotIdx: Number(e.target.value) }).then(load)}>
                          <option value="">{b.startTime ? `(${b.startTime})` : "— slot —"}</option>
                          {SLOTS_BY_TIME.map((s) => <option key={s.idx} value={s.idx}>{s.start}</option>)}
                        </select>
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <button className="btn sm" onClick={() => openDetail(b.id)}>Details</button>{" "}
                        <button className="btn sm danger" onClick={() => removeBooking(b.id, `${b.source} · ${bookingRef(b.externalRef, b.confirmationCode) || b.customerName || "—"}`)}>🗑 Delete</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          {/* Ready — one collapsible row per tour-day (only days with tours show) */}
          <label className="nl-find"><Icon name="search" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("Guest name or booking number", "ชื่อลูกค้า หรือเลขจอง")} aria-label={L("Find a guest or a booking number", "ค้นหาชื่อลูกค้าหรือเลขจอง")} /></label>
          <div className="nl-chips">
            {([["all", L("All", "ทั้งหมด")], ["need", L("Needs a guide", "รอไกด์")], ["private", "Private"]] as const).map(([k, label]) => <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}>{label}</button>)}
            {readyMonths.length > 1 && (
              <select className="search"  value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)} title="Filter by month">
                <option value="">{L("All months", "ทุกเดือน")}</option>
                {readyMonths.map((m) => <option key={m} value={m}>{new Date(`${m}-01T00:00:00`).toLocaleDateString(th ? "th-TH" : "en-GB", { month: "long", year: "numeric" })}</option>)}
              </select>
            )}
          </div>
          <div className="nl-sec"><h2 className="nl-h2"><span>{L("Upcoming tours", "รอบที่จะถึง")}</span></h2>
            {wh && (() => {
              const last = wh.lastWebhookAt ? new Date(wh.lastWebhookAt).getTime() : 0;
              const mins = last ? Math.floor((Date.now() - last) / 60000) : Infinity;
              const live = last && mins < 60 * 24 * 3; // seen in the last 3 days
              const ago = !last ? "never" : mins < 1 ? "just now" : mins < 60 ? `${mins}m ago` : mins < 60 * 24 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`;
              // Only show the badge when the webhook is live; the "Live sync off" state is hidden.
              if (!live) return null;
              return (
                <span title="Bokun's webhook is delivering bookings & cancellations automatically."
                  className="nl-live">
                  <i />
                  {L(`Live sync · last event ${ago}`, `เชื่อม Bókun อยู่ · ล่าสุด ${!last ? "—" : mins < 1 ? "เมื่อครู่" : mins < 60 ? `${mins} นาทีก่อน` : mins < 1440 ? `${Math.floor(mins / 60)} ชม.ก่อน` : `${Math.floor(mins / 1440)} วันก่อน`}`)}
                </span>
              );
            })()}
          </div>
          {readyDates.length === 0 ? <div className="op-empty">{narrowed ? L("Nothing matches.", "ไม่พบรายการที่ตรงกัน") : L("No upcoming bookings. New Bokun bookings will appear here automatically.", "ยังไม่มีการจอง การจองใหม่จาก Bókun จะขึ้นที่นี่เอง")}</div> : (
            shownDates.map((date, di) => {
              const dayGroups = byDate[date];
              const dayPax = dayGroups.reduce((s, [, items]) => s + items.reduce((a, b) => a + (b.pax ?? 0), 0), 0);
              const dayOver = dayGroups.some(([, items]) => items.reduce((a, b) => a + (b.pax ?? 0), 0) > CAP);
              const need = dayGroups.filter(([, items]) => needsOne(items)).length;
              const open = narrowed || (openDates[date] ?? (di === 0));
              const month = date.slice(0, 7);
              const showMonth = di === 0 || shownDates[di - 1].slice(0, 7) !== month;
              const monthLabel = new Date(`${date}T00:00:00`).toLocaleDateString(th ? "th-TH" : "en-GB", { month: "long", year: "numeric" });
              const ms = monthSummary[month];
              return (
                <Fragment key={date}>
                {showMonth && (
                  <div className="nl-month"><span>{monthLabel}</span><small>{L(`${ms.tours} tour${ms.tours === 1 ? "" : "s"} · ${ms.pax} pax`, `${ms.tours} รอบ · ${ms.pax} คน`)}</small></div>
                )}
                <div className={`nl-bday${open ? " open" : ""}`}>
                  <button type="button" className="nl-dayhead" aria-expanded={open} onClick={() => setOpenDates((o) => ({ ...o, [date]: !open }))}>
                    <span className="nl-tw" style={{ transform: open ? "rotate(90deg)" : "none" }}>▸</span>
                    <b>{th ? new Date(`${date}T00:00:00`).toLocaleDateString("th-TH", { weekday: "short", day: "numeric", month: "short" }) : fmtDay(date)}</b>
                    {dayOver && <span className="badge" style={{ background: "#fbe6e2", color: "#b23b2e" }}>over {CAP}</span>}
                    {need > 0 && <span className="badge js-day-need" style={{ background: "#fdf3e7", color: "#b45309" }}>{L(`${need} need${need === 1 ? "s" : ""} a guide`, `รอไกด์ ${need} รอบ`)}</span>}
                    <small>{L(`${dayGroups.length} tour${dayGroups.length > 1 ? "s" : ""} · ${dayPax} pax`, `${dayGroups.length} รอบ · ${dayPax} คน`)}</small>
                  </button>
                  {open && (
                    <div className="nl-daycards">
                      {departures(dayGroups).map((dep) => {
                      const [first] = dep; const ofGuide = !!first[1].find((b) => b.guideId);
                      if (ofGuide) return (
                        <section key={first[0]} className="nl-card">
                          <div className="nl-top"><b className="nl-time">{SLOTS[first[1][0].slotIdx!]?.start}</b><span className="nl-tour"><b>{jobTourName(tourName(groupTourId(first[1])), first[1].every((b) => b.isPrivate))}</b>
                            <small>{(() => { const n = dep.reduce((t, [, x]) => t + x.length, 0), p = dep.reduce((t, [, x]) => t + x.reduce((k, b) => k + (b.pax ?? 0), 0), 0); return L(`${n} booking${n === 1 ? "" : "s"} · ${p} pax`, `${n} การจอง · ${p} คน`); })()}</small></span></div>
                          {dep.map(([key, items]) => guideJob(key, items))}
                        </section>
                      );
                      return dep.map(([key, items]) => {
                        const slotIdx = items[0].slotIdx!; const tourId = groupTourId(items); const slotKey = `${date}|${slotIdx}`;
                        const slot = SLOTS[slotIdx];
                        const pax = items.reduce((s, b) => s + (b.pax ?? 0), 0);
                        const otherTour = items.find((b) => b.otherTourGuide)?.otherTourGuide ?? null;
                        // A private booking is given out alone; joint guests together.
                        const allWaiting = items.filter((b) => b.needsGuide);
                        const waiting = allWaiting[0]?.isPrivate ? [allWaiting[0]] : allWaiting.filter((b) => !b.isPrivate);
                        const mixed = items.length > 1 && items.some((b) => b.isPrivate);
                        const shareGuides = waiting[0]?.needsGuide ?? null;
                        // Every guest here is on an offer a guide has not answered yet.
                        const offered = !shareGuides && items.every((b) => b.status === "OFFERED");
                        const privateJob = items.length > 0 && items.every((b) => b.isPrivate);
                        const waitingPax = waiting.reduce((s, b) => s + (b.pax ?? 0), 0);
                        return (
                          <div key={key} className="op-toolbar nl-card nl-open">
                            <div className="nl-open-main">
                              <div className="nl-top"><b className="nl-time">{slot?.start}</b> <span className="nl-tour"><b>{jobTourName(tourName(tourId), privateJob)}</b></span></div>
                              <div style={{ fontSize: 12.5, color: "var(--ink-soft)", marginTop: 3 }}>
                                {L(`${items.length} booking(s) · ${pax} pax`, `${items.length} การจอง · ${pax} คน`)}{pax > CAP ? L(` ⚠️ over ${CAP} — split into separate jobs`, ` ⚠️ เกิน ${CAP} คน ควรแยกไกด์`) : ""}
                              </div>
                              <div style={{ marginTop: 5, display: "flex", flexWrap: "wrap", gap: 5 }}>
                                {items.map(bookingChip)}
                              </div>
                            </div>
                            {shareGuides ? (
                              <div className="js-needs-guide" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                                <span className="badge" title={waiting[0].groupFull ? `These guests would take the group over ${CAP} — add another guide` : "Several guides run this tour and none has these bookings yet — give them to one to balance the groups"} style={{ background: "#fdf3e7", color: "#b45309", fontSize: 12, fontWeight: 700, whiteSpace: "normal" }}>⚠ {waiting[0].groupFull ? `กลุ่มเต็ม · Group full (max ${CAP}) — ` : ""}Needs a guide{waiting[0].isPrivate ? " (ส่วนตัว)" : ""}{shareGuides.length ? ` — ${shareGuides.length} guide${shareGuides.length === 1 ? "" : "s"} on this tour` : ""}</span>
                                {shareGuides.length > 0 && <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>Give to:</span>}
                                {shareGuides.map((g) => {
                                  const kind = !!g.isPrivate || !!waiting[0].isPrivate;
                                  const full = !kind && g.pax + waitingPax > CAP; // over the cap: allowed, after a confirm
                                  const over = kind || full;
                                  return (
                                    <button key={g.guideId} className="btn sm js-give-to" data-guide={g.guideId} disabled={kind || !!placing}
                                      title={g.isPrivate ? "Private tour — locked, no other booking can join" : kind ? "A private booking needs its own guide — add a guide" : over ? `${g.guideId} has ${g.pax} — with ${waitingPax} more that is over ${CAP}. Click to give anyway` : `Give ${waitingPax} pax to ${g.guideId} (${g.pax} → ${g.pax + waitingPax})`}
                                      style={over ? { color: "var(--danger, #b3402f)", borderColor: "var(--danger, #b3402f)" } : undefined}
                                      onClick={() => placeGroup(waiting, g.guideId, g.guide, false, full ? g.pax + waitingPax : 0)}>
                                      {placing === g.guideId ? "Giving…" : <>{g.guideId} {g.guide} · {g.isPrivate ? "ส่วนตัว ล็อกแล้ว" : `${g.pax}/${CAP}`}</>}
                                    </button>
                                  );
                                })}
                                {shareGuides.length < MAX_GUIDES_PER_TOUR && (() => {
                                  const k = waiting[0].id; const pick = addPick[k] ?? "";
                                  const on = new Set(shareGuides.map((g) => g.guideId));
                                  const free = (g: { guideId: string }) => !availMap[slotKey] || availMap[slotKey].includes(g.guideId);
                                  const list = guides.filter((g) => !g.external && !on.has(g.guideId));
                                  const name = guides.find((g) => g.guideId === pick)?.displayName ?? pick;
                                  const pickedOutside = guides.some((g) => g.guideId === pick && g.external);
                                  return (
                                    <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                                      <select className="search js-add-guide" style={{ flex: "none", width: 168 }} value={pick} onChange={(e) => setAddPick((x) => ({ ...x, [k]: e.target.value }))} title={`Add one more guide to this tour (up to ${MAX_GUIDES_PER_TOUR})`}>
                                        <option value="">+ Add a guide…</option>
                                        {[...list.filter(free), ...list.filter((g) => !free(g))].map((g) => <option key={g.guideId} value={g.guideId}>{g.online ? "🟢" : "⚪"} {g.guideId} · {g.displayName}{free(g) ? "" : " — not marked free"}</option>)}
                                        {pickedOutside && <option value={pick}>{pick} · {name} (ไกด์นอก)</option>}
                                        <option value={NEW_GUIDE}>{OUTSIDE_LABEL}</option>
                                      </select>
                                      {pick === NEW_GUIDE && <OutsideGuideFields label="this tour" value={outside[k]} disabled={!!placing} onChange={(v) => setOutside((o) => ({ ...o, [k]: v }))} />}
                                      {pick && <button className="btn sm primary js-add-guide-go" disabled={!!placing || waitingPax > CAP || (pick === NEW_GUIDE && !outsideReady(outside[k]))} onClick={() => placeGroup(waiting, pick, name, true)}>{placing === pick ? "Adding…" : `Add & give ${waitingPax} pax`}</button>}
                                    </span>
                                  );
                                })()}
                              </div>
                            ) : offered ? (
                              <span className="badge js-offer-out" title="Sent to guides — nobody has accepted yet" style={{ fontSize: 12, fontWeight: 700 }}>📨 Offer sent — waiting for a guide</span>
                            ) : mixed ? (
                              <div className="js-private-mix" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                                <span className="badge" style={{ background: "#fdf3e7", color: "#b45309", fontSize: 12, fontWeight: 700, whiteSpace: "normal" }}>รอบนี้มีงานส่วนตัว ต้องแยกไกด์</span>
                                <button className="btn sm primary" onClick={() => openSplit(items)}>แยกไกด์ · Split</button>
                              </div>
                            ) : (
                              <>
                                {otherTour && <span className="badge js-other-tour" title={`${otherTour.guideId} runs ${tourName(otherTour.tourId)} at this time — not this booking's tour. Check the booking's tour, or use รวมรอบ.`} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, background: "#fff3e0", color: "#a85a00", whiteSpace: "normal" }}>⚠ No guide for this tour · {otherTour.guideId} · {otherTour.guide} runs {tourName(otherTour.tourId)}</span>}
                                <label style={{ fontSize: 12 }}>{L("Dur (h)", "นาน (ชม.)")}<input className="search" style={{ width: 56, marginLeft: 4 }} type="number" min={0} step={0.5} value={dur[key] ?? "3"} onChange={(e) => setDur((x) => ({ ...x, [key]: e.target.value }))} /></label>
                                <select className="search" style={{ flex: "none", width: 168 }} value={grpGuide[key] ?? ""} onChange={(e) => setGrpGuide((x) => ({ ...x, [key]: e.target.value }))}>
                                  <option value="">{L("Offer to all available", "ไกด์ที่ว่างทุกคน")}</option>
                                  {/* Every guide can be named: free ones first, the rest marked, so a
                                      guide agreed by phone is never missing from the list. */}
                                  {(() => {
                                    const free = (g: { guideId: string }) => !availMap[slotKey] || availMap[slotKey].includes(g.guideId);
                                    const list = guides.filter((g) => !g.external);
                                    return [...list.filter(free), ...list.filter((g) => !free(g))].map((g) => <option key={g.guideId} value={g.guideId}>{g.online ? "🟢" : "⚪"} {g.guideId} · {g.displayName}{free(g) ? "" : " — not marked free"}</option>);
                                  })()}
                                  {guides.filter((g) => g.external && g.guideId === grpGuide[key]).map((g) => <option key={g.guideId} value={g.guideId}>{g.guideId} · {g.displayName} (ไกด์นอก)</option>)}
                                  <option value={NEW_GUIDE}>{OUTSIDE_LABEL}</option>
                                </select>
                                {grpGuide[key] === NEW_GUIDE && <OutsideGuideFields label={`${SLOTS[slotIdx]?.start ?? ""} on ${date}`} value={outside[key]} onChange={(v) => setOutside((o) => ({ ...o, [key]: v }))} />}
                                {grpGuide[key]
                                  ? <>
                                      {!guides.some((g) => g.external && g.guideId === grpGuide[key]) && grpGuide[key] !== NEW_GUIDE && <button className="btn sm primary" onClick={() => offerGroup(key, items, grpGuide[key])}>{L("Offer to guide", "ส่งให้ไกด์คนนี้")}</button>}
                                      <button disabled={grpGuide[key] === NEW_GUIDE && !outsideReady(outside[key])} className="btn sm js-assign-direct" title="Put this guide on the tour now, without an offer to accept — for a job already agreed by phone or LINE" onClick={() => assignGroup(key, items, grpGuide[key])}>{pax > CAP ? L("Assign directly (over cap)", "มอบงานเลย (เกินจำนวน)") : L("Assign directly", "มอบงานเลย")}</button>
                                    </>
                                  : <button className="btn sm primary" onClick={() => offerGroup(key, items)}>{L("Offer all", "ส่งให้ทุกคน")}</button>}
                                {pax > CAP && <button className="btn sm" title="Split this over-capacity slot across several guides instead" onClick={() => openSplit(items)}>Split across guides</button>}
                                <button className="btn sm line js-join-open" title="รวมรอบ — put these guests on a tour another guide already runs (e.g. one 14:00 guest onto the 13:30 departure)" onClick={() => setJoinFor({ date, slotIdx, tourId, items })}><MergeIcon />รวมรอบ</button>
                              </>
                            )}
                            <button className="btn sm" title="Export this tour's job sheet as a PDF (Save as PDF in the print dialog)" onClick={() => openJobSheetPdf(items, (grpGuide[key] === NEW_GUIDE ? "" : grpGuide[key]))}>Job sheet PDF</button>
                            <button className="btn sm danger" title="Delete this job and its bookings" onClick={() => deleteGroup(items)}>{L("Delete", "ลบ")}</button>
                          </div>
                        );
                      });
                      })}
                    </div>
                  )}
                </div>
                </Fragment>
              );
            })
          )}
        </div>
      </section>
      )}

      {detail && (
        <div className="scrim show" onClick={(e) => { if (e.target === e.currentTarget) setDetail(null); }}>
          <div className="modal" style={{ maxWidth: 560, width: "92%" }}>
            <h3>Booking · {str(bookingRef(detail.externalRef as string, detail.confirmationCode as string)) || "—"}</h3>
            <div className="mbody">
              <div className="bk-meta">
                <span><b>Source</b> {str(detail.source)}</span>
                {detail.externalRef ? <span><b>OTA #</b> {str(detail.externalRef)}</span> : null}
                {detail.productName ? <span><b>Product</b> {str(detail.productName)}</span> : null}
              </div>
              <div className="bk-form">
                <label>Status<select value={str(detail.status) || "PENDING"} onChange={(e) => setField("status", e.target.value)}>
                  {["PENDING", "OFFERED", "ASSIGNED", "CANCELLED", "IGNORED"].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
                <label style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "end", color: detail.noShow ? "var(--danger)" : undefined, fontWeight: detail.noShow ? 700 : undefined }}>
                  <input type="checkbox" checked={!!detail.noShow} onChange={async (e) => {
                    const v = e.target.checked;
                    const r = await fetch("/api/bookings/noshow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: detail.id, noShow: v }) });
                    if (!r.ok) { setMsg("No-show not changed — try again."); return; }
                    setField("noShow", v); load();
                  }} />
                  No-show (guest didn&apos;t arrive)
                </label>
                <label className="js-booking-private" style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "end" }}>
                  <input type="checkbox" checked={!!detail.isPrivate} onChange={(e) => setField("isPrivate", e.target.checked)} />
                  ส่วนตัว · Private (ล็อก ไม่ให้ booking อื่นเข้า)
                </label>
                <label>Payment<select value={str(detail.paymentStatus) || "unpaid"} onChange={(e) => setField("paymentStatus", e.target.value)}>
                  {["unpaid", "deposit", "paid"].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
                <label>Tour<select value={str(detail.tourId)} onChange={(e) => setField("tourId", e.target.value)}>
                  <option value="">—</option>{tours.map((t) => <option key={t.id} value={t.id}>{tourPickLabel(t)}</option>)}</select></label>
                <label>Date<input type="date" value={str(detail.date)} onChange={(e) => setField("date", e.target.value)} /></label>
                <label>Slot<select value={Number(detail.slotIdx ?? 0)} onChange={(e) => setField("slotIdx", Number(e.target.value))}>
                  {SLOTS_BY_TIME.map((s) => <option key={s.idx} value={s.idx}>{s.start}</option>)}</select></label>
                <label>Pax<input type="number" min={1} value={str(detail.pax)} onChange={(e) => setField("pax", e.target.value)} /></label>
                <label>Booking #<input value={str(detail.confirmationCode)} readOnly={isDirectRef(str(detail.confirmationCode))} title={isDirectRef(str(detail.confirmationCode)) ? "A direct booking number is given once and never changes" : undefined} onChange={(e) => setField("confirmationCode", e.target.value)} /></label>
                {showStripe(detail) && <label>Stripe no.<input className="js-detail-stripe" value={str(detail.paymentRef)} onChange={(e) => setField("paymentRef", e.target.value)} /></label>}
                <label>Guest name<input value={str(detail.customerName)} onChange={(e) => setField("customerName", e.target.value)} /></label>
                <label>Nationality<input value={str(detail.nationality)} onChange={(e) => setField("nationality", e.target.value)} /></label>
                <label>Email<input value={str(detail.email)} onChange={(e) => setField("email", e.target.value)} /></label>
                <label>Phone<input value={str(detail.phone)} onChange={(e) => setField("phone", e.target.value)} /></label>
                <label className="wide">Special requests<input value={str(detail.specialRequests)} onChange={(e) => setField("specialRequests", e.target.value)} /></label>
                <label className="wide">Notes<input value={str(detail.notes)} onChange={(e) => setField("notes", e.target.value)} /></label>
              </div>
              {detail.raw ? (
                <details style={{ marginTop: 12 }}>
                  <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>Raw OTA payload</summary>
                  <pre style={{ background: "#f6f6f6", border: "1px solid var(--line,#ddd)", borderRadius: 8, padding: 10, fontSize: 11, overflow: "auto", maxHeight: 320 }}>{JSON.stringify(detail.raw, null, 2)}</pre>
                </details>
              ) : null}
            </div>
            <div className="mfoot" style={{ flexWrap: "wrap" }}>
              {detailErr && <p className="js-booking-save-error" role="alert" style={{ flexBasis: "100%", margin: 0, color: "var(--danger)", fontSize: 13, fontWeight: 600 }}>{detailErr}</p>}
              <button className="btn ghost danger" onClick={() => removeBooking(String(detail.id), `${detail.source} · ${detail.confirmationCode || detail.customerName || "—"}`)}>🗑 Delete</button>
              <button className="btn" onClick={() => setDetail(null)}>Close</button>
              <button className="btn primary" onClick={saveDetail}>Save changes</button>
            </div>
          </div>
        </div>
      )}

      {joinFor && (
        <JoinDepartureDialog date={joinFor.date} slotIdx={joinFor.slotIdx} tourId={joinFor.tourId} tourName={tourName(joinFor.tourId)}
          items={joinFor.items.map((b) => ({ id: b.id, label: bookingRef(b.externalRef, b.confirmationCode) || b.source, name: b.customerName ?? "", pax: b.pax }))}
          onClose={() => setJoinFor(null)} onJoined={() => { load(); }} />
      )}
      {splitFor && (
        <div className="scrim show" onClick={(e) => { if (e.target === e.currentTarget) setSplitFor(null); }}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div style={{ padding: "18px 20px" }}>
              <h3 style={{ margin: "0 0 4px" }}>Split across guides</h3>
              <p className="sub" style={{ margin: "0 0 14px" }}>{splitFor.date} · {SLOTS[splitFor.slotIdx]?.start} · {splitFor.items.reduce((s, b) => s + (b.pax ?? 0), 0)} pax over {splitFor.items.length} bookings. Assign each booking to a guide (max {CAP} pax each — families stay together).</p>
              <div style={{ display: "grid", gap: 6, marginBottom: 14 }}>
                {splitFor.items.map((b) => (
                  <div key={b.id} className="op-toolbar" style={{ borderRadius: 10, border: "1px solid var(--line)", alignItems: "center", gap: 8, padding: "7px 10px" }}>
                    <span style={{ flex: 1, fontSize: 13 }}><b>{bookingRef(b.externalRef, b.confirmationCode) || b.customerName || "—"}</b> · {b.pax ?? "?"} pax{b.isPrivate ? " · ส่วนตัว" : ""}</span>
                    <select className="search" style={{ flex: "none", width: 220 }} value={splitMap[b.id] ?? ""} onChange={(e) => setSplitMap((m) => ({ ...m, [b.id]: e.target.value }))}>
                      <option value="">Assign to guide…</option>
                      {guides.map((g) => <option key={g.guideId} value={g.guideId}>{g.online ? "🟢" : "⚪"} {g.guideId} · {g.displayName}</option>)}
                    </select>
                  </div>
                ))}
              </div>
              {Array.from(new Set(Object.values(splitMap).filter(Boolean))).length > 0 && (
                <div style={{ display: "grid", gap: 4, marginBottom: 6 }}>
                  {Array.from(new Set(Object.values(splitMap).filter(Boolean))).map((gid) => {
                    const p = splitPax(gid); const over = p > CAP;
                    return <div key={gid} style={{ fontSize: 12.5, fontWeight: 600, color: over ? "var(--danger)" : "var(--green)" }}>{gid}: {p} / {CAP} pax {over ? "⚠️ over cap" : "✓"}</div>;
                  })}
                </div>
              )}
            </div>
            <div className="mfoot">
              <button className="btn" onClick={() => setSplitFor(null)}>Cancel</button>
              <button className="btn primary" onClick={submitSplit}>Assign split</button>
            </div>
          </div>
        </div>
      )}
        </div>
      </div>
    </div>
  );
}

// รวมรอบ: the 🔀 crossing arrows, drawn as a line in the text colour — no emoji tile.
function MergeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.5 4.5h2.2c1.2 0 2.3.6 3 1.6l2.6 3.8c.7 1 1.8 1.6 3 1.6h2.2M1.5 11.5h2.2c1.2 0 2.3-.6 3-1.6l2.6-3.8c.7-1 1.8-1.6 3-1.6h2.2M12.5 2.5l2 2-2 2M12.5 9.5l2 2-2 2" />
    </svg>
  );
}
