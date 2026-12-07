import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expenseZ } from "@/lib/jobsheet-schema";
import { stampPayerActor, type PayerRuleRow } from "@/lib/payer-rules";
import { claimsServerOwned, DUPLICATE_IDENTITY, financialIdentity, isProtected, mergeServerOwned, stripServerOwned, SERVER_OWNED_ROW_FIELDS, type ProtectedRow } from "@/lib/protected-expense-fields";

// A save used to be able to destroy an admin's signature without saying anything.
//
// `expenseZ` lists every field a browser may send, and zod deletes the rest in silence.
// `evidenceWaiver`, `paidByBy` and `paidByAt` were never listed, so the row that came
// back from the client had none of them, and that row was what got written. Pressing
// Save on an unchanged sheet was enough: every waiver on it vanished, every payer stamp
// re-pointed at whoever pressed the button, and no error appeared anywhere.
//
// All data invented — this repo is public.

const waiver = { by: "u_admin", at: "2099-04-01T03:00:00.000Z", reason: "the ferry operator issues no printed ticket" };
const row = (over: Partial<ProtectedRow> = {}): ProtectedRow =>
  ({ description: "Ferry", price: 11, pax: 4, expenseType: "transport", paidBy: "guide", paidBySource: "operator", ...over } as ProtectedRow);
const waived = (over: Partial<ProtectedRow> = {}) => row({ evidenceWaiver: waiver, ...over });
const stamped = (over: Partial<ProtectedRow> = {}) => row({ paidByBy: "u_admin", paidByAt: "2099-04-01T03:00:00.000Z", ...over });

describe("the bug this fixes", () => {
  it("the save schema still does not carry these fields — which is why the server has to", () => {
    const out = expenseZ.parse(waived({ paidByBy: "u_admin", paidByAt: "2099-04-01T03:00:00.000Z" })) as Record<string, unknown>;
    for (const f of SERVER_OWNED_ROW_FIELDS) expect(Object.keys(out)).not.toContain(f);
    expect(out.paidBySource).toBe("operator"); // the client's own fields are untouched
  });

  it("an unchanged save keeps the waiver byte for byte", () => {
    const stored = [waived()];
    const fromBrowser = [row()]; // what the editor sends back: the row, minus what zod dropped
    const { rows, conflicts } = mergeServerOwned(stored, fromBrowser);
    expect(conflicts).toEqual([]);
    expect(JSON.stringify(rows[0].evidenceWaiver)).toBe(JSON.stringify(waiver));
  });

  it("an unchanged save keeps who recorded the payer, and when", () => {
    const { rows } = mergeServerOwned([stamped()], [row()]);
    expect(rows[0].paidByBy).toBe("u_admin");
    expect(rows[0].paidByAt).toBe("2099-04-01T03:00:00.000Z");
  });

  it("the person pressing Save does not become the person who recorded the payer", () => {
    const { rows } = mergeServerOwned([stamped()], [row()]);
    const after = stampPayerActor(rows as PayerRuleRow[], "u_someone_else") as ProtectedRow[];
    expect(after[0].paidByBy).toBe("u_admin");
    expect(after[0].paidByAt).toBe("2099-04-01T03:00:00.000Z");
  });

  it("a row nobody stamped still gets stamped, as it always did", () => {
    const { rows } = mergeServerOwned([row()], [row()]);
    const after = stampPayerActor(rows as PayerRuleRow[], "u_operator") as ProtectedRow[];
    expect(after[0].paidByBy).toBe("u_operator");
  });
});

describe("nothing the client sends is believed", () => {
  it("a waiver in the request body is thrown away", () => {
    const forged = [row({ evidenceWaiver: { by: "u_guide", at: "2099-04-01T03:00:00.000Z", reason: "I accept my own expense, thanks" } })];
    expect(claimsServerOwned(forged)).toBe(true);
    expect(stripServerOwned(forged)[0].evidenceWaiver).toBeUndefined();
    // …and the merge writes only what the database already held.
    const { rows } = mergeServerOwned([row()], forged);
    expect(rows[0].evidenceWaiver).toBeUndefined();
  });

  it("an actor and a time in the request body are thrown away", () => {
    const forged = [row({ paidByBy: "u_someone_important", paidByAt: "2001-01-01T00:00:00.000Z" })];
    const { rows } = mergeServerOwned([row()], forged);
    expect(rows[0].paidByBy).toBeUndefined();
    expect(rows[0].paidByAt).toBeUndefined();
  });

  it("a client cannot overwrite a REAL waiver with one of its own", () => {
    const forged = [row({ evidenceWaiver: { by: "u_guide", at: "2099-01-01T00:00:00.000Z", reason: "changed to something more convenient" } })];
    const { rows } = mergeServerOwned([waived()], forged);
    expect(JSON.stringify(rows[0].evidenceWaiver)).toBe(JSON.stringify(waiver));
  });

  it("a plain save is not accused of forging anything", () => {
    expect(claimsServerOwned([row(), row({ description: "Bus" })])).toBe(false);
  });
});

describe("a signed-for row cannot be changed by a save", () => {
  const refused = (stored: ProtectedRow[], incoming: ProtectedRow[]) => mergeServerOwned(stored, incoming).conflicts;

  it("deleting it is refused", () => {
    const r = refused([waived(), row({ description: "Bus" })], [row({ description: "Bus" })]);
    expect(r).toHaveLength(1);
    expect(r[0]).toContain("Ferry");
    expect(r[0]).toContain("waiver");
  });

  it("repricing it is refused", () => {
    expect(refused([waived()], [row({ price: 25 })])[0]).toContain("is not in this save");
  });

  it("renaming it is refused", () => {
    expect(refused([waived()], [row({ description: "Boat" })])).toHaveLength(1);
  });

  it("changing who paid it is refused — that is the whole question a receipt answers", () => {
    expect(refused([waived()], [row({ paidBy: "company" })])).toHaveLength(1);
  });

  it("reordering carries the waiver with the expense, not with the position", () => {
    const bus = row({ description: "Bus", price: 15 });
    const { rows, conflicts } = mergeServerOwned([waived(), bus], [bus, row()]);
    expect(conflicts).toEqual([]);
    expect(rows[0].description).toBe("Bus");
    expect(rows[0].evidenceWaiver).toBeUndefined();   // the waiver did not follow index 0
    expect(rows[1].evidenceWaiver).toEqual(waiver);   // it followed the ferry
  });

  it("a row carrying only a payer stamp is protected too", () => {
    expect(refused([stamped()], [row({ price: 99 })])[0]).toContain("recorded payer");
  });

  it("the refusal says which row and what changed, so it can be acted on", () => {
    const r = refused([waived()], [row({ price: 25 })])[0];
    expect(r).toContain("row 1");
    expect(r).toMatch(/4×11/);   // what the acceptance was granted for
    expect(r).toMatch(/4×25/);   // what is in that position now
  });

  it("an unprotected row can still be renamed, repriced, reordered and deleted", () => {
    const a = row({ description: "Water", price: 10 }), b = row({ description: "Bus", price: 15 });
    const { rows, conflicts } = mergeServerOwned([a, b], [b, row({ description: "Snacks", price: 40 })]);
    expect(conflicts).toEqual([]);
    expect(rows.map((r) => r.description)).toEqual(["Bus", "Snacks"]);
  });

  it("adding rows around a protected one is fine, as long as it stays put", () => {
    const { conflicts } = mergeServerOwned([waived()], [row(), row({ description: "Snacks", price: 40 })]);
    expect(conflicts).toEqual([]);
  });
});

describe("a row with a confirmed payer may gain its category", () => {
  // Owner decision 2026-10-01. A confirmed payer stamps the row, and the row's category was
  // part of what the stamp was matched on — so adding the category a PEAK document needs
  // was refused as if the expense had changed, and the row could never be booked.
  const bare = (over: Partial<ProtectedRow> = {}) => stamped({ expenseType: undefined, ...over });
  it("a stamped row with no category takes one, and keeps its stamp", () => {
    const r = mergeServerOwned([bare()], [row({ expenseType: "transport" })]);
    expect(r.conflicts).toEqual([]);
    expect(r.rows[0]).toMatchObject({ expenseType: "transport", paidByBy: "u_admin", paidByAt: "2099-04-01T03:00:00.000Z" });
  });
  it("a stamped row may change category too", () => {
    const r = mergeServerOwned([stamped({ expenseType: "other" })], [row({ expenseType: "transport" })]);
    expect(r.conflicts).toEqual([]);
    expect(r.rows[0]).toMatchObject({ expenseType: "transport", paidByBy: "u_admin" });
  });
  it("the payer, price or count changing is still refused", () => {
    for (const over of [{ paidBy: "company" }, { price: 12 }, { pax: 5 }] as Partial<ProtectedRow>[]) {
      expect(mergeServerOwned([bare()], [row({ expenseType: "transport", ...over })]).conflicts).toHaveLength(1);
    }
  });
  it("a waived row still needs the exact expense, category included", () => {
    expect(mergeServerOwned([waived({ expenseType: undefined })], [row({ expenseType: "transport" })]).conflicts).toHaveLength(1);
  });
  it("a row an admin asked a certificate for still needs the exact expense", () => {
    const req = { by: "u_admin", at: "2099-04-01T03:00:00.000Z" };
    expect(mergeServerOwned([bare({ certificateRequest: req })], [row({ expenseType: "transport" })]).conflicts).toHaveLength(1);
  });
  it("two rows that only the category told apart are refused, not guessed", () => {
    const two = [stamped({ expenseType: "meal" }), stamped({ expenseType: "other" })];
    const r = mergeServerOwned(two, [row({ expenseType: "transport" }), row({ expenseType: "entrance" })]);
    expect(r.conflicts.length).toBeGreaterThan(0);
  });
  it("an exact match still wins over a category-only match", () => {
    const r = mergeServerOwned([bare()], [row({ expenseType: undefined })]);
    expect(r.conflicts).toEqual([]);
    expect(r.rows[0]).toMatchObject({ paidByBy: "u_admin" });
  });
});

describe("what counts as the same expense", () => {
  it("whitespace is not a change", () => {
    expect(financialIdentity(row({ description: "  Ferry   fare " }))).toBe(financialIdentity(row({ description: "Ferry fare" })));
  });
  it("money is compared to the satang, not by floating point luck", () => {
    expect(financialIdentity(row({ price: 0.1 + 0.2 }))).toBe(financialIdentity(row({ price: 0.3 })));
  });
  it("a different price, count, kind or payer is a different expense", () => {
    const base = financialIdentity(row());
    for (const over of [{ price: 12 }, { pax: 5 }, { expenseType: "meal" }, { paidBy: "advance" }] as Partial<ProtectedRow>[]) {
      expect(financialIdentity(row(over))).not.toBe(base);
    }
  });
  it("a malformed waiver does not make a row protected", () => {
    expect(isProtected(row({ evidenceWaiver: "yes please" as unknown as object }))).toBe(false);
    expect(isProtected(row({ paidByBy: "   " }))).toBe(false);
    expect(isProtected(row())).toBe(false);
  });
});

describe("the sheet the field list is kept in step with", () => {
  it("every server-owned field is absent from expenseZ on purpose", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/jobsheet-schema.ts"), "utf8");
    const body = src.slice(src.indexOf("const expenseZ"), src.indexOf("const guideFeeZ"));
    for (const f of SERVER_OWNED_ROW_FIELDS) {
      expect(body, `${f} must not be accepted from the client — it is carried server-side instead`).not.toContain(`${f}:`);
    }
  });

  it("the save route carries them rather than trusting the body", () => {
    const route = readFileSync(join(process.cwd(), "src/app/api/jobsheet/route.ts"), "utf8");
    expect(route).toContain("stripServerOwned");
    expect(route).toContain("mergeServerOwned");
    // Stamped after the merge, never before — otherwise the saver overwrites the recorder.
    expect(route.indexOf("mergeServerOwned")).toBeLessThan(route.lastIndexOf("stampPayerActor"));
  });
});

describe("two rows that say the same thing", () => {
  // Matching on what a row says is what lets a waiver survive a reorder. It also means
  // two rows saying the same thing are indistinguishable — and the waivers on them need
  // not be the same waiver, from the same admin, for the same reason. There is no answer
  // in the data, so the save is refused instead of one being picked.
  const other = { by: "u_other_admin", at: "2099-05-09T08:00:00.000Z", reason: "a second fare on the return leg, also unreceipted" };
  const refused = (stored: ProtectedRow[], incoming: ProtectedRow[]) => mergeServerOwned(stored, incoming, "FOLK-TEST-20990401-01").conflicts;

  it("two protected rows reading alike, carrying DIFFERENT waivers, are refused", () => {
    const r = refused([waived(), waived({ evidenceWaiver: other })], [row(), row()]);
    expect(r).toHaveLength(1);                       // one refusal for the identity, not one per row
    expect(r[0]).toContain(DUPLICATE_IDENTITY);
    expect(r[0]).toContain("FOLK-TEST-20990401-01"); // which job sheet
    expect(r[0]).toContain("Ferry");                 // which expense
  });

  it("the refusal does not repeat the reason anybody wrote on the waiver", () => {
    const r = refused([waived(), waived({ evidenceWaiver: other })], [row(), row()]);
    expect(r[0]).not.toContain("unreceipted");
    expect(r[0]).not.toContain("no printed ticket");
    expect(r[0]).not.toContain("u_admin");
  });

  it("a duplicate on the SAVED sheet alone is refused, even though this save has one row", () => {
    const r = refused([waived(), row()], [row()]);
    expect(r[0]).toContain(DUPLICATE_IDENTITY);
    expect(r[0]).toContain("2 on the saved sheet");
  });

  it("a duplicate in THIS SAVE alone is refused — the waiver would have no single home", () => {
    const r = refused([waived()], [row(), row()]);
    expect(r[0]).toContain(DUPLICATE_IDENTITY);
    expect(r[0]).toContain("2 in this save");
    // …and nothing was attached to either of them.
    const { rows } = mergeServerOwned([waived()], [row(), row()]);
    expect(rows.every((x) => x.evidenceWaiver === undefined)).toBe(true);
  });

  it("duplicates nobody signed for are none of this rule's business", () => {
    const { rows, conflicts } = mergeServerOwned([row(), row()], [row(), row(), row()]);
    expect(conflicts).toEqual([]);
    expect(rows).toHaveLength(3);
  });

  it("a duplicate elsewhere on the sheet does not block an unrelated protected row", () => {
    const bus = row({ description: "Bus", price: 15 });
    const { conflicts, rows } = mergeServerOwned([waived(), bus, bus], [bus, bus, row()]);
    expect(conflicts).toEqual([]);
    expect(rows[2].evidenceWaiver).toEqual(waiver);
  });

  it("several distinct protected rows all reorder, each keeping its own record", () => {
    const a = waived({ description: "Ferry", price: 11 });
    const b = waived({ description: "Bus", price: 15, evidenceWaiver: other });
    const c = stamped({ description: "Water", price: 10 });
    const { rows, conflicts } = mergeServerOwned([a, b, c], [row({ description: "Water", price: 10 }), row({ description: "Bus", price: 15 }), row({ description: "Ferry", price: 11 })]);
    expect(conflicts).toEqual([]);
    expect(rows[0].paidByBy).toBe("u_admin");        // Water kept its stamp
    expect(rows[1].evidenceWaiver).toEqual(other);   // Bus kept ITS waiver, not the ferry's
    expect(rows[2].evidenceWaiver).toEqual(waiver);  // Ferry kept its own
  });
});

describe("mergeServerOwned — an operator correcting a recorded payer on an unpaid job (2026-10-05)", () => {
  const ticket = (over: Partial<ProtectedRow> = {}) => stamped({ description: "Temple ticket (example)", price: 500, pax: 1, expenseType: "entrance", paidBy: "company", paidBySource: "operator", ...over } as Partial<ProtectedRow>);
  it("with allowPayerChange the same expense and payer may take another count: stamp and link stay, the change reported", () => {
    const stored = ticket({ pax: 5, advanceId: "adv_1" } as Partial<ProtectedRow>);
    const m = mergeServerOwned([stored], [{ ...ticket({ pax: 4 }), paidByBy: undefined, paidByAt: undefined }], "This sheet", { allowPayerChange: true });
    expect(m.conflicts).toEqual([]);
    expect(m.rows[0]).toMatchObject({ pax: 4, paidByBy: stored.paidByBy, advanceId: "adv_1" });
    expect(m.amountChanges).toHaveLength(1);
  });

  it("without allowPayerChange (a paid job) the count stays as it was recorded", () => {
    const m = mergeServerOwned([ticket({ pax: 5 })], [ticket({ pax: 4 })], "This sheet");
    expect(m.conflicts).toHaveLength(1);
  });

  it("a certificate or a settlement still holds the exact expense", () => {
    const certified = ticket({ pax: 5, evidenceWaiver: waiver } as Partial<ProtectedRow>);
    expect(mergeServerOwned([certified], [ticket({ pax: 4 })], "This sheet", { allowPayerChange: true }).conflicts).toHaveLength(1);
    const settled = ticket({ pax: 5, advanceSettlement: { entryId: "e", advanceId: "a", advanceNo: "ADV-1" } } as Partial<ProtectedRow>);
    expect(mergeServerOwned([settled], [ticket({ pax: 4 })], "This sheet", { allowPayerChange: true }).conflicts).toHaveLength(1);
  });

  it("two rows that read the same but for the amount cannot be told apart, so it is refused", () => {
    const m = mergeServerOwned([ticket({ pax: 5 }), ticket({ pax: 3 })], [ticket({ pax: 4 }), ticket({ pax: 3 })], "This sheet", { allowPayerChange: true });
    expect(m.conflicts).toHaveLength(1);
  });

  it("with allowPayerChange the same expense may take another payer: the old stamp is dropped, the change reported", () => {
    const m = mergeServerOwned([ticket()], [{ ...ticket({ paidBy: "advance" }), paidByBy: undefined, paidByAt: undefined }], "This sheet", { allowPayerChange: true });
    expect(m.conflicts).toEqual([]);
    expect(m.rows[0]).toMatchObject({ paidBy: "advance" });
    expect(m.rows[0].paidByBy).toBeUndefined(); // stamped afresh by the save with who chose it
    expect(m.payerChanges).toEqual([{ row: "Temple ticket (example)", from: "company", to: "advance" }]);
  });
  it("without it (a paid job, or not an operator) the recorded payer stays and the change is refused", () => {
    const m = mergeServerOwned([ticket()], [ticket({ paidBy: "advance" })], "This sheet");
    expect(m.conflicts.join(" ")).toMatch(/carries a recorded payer/);
  });
  it("only the payer may change: a new price is still refused", () => {
    const m = mergeServerOwned([ticket()], [ticket({ paidBy: "advance", price: 600 })], "This sheet", { allowPayerChange: true });
    expect(m.conflicts.join(" ")).toMatch(/carries a recorded payer/);
  });
  it("a row with an accepted waiver keeps needing the exact expense", () => {
    const m = mergeServerOwned([ticket({ evidenceWaiver: waiver } as Partial<ProtectedRow>)], [ticket({ paidBy: "advance" })], "This sheet", { allowPayerChange: true });
    expect(m.conflicts.join(" ")).toMatch(/accepted receipt waiver/);
  });
});

describe("mergeServerOwned — a stamped row that was the wrong expense (owner, 7 Dec 2026)", () => {
  const bus = (over: Partial<ProtectedRow> = {}) => stamped({ description: "Bus (example)", price: 15, pax: 3, expenseType: "transport", paidBy: "guide", paidBySource: "operator", ...over } as Partial<ProtectedRow>);
  const shop = { description: "Shop snack (example)", price: 40, pax: 3, expenseType: "other", paidBy: "guide" } as ProtectedRow;
  it("on an unpaid job an operator may rewrite it as a different expense; the old row is named, no stamp carried", () => {
    const m = mergeServerOwned([bus()], [shop], "This sheet", { allowPayerChange: true });
    expect(m.conflicts).toEqual([]);
    expect(m.rows[0]).toMatchObject({ description: "Shop snack (example)" });
    expect(m.rows[0].paidByBy).toBeUndefined();
    expect(m.rowChanges).toEqual([{ row: "Bus (example)", was: expect.stringContaining("Bus (example)") }]);
  });
  it("or remove it", () => {
    const m = mergeServerOwned([bus()], [], "This sheet", { allowPayerChange: true });
    expect(m.conflicts).toEqual([]);
    expect(m.rowChanges).toHaveLength(1);
  });
  it("is refused once the job is paid or in a payment", () => {
    expect(mergeServerOwned([bus()], [shop], "This sheet").conflicts).toHaveLength(1);
  });
  it("still holds when it carries a waiver", () => {
    expect(mergeServerOwned([bus({ evidenceWaiver: waiver } as Partial<ProtectedRow>)], [shop], "This sheet", { allowPayerChange: true }).conflicts).toHaveLength(1);
  });
});
