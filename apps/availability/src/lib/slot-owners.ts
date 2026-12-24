import type { Prisma } from "@prisma/client";
import { derivedQty } from "@/lib/booking-reconcile";
import { isReviewExpense, type Expense } from "@/lib/jobsheet";
import { isProtected, type ProtectedRow } from "@/lib/protected-expense-fields";
import { currentOwners } from "@/lib/private-tour";
import { SHEET_BOOKING_STATUSES } from "@/lib/sheet-bookings";

/** Tag every guest at this time to the guide they are already with (lib/private-tour
 *  currentOwners), before another guide is put beside them. Who is with whom does not change. */
export async function pinSlotOwners(tx: Prisma.TransactionClient, date: string, slotIdx: number): Promise<Map<string, string>> {
  const [bookings, assigns, sheets] = await Promise.all([
    tx.booking.findMany({ where: { date, slotIdx, status: { in: [...SHEET_BOOKING_STATUSES] } }, select: { id: true, tourId: true, assignedGuideId: true, isPrivate: true, externalRef: true, confirmationCode: true, status: true } }),
    tx.assignment.findMany({ where: { date, slotIdx }, select: { guideId: true, tourId: true } }),
    tx.jobSheet.findMany({ where: { date, slotIdx }, select: { guideId: true, bookings: true } }),
  ]);
  const owners = currentOwners(bookings, assigns, sheets);
  for (const guideId of new Set(owners.values())) {
    const ids = bookings.filter((b) => !b.assignedGuideId && owners.get(b.id) === guideId).map((b) => b.id);
    if (ids.length) await tx.booking.updateMany({ where: { id: { in: ids }, assignedGuideId: null }, data: { assignedGuideId: guideId } });
  }
  return owners;
}

type SheetExpense = Expense & ProtectedRow;
/**
 * Expense counts after guests leave a sheet: a count that is still the system's own fill-down
 * follows the new number of guests; one a person set, signed or reported stays, and is named.
 * The same rule the booking sync uses (lib/booking-reconcile).
 */
export function recountExpenses(rows: SheetExpense[], from: number, to: number, guideReported: boolean): { rows: SheetExpense[]; kept: string[] } {
  const kept: string[] = [];
  const out = rows.map((e) => {
    if (isReviewExpense(e) || e.pax == null || from === to) return e;
    const was = derivedQty(e, from), now = derivedQty(e, to);
    if (was === now) return e;
    const byPerson = ["operator", "guide"].includes((e.paidBySource ?? "").trim()) && !!(e.paidBy ?? "").trim();
    if (e.pax !== was || guideReported || isProtected(e) || byPerson) { if (e.pax > 0 && e.pax !== now) kept.push((e.description ?? "").trim()); return e; }
    return { ...e, pax: now };
  });
  return { rows: out, kept };
}
