"use client";

import { tourPickLabel } from "@/lib/tour-label";
import { FIXED_ITEMS } from "@/lib/guide-fixed-expenses";
import { DEFAULT_EXPENSES } from "@/lib/jobsheet";
import { signOut } from "next-auth/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useLang } from "@/components/Providers";
import GuideWelcome from "@/components/GuideWelcome";
import InstallPrompt from "@/components/InstallPrompt";
import { GuideTabs } from "@/components/GuideTabs";
import { OperatorNav } from "@/components/OperatorNav";
import AvailabilityLegend from "@/components/AvailabilityLegend";
import { availabilitySaveError, type AvailabilitySaveError } from "@/lib/availability-errors";
import { SLOTS, SLOTS_BY_TIME } from "@/lib/slots";
import { tourReminderHref } from "@/lib/tour-reminder-text";
import { guidesNeeded, SPLIT_AT } from "@/lib/capacity";
import { gcalUrl } from "@/lib/gcal";
import {
  DOW, MON, addDays, addMonths, currentSlotIdx, mkey, parseYMD,
  sameDay, todayD, uniq, weekStart, ymd,
} from "@/lib/dates";

type Role = "guide" | "operator";
type Job = { tour: string; pax: number | null; note: string | null };
type Ref = {
  guides: { guideId: string; displayName: string; phone?: string | null; state?: string; offerBlocked?: boolean }[];
  tours: { id: string; name: string; time: string; durationMin?: number | null }[];
};
type AvMap = Record<string, Record<string, Record<number, boolean[]>>>; // mkey -> gid -> day -> [10]
type AsMap = Record<string, Record<string, Record<number, Record<number, Job>>>>; // mkey -> gid -> day -> idx -> Job

const EMPTY: boolean[] = Array(SLOTS.length).fill(false);

function visibleMonths(role: Role, view: string, anchor: Date): string[] {
  if (view === "year") {
    const y = anchor.getFullYear();
    return Array.from({ length: 12 }, (_, m) => mkey(new Date(y, m, 1)));
  }
  if (role === "guide" && view === "week") {
    const ws = weekStart(anchor);
    return uniq([mkey(ws), mkey(addDays(ws, 6))]);
  }
  return [mkey(anchor)];
}

function urlB64ToUint8(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const b64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

export default function AppClient({
  role, guideId, displayName,
}: { role: Role; isAdmin?: boolean; guideId: string | null; displayName: string }) {
  const { t, lang, setLang } = useLang();
  const [view, setView] = useState<string>(role === "guide" ? "schedule" : "day");
  // Allow ?view=week deep-links (e.g. the mobile bottom-nav "Availability" tab).
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("view");
    if (v && ["schedule", "week", "month", "year", "day"].includes(v)) setView(v);
  }, []);
  const [anchor, setAnchor] = useState<Date>(() => todayD());
  const [ref, setRef] = useState<Ref | null>(null);
  const [av, setAv] = useState<AvMap>({});
  const [as, setAs] = useState<AsMap>({});
  const [clock, setClock] = useState("");
  const [changed, setChanged] = useState(false);
  const [toastMsg, setToastMsg] = useState("");
  // Celebration shown to a guide the moment they win a job offer.
  const [congrats, setCongrats] = useState<{ tourName: string; date: string; time: string; pax: number | null; meetingPoint: string | null } | null>(null);
  const [modal, setModal] = useState<
    | { kind: "assign"; gid: string; idx: number; date: string }
    | { kind: "dayedit"; date: string }
    | { kind: "newoffer" }
    | null
  >(null);
  const [q, setQ] = useState("");
  const [onlyAvail, setOnlyAvail] = useState(false);
  const [blockedDates, setBlockedDates] = useState<Set<string>>(new Set());
  const [notif, setNotif] = useState<{ unread: number; items: { id: string; message: string; kind?: string; readAt: string | null; createdAt: string }[] }>({ unread: 0, items: [] });
  const [offers, setOffers] = useState<{ id: string; tourName: string; date: string; time: string; pax: number | null; note: string | null; meetingPoint: string | null }[]>([]);
  const [schedule, setSchedule] = useState<{ date: string; slotIdx: number; time: string; tourId: string; tourName: string; pax: number | null; note: string | null; meetingPoint: string | null; durationMin: number | null; checkinState: string | null }[]>([]);
  // Finished tours that still owe an expense report. The schedule hides past tours,
  // so without this a guide had no way to see what they still owed — and the LINE
  // chase never reaches the guides who did not link LINE.
  const [expensesDue, setExpensesDue] = useState<{ date: string; slotIdx: number; time: string; tour: string; href: string }[]>([]);
  const [reportFor, setReportFor] = useState<{ date: string; slotIdx: number; tourName: string; pax: number | null } | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [lFrom, setLFrom] = useState(""); const [lTo, setLTo] = useState(""); const [lReason, setLReason] = useState("");
  const [myLeaves, setMyLeaves] = useState<{ id: string; fromDate: string; toDate: string; status: string }[]>([]);
  const [opLeaves, setOpLeaves] = useState<{ guideId: string; fromDate: string; toDate: string; status: string }[]>([]);
  const [payDue, setPayDue] = useState<{ pending: number; approved: number }>({ pending: 0, approved: 0 });
  const [rNoShow, setRNoShow] = useState("0");
  const [rLeft, setRLeft] = useState("0");
  const [rComment, setRComment] = useState("");
  const [reportBookings, setReportBookings] = useState<{ id: string; name: string; ref: string; pax: number; noShow: boolean; noShowPax?: number }[]>([]);
  const [noShowCounts, setNoShowCounts] = useState<Record<string, number>>({}); // booking id → absent pax
  // The expense report the completion carries. A tour is not finished until the guide
  // has said what it cost — or that it cost them nothing (see /api/report).
  const [rExp, setRExp] = useState<{ description: string; price: string; pax: string }[]>([]);
  const [rNoExp, setRNoExp] = useState(false);
  const [rExpNote, setRExpNote] = useState("");
  const [rBusy, setRBusy] = useState(false);
  const [profileGate, setProfileGate] = useState<{ complete: boolean; missing: string[]; lineLinked?: boolean; lineLoginEnabled?: boolean }>({ complete: true, missing: [] });
  const [alertsOn, setAlertsOn] = useState(true); // hide banner until we know
  const [installed, setInstalled] = useState(true); // home-screen install state
  const [showNotif, setShowNotif] = useState(false);
  // assign-form state lives here (not in a child) so a poll re-render never wipes it
  const [fTour, setFTour] = useState("");
  const [fPax, setFPax] = useState("");
  const [fNote, setFNote] = useState("");
  // dedicated "new job offer" form state
  const [oDate, setODate] = useState("");
  const [oSlot, setOSlot] = useState(0);
  const [oDur, setODur] = useState("3"); // tour duration in hours
  const [oGuide, setOGuide] = useState(""); // "" = all available; or a specific guideId

  const tourById = useMemo(
    () => Object.fromEntries((ref?.tours ?? []).map((x) => [x.id, x])),
    [ref],
  );

  useEffect(() => {
    fetch("/api/reference", { cache: "no-store" }).then((r) => r.json()).then(setRef).catch(() => {});
  }, []);

  const toast = useCallback((m: string) => {
    setToastMsg(m);
    window.setTimeout(() => setToastMsg(""), 2200);
  }, []);

  // ---- data loading + polling ----
  const lastSlice = useRef("");
  const load = useCallback(async () => {
    const months = visibleMonths(role, view, anchor);
    try {
      const [avRes, asRes] = await Promise.all([
        Promise.all(months.map((m) => fetch(`/api/availability?month=${m}`, { cache: "no-store" }).then((r) => r.json()))),
        Promise.all(months.map((m) => fetch(`/api/assignments?month=${m}`, { cache: "no-store" }).then((r) => r.json()))),
      ]);
      const nextAv: AvMap = {}, nextAs: AsMap = {};
      months.forEach((m, i) => { nextAv[m] = avRes[i] || {}; nextAs[m] = asRes[i] || {}; });
      const slice = JSON.stringify([nextAv, nextAs]);
      if (lastSlice.current && slice !== lastSlice.current) setChanged(true);
      lastSlice.current = slice;
      setAv((prev) => ({ ...prev, ...nextAv }));
      setAs((prev) => ({ ...prev, ...nextAs }));
      const blk = await fetch("/api/blocked", { cache: "no-store" }).then((r) => r.json()).catch(() => []);
      setBlockedDates(new Set(Array.isArray(blk) ? blk.map((x: { date: string }) => x.date) : []));
    } catch {
      /* keep last good data */
    }
  }, [role, view, anchor]);

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => { setChanged(false); load(); }, [load]);

  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setClock(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
    };
    tick();
    const id = window.setInterval(() => { loadRef.current(); tick(); }, 5000);
    return () => window.clearInterval(id);
  }, []);


  // Poll notifications — guides (date blocked, offers) and operators (a guide
  // signed up / accepted a job, an offer expired). Operators get a chime on a NEW
  // notification (e.g. a sign-up) so they can approve anytime the app is open.
  const seenNotifRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const f = () => fetch("/api/notifications", { cache: "no-store" }).then((r) => r.json()).then((d) => {
      setNotif(d);
      if (role === "operator") {
        const ids: string[] = (d.items ?? []).map((i: { id: string }) => i.id);
        if (seenNotifRef.current && ids.some((id) => !seenNotifRef.current!.has(id))) playChime();
        seenNotifRef.current = new Set(ids);
      }
    }).catch(() => {});
    f();
    const id = window.setInterval(f, 15000);
    return () => window.clearInterval(id);
  }, [role]);

  // Guide: must complete account details before setting availability.
  useEffect(() => {
    if (role !== "guide") return;
    fetch("/api/profile/status", { cache: "no-store" }).then((r) => r.json()).then(setProfileGate).catch(() => {});
  }, [role]);

  // Are home-screen alerts already on for this device? (guides + operators)
  useEffect(() => {
    if (!role) return;
    const supported = typeof window !== "undefined" && "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches
      || (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setInstalled(Boolean(standalone));
    if (!supported) { setAlertsOn(true); return; }          // can't prompt on unsupported devices
    if (Notification.permission !== "granted") { setAlertsOn(false); return; } // show the enable banner

    // Permission is granted — but that alone doesn't guarantee a live subscription
    // on the server (it can be dropped/expired, or an earlier POST failed). Re-sync
    // it on every load so "granted" can never silently mean "no push gets through".
    (async () => {
      try {
        const { key } = await fetch("/api/push/subscribe").then((r) => r.json());
        const reg = await navigator.serviceWorker.ready;
        const sub = (await reg.pushManager.getSubscription())
          || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(key) as unknown as BufferSource }));
        await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
        setAlertsOn(true);
      } catch { setAlertsOn(true); }
    })();
  }, [role]);

  async function enableAlerts() {
    try {
      if (!("Notification" in window) || !("PushManager" in window) || !("serviceWorker" in navigator)) {
        toast(t("alertsNeedInstall")); return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { toast(t("alertsDenied")); return; }
      const { key } = await fetch("/api/push/subscribe").then((r) => r.json());
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(key) as unknown as BufferSource });
      await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      setAlertsOn(true);
      toast(t("alertsOn"));
    } catch { toast(t("alertsNeedInstall")); }
  }

  // ?report=YYYY-MM-DD:slot&tour=…&pax=… — the job sheet's "File the tour report" button
  // opens the same report here, so there is one report form, not two.
  useEffect(() => {
    if (role !== "guide") return;
    const q = new URLSearchParams(window.location.search);
    const m = /^(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(q.get("report") ?? "");
    if (!m) return;
    const pax = Number(q.get("pax"));
    openReport({ date: m[1], slotIdx: Number(m[2]), tourName: q.get("tour") ?? "", pax: Number.isFinite(pax) && pax > 0 ? pax : null });
    window.history.replaceState(null, "", window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  // Guide: load their upcoming confirmed tours (schedule).
  useEffect(() => {
    if (role !== "guide") return;
    const f = () => fetch("/api/schedule", { cache: "no-store" }).then((r) => r.json()).then((d) => { setSchedule(d.items ?? []); setExpensesDue(d.expensesDue ?? []); }).catch(() => {});
    f();
    const id = window.setInterval(f, 15000);
    return () => window.clearInterval(id);
  }, [role]);

  // A short chime when a new job offer arrives (Web Audio — no asset needed).
  const audioCtxRef = useRef<AudioContext | null>(null);
  const seenOffersRef = useRef<Set<string> | null>(null);
  // Presence heartbeat — tell the server we're online while the app is open.
  useEffect(() => {
    if (!role) return;
    const ping = () => { fetch("/api/presence/ping", { method: "POST" }).catch(() => {}); };
    ping();
    const id = window.setInterval(() => { if (!document.hidden) ping(); }, 60000);
    return () => window.clearInterval(id);
  }, [role]);

  // Browsers block sound until the user interacts — unlock on the first tap.
  useEffect(() => {
    if (!role) return;
    const unlock = () => {
      try {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!audioCtxRef.current) audioCtxRef.current = new AC();
        audioCtxRef.current.resume();
      } catch { /* ignore */ }
      window.removeEventListener("pointerdown", unlock);
    };
    window.addEventListener("pointerdown", unlock);
    return () => window.removeEventListener("pointerdown", unlock);
  }, [role]);
  function playChime() {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!audioCtxRef.current) audioCtxRef.current = new AC();
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") ctx.resume();
      [0, 0.18].forEach((delay, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.type = "sine"; o.frequency.value = i === 0 ? 784 : 1047; // G5 then C6
        const start = ctx.currentTime + delay;
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
        o.start(start); o.stop(start + 0.34);
      });
    } catch { /* ignore (autoplay not unlocked yet) */ }
  }

  // Guide: poll open job offers they can Accept/Deny in-app — chime on a new one.
  const loadOffers = useCallback(() => {
    if (role !== "guide") return;
    fetch("/api/offers/mine", { cache: "no-store" }).then((r) => r.json()).then((d) => {
      const ofs = (d.offers ?? []) as { id: string; tourName: string; date: string; time: string; pax: number | null; note: string | null; meetingPoint: string | null }[];
      setOffers(ofs);
      const ids = new Set(ofs.map((o) => o.id));
      if (seenOffersRef.current && ofs.some((o) => !seenOffersRef.current!.has(o.id))) playChime();
      seenOffersRef.current = ids;
    }).catch(() => {});
  }, [role]);
  useEffect(() => {
    if (role !== "guide") return;
    loadOffers();
    const id = window.setInterval(loadOffers, 15000);
    return () => window.clearInterval(id);
  }, [role, loadOffers]);

  async function respondOffer(offerId: string, action: "accept" | "deny") {
    const r = await fetch("/api/offers/mine", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ offerId, action }) });
    const d = await r.json().catch(() => ({}));
    if (action === "accept") {
      if (r.ok) {
        const won = offers.find((o) => o.id === offerId);
        if (won) setCongrats({ tourName: won.tourName, date: won.date, time: won.time, pax: won.pax, meetingPoint: won.meetingPoint });
        else toast(t("offerAccepted"));
      } else toast(d.reason === "taken" ? t("offerTaken") : d.reason === "clash" ? t("offerClash") : d.reason === "expired" ? t("offerExpired") : t("errGeneric"));
    } else {
      toast(t("offerDenied"));
    }
    setOffers((os) => os.filter((o) => o.id !== offerId));
    loadOffers();
    await load();
  }

  // ---- accessors ----
  const getAvail = (gid: string, d: Date): boolean[] | null => av[mkey(d)]?.[gid]?.[d.getDate()] ?? null;
  const getAssign = (gid: string, d: Date): Record<number, Job> => as[mkey(d)]?.[gid]?.[d.getDate()] ?? {};

  // Slots where a guide has two tours whose time ranges OVERLAP (double-booked).
  // Uses each tour's duration so a 4h tour at 13:30 conflicts with one at 15:00.
  const conflictSlots = (gid: string, d: Date): Set<number> => {
    const asg = getAssign(gid, d);
    const iv = Object.keys(asg).map((k) => {
      const i = Number(k); const [h, m] = (SLOTS[i]?.start ?? "00:00").split(":").map(Number);
      const start = h * 60 + m; const dur = tourById[asg[i].tour]?.durationMin ?? 180;
      return { i, start, end: start + dur };
    });
    const bad = new Set<number>();
    for (let a = 0; a < iv.length; a++) for (let b = a + 1; b < iv.length; b++)
      if (iv[a].start < iv[b].end && iv[b].start < iv[a].end) { bad.add(iv[a].i); bad.add(iv[b].i); }
    return bad;
  };
  const isBlocked = (d: Date): boolean => blockedDates.has(ymd(d));

  // ---- mutations ----
  // Availability auto-saves on every tap; saveState drives the Save bar so the
  // guide always sees whether the change actually reached the server. A save that
  // fails quietly is indistinguishable from an app that forgets — which is exactly
  // how a guide lost two weeks of availability after the site changed domain.
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  // Writes that did not land, keyed by date so the Save bar can send every one of
  // them again — a week bulk edit is seven writes, and retrying only the last would
  // lose the other six just as quietly.
  const pendingWrites = useRef(new Map<string, { date: Date; slots: boolean[]; reason: AvailabilitySaveError }>());
  /** Saves one day. Returns whether it landed; `quiet` leaves the talking to the caller. */
  async function putAvail(d: Date, slots: boolean[], opts?: { quiet?: boolean }): Promise<boolean> {
    if (!profileGate.complete) { if (!opts?.quiet) toast(t("completeProfileFirst")); return false; }
    const key = ymd(d);
    setSaveState("saving");
    try {
      const res = await fetch("/api/availability", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: key, slots }),
      });
      // fetch() resolves on 4xx/5xx — without this check a refusal passes for a save.
      // It also FOLLOWS redirects, so a save answered with a bounce to a page ends up
      // reading that page's 200 as success. Treat any redirect as a lost write.
      if (res.redirected || !res.ok) {
        const body = res.redirected ? null : await res.json().catch(() => null);
        const reason: AvailabilitySaveError = res.redirected
          ? "saveFailedSignedOut"
          : availabilitySaveError(res.status, body?.error);
        pendingWrites.current.set(key, { date: d, slots, reason });
        setSaveState("error");
        if (!opts?.quiet) toast(t(reason));
        return false;
      }
      pendingWrites.current.delete(key);
      if (!opts?.quiet) await load();
      // Anything still unsaved keeps the bar red, even though this one write worked.
      setSaveState(pendingWrites.current.size ? "error" : "saved");
      return true;
    } catch {
      // The request never reached the server: offline, or an installed PWA still
      // opening from its cache against a host that no longer resolves.
      pendingWrites.current.set(key, { date: d, slots, reason: "saveFailedOffline" });
      setSaveState("error");
      if (!opts?.quiet) toast(t("saveFailedOffline"));
      return false;
    }
  }
  const toggleSlot = (d: Date, idx: number) => {
    const cur = (getAvail(guideId!, d) ?? EMPTY).slice();
    cur[idx] = !cur[idx];
    return putAvail(d, cur);
  };
  const setDayAll = (d: Date, val: boolean) => {
    const asg = getAssign(guideId!, d);
    const cur = getAvail(guideId!, d) ?? EMPTY;
    return putAvail(d, SLOTS.map((s) => (asg[s.idx] ? cur[s.idx] : val)));
  };
  async function weekBulk(val: boolean) {
    if (!profileGate.complete) { toast(t("completeProfileFirst")); return; }
    const ws = weekStart(anchor);
    // These seven writes used to be fired off without reading a single response,
    // so a week that saved nothing still reported success. They go through
    // putAvail now, and the week is only called done if every day landed.
    let failed: AvailabilitySaveError | null = null;
    for (let i = 0; i < 7; i++) {
      const d = addDays(ws, i);
      const asg = getAssign(guideId!, d);
      const cur = getAvail(guideId!, d) ?? EMPTY;
      const ok = await putAvail(d, SLOTS.map((s) => (asg[s.idx] ? cur[s.idx] : val)), { quiet: true });
      if (!ok && !failed) failed = pendingWrites.current.get(ymd(d))?.reason ?? "saveFailed";
    }
    await load();
    if (failed) { toast(t(failed)); return; }
    toast(val ? t("weekAllFree") : t("weekCleared"));
  }
  // Assigning sends the guide a 2-hour job offer (not an instant booking). The
  // tour locks in only when they accept; otherwise it returns to the operator.
  async function doAssign() {
    if (modal?.kind !== "assign") return;
    if (!fTour) { toast(t("tour")); return; }
    const r = await fetch("/api/assignments", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ guideId: modal.gid, date: modal.date, slotIdx: modal.idx, tourId: fTour, pax: fPax ? Number(fPax) : null, note: fNote.trim() || null }),
    });
    const j = await r.json().catch(() => ({}));
    setModal(null);
    if (!r.ok) { toast(j.error === "guide-unavailable" ? t("guideUnavailable") : t("errGeneric")); return; }
    await load();
    const name = ref?.guides.find((g) => g.guideId === modal.gid)?.displayName ?? modal.gid;
    toast(`${t("assignSent")} → ${name}`);
  }
  // Broadcast this slot as a job offer to every available guide (first to Accept wins).
  async function doOffer() {
    if (modal?.kind !== "assign") return;
    if (!fTour) { toast(t("tour")); return; }
    if (fPax && Number(fPax) > 50) { toast(t("offerPaxMax")); return; }
    const r = await fetch("/api/offers", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ tourId: fTour, date: modal.date, slotIdx: modal.idx, pax: fPax ? Number(fPax) : undefined, note: fNote.trim() || undefined }),
    });
    const j = await r.json().catch(() => ({}));
    setModal(null);
    if (!r.ok) { toast(t("errGeneric")); return; }
    if (!j.candidates) { toast(t("offerNoCandidates")); return; }
    toast(`${t("offerSent")}: ${j.candidates} · LINE ${j.lineSent}`);
    await load();
  }
  async function doUnassign(gid: string, idx: number, date: string) {
    await fetch("/api/assignments", {
      method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ guideId: gid, date, slotIdx: idx }),
    });
    await load();
    toast(t("slotFreed"));
    setModal(null);
  }
  function openAssign(gid: string, idx: number, date: string) {
    setFTour(ref?.tours[0]?.id ?? "");
    setFPax(""); setFNote("");
    setModal({ kind: "assign", gid, idx, date });
  }
  function openNewOffer() {
    setFTour(ref?.tours[0]?.id ?? "");
    setFPax(""); setFNote("");
    setODate(ymd(anchor)); setOSlot(0); setODur("3"); setOGuide("");
    setModal({ kind: "newoffer" });
  }
  // A guide is "off" for a whole day — and so must never appear in the assign/offer
  // flow that day — if they are inactive, offer-blocked or on approved leave. Slots
  // they blocked are busy one by one (owner, 2026-10-28): blocking the morning leaves
  // the afternoon free. Mirrors availableGuides() on the server.
  function offToday(g: { guideId: string; state?: string; offerBlocked?: boolean }, d: Date): boolean {
    if (g.state && g.state !== "ACTIVE") return true;
    if (g.offerBlocked) return true;
    return onLeave(g.guideId, ymd(d));
  }
  // How many guides are free for a date+slot (client-side preview before sending).
  // Free = not off today (see offToday) and not already assigned that slot.
  function availGuidesFor(dateStr: string, slotIdx: number) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return ref?.guides ?? [];
    const d = new Date(`${dateStr}T00:00:00`);
    if (isBlocked(d)) return [];
    return (ref?.guides ?? []).filter((g) => {
      if (offToday(g, d)) return false;
      if ((getAvail(g.guideId, d) ?? EMPTY)[slotIdx]) return false;
      const asg = getAssign(g.guideId, d);
      return !asg[slotIdx];
    });
  }
  function availCountFor(dateStr: string, slotIdx: number): number {
    return availGuidesFor(dateStr, slotIdx).length;
  }
  // "10:00–13:00" preview for the offer form (start slot + duration hours).
  function timeRange(slotIdx: number, hoursStr: string): string {
    const start = SLOTS[slotIdx]?.start ?? "";
    const hrs = Number(hoursStr);
    if (!start || !hrs || hrs <= 0) return start || "—";
    const [h, m] = start.split(":").map(Number);
    const total = h * 60 + m + Math.round(hrs * 60);
    const eh = Math.floor(total / 60) % 24, em = total % 60;
    return `${start}–${String(eh).padStart(2, "0")}:${String(em).padStart(2, "0")}`;
  }
  async function doOfferForm() {
    if (!fTour) { toast(t("tour")); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(oDate)) { toast(t("pickDate")); return; }
    if (fPax && Number(fPax) > 50) { toast(t("offerPaxMax")); return; }
    const durMin = oDur && Number(oDur) > 0 ? Math.round(Number(oDur) * 60) : undefined;
    const r = await fetch("/api/offers", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ tourId: fTour, date: oDate, slotIdx: oSlot, durationMin: durMin, pax: fPax ? Number(fPax) : undefined, note: fNote.trim() || undefined, guideId: oGuide || undefined }),
    });
    const j = await r.json().catch(() => ({}));
    setModal(null);
    if (!r.ok) { toast(t("errGeneric")); return; }
    if (!j.candidates) { toast(t("offerNoCandidates")); return; }
    toast(`${t("offerSent")}: ${j.candidates} · LINE ${j.lineSent}`);
    await load();
  }
  async function toggleBlock(d: Date) {
    const date = ymd(d);
    if (blockedDates.has(date)) {
      await fetch("/api/blocked", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ date }) });
    } else {
      const reason = window.prompt(`Block ${date} for everyone — optional reason:`) ?? undefined;
      const r = await fetch("/api/blocked", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date, reason: reason || undefined }) });
      const j = await r.json().catch(() => ({}));
      toast(j.notified ? `Blocked · ${j.notified} guide(s) notified` : "Date blocked");
    }
    await load();
  }
  async function openNotif() {
    setShowNotif(true);
    await fetch("/api/notifications", { method: "POST" });
    setNotif((n) => ({ unread: 0, items: n.items.map((i) => ({ ...i, readAt: i.readAt || new Date().toISOString() })) }));
  }
  async function clearNotif() {
    await fetch("/api/notifications", { method: "DELETE" });
    setNotif({ unread: 0, items: [] });
  }
  // Where a notification leads when tapped, so the operator can act on it from the
  // alert: an over-capacity / late booking → the Bookings inbox (to split/dispatch),
  // an offer update → Dispatch. The date in the message focuses the inbox.
  function notifHref(kind: string | undefined, message: string, createdAt?: string): string | null {
    // A guide's one-hour reminder opens that job (lib/tour-reminder-text).
    if (role === "guide") return kind === "tour-reminder" && guideId && createdAt ? tourReminderHref(guideId, message, createdAt) : null;
    const date = (message.match(/\d{4}-\d{2}-\d{2}/) || [])[0];
    if (kind === "late-booking") return `/bookings${date ? `?focus=${date}` : ""}`;
    if (kind === "offer") return "/jobs";
    return null;
  }

  // Render a notification as clean rows: bold header, plain rows, and a financial
  // sub-card for any money lines (Net guide fee highlighted). Emojis stripped.
  function notifCard(i: { id: string; message: string; kind?: string; createdAt: string }): ReactNode {
    const lines = i.message
      .replace(/[\p{Extended_Pictographic}─-╿]/gu, "") // emoji + box-drawing
      .split("\n").map((s) => s.trim()).filter(Boolean);
    const money = lines.filter((l) => l.includes("฿"));
    const text = lines.filter((l) => !l.includes("฿"));
    const head = text[0] ?? "";
    const rows = text.slice(1);
    const href = notifHref(i.kind, i.message, i.createdAt);
    const Card = (href ? "a" : "div") as "a";
    return (
      <Card key={i.id} {...(href ? { href } : {})} className={`notif-card${href ? " notif-link" : ""}`} style={href ? { cursor: "pointer", textDecoration: "none", color: "inherit", display: "block" } : undefined}>
        {head && <div className="nc-head">{head}</div>}
        {rows.map((r, n) => <div key={n} className="nc-row">{r}</div>)}
        {money.length > 0 && (
          <div className="nc-money">
            {money.map((m, n) => {
              const mt = m.match(/^(.*?)(฿\s?-?[\d,.]+)\s*$/);
              const label = (mt ? mt[1] : m).replace(/[·•\s]+$/, "").trim();
              const amount = mt ? mt[2] : "";
              const net = /net|guide fee|รับ|ค่าตอบแทน/i.test(label);
              return <div key={n} className={`nc-money-row${net ? " net" : ""}`}><span>{label}</span><span>{amount}</span></div>;
            })}
          </div>
        )}
        <div className="nc-time">{new Date(i.createdAt).toLocaleString()}</div>
        {href && <div style={{ marginTop: 6, fontSize: 12.5, fontWeight: 700, color: "var(--primary)" }}>{i.kind === "tour-reminder" ? "Open the job ›" : "Tap to open & resolve ›"}</div>}
      </Card>
    );
  }

  // ---- navigation ----
  function navBy(dir: number) {
    if (view === "schedule") return; // flat list — no period navigation
    if (role === "guide") {
      if (view === "week") setAnchor(addDays(weekStart(anchor), dir * 7));
      else if (view === "month") setAnchor(addMonths(anchor, dir));
      else setAnchor(new Date(anchor.getFullYear() + dir, 0, 1));
    } else {
      if (view === "day") setAnchor(addDays(anchor, dir));
      else if (view === "month") setAnchor(addMonths(anchor, dir));
      else setAnchor(new Date(anchor.getFullYear() + dir, 0, 1));
    }
  }
  function periodLabel() {
    if (view === "schedule") return "";
    if (role === "guide") {
      if (view === "week") {
        const ws = weekStart(anchor), we = addDays(ws, 6);
        return `${ws.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} – ${we.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
      }
      if (view === "month") return `${MON[anchor.getMonth()]} ${anchor.getFullYear()}`;
      return String(anchor.getFullYear());
    }
    if (view === "day") return anchor.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    if (view === "year") return String(anchor.getFullYear());
    return `${MON[anchor.getMonth()]} ${anchor.getFullYear()}`;
  }

  // ---- inline render helpers (plain functions → no remount on poll) ----
  function calendar(opts: { cell: (d: Date) => ReactNode; onClick: (d: Date) => void; extraClass?: string; tint?: (d: Date) => string | undefined }): ReactNode {
    const y = anchor.getFullYear(), mo = anchor.getMonth(); const today = todayD();
    const first = new Date(y, mo, 1); const lead = (first.getDay() + 6) % 7; const dim = new Date(y, mo + 1, 0).getDate();
    return (
      <div className={`cal ${opts.extraClass || ""}`}>
        <div className="dow">{DOW.map((x) => <span key={x}>{x}</span>)}</div>
        <div className="grid">
          {Array.from({ length: lead }, (_, i) => <div key={`o${i}`} className="cell-day out" />)}
          {Array.from({ length: dim }, (_, k) => {
            const dn = k + 1; const d = new Date(y, mo, dn); const isT = sameDay(d, today); const bg = opts.tint?.(d);
            return (
              <div key={dn} className={`cell-day${isT ? " today" : ""}`} style={bg ? { background: bg } : undefined} onClick={() => opts.onClick(d)}>
                {opts.cell(d)}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // A guide asks the office to cancel (owner rule, 30 Nov 2026) — the tour stays theirs.
  async function cancelTour(s: { date: string; slotIdx: number; tourName: string }) {
    const reason = window.prompt(t("cancelReasonPrompt"));
    if (reason === null) return; // dismissed
    if (reason.trim().length < 3) { toast(t("cancelReasonRequired")); return; }
    const r = await fetch("/api/schedule", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: s.date, slotIdx: s.slotIdx, reason: reason.trim() }) });
    if (!r.ok) { toast(t("errGeneric")); return; }
    toast(t("tourCancelled"));
    await load();
  }
  // Capture GPS (best-effort) and record a lifecycle check-in for a tour.
  async function doCheckin(s: { date: string; slotIdx: number }, type: "ARRIVE" | "START" | "END" | "COMPLETE") {
    const refresh = () => fetch("/api/schedule", { cache: "no-store" }).then((r) => r.json()).then((d) => { setSchedule(d.items ?? []); setExpensesDue(d.expensesDue ?? []); }).catch(() => {});
    const post = (lat?: number, lng?: number, accuracyM?: number) =>
      fetch("/api/checkin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: s.date, slotIdx: s.slotIdx, type, lat, lng, accuracyM }) })
        .then((r) => r.ok ? refresh() : toast(t("errGeneric")));
    if (typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (p) => post(p.coords.latitude, p.coords.longitude, Math.round(p.coords.accuracy)),
        () => post(), { enableHighAccuracy: true, timeout: 8000 },
      );
    } else { await post(); }
  }
  // Check in → start → check out (with GPS) → the report (COMPLETE, with the expenses).
  const CHECK_NEXT: Record<string, { type: "ARRIVE" | "START" | "END" | "COMPLETE"; label: string } | null> = {
    none: { type: "ARRIVE", label: t("checkIn") },
    ARRIVE: { type: "START", label: t("startTour") },
    START: { type: "END", label: t("checkOut") },
    END: { type: "COMPLETE", label: t("fileReport") },
    COMPLETE: null,
  };
  // Check-in opens 45 min before the tour (prevents starting/completing days early).
  // Keep in step with lib/guide-lifecycle.CHECKIN_OPENS_BEFORE_MS, or the button
  // shows before the server will accept it.
  const tourStartMs = (date: string, time: string) => {
    const [y, mo, d] = date.split("-").map(Number); const [h, m] = (time || "00:00").split(":").map(Number);
    return Date.UTC(y, mo - 1, d, h, m) - 7 * 3600 * 1000;
  };
  const checkInOpen = (date: string, time: string) => Date.now() >= tourStartMs(date, time) - 45 * 60 * 1000;
  // Whether to show the lifecycle action: ARRIVE is time-gated; once started, always.
  const showAction = (s: { date: string; time: string; checkinState: string | null }, next: { type: string } | null) =>
    !!next && (next.type !== "ARRIVE" || checkInOpen(s.date, s.time));
  // A line counts only once it names something AND carries an amount — the same rule
  // the server applies (lib/guide-expenses.isReportedLine), so the button and the
  // server can never disagree about whether the report has been given.
  const expenseLines = rExp
    .map((e) => ({ description: e.description.trim(), price: e.price.trim() === "" ? null : Number(e.price), pax: e.pax.trim() === "" ? null : Number(e.pax) }))
    .filter((e) => e.description !== "" && (e.price ?? 0) * (e.pax ?? 0) > 0);
  const expenseTotal = expenseLines.reduce((sum, e) => sum + (e.price ?? 0) * (e.pax ?? 0), 0);
  const expenseDeclared = rNoExp || expenseLines.length > 0;
  const setExp = (i: number, patch: Partial<{ description: string; price: string; pax: string }>) =>
    setRExp((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  function openReport(s: { date: string; slotIdx: number; tourName: string; pax: number | null }) {
    setRNoShow("0"); setRLeft("0"); setRComment(""); setReportBookings([]); setNoShowCounts({});
    // The three fixed items (owner 2026-11-15, lib/guide-fixed-expenses): Water / Bus / Ferry
    // (Inc. Guide), quantity prefilled with the group plus the guide. 0 / empty = not used.
    setRExp(FIXED_ITEMS.map((f) => ({ description: f.description, price: String(DEFAULT_EXPENSES.find((d) => d.description === f.description)?.price ?? ""), pax: s.pax != null ? String(s.pax + 1) : "" })));
    setRNoExp(false); setRExpNote(""); setRBusy(false);
    setReportFor(s);
    fetch(`/api/report?date=${s.date}&slotIdx=${s.slotIdx}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { const bs = d?.bookings ?? []; setReportBookings(bs); setNoShowCounts(Object.fromEntries(bs.map((b: { id: string; pax: number; noShow: boolean; noShowPax?: number }) => [b.id, b.noShowPax ?? (b.noShow ? b.pax : 0)]))); })
      .catch(() => {});
  }
  async function submitReport() {
    if (!reportFor || rBusy) return;
    if (!expenseDeclared) { toast(t("expensesRequired")); return; }
    setRBusy(true);
    try {
      const r = await fetch("/api/report", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ date: reportFor.date, slotIdx: reportFor.slotIdx, bookedPax: reportFor.pax ?? undefined, noShow: Number(rNoShow) || 0, leftEarly: Number(rLeft) || 0, comments: rComment.trim() || undefined, ...(reportBookings.length ? { noShowCounts: reportBookings.map((b) => ({ id: b.id, pax: noShowCounts[b.id] ?? 0 })) } : {}), expenses: rNoExp ? [] : expenseLines, noExpenses: rNoExp, expensesNote: rExpNote.trim() || undefined }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) { toast(d?.error === "expenses-required" ? t("expensesRequired") : t("errGeneric")); return; }
      setReportFor(null);
      // The tour completed either way; the expense write is reported separately so a
      // guide is never told "submitted" when their reimbursement did not save.
      toast(d?.expenses === "failed" ? t("expensesSaveFailed") : d?.expenses === "not-accepted" ? t("expensesNotAccepted") : t("reportSubmitted"));
      fetch("/api/schedule", { cache: "no-store" }).then((x) => x.json()).then((d2) => { setSchedule(d2.items ?? []); setExpensesDue(d2.expensesDue ?? []); });
    } catch { toast(t("errGeneric")); }
    finally { setRBusy(false); }
  }

  const loadLeaves = useCallback(() => {
    if (role !== "guide") return;
    fetch("/api/leave", { cache: "no-store" }).then((r) => r.json()).then((d) => setMyLeaves(d.leaves ?? [])).catch(() => {});
  }, [role]);
  useEffect(() => { loadLeaves(); }, [loadLeaves]);
  useEffect(() => {
    if (role !== "operator") return;
    fetch("/api/leave?view=ops", { cache: "no-store" }).then((r) => r.json()).then((d) => setOpLeaves((d.leaves ?? []).filter((l: { status: string }) => l.status === "APPROVED"))).catch(() => {});
  }, [role]);
  useEffect(() => {
    if (role !== "guide") return;
    fetch("/api/pay", { cache: "no-store" }).then((r) => r.json()).then((d) => setPayDue({ pending: d.totals?.pending ?? 0, approved: d.totals?.approved ?? 0 })).catch(() => {});
  }, [role]);
  const onLeave = (gid: string, dateStr: string) => opLeaves.some((l) => l.guideId === gid && l.fromDate <= dateStr && l.toDate >= dateStr);
  async function submitLeave() {
    if (!lFrom || !lTo) { toast(t("pickDates")); return; }
    const r = await fetch("/api/leave", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fromDate: lFrom, toDate: lTo, reason: lReason.trim() || undefined }) });
    if (r.ok) { setLeaveOpen(false); setLFrom(""); setLTo(""); setLReason(""); toast(t("leaveRequested")); loadLeaves(); }
    else toast(t("errGeneric"));
  }

  // The 7:30 AM answer — the imminent tour, front and centre.
  // Home, top: who and when — one line (guide home, owner 2026-10-16 "simpler").
  function guideHero(): ReactNode {
    const now = new Date(Date.now() + 7 * 3600 * 1000);
    const hr = now.getUTCHours();
    const greet = hr < 12 ? t("greetMorning") : hr < 18 ? t("greetAfternoon") : t("greetEvening");
    const first = (displayName || "").trim().split(" ")[0] || displayName;
    // Bangkok's date, asked for by name: `now` is already moved seven hours, and formatting it in
    // a Bangkok phone's own time moved it again — from 17:00 Home showed tomorrow's date.
    const dateLabel = new Date().toLocaleDateString(lang === "th" ? "th-TH" : "en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Bangkok" });
    return (
      <section className="guide-hero gh-slim">
        <h2>{greet}{first ? `, ${first}` : ""}</h2>
        {/* The server and the browser format a short date slightly differently ("Fri 16 Oct" /
            "Fri, 16 Oct"); the browser's wins without a hydration error. */}
        <span className="gh-date" suppressHydrationWarning>{dateLabel}</span>
      </section>
    );
  }

  // Home: everything the guide still has to do, one line each — expenses to report, the
  // phone set-up, LINE and their details. Done items disappear; nothing to do, no card.
  function guideTodo(): ReactNode {
    const fmtD = (x: string) => new Date(`${x}T00:00:00`).toLocaleDateString(lang === "th" ? "th-TH" : "en-GB", { weekday: "short", day: "numeric", month: "short" });
    const rows: ReactNode[] = [];
    for (const e of expensesDue.slice(0, 4)) rows.push(
      <a key={`e${e.date}|${e.slotIdx}`} className="todo-row js-todo-expenses" href={e.href}><span className="todo-dot bad" /><span className="todo-txt">{t("todoExpenses")} · {fmtD(e.date)}<small>{e.tour}</small></span><span className="todo-go">{t("expDueAction")} ›</span></a>);
    if (expensesDue.length > 4) rows.push(<div key="emore" className="todo-more">{t("expDueMore").replace("{n}", String(expensesDue.length - 4))}</div>);
    if (!profileGate.complete) rows.push(
      <a key="profile" className="todo-row js-todo-profile" href="/profile" title={profileGate.missing.join(", ")}><span className="todo-dot warn" /><span className="todo-txt">{t("todoProfile")}{profileGate.missing.length ? ` · ${t("todoMissing").replace("{n}", String(profileGate.missing.length))}` : ""}</span><span className="todo-go">{t("todoOpen")} ›</span></a>);
    if (!alertsOn) rows.push(
      <button key="alerts" type="button" className="todo-row js-todo-alerts" onClick={enableAlerts}><span className="todo-dot warn" /><span className="todo-txt">{t("alertsTitle")}</span><span className="todo-go">{t("alertsEnable")} ›</span></button>);
    if (profileGate.lineLoginEnabled && profileGate.lineLinked === false) rows.push(
      <a key="line" className="todo-row js-todo-line" href="/api/line/login/start"><span className="todo-dot warn" /><span className="todo-txt">{t("lineCardTitle")}</span><span className="todo-go">{t("todoLine")} ›</span></a>);
    if (!rows.length) return null;
    return (
      <section className="todo-card" aria-label={t("todoTitle")}>
        <div className="todo-head">{t("todoTitle")} · {rows.filter((r) => (r as { key?: string }).key !== "emore").length}</div>
        {rows}
      </section>
    );
  }

  function nextTourHero(): ReactNode {
    const s = schedule.find((x) => x.checkinState !== "COMPLETE");
    if (!s) return null;
    const [y, mo, d] = s.date.split("-").map(Number);
    const [h, m] = (s.time || "00:00").split(":").map(Number);
    const startMs = Date.UTC(y, mo - 1, d, h, m) - 7 * 3600 * 1000;
    const diff = startMs - Date.now();
    let when: string;
    if (s.checkinState === "START") when = t("inProgress");
    else if (diff <= 0) when = t("startingNow");
    else { const mins = Math.round(diff / 60000); when = mins < 60 ? t("startsIn").replace("{x}", `${mins}m`) : t("startsIn").replace("{x}", `${Math.floor(mins / 60)}h ${mins % 60}m`); }
    const next = CHECK_NEXT[s.checkinState ?? "none"];
    const fmt = (x: string) => new Date(`${x}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
    return (
      <section className="nexttour">
        <div className="nt-kicker">{t("nextTour")} · {when}</div>
        <h2>{s.tourName}</h2>
        <div className="nt-meta">🕐 {fmt(s.date)} · {s.time}{s.pax != null ? ` · 👥 ${s.pax} ${t("guests")}` : ""}</div>
        {s.meetingPoint && <div className="nt-meet">📍 {s.meetingPoint} <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.meetingPoint)}`} target="_blank" rel="noreferrer">{t("openMap")}</a></div>}
        <div className="nt-meet"><a href={gcalUrl({ title: `Folkpaths — ${s.tourName}`, date: s.date, slotIdx: s.slotIdx, durationMin: s.durationMin, location: s.meetingPoint ?? undefined, details: `${s.pax != null ? `${s.pax} pax · ` : ""}Folkpaths tour` })} target="_blank" rel="noreferrer">{t("addToCalendar")}</a></div>
        {showAction(s, next) && next && <button className="btn primary nt-action" onClick={() => next.type === "COMPLETE" ? openReport(s) : doCheckin(s, next.type)}>{next.label}</button>}
        {next && next.type === "ARRIVE" && !checkInOpen(s.date, s.time) && <div className="nt-locked">🔒 {t("checkInOpens")} {s.time}</div>}
      </section>
    );
  }

  // My tours: one line each — date, time, tour, guests, where it stands; tap opens the job
  // sheet (map, calendar and the next-step button live there and on the Next card).
  function guideSchedule(): ReactNode {
    const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
    return (
      <>
        <div className="panel-head"><h2>{t("myTours")}</h2></div>
        <div className="sched-list">
          {schedule.length === 0 ? <div className="op-empty">{t("noUpcoming")}</div> : schedule.map((s, i) => (
            <div key={i} className="sched-row">
              <a className="sched-link" href={`/job-sheet?guideId=${guideId}&date=${s.date}&slotIdx=${s.slotIdx}`}>
                <span className="sched-when"><b>{fmt(s.date)}</b><span>{s.time}</span></span>
                <span className="sched-mid"><b>{s.tourName}</b><small>{s.pax != null ? `${s.pax} ${t("guests")}` : ""}{s.note ? ` · ${s.note}` : ""}</small></span>
                {s.checkinState && <span className="sched-state">{s.checkinState === "ARRIVE" ? `✓ ${t("checkedIn")}` : s.checkinState === "START" ? `● ${t("inProgress")}` : s.checkinState === "END" ? `✓ ${t("checkedOut")}` : `✓ ${t("tourDone")}`}</span>}
                <span className="sched-go" aria-hidden="true">›</span>
              </a>
              {!s.checkinState && <button className="sched-cancel" onClick={() => cancelTour(s)}>{t("cancelTour")}</button>}
            </div>
          ))}
        </div>
      </>
    );
  }
  function guideWeek(): ReactNode {
    const gid = guideId!; const ws = weekStart(anchor); const today = todayD(); const nowIdx = currentSlotIdx();
    return (
      <>
        <div className="panel-head">
          <h2>{t("myWeek")}</h2><span className="hint">{t("weekHint")}</span>
          <div className="head-tools">
            <button className="btn sm" onClick={() => weekBulk(true)}>{t("busyWeek")}</button>
            <button className="btn sm ghost" onClick={() => weekBulk(false)}>{t("clearWeek")}</button>
            <button className="btn sm" onClick={() => setLeaveOpen(true)}>{t("requestLeave")}</button>
          </div>
        </div>
        <AvailabilityLegend />
        <div className="weekwrap">
          {Array.from({ length: 7 }, (_, i) => {
            const d = addDays(ws, i); const avd = getAvail(gid, d) ?? EMPTY; const asg = getAssign(gid, d); const isToday = sameDay(d, today); const blocked = isBlocked(d);
            return (
              <div className="weekrow" key={i}>
                <div className={`daylab ${isToday ? "today" : ""}`}>
                  <b>{DOW[i]}</b><small>{d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</small>
                </div>
                <div className="pills">
                  {blocked ? <span className="pill blocked">🚫 {t("blocked")}</span> : (<>
                    {SLOTS_BY_TIME.map((s) => {
                      const a = asg[s.idx];
                      if (a) return <a key={s.idx} className="pill assigned" title={t("jobSheet")} href={`/job-sheet?guideId=${guideId}&date=${ymd(d)}&slotIdx=${s.idx}`}>🔒 {a.tour} 📄</a>;
                      const busy = !!avd[s.idx]; const nm = isToday && s.idx === nowIdx ? " now" : "";
                      return <button type="button" key={s.idx} aria-pressed={busy} className={`pill ${busy ? "busy" : ""}${nm}`} onClick={() => toggleSlot(d, s.idx)}>{s.start}</button>;
                    })}
                  </>)}
                </div>
                {!blocked && <button type="button" className="allbtn" onClick={() => {
                  const asg2 = getAssign(gid, d); const cur = getAvail(gid, d) ?? EMPTY;
                  // toggle day-off: if any slot is still free, mark the whole day busy; else clear
                  setDayAll(d, SLOTS.some((s) => !asg2[s.idx] && !cur[s.idx]));
                }}>{t("dayOff")}</button>}
              </div>
            );
          })}
        </div>
        <div className="savebar">
          <span className={`savebar-status${saveState === "error" ? " err" : ""}`}>
            {saveState === "saving" ? t("saving") : saveState === "error" ? t("notSaved") : `${t("allSaved")} ✓`}
          </span>
          <button className="btn primary" disabled={saveState === "saving"}
            onClick={async () => {
              // Every tap saves itself, so this button exists to send failed writes
              // again and to re-check against the server — never to report a save
              // that did not happen.
              const pending = [...pendingWrites.current.values()];
              if (pending.length) {
                setSaveState("saving");
                for (const w of pending) await putAvail(w.date, w.slots, { quiet: true });
                await load();
                const stuck = pendingWrites.current.values().next().value;
                // Set this here rather than trusting the loop: putAvail returns early
                // when the profile gate is shut, and a saveState left on "saving"
                // disables this button for good.
                setSaveState(stuck ? "error" : "saved");
                toast(stuck ? t(stuck.reason) : t("allSaved"));
                return;
              }
              setSaveState("saving");
              await load();
              setSaveState("saved");
              toast(t("allSaved"));
            }}>
            {saveState === "error" ? t("retry") : t("saveChanges")}
          </button>
        </div>
      </>
    );
  }

  function guideMonth(): ReactNode {
    const gid = guideId!;
    return (
      <>
        <div className="panel-head"><h2>{t("myMonth")}</h2><span className="hint">{t("monthHint")}</span></div>
        <AvailabilityLegend />
        {calendar({
          onClick: (d) => { if (!isBlocked(d)) setModal({ kind: "dayedit", date: ymd(d) }); },
          tint: (d) => (isBlocked(d) ? "repeating-linear-gradient(45deg,#fbe6e2,#fbe6e2 5px,#f5d5cf 5px,#f5d5cf 10px)" : undefined),
          cell: (d) => {
            if (isBlocked(d)) return <><div className="dn">{d.getDate()}</div><div className="blk" style={{ marginTop: "auto" }}>🚫 {t("blocked")}</div></>;
            const avd = getAvail(gid, d) ?? EMPTY; const asg = getAssign(gid, d);
            const busyN = SLOTS.filter((s) => avd[s.idx] && !asg[s.idx]).length; const na = Object.keys(asg).length;
            const dayOff = busyN === SLOTS.length && na === 0; // whole day blocked off
            return (
              <>
                <div className="dn">{d.getDate()}</div>
                {dayOff ? (
                  <div className="dayoff-block">{t("dayOff")}</div>
                ) : (
                  <>
                    <div className="fillbar"><i style={{ width: `${(busyN / SLOTS.length) * 100}%`, background: "#e07a6b" }} /></div>
                    <div className="meta"><span style={busyN ? { color: "#b23b2e", fontWeight: 700 } : undefined}>{busyN ? `${busyN} ${t("busy").toLowerCase()}` : "—"}</span>{na ? <span className="asg">{na}</span> : null}</div>
                  </>
                )}
              </>
            );
          },
        })}
      </>
    );
  }

  function guideYear(): ReactNode {
    const gid = guideId!; const y = anchor.getFullYear(); const today = todayD();
    return (
      <>
        <div className="panel-head"><h2>{t("myYear")}</h2><span className="hint">{t("yearHint")}</span></div>
        <div className="year">
          {Array.from({ length: 12 }, (_, mo) => {
            const first = new Date(y, mo, 1); const lead = (first.getDay() + 6) % 7; const dim = new Date(y, mo + 1, 0).getDate();
            return (
              <div className="ymini" key={mo} onClick={() => { setAnchor(new Date(y, mo, 1)); setView("month"); }}>
                <h4>{MON[mo]}</h4>
                <div className="ygrid">
                  {Array.from({ length: lead }, (_, i) => <span key={`o${i}`} className="yd out" />)}
                  {Array.from({ length: dim }, (_, k) => {
                    const dn = k + 1; const d = new Date(y, mo, dn);
                    const avd = getAvail(gid, d) ?? EMPTY; const asg = getAssign(gid, d);
                    const busyN = SLOTS.filter((s) => avd[s.idx] && !asg[s.idx]).length; const na = Object.keys(asg).length;
                    let bg = "var(--grey-bg)";
                    if (na) bg = "var(--assign)"; else if (busyN) bg = `rgba(178,59,46,${0.2 + 0.6 * busyN / SLOTS.length})`;
                    return <span key={dn} className="yd" style={{ background: bg, boxShadow: sameDay(d, today) ? "0 0 0 1.5px var(--accent)" : undefined }} />;
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </>
    );
  }

  function opDay(): ReactNode {
    const d = anchor; const nowIdx = currentSlotIdx(); const isToday = sameDay(d, todayD()); const guides = ref?.guides ?? []; const blocked = isBlocked(d);
    // Count GUIDES (not slots) for the day:
    //   available = actually offerable today (not off — see offToday) with ≥1 open slot ·
    //   assigned = has a job · busy = some slots busy but not the whole day ·
    //   day off = whole day blocked.
    let availGuides = 0, assignGuides = 0, busyGuides = 0, dayOffGuides = 0, conflictTot = 0;
    for (const g of guides) {
      const avd = getAvail(g.guideId, d) ?? EMPTY; const asg = getAssign(g.guideId, d);
      let busySlots = 0, free = 0;
      for (let i = 0; i < SLOTS.length; i++) { if (asg[i]) continue; if (avd[i]) busySlots++; else free++; }
      const assignedN = Object.keys(asg).length;
      const dayOff = busySlots === SLOTS.length && assignedN === 0; // whole day blocked → day off
      // "Available" means genuinely offerable: at least one free slot, and not on leave
      // or inactive/blocked. Blocking some slots leaves the others free.
      if (!blocked && !offToday(g, d) && free > 0) availGuides++;
      if (assignedN > 0) assignGuides++;
      if (busySlots > 0 && !dayOff) busyGuides++;
      if (dayOff) dayOffGuides++;
      if (conflictSlots(g.guideId, d).size) conflictTot++;
    }
    // Guides who blocked their own time that day (marked ≥1 slot busy) — surfaced so
    // the operator can see who's out at a glance and call them in one tap.
    const blockedList = guides
      .map((g) => {
        const avd = getAvail(g.guideId, d) ?? EMPTY; const asg = getAssign(g.guideId, d);
        const busyIdxs: number[] = [];
        for (const { idx: i } of SLOTS_BY_TIME) { if (asg[i]) continue; if (avd[i]) busyIdxs.push(i); }
        const dayOff = busyIdxs.length === SLOTS.length && Object.keys(asg).length === 0;
        return { g, busyIdxs, dayOff };
      })
      .filter((x) => x.busyIdxs.length > 0);
    const ql = q.toLowerCase();
    const rows = guides.filter((g) => {
      if (ql && !g.displayName.toLowerCase().includes(ql) && !g.guideId.toLowerCase().includes(ql)) return false;
      if (onlyAvail) {
        const avd = getAvail(g.guideId, d) ?? EMPTY; // "only with busy"
        if (!avd.some(Boolean)) return false;
      }
      return true;
    });
    return (
      <>
        <div className="panel-head"><h2>{t("rosterDay")}</h2>
          <span className="hint">{d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
          <div className="head-tools">
            <button className="btn sm primary" onClick={openNewOffer}>➕ {t("newOffer")}</button>
            <button className={`btn sm ${blocked ? "" : "danger"}`} onClick={() => toggleBlock(d)}>{blocked ? t("unblockDay") : t("blockDay")}</button>
          </div>
        </div>
        {blocked && <div className="blockbanner">🚫 {t("dayBlocked")}</div>}
        <div className="op-toolbar">
          <div className="stat g"><b>{availGuides}</b><span>{t("guidesAvailable")}</span></div>
          <div className="stat a"><b>{assignGuides}</b><span>{t("assigned")}</span></div>
          <div className="stat"><b>{busyGuides}</b><span>{t("busy")}</span></div>
          <div className="stat"><b>{dayOffGuides}</b><span>{t("dayOff")}</span></div>
          {conflictTot > 0 && <div className="stat c"><b>⚠ {conflictTot}</b><span>{t("conflicts")}</span></div>}
          <input className="search" placeholder={t("searchGuide")} value={q} onChange={(e) => setQ(e.target.value)} />
          <label style={{ fontSize: 12.5, fontWeight: 600, display: "flex", gap: 5, alignItems: "center" }}>
            <input type="checkbox" checked={onlyAvail} onChange={(e) => setOnlyAvail(e.target.checked)} /> {t("onlyAvail")}
          </label>
          <div className="legend">
            <span><i className="lg" />{t("legendFree")}</span>
            <span><i className="lo" />{t("legendOccupied")}</span>
            <span><i className="la" />{t("legendAssigned")}</span>
          </div>
        </div>
        {!blocked && blockedList.length > 0 && (
          <div className="blocked-strip">
            <div className="bs-head">{t("blockedTheirTime")} · {blockedList.length}</div>
            {blockedList.map(({ g, busyIdxs, dayOff }) => {
              const when = dayOff ? t("dayOff") : busyIdxs.map((i) => SLOTS[i].start).join(", ");
              const phone = (g.phone || "").trim();
              return (
                <div className="bs-row" key={g.guideId}>
                  <span className="bs-who"><b>{g.displayName}</b> <span className="bs-gid">{g.guideId}</span>
                    <span className={`bs-when${dayOff ? " off" : ""}`}>{when}</span>
                  </span>
                  {phone
                    ? <a className="btn sm primary" href={`tel:${phone.replace(/\s+/g, "")}`}>{t("callGuide")}</a>
                    : <span className="bs-nophone">{t("noPhoneOnFile")}</span>}
                </div>
              );
            })}
          </div>
        )}
        <div className="grid-scroll">
          {rows.length ? (
            <table className="grid">
              <thead>
                <tr><th className="gname">Guide</th>{SLOTS_BY_TIME.map((s) => <th key={s.idx} className={isToday && s.idx === nowIdx ? "now" : ""}>{s.start}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((g) => {
                  const avd = getAvail(g.guideId, d) ?? EMPTY; const asg = getAssign(g.guideId, d);
                  const conf = conflictSlots(g.guideId, d);
                  const leave = onLeave(g.guideId, ymd(d));
                  const off = offToday(g, d); // off the whole day → free slots aren't assignable either
                  return (
                    <tr key={g.guideId}>
                      <td className="gname"><span className="gid">{g.guideId}</span>{g.displayName}{leave && <span className="leave-badge">{t("onLeave")}</span>}</td>
                      {SLOTS_BY_TIME.map((s) => {
                        const a = asg[s.idx]; const nm = isToday && s.idx === nowIdx ? " now" : "";
                        if (a) { const c = conf.has(s.idx); return <td key={s.idx} className={`cell assigned${c ? " conflict" : ""}${nm}`} title={c ? t("conflictWarn") : (tourById[a.tour]?.name || a.tour)} onClick={() => { if (!blocked) openAssign(g.guideId, s.idx, ymd(d)); }}><span className="ttag">{c ? "⚠ " : ""}{a.tour}</span></td>; }
                        if (leave) return <td key={s.idx} className={`cell leave${nm}`} title={t("onLeave")} />;
                        if (avd[s.idx]) return <td key={s.idx} className={`cell busy${nm}`} title={t("busy")} />;
                        // Guide is off for the whole day (on leave, offer-blocked or inactive):
                        // their remaining free slots must not be assignable either.
                        if (off) return <td key={s.idx} className={`cell off${nm}`} title={t("offToday")} />;
                        return <td key={s.idx} className={`cell on${nm}`} title="Available — click to assign" onClick={() => { if (!blocked) openAssign(g.guideId, s.idx, ymd(d)); }} />;
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : <div className="op-empty">{t("noGuides")}</div>}
        </div>
      </>
    );
  }

  function opMonth(): ReactNode {
    const guides = ref?.guides ?? [];
    return (
      <>
        <div className="panel-head"><h2>{t("capacityMonth")}</h2><span className="hint">{t("capacityHint")}</span></div>
        {calendar({
          extraClass: "heat",
          tint: (d) => {
            if (isBlocked(d)) return "repeating-linear-gradient(45deg,#fbe6e2,#fbe6e2 5px,#f5d5cf 5px,#f5d5cf 10px)";
            let g = 0;
            for (const x of guides) { const avd = getAvail(x.guideId, d) ?? EMPTY; const asg = getAssign(x.guideId, d); if (SLOTS.some((s) => !avd[s.idx] && !asg[s.idx])) g++; }
            return g ? `rgba(31,157,87,${0.08 + 0.5 * Math.min(g, 15) / 15})` : undefined;
          },
          onClick: (d) => { setAnchor(d); setView("day"); },
          cell: (d) => {
            let g = 0, a = 0;
            for (const x of guides) {
              const avd = getAvail(x.guideId, d) ?? EMPTY; const asg = getAssign(x.guideId, d);
              if (SLOTS.some((s) => !avd[s.idx] && !asg[s.idx])) g++; a += Object.keys(asg).length;
            }
            return (
              <>
                <div className="dn">{d.getDate()}</div>
                <div className="heatval" style={{ color: g ? "var(--green)" : "var(--grey)" }}>{g || "—"}<small>{g ? t("guides") : ""}</small></div>
                {a ? <div className="meta"><span className="asg">{a}🔒</span></div> : null}
              </>
            );
          },
        })}
      </>
    );
  }

  // ============ OPERATOR: YEAR (12-month overview, next-year planning) ============
  function opYear(): ReactNode {
    const y = anchor.getFullYear();
    const guides = ref?.guides ?? [];
    return (
      <>
        <div className="panel-head"><h2>{t("capacityMonth")} · {y}</h2><span className="hint">{t("capacityHint")}</span></div>
        <div className="year">
          {Array.from({ length: 12 }, (_, mo) => {
            const mk = mkey(new Date(y, mo, 1));
            const avMonth = av[mk] || {}; const asMonth = as[mk] || {};
            let guidesOff = 0, assignedTot = 0;
            for (const g of guides) {
              const days = avMonth[g.guideId] || {};
              if (Object.values(days).some((arr) => arr.some(Boolean))) guidesOff++; // marked busy / day off
              const ad = asMonth[g.guideId] || {};
              for (const day of Object.values(ad)) assignedTot += Object.keys(day).length;
            }
            return (
              <div className="ymini" key={mo} onClick={() => { setAnchor(new Date(y, mo, 1)); setView("month"); }}>
                <h4>{MON[mo]}</h4>
                <div className="heatval" style={{ textAlign: "center", color: guidesOff ? "#b23b2e" : "var(--grey)" }}>
                  {guidesOff || "—"}<small>{guidesOff ? t("busy").toLowerCase() : ""}</small>
                </div>
                {assignedTot ? <div className="meta" style={{ justifyContent: "center" }}><span className="asg">{assignedTot}🔒</span></div> : null}
              </div>
            );
          })}
        </div>
      </>
    );
  }

  function modalBody(): ReactNode {
    if (!modal) return null;
    if (modal.kind === "dayedit") {
      const gid = guideId!; const d = parseYMD(modal.date);
      const avd = getAvail(gid, d) ?? EMPTY; const asg = getAssign(gid, d);
      return (
        <>
          <h3>{d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</h3>
          <div className="mctx">{t("dayEditHint")}</div>
          <div className="mbody"><div className="dayedit">
            {SLOTS_BY_TIME.map((s) => {
              const a = asg[s.idx];
              if (a) return <span key={s.idx} className="pill assigned">🔒 {s.start} · {a.tour}</span>;
              return <span key={s.idx} className={`pill ${avd[s.idx] ? "busy" : ""}`} onClick={() => toggleSlot(d, s.idx)}>{s.label}</span>;
            })}
          </div></div>
          <div className="mfoot">
            <button className="btn ghost" onClick={() => setDayAll(d, false)}>{t("clearDay")}</button>
            <button className="btn danger" onClick={() => setDayAll(d, true)}>{t("dayOff")}</button>
            <button className="btn dark" onClick={() => setModal(null)}>{t("done")}</button>
          </div>
        </>
      );
    }
    if (modal.kind === "newoffer") {
      const avail = availCountFor(oDate, oSlot);
      return (
        <>
          <h3>📣 {t("newOffer")}</h3>
          <div className="mctx">{t("newOfferHint")}</div>
          <div className="mbody">
            <div><label className="fl">{t("dateLabel")}</label>
              <input type="date" value={oDate} onChange={(e) => setODate(e.target.value)} />
            </div>
            <div><label className="fl">{t("timeSlot")}</label>
              <select value={oSlot} onChange={(e) => setOSlot(Number(e.target.value))}>
                {SLOTS_BY_TIME.map((s) => <option key={s.idx} value={s.idx}>{s.start}</option>)}
              </select>
            </div>
            <div><label className="fl">{t("durationHrs")}</label>
              <input type="number" min={0} step={0.5} value={oDur} onChange={(e) => setODur(e.target.value)} placeholder="e.g. 3" />
              <div className="fieldhelp">{t("offerEnds")}: {timeRange(oSlot, oDur)}</div>
            </div>
            <div><label className="fl">{t("tour")}</label>
              <select value={fTour} onChange={(e) => setFTour(e.target.value)}>
                {(ref?.tours ?? []).map((x) => <option key={x.id} value={x.id}>{tourPickLabel(x)}</option>)}
              </select>
            </div>
            <div><label className="fl">{t("sendTo")}</label>
              <select value={oGuide} onChange={(e) => setOGuide(e.target.value)}>
                <option value="">{t("allAvailableGuides")}</option>
                {availGuidesFor(oDate, oSlot).map((g) => <option key={g.guideId} value={g.guideId}>{g.guideId} · {g.displayName}</option>)}
              </select>
            </div>
            <div><label className="fl">{t("paxOpt")}</label><input type="number" min={1} max={50} value={fPax} onChange={(e) => setFPax(e.target.value)} placeholder="e.g. 4" /></div>
            <div><label className="fl">{t("noteOpt")}</label><input value={fNote} onChange={(e) => setFNote(e.target.value)} placeholder="Bokun / GYG booking no." /></div>
            {Number(fPax) >= SPLIT_AT && (
              <div style={{ marginTop: 4, fontWeight: 600, fontSize: 12.5, color: "var(--danger)" }}>
                ⚠ {fPax} pax — this is a {guidesNeeded(Number(fPax))}-guide tour. Offer, then assign {guidesNeeded(Number(fPax)) - 1} more.
              </div>
            )}
            <div className="offeravail" style={{ marginTop: 4, fontWeight: 600, color: (oGuide || avail > 0) ? "var(--green, #1a7f37)" : "var(--red, #c0392b)" }}>
              {oGuide ? `📨 ${t("offerToOne")}` : avail > 0 ? `✅ ${avail} ${t("guidesAvailable")}` : `⚠️ ${t("offerNoCandidates")}`}
            </div>
          </div>
          <div className="mfoot">
            <button className="btn ghost" onClick={() => setModal(null)}>{t("cancel")}</button>
            <button className="btn primary" disabled={!oGuide && avail === 0} onClick={doOfferForm}>📣 {t("sendOffer")}</button>
          </div>
        </>
      );
    }
    // assign
    const d = parseYMD(modal.date); const slot = SLOTS[modal.idx];
    const existing = getAssign(modal.gid, d)[modal.idx];
    const guideName = ref?.guides.find((g) => g.guideId === modal.gid)?.displayName ?? modal.gid;
    const ctx = `${guideName} · ${slot.label} · ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
    if (existing) {
      const tt = tourById[existing.tour];
      return (
        <>
          <h3>{t("jobAssigned")}</h3>
          <div className="mctx">{ctx}</div>
          <div className="mbody"><div className="assigned-note">
            <b>{existing.tour}</b> — {tt?.name ?? ""}
            {existing.pax != null ? <><br />{t("pax")}: {existing.pax}</> : null}
            {existing.note ? <><br />{t("note")}: {existing.note}</> : null}
          </div></div>
          <div className="mfoot">
            <button className="btn danger" onClick={() => doUnassign(modal.gid, modal.idx, modal.date)}>{t("unassign")}</button>
            <a className="btn primary" href={`/job-sheet?guideId=${encodeURIComponent(modal.gid)}&date=${modal.date}&slotIdx=${modal.idx}`}>📄 {t("jobSheet")}</a>
            <button className="btn dark" onClick={() => setModal(null)}>{t("close")}</button>
          </div>
        </>
      );
    }
    return (
      <>
        <h3>{t("assignJob")}</h3>
        <div className="mctx">{ctx}</div>
        <div className="mbody">
          <div><label className="fl">{t("tour")}</label>
            <select value={fTour} onChange={(e) => setFTour(e.target.value)}>
              {(ref?.tours ?? []).map((x) => <option key={x.id} value={x.id}>{tourPickLabel(x)}</option>)}
            </select>
          </div>
          <div><label className="fl">{t("paxOpt")}</label><input type="number" min={0} value={fPax} onChange={(e) => setFPax(e.target.value)} placeholder="e.g. 4" /></div>
          <div><label className="fl">{t("noteOpt")}</label><input value={fNote} onChange={(e) => setFNote(e.target.value)} placeholder="Bokun / GYG booking no." /></div>
        </div>
        <div className="mfoot">
          <button className="btn ghost" onClick={() => setModal(null)}>{t("cancel")}</button>
          <button className="btn" onClick={doOffer}>📣 {t("offerBtn")}</button>
          <button className="btn primary" onClick={doAssign}>{t("assignBtn")}</button>
        </div>
      </>
    );
  }

  const tabs: [string, string][] = role === "guide"
    ? [["schedule", t("schedule")], ["week", t("week")], ["month", t("month")], ["year", t("year")]]
    : [["day", t("day")], ["month", t("month")], ["year", t("year")]];

  // Operators get the shared left rail; guides keep the plain single-column app.
  const shell = (children: ReactNode) =>
    role === "operator" ? (
      <div className="op-layout">
        <OperatorNav active="board" />
        <div className="op-main">{children}</div>
      </div>
    ) : (
      <>{children}</>
    );

  return (
    <div className={role === "guide" ? "wrap gv" : "wrap"}>
      <header className={role === "guide" ? "app app-guide" : "app"}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {role === "guide" && <span className="app-logo"><img src="/folkpaths-logo.svg" alt="Folkpaths" width={138} height={26} /></span>}
        <div className="brand"><div className="kicker">{t("kicker")}</div><h1>{t("appTitle")}</h1></div>
        <div className="spacer" />
        <div className="live"><span className="dot" /><span>{changed ? `${t("updated")} ${clock}` : `${t("live")} · ${clock}`}</span></div>
        <button className="btn sm ghost" onClick={() => setLang(lang === "en" ? "th" : "en")}>{lang === "en" ? "ไทย" : "EN"}</button>
        <button className="iconbtn" style={{ position: "relative" }} onClick={openNotif} type="button" title={t("notifications")} aria-label={t("notifications")}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></svg>
          {notif.unread > 0 && <span className="navbadge">{notif.unread}</span>}
        </button>
        <div className="chip">
          {role !== "guide" && <div className="who"><small>{t("signedInOperator")}</small><span>{t("operations")}</span></div>}
          <button className="btn sm ghost" onClick={async () => { await fetch("/api/session/logout", { method: "POST" }); signOut({ callbackUrl: "/start" }); }} type="button">{t("signOut")}</button>
        </div>
      </header>

      {shell(<>
      {role === "guide" ? (
        // Guides get the same tab bar as their Pay / Me pages — one consistent app.
        <>
          <GuideTabs active={view === "week" ? "week" : "schedule"} />
          {view === "week" && (
            <div id="appBar">
              <div className="nav" style={{ marginLeft: "auto" }}>
                <button className="btn ico-btn" onClick={() => navBy(-1)}>‹</button>
                <span className="period">{periodLabel()}</span>
                <button className="btn ico-btn" onClick={() => navBy(1)}>›</button>
                <button className="btn sm" onClick={() => setAnchor(todayD())}>{t("today")}</button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div id="appBar">
          <div className="vtabs">
            {tabs.map(([v, label]) => <button key={v} className={`vtab ${v === view ? "active" : ""}`} onClick={() => setView(v)}>{label}</button>)}
          </div>
          <div className="nav">
            <button className="btn ico-btn" onClick={() => navBy(-1)}>‹</button>
            <span className="period">{periodLabel()}</span>
            <button className="btn ico-btn" onClick={() => navBy(1)}>›</button>
            <button className="btn sm" onClick={() => setAnchor(todayD())}>{t("today")}</button>
          </div>
        </div>
      )}

      {role === "guide" && view === "schedule" && guideHero()}

      {/* Active-tour reminder: appears the moment a guide checks in / starts, and
          stays until they mark the tour done. On Home the Next card already says so. */}
      {role === "guide" && view !== "schedule" && (() => {
        const active = schedule.find((s) => s.checkinState === "ARRIVE" || s.checkinState === "START" || s.checkinState === "END");
        if (!active) return null;
        return (
          <div className="active-tour" role="alert">
            <span className="at-dot" />
            <div className="at-text">
              <b>{t("tourInProgress")}</b>
              <span>{active.tourName} · {active.time}. {t("markDoneWhenEnds")}</span>
            </div>
            <button className="btn primary at-btn" onClick={() => openReport(active)}>{t("completeTour")}</button>
          </div>
        );
      })()}

      {role === "guide" && <GuideWelcome />}

      {!alertsOn && role === "guide" && view !== "schedule" && (
        <section className="setup-card">
          <div className="setup-head"><b>{t("setupTitle")}</b><span>{t("setupSub")}</span></div>
          <ol className="setup-steps">
            <li className={installed ? "done" : ""}>
              <span className="num">{installed ? "✓" : "1"}</span>
              <div className="txt"><b>{t("stepInstall")}</b><div className="how">{t("stepInstallHow")}</div></div>
            </li>
            <li>
              <span className="num">2</span>
              <div className="txt">
                <b>{t("stepAlerts")}</b><div className="how">{t("stepAlertsHow")}</div>
                <button className="btn primary sm" style={{ marginTop: 8 }} onClick={enableAlerts}>{t("alertsEnable")}</button>
              </div>
            </li>
          </ol>
        </section>
      )}

      {/* Connect LINE — one tap, on the screen the guide already opens.
          The button existed only inside My details, which a guide has to know to go
          looking for, so most never found it: five of the seven guides who owed
          expense reports had no LINE at all. Signed in already, so no code and no
          token — the route links LINE to this session (api/line/login/start). */}
      {role === "guide" && view !== "schedule" && profileGate.lineLoginEnabled && profileGate.lineLinked === false && (
        <section className="setup-card">
          <div className="setup-head"><b>{t("lineCardTitle")}</b><span>{t("lineCardBody")}</span></div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "4px 2px 2px" }}>
            <span style={{ fontSize: 12.5, color: "var(--ink-soft)", flex: "1 1 180px" }}>{t("lineCardHow")}</span>
            <a className="btn primary sm" href="/api/line/login/start" style={{ whiteSpace: "nowrap" }}>{t("lineCardBtn")}</a>
          </div>
        </section>
      )}

      {/* Dedicated "add to home screen" nudge — only once alerts are on (so the
          2-step setup card above isn't already covering install) and the app
          isn't installed yet. Self-hides on desktop / in-app browsers / standalone. */}
      {alertsOn && !installed && <InstallPrompt />}

      {role === "guide" && view !== "schedule" && !profileGate.complete && (
        <section className="profile-gate">
          <div>
            <b>📝 {t("completeProfileTitle")}</b>
            <div style={{ fontSize: 13, marginTop: 4 }}>{t("completeProfileBody")}{profileGate.missing.length ? ` (${t("missing")}: ${profileGate.missing.join(", ")})` : ""}</div>
          </div>
          <a className="btn primary" href="/profile">{t("myDetails")}</a>
        </section>
      )}

      {/* The guide's Home: one column on a phone; on a wide screen what is left to do and the
          pay sit beside the next tour (.gh-cols). Every other view is the plain column. */}
      <div className={role === "guide" && view === "schedule" ? "gh-cols" : undefined}>
      <div className="gh-main">
      {role === "guide" && offers.length > 0 && (
        <section className="offers-banner">
          <h3>🧭 {t("jobOffers")} ({offers.length})</h3>
          {offers.map((o) => (
            <div key={o.id} className="offer-card">
              <div className="offer-info">
                <b className="offer-tour">{o.tourName}</b>
                <dl className="offer-data">
                  <div><dt>{t("ofDate")}</dt><dd>{new Date(`${o.date}T00:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</dd></div>
                  <div><dt>{t("ofTime")}</dt><dd>{o.time}</dd></div>
                  {o.pax != null && <div><dt>{t("ofPax")}</dt><dd>{o.pax} pax</dd></div>}
                  {o.meetingPoint && <div><dt>{t("ofMeet")}</dt><dd>{o.meetingPoint}</dd></div>}
                  {o.note && <div><dt>{t("ofRef")}</dt><dd>{o.note}</dd></div>}
                </dl>
              </div>
              <div className="offer-actions">
                <button className="btn sm primary" onClick={() => respondOffer(o.id, "accept")}>✅ {t("accept")}</button>
                <button className="btn sm ghost" onClick={() => respondOffer(o.id, "deny")}>{t("deny")}</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {role === "guide" && view === "schedule" && nextTourHero()}
      {/* Is this guest mine? — the guide scans the ticket's barcode (/scan). */}
      {role === "guide" && view === "schedule" && (
        <a className="btn scan-open js-scan-open" href="/scan">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4M7 9v6M11 9v6M14 9v6M17 9v6" /></svg>
          {t("scanTicket")}
        </a>
      )}
      </div>
      <div className="gh-side">
      {role === "guide" && view === "schedule" && guideTodo()}
      {role === "guide" && view === "schedule" && (payDue.pending > 0 || payDue.approved > 0) && (
        <a className="needsyou" href="/pay">
          <span><b>฿{(payDue.pending + payDue.approved).toLocaleString()}</b> {t("paymentDue")}</span>
          <span className="ny-arrow">{payDue.approved > 0 ? `฿${payDue.approved.toLocaleString()} ${t("approvedLc")} · ` : ""}{t("viewPay")} ›</span>
        </a>
      )}

      </div>

      <section className="panel gh-tours">
        {role === "guide"
          ? (view === "schedule" ? guideSchedule() : view === "week" ? guideWeek() : view === "month" ? guideMonth() : guideYear())
          : (view === "day" ? opDay() : view === "month" ? opMonth() : opYear())}
      </section>
      </div>

      {!(role === "guide" && view === "schedule") && <div className="footnote">{t("footnote1")}<br />{t("footnote2")}</div>}

      {modal && (
        <div className="scrim show" onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}>
          <div className="modal">{modalBody()}</div>
        </div>
      )}

      {showNotif && (
        <div className="scrim show" onClick={(e) => { if (e.target === e.currentTarget) setShowNotif(false); }}>
          <div className="modal">
            <h3>{t("notifications")}</h3>
            <div className="mbody">
              {notif.items.length ? notif.items.map((i) => notifCard(i)) : <div className="op-empty">{t("noNotifications")}</div>}
            </div>
            <div className="mfoot notif-foot">
              {notif.items.length > 0 && <button className="btn ghost notif-btn" onClick={clearNotif}>{t("clearAll")}</button>}
              <button className="btn dark notif-btn" onClick={() => setShowNotif(false)}>{t("close")}</button>
            </div>
          </div>
        </div>
      )}

      {reportFor && (
        <div className="scrim show" onClick={(e) => { if (e.target === e.currentTarget) setReportFor(null); }}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <div style={{ padding: "18px 20px" }}>
              <h3 style={{ margin: "0 0 2px" }}>{t("endTourReport")}</h3>
              <p className="sub" style={{ color: "var(--ink-soft)", fontSize: 13, margin: "0 0 14px" }}>{reportFor.tourName} · {reportFor.pax ?? 0} {t("guestsBooked")}</p>
              {reportBookings.length > 0 ? (
                <div>
                  <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-soft)" }}>{t("noShowLabel")} · who didn&apos;t arrive</span>
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 6, margin: "6px 0 12px" }}>
                    {reportBookings.map((b) => {
                      const P = b.pax || 0;
                      const ns = noShowCounts[b.id] ?? 0;
                      const full = P > 0 && ns >= P;
                      const set = (v: number) => setNoShowCounts((m) => ({ ...m, [b.id]: Math.max(0, Math.min(P || v, v)) }));
                      return (
                      <div key={b.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, padding: "8px 10px", border: "1.5px solid", borderColor: ns > 0 ? "var(--danger-line)" : "var(--line)", background: ns > 0 ? "var(--danger-bg)" : "#fff", borderRadius: 10 }}>
                        <input type="checkbox" checked={ns > 0} onChange={(e) => set(e.target.checked ? P : 0)} style={{ width: 22, height: 22, flex: "none", accentColor: "var(--danger)" }} />
                        <span style={{ flex: "1 1 130px", minWidth: 0, overflowWrap: "anywhere", fontWeight: 600, textDecoration: full ? "line-through" : "none", color: ns > 0 ? "var(--danger)" : "inherit" }}>{b.name}{b.ref ? <span style={{ color: "var(--ink-soft)", fontWeight: 400 }}> · {b.ref}</span> : null}</span>
                        {P > 1 ? (
                          <span style={{ color: "var(--ink-soft)", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, marginLeft: "auto", whiteSpace: "nowrap" }}>
                            {t("cameLabel")}
                            <input type="number" min={0} max={P} value={P - ns} onChange={(e) => set(P - Math.max(0, Math.min(P, Number(e.target.value) || 0)))} style={{ width: 54, padding: "3px 5px", border: "1px solid var(--line-strong)", borderRadius: 6, font: "inherit", fontSize: 12, textAlign: "center" }} />
                            / {P}
                          </span>
                        ) : <span style={{ color: "var(--ink-soft)", fontSize: 12 }}>{P} pax</span>}
                      </div>
                      );
                    })}
                  </div>
                  <label className="fld" style={{ marginTop: 0 }}><span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-soft)" }}>{t("leftEarlyLabel")}</span>
                    <input type="number" min={0} value={rLeft} onChange={(e) => setRLeft(e.target.value)} /></label>
                </div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <label className="fld" style={{ marginTop: 0 }}><span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-soft)" }}>{t("noShowLabel")}</span>
                    <input type="number" min={0} value={rNoShow} onChange={(e) => setRNoShow(e.target.value)} /></label>
                  <label className="fld" style={{ marginTop: 0 }}><span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-soft)" }}>{t("leftEarlyLabel")}</span>
                    <input type="number" min={0} value={rLeft} onChange={(e) => setRLeft(e.target.value)} /></label>
                </div>
              )}
              <label className="fld"><span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-soft)" }}>{t("incidentsLabel")}</span>
                <input value={rComment} onChange={(e) => setRComment(e.target.value)} placeholder={t("incidentsHint")} /></label>
              <div style={{ fontSize: 12.5, color: "var(--ink-soft)", marginTop: 10 }}>✓ {t("completedShown")}: <b style={{ color: "var(--ink)" }}>{Math.max(0, (reportFor.pax ?? 0) - (reportBookings.length ? reportBookings.reduce((s2, b) => s2 + (noShowCounts[b.id] ?? 0), 0) : (Number(rNoShow) || 0)) - (Number(rLeft) || 0))}</b> · {t("payNotAffected")}</div>

              {/* Expenses — required to finish. The tour is not closed until the guide
                  has said what it cost them, so the money is claimed while they still
                  remember it rather than chased days later. "Nothing" is one tap. */}
              <div style={{ marginTop: 16, borderTop: "1px solid var(--line)", paddingTop: 14 }}>
                <h4 style={{ margin: "0 0 2px", fontSize: 15 }}>{t("expensesTitle")}</h4>
                <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 10 }}>{t("expensesHint")}</div>

                <label style={{ display: "flex", alignItems: "center", gap: 9, padding: "9px 11px", border: "1.5px solid", borderColor: rNoExp ? "var(--primary)" : "var(--line)", background: rNoExp ? "var(--ok-bg, #eef7f0)" : "transparent", borderRadius: 10, cursor: "pointer", fontWeight: 600, fontSize: 13.5 }}>
                  <input type="checkbox" checked={rNoExp} onChange={(e) => setRNoExp(e.target.checked)} style={{ width: 17, height: 17, flex: "none", accentColor: "var(--primary)" }} />
                  {t("noExpensesLabel")}
                </label>

                {!rNoExp && (
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 6, margin: "10px 0 0" }}>
                      {rExp.map((e, i) => (
                        <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 76px 64px", gap: 6, alignItems: "center" }}>
                          <span style={{ fontSize: 13, fontWeight: 600 }}>{e.description.replace(" (Inc. Guide)", "")} <span style={{ fontWeight: 400, color: "var(--ink-soft)" }}>(Inc. Guide)</span></span>
                          <input type="number" inputMode="decimal" min={0} value={e.price} placeholder={t("expPrice")} aria-label={t("expPrice")} onChange={(ev) => setExp(i, { price: ev.target.value })} style={{ fontSize: 13, padding: "7px 9px", textAlign: "right" }} />
                          <input type="number" inputMode="numeric" min={0} value={e.pax} placeholder={t("expPax")} aria-label={t("expPax")} onChange={(ev) => setExp(i, { pax: ev.target.value })} style={{ fontSize: 13, padding: "7px 9px", textAlign: "right" }} />
                        </div>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>🔒 {t("expFixed")}</span>
                      <span style={{ marginLeft: "auto", fontSize: 13, fontWeight: 800, fontVariantNumeric: "tabular-nums", color: "var(--primary)" }}>{t("expTotal")} ฿{Math.round(expenseTotal).toLocaleString("en-US")}</span>
                    </div>
                    <label className="fld"><span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-soft)" }}>{t("expNoteLabel")}</span>
                      <input value={rExpNote} maxLength={500} onChange={(ev) => setRExpNote(ev.target.value)} placeholder={t("expNoteHint")} /></label>
                  </>
                )}

                {!expenseDeclared && <div style={{ fontSize: 12, color: "var(--ink-soft)", marginTop: 8 }}>{t("expensesRequired")}</div>}
              </div>
            </div>
            <div className="mfoot">
              <button className="btn" onClick={() => setReportFor(null)}>{t("cancel")}</button>
              <button className="btn primary" disabled={rBusy || !expenseDeclared} title={expenseDeclared ? undefined : t("expensesRequired")} onClick={submitReport}>{rBusy ? "…" : t("submitComplete")}</button>
            </div>
          </div>
        </div>
      )}

      {leaveOpen && (
        <div className="scrim show" onClick={(e) => { if (e.target === e.currentTarget) setLeaveOpen(false); }}>
          <div className="modal" style={{ maxWidth: 400 }}>
            <div style={{ padding: "18px 20px" }}>
              <h3 style={{ margin: "0 0 12px" }}>🏖 {t("requestLeave")}</h3>
              <div className="gv-two">
                <label className="fld" style={{ marginTop: 0 }}><label>{t("from")}</label><input type="date" value={lFrom} onChange={(e) => setLFrom(e.target.value)} /></label>
                <label className="fld" style={{ marginTop: 0 }}><label>{t("to")}</label><input type="date" value={lTo} onChange={(e) => setLTo(e.target.value)} /></label>
              </div>
              <div className="fld"><label>{t("reasonOpt")}</label><input value={lReason} onChange={(e) => setLReason(e.target.value)} placeholder={t("reasonHint")} /></div>
              {myLeaves.length > 0 && <div style={{ marginTop: 12, fontSize: 12.5, color: "var(--ink-soft)" }}>{myLeaves.slice(0, 4).map((l) => <div key={l.id}>{l.fromDate}{l.toDate !== l.fromDate ? `–${l.toDate}` : ""} · <b style={{ color: l.status === "APPROVED" ? "var(--green)" : l.status === "REJECTED" ? "var(--danger)" : "var(--ink-soft)" }}>{l.status.toLowerCase()}</b></div>)}</div>}
            </div>
            <div className="mfoot">
              <button className="btn" onClick={() => setLeaveOpen(false)}>{t("cancel")}</button>
              <button className="btn primary" onClick={submitLeave}>{t("submitRequest")}</button>
            </div>
          </div>
        </div>
      )}

      {congrats && (
        <div className="scrim show congrats-scrim" onClick={(e) => { if (e.target === e.currentTarget) setCongrats(null); }}>
          <div className="congrats-confetti" aria-hidden="true">{Array.from({ length: 18 }).map((_, i) => <i key={i} style={{ left: `${(i * 5.5 + 4) % 100}%`, animationDelay: `${(i % 6) * 0.12}s`, background: ["#e6b85c", "#2e4e8f", "#c2604a", "#7e3a2c"][i % 4] }} />)}</div>
          <div className="congrats-card" role="dialog" aria-modal="true">
            <div className="congrats-badge"><svg viewBox="0 0 100 100" width="56" height="56"><path d="M28 52 l15 15 l30 -34" fill="none" stroke="#f6f1e6" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" /></svg></div>
            <h3>{t("congratsTitle")}</h3>
            <p>{t("congratsSub")}</p>
            <div className="congrats-tour">
              <b>{congrats.tourName}</b>
              <span>{new Date(`${congrats.date}T00:00:00`).toLocaleDateString(lang === "th" ? "th-TH" : "en-GB", { weekday: "short", day: "numeric", month: "short" })} · {congrats.time}{congrats.pax != null ? ` · ${congrats.pax} ${t("pax")}` : ""}</span>
              {congrats.meetingPoint ? <small>{t("ofMeet")}: {congrats.meetingPoint}</small> : null}
            </div>
            <button className="btn primary congrats-go" onClick={() => { setView("schedule"); setCongrats(null); }}>{t("congratsView")}</button>
          </div>
        </div>
      )}

      <div className={`toast ${toastMsg ? "show" : ""}`}>{toastMsg}</div>
      </>)}
    </div>
  );
}
