// How much more ticket money a job's guide still needs (owner, 1 Dec 2026).
//
// A booking with tickets included can land on a job after the ticket advance was already
// transferred. The office then sends a second transfer, and a third — and loses track of
// what the job needs in all. This works it out the same way the job sheet counts tickets:
//
//   tickets needed = for each row paid from the company advance,
//                      a Grand Palace / Wat Pho / Wat Arun row: price × ticket-included guests
//                      any other row: price × its own count
//   sent           = every live (not reversed) advance of the job
//   to send        = needed − sent, when more than 0
//
// The ticket-included count is the guests whose Tickets say Included (actual if known, else
// booked). While any guest row with guests has no Tickets value, nobody knows the count, so
// the rows' own counts are used, as the job sheet does.
//
// Pure, no database: the job sheet shows it live, as the operator adds the late booking (a job
// with an advance is never changed by the booking reconciliation — it asks a person instead).
import { expenseAmount, isAttractionTicketRow, isReviewExpense, type Expense } from "@/lib/jobsheet";
import { canonicalPaidBy } from "@/lib/peak-sync";

const satang = (baht: number) => Math.round(baht * 100);
type GuestRow = { tickets?: string | null; actualPax?: number | null; bookedPax?: number | null };

export type TicketTopUp = { neededSatang: number; sentSatang: number; toSendSatang: number };

/** The guests whose tickets are included, or null when some guest row does not say. */
export function ticketIncludedGuests(bookings: readonly GuestRow[]): number | null {
  const withGuests = bookings.filter((b) => (b.actualPax ?? b.bookedPax ?? 0) > 0);
  if (withGuests.some((b) => b.tickets !== "included" && b.tickets !== "not")) return null;
  return bookings.reduce((s, b) => s + (b.tickets === "included" ? (b.actualPax ?? b.bookedPax ?? 0) : 0), 0);
}

export function ticketTopUp(
  bookings: readonly GuestRow[],
  expenses: readonly Expense[],
  advances: readonly { amount: number }[],
): TicketTopUp {
  const included = ticketIncludedGuests(bookings);
  let neededSatang = 0;
  for (const e of expenses) {
    if (isReviewExpense(e) || canonicalPaidBy(e) !== "GUIDE_ADVANCE") continue;
    const amount = included != null && isAttractionTicketRow(e) ? Number(e.price ?? 0) * included : expenseAmount(e);
    if (amount > 0) neededSatang += satang(amount);
  }
  const sentSatang = advances.reduce((s, a) => s + satang(Number(a.amount) || 0), 0);
  return { neededSatang, sentSatang, toSendSatang: Math.max(0, neededSatang - sentSatang) };
}
