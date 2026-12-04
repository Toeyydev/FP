-- A job sheet may be settled against the same advance more than once (2026-12-04).
--
-- Since a job's advances became one pot (#428), an advance that settled some rows of a sheet
-- can be needed again for a row it did not cover then — a ticket row first linked to an earlier
-- transfer, settled after this advance's own rows. Its first settlement may already be in
-- PEAK, so undoing it to "settle everything together" would mean voiding a posted journal.
-- Each further settlement is its own ledger entry and its own journal instead.
--
-- What stops a row being paid twice is on the rows, not this index: a whole row carries one
-- settlement marker, a pooled row takes at most one part per advance and never more than is
-- left of it (lib/advances/settlement checkSettlementLines), and every settlement writes the
-- sheet under its version. Every other source — a return, a payment — still settles an
-- advance once while live.
DROP INDEX IF EXISTS "GuideAdvanceEntry_one_live_per_source";
CREATE UNIQUE INDEX "GuideAdvanceEntry_one_live_per_source" ON "GuideAdvanceEntry"("advanceId", "sourceType", "sourceId")
  WHERE "reversesEntryId" IS NULL AND "reversedByEntryId" IS NULL
    AND NOT ("type" = 'EXPENSE_SETTLEMENT' AND "sourceType" = 'JOB_SHEET');
