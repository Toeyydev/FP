import { describe, it, expect } from "vitest";
import { ticketIncludedGuests, ticketTopUp } from "@/lib/advances/ticket-topup";
import type { Expense } from "@/lib/jobsheet";

// Ticket money still to send (owner, 1 Dec 2026). All data invented.
const rows: Expense[] = [
  { description: "Grand Palace", price: 500, pax: 2, paidBy: "advance" },
  { description: "Wat Pho", price: 300, pax: 2, paidBy: "advance" },
  { description: "Wat Arun", price: 200, pax: 2, paidBy: "advance" },
  { description: "Water (Inc. Guide)", price: 10, pax: 5, paidBy: "guide" },
] as Expense[];
const g = (tickets: string, bookedPax: number, actualPax: number | null = null) => ({ tickets, bookedPax, actualPax });

describe("ticketTopUp", () => {
  it("a late booking with tickets included: the ticket rows follow the included guests, not their stale count", () => {
    // 2 guests were on the job when ฿2,000 went out; 2 more arrive with tickets included.
    const t = ticketTopUp([g("included", 2), g("included", 2)], rows, [{ amount: 2000 }]);
    expect(t).toEqual({ neededSatang: 400000, sentSatang: 200000, toSendSatang: 200000 });
  });
  it("several transfers add up; nothing to send once they cover the tickets", () => {
    expect(ticketTopUp([g("included", 4)], rows, [{ amount: 1000 }, { amount: 1000 }, { amount: 2000 }]).toSendSatang).toBe(0);
  });
  it("guests without tickets are not counted; actual guests count once known", () => {
    expect(ticketIncludedGuests([g("included", 3, 2), g("not", 4)])).toBe(2);
  });
  it("while a guest row does not say whether tickets are included, the rows' own counts are used", () => {
    expect(ticketIncludedGuests([g("included", 2), g("", 3)])).toBeNull();
    expect(ticketTopUp([g("included", 2), g("", 3)], rows, []).neededSatang).toBe(200000);
  });
  it("only rows paid from the company advance count; review rewards and other payers do not", () => {
    const t = ticketTopUp([g("included", 2)], [...rows, { description: "Review reward", price: 50, pax: 1, paidBy: "advance", expenseType: "review" } as Expense], []);
    expect(t.neededSatang).toBe(200000);
  });
  it("sent more than needed: nothing to send (the return is the existing To return)", () => {
    expect(ticketTopUp([g("included", 1)], rows, [{ amount: 5000 }]).toSendSatang).toBe(0);
  });
});
