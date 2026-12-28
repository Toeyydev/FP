// Payment worker — a standalone, long-running process for the Railway
// "payment-worker" service. It has NO HTTP server: it wakes on a timer, does a
// bounded unit of work, and sleeps again. It is built by `npm run build:worker`
// (esbuild bundle → dist/worker/payment-worker.js) and started by `npm run worker`.
// It never runs `next build`, so route module-graph evaluation can't fail it.
//
// What it does: drains PaymentEvidence rows that already carry extracted `rawText`
// but haven't been parsed yet (processingStatus = QUEUED). Each row is parsed by the
// shared, pure extractFromText() into a PaymentTransaction. Text extraction itself
// (PDF-text / OCR) is intentionally NOT here — that dependency isn't chosen yet, and
// the parser is the reusable, testable core. Once OCR is wired at upload time (or a
// future stage populates rawText), this worker turns that text into structured
// transactions without any code change here.
//
// Design rules honoured:
//   - No DB connection, query, or external client at import time — everything the
//     module touches at load is side-effect-free. The Prisma client in @/lib/db is
//     lazy; @/lib/crypto is now lazy too.
//   - Every DB call is wrapped in try/catch, so the worker starts and idles cleanly
//     even before the add_payment_evidence migration has been applied.
//   - SIGTERM / SIGINT drain the in-flight tick, disconnect Prisma, then exit(0) —
//     Railway sends SIGTERM on redeploy/scale-down.

import { advancePeakConfig, syncAdvanceBatch } from "@/lib/advances/peak-sync";
import { existingPeakLinksEnabled } from "@/lib/advances/freeze";
import { localSwitches, readServiceReport, recordServiceStatus, switchesUnsafe, UNSAFE_LOCAL_MESSAGE, workerMayPost } from "@/lib/peak-switches";
import { prisma } from "@/lib/db";
import { extractFromText } from "@/lib/payments/slip-evidence";
import { autoSyncBokun, reconcileAssignedBookings } from "@/lib/booking-import";
import { BOKUN_SYNC_EVERY_MS } from "@/lib/bokun-sync-cadence";
import { sweepExpiredOffers } from "@/lib/offers";
import { bokunApiEnabled } from "@/lib/bokun-api";
import * as peakApi from "@/lib/peak-api";
import { upsellPeakAdapter } from "@/lib/upsell/peak-adapter";
import { syncUpsellPeakBatch } from "@/lib/upsell/peak-sync";
import { upsellPeakAutoSyncEnabled } from "@/lib/upsell/flags";
import { sweepWalkInRegistrations } from "@/lib/upsell/walk-in-qr";

const POLL_INTERVAL_MS = Number(process.env.PAYMENT_WORKER_POLL_MS ?? 15_000);
const BATCH_SIZE = Number(process.env.PAYMENT_WORKER_BATCH ?? 10);
// Master switch. Set PAYMENT_WORKER_ENABLED=false to run the process as a pure
// heartbeat (useful to deploy the service before the feature is meant to act).
const ENABLED = (process.env.PAYMENT_WORKER_ENABLED ?? "true").toLowerCase() !== "false";

// Bokun sync lives here (the always-on worker) so bookings + cancellations stay
// current even when nobody has the app open — the web-side loop only boots off a
// page poll and can stall if the app is idle or the web dyno restarts unseen.
// Runs every 20 min by default; autoSyncBokun still self-throttles (shared audit marker),
// so this and any web-side trigger dedupe across services rather than double-pull.
const BOKUN_SYNC_ENABLED = (process.env.BOKUN_SYNC_ENABLED ?? "true").toLowerCase() !== "false";
const BOKUN_SYNC_INTERVAL_MS = Number(process.env.BOKUN_SYNC_INTERVAL_MS ?? BOKUN_SYNC_EVERY_MS);
const BOKUN_SYNC_FIRST_DELAY_MS = Number(process.env.BOKUN_SYNC_FIRST_DELAY_MS ?? 30_000); // ~30s after boot

let shuttingDown = false;
let ticking = false;
let bokunTicking = false;
// Next epoch-ms at which the Bokun sync is due (first run shortly after boot).
let nextBokunAt = Date.now() + BOKUN_SYNC_FIRST_DELAY_MS;

function log(msg: string, extra?: Record<string, unknown>) {
  const line = { t: new Date().toISOString(), svc: "payment-worker", msg, ...extra };
  console.log(JSON.stringify(line));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * One unit of work: claim up to BATCH_SIZE queued evidence rows that already have
 * rawText, and parse each into a PaymentTransaction. Returns how many were handled.
 * All DB access is guarded — a missing table / unapplied migration logs once and
 * yields 0 rather than crashing the process.
 */
async function processQueuedBatch(): Promise<number> {
  let rows: Array<{ id: string; rawText: string | null; extractionMethod: string | null }> = [];
  try {
    rows = await prisma.paymentEvidence.findMany({
      where: { processingStatus: "QUEUED", rawText: { not: null } },
      orderBy: { createdAt: "asc" },
      take: BATCH_SIZE,
      select: { id: true, rawText: true, extractionMethod: true },
    });
  } catch (err) {
    log("queue-read-skipped (table missing or DB unavailable)", { error: String(err) });
    return 0;
  }

  if (!rows.length) return 0;

  let handled = 0;
  for (const row of rows) {
    if (shuttingDown) break;
    if (!row.rawText) continue;
    try {
      await extractFromText({
        evidenceId: row.id,
        extractedText: row.rawText,
        extractionMethod: row.extractionMethod ?? "WORKER_TEXT",
        actorId: null,
        actorRole: "SYSTEM_WORKER",
      });
      handled++;
    } catch (err) {
      log("extract-failed", { evidenceId: row.id, error: String(err) });
      // Best-effort: flag the row so a bad slip doesn't jam the queue forever.
      try {
        await prisma.paymentEvidence.update({
          where: { id: row.id },
          data: { processingStatus: "FAILED", processingError: String(err).slice(0, 1000) },
        });
      } catch {
        /* swallow — we already logged the real error */
      }
    }
  }
  return handled;
}

// The last refusal reported, so a refusal is logged when it starts or changes — not
// every 15 seconds while it lasts.
let lastRefusal: string | null = null;

/**
 * Whether the advance sender may post, across both services (lib/peak-switches), logged
 * as a structured line when the answer changes. Switch NAMES and states only — never a
 * value of any configuration.
 */
async function reportPostingDecision(): Promise<void> {
  const own = localSwitches();
  if (!own.autoSync) { lastRefusal = null; return; } // off is not an error
  const may = workerMayPost(own, await readServiceReport(prisma, "FP"), Date.now());
  const code = may.ok ? null : may.code;
  if (code !== lastRefusal) {
    if (may.ok) log("peak-posting-resumed", {});
    else log("peak-posting-refused", { level: "error", code: may.code, reason: may.message, autoSync: own.autoSync, existingLinks: own.existingLinks });
  }
  lastRefusal = code;
}

/**
 * Upsell events → PEAK (lib/upsell/peak-sync), off unless UPSELL_PEAK_AUTO_SYNC=1. Logged only
 * when something moved — counts, never payloads or configuration.
 */
async function syncUpsellPeak(): Promise<void> {
  try {
    const r = await syncUpsellPeakBatch(prisma, upsellPeakAdapter(peakApi));
    if (!("skipped" in r) && Object.values(r).some((n) => n > 0)) log("upsell-peak-sync", r);
  } catch (err) {
    log("upsell-peak-sync-error", { error: String(err).slice(0, 200) });
  }
}

/**
 * Guest walk-in registrations that can no longer be paid end and their personal data goes —
 * whatever the switches say (switching the QR off ends waiting ones). Every few minutes, not
 * every tick. Before the QR migration is applied the table does not exist: that, and only that,
 * is skipped quietly; any other error is thrown to the tick (logged and recorded).
 */
const WALKIN_SWEEP_MS = Number(process.env.WALKIN_SWEEP_INTERVAL_MS ?? 5 * 60_000);
let nextWalkInSweepAt = 0;
let walkInSchemaMissingLogged = false;
async function walkInSweep(): Promise<void> {
  if (Date.now() < nextWalkInSweepAt) return;
  nextWalkInSweepAt = Date.now() + WALKIN_SWEEP_MS;
  try {
    const r = await sweepWalkInRegistrations(prisma);
    if (r.ended || r.scrubbed) log("walk-in-registrations-swept", r);
  } catch (err) {
    if ((err as { code?: string })?.code === "P2021") {
      if (!walkInSchemaMissingLogged) log("walk-in-sweep-skipped", { reason: "WalkInRegistration table not migrated yet" });
      walkInSchemaMissingLogged = true;
      return;
    }
    throw err;
  }
}

async function tick(): Promise<void> {
  if (ticking || shuttingDown) return;
  ticking = true;
  try {
    await recordServiceStatus(prisma, "payment-worker");
    await reportPostingDecision();
    await syncAdvanceBatch(prisma);
    await syncUpsellPeak();
    const n = await processQueuedBatch();
    if (n > 0) log("batch-processed", { count: n });
    await walkInSweep();
    await recordServiceStatus(prisma, "payment-worker", { success: true });
  } catch (err) {
    log("tick-error", { error: String(err) });
    await recordServiceStatus(prisma, "payment-worker", { error: String(err).slice(0, 200) });
  } finally {
    ticking = false;
  }
}

/**
 * One Bokun sync pass: pull fresh bookings + cancellations (throttled inside
 * autoSyncBokun), re-sync assignment pax / self-heal sheets, then expire timed-out
 * offers. Mirrors the web-side sync-loop tick. Every step is guarded so one bad
 * call never stops the worker; the whole thing is a no-op if Bokun isn't configured.
 */
async function bokunTick(): Promise<void> {
  if (bokunTicking || shuttingDown) return;
  if (!bokunApiEnabled) { log("bokun-sync-skipped (BOKUN keys not set on this service)"); return; }
  bokunTicking = true;
  const startedAt = Date.now();
  try {
    try { await autoSyncBokun(); } catch (err) { log("bokun-autosync-error", { error: String(err) }); }
    try { await reconcileAssignedBookings(true); } catch (err) { log("bokun-reconcile-error", { error: String(err) }); }
    try { await sweepExpiredOffers(); } catch (err) { log("bokun-offer-sweep-error", { error: String(err) }); }
    log("bokun-sync-done", { ms: Date.now() - startedAt });
  } finally {
    bokunTicking = false;
  }
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log("shutdown-start", { signal });
  // Let an in-flight tick finish (bounded wait) before disconnecting.
  for (let i = 0; i < 100 && (ticking || bokunTicking); i++) await sleep(50);
  try {
    await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  log("shutdown-complete", { signal });
  process.exit(0);
}

/** "ready" | "incomplete" | "unreadable" | "not-set" — a status word, never a value. */
function advanceConfigState(): string {
  const raw = process.env.PEAK_ADVANCE_CONFIG;
  if (!raw?.trim()) return "not-set";
  try {
    const c = advancePeakConfig();
    const ready = !!(c.advanceAccountCode && c.bankAccountCode && c.bankAccountSubId
      && c.journalTypeIds?.ADVANCE && c.journalTypeIds?.RETURN && c.journalTypeIds?.EXPENSE);
    return ready ? "ready" : "incomplete";
  } catch {
    return "unreadable";
  }
}

async function main(): Promise<void> {
  log("worker-start", {
    enabled: ENABLED,
    pollMs: POLL_INTERVAL_MS,
    batch: BATCH_SIZE,
    bokunSync: BOKUN_SYNC_ENABLED,
    bokunSyncMs: BOKUN_SYNC_INTERVAL_MS,
    bokunConfigured: bokunApiEnabled,
    // Whether the advance sender COULD run, never what it is configured with. A
    // silent `return 0` on a broken JSON string is indistinguishable from "nothing
    // to send", which is the failure this line exists to make visible.
    advancePeakConfig: advanceConfigState(),
    advanceAutoSync: process.env.PEAK_ADVANCE_AUTO_SYNC === "1",
    // On means an admin is matching old movements to documents PEAK already holds,
    // and this worker sends nothing until it is off again.
    advanceLinksMode: existingPeakLinksEnabled(),
    upsellPeakAutoSync: upsellPeakAutoSyncEnabled(),
    node: process.version,
  });
  // Both switches on in this environment: the sender refuses every batch (lib/advances/
  // peak-sync), and this says why at the top of the log rather than leaving it silent.
  if (switchesUnsafe(localSwitches())) log("peak-switch-unsafe", { level: "error", reason: UNSAFE_LOCAL_MESSAGE });

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  // Never let a stray rejection kill the loop.
  process.on("unhandledRejection", (reason) => log("unhandledRejection", { reason: String(reason) }));

  // Continuous loop, no HTTP server. Keeps the process alive on Railway.
  while (!shuttingDown) {
    if (ENABLED) {
      await tick();
    } else {
      log("heartbeat (disabled)");
    }
    // Bokun sync runs on its own cadence, independent of the fast payment
    // poll — checked each iteration so shutdown stays responsive and a long payment
    // batch never delays it by more than one poll.
    if (BOKUN_SYNC_ENABLED && !shuttingDown && Date.now() >= nextBokunAt) {
      await bokunTick();
      nextBokunAt = Date.now() + BOKUN_SYNC_INTERVAL_MS;
    }
    // Sleep in small slices so shutdown is responsive.
    const until = POLL_INTERVAL_MS;
    for (let waited = 0; waited < until && !shuttingDown; waited += 250) {
      await sleep(Math.min(250, until - waited));
    }
  }
}

main().catch((err) => {
  log("fatal", { error: String(err) });
  process.exit(1);
});
