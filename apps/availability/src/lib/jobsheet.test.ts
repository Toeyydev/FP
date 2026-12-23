import { describe, it, expect } from "vitest";
import { foodCostRows, reportedFoodCost, FOOD_COST_DESCRIPTION, FOOD_COST_OVER_DESCRIPTION, adoptReportedLine, adoptReportedExpenses, droppedByAdoption, jobSheetDriveName, splitSlipDriveName, combinedSlipDriveName, expenseAmount, computeTotals, makeRef, thb, DEFAULT_GUIDE_FEE, guideFeeOrStandard, applyReportedAttendance, defaultExpensesForTour, noShowStatus, syncAttractionTickets, fillDownExpensePax, toggleApproval, isApproved, receiptDriveName, expenseCategory, expenseCategoryLabel, expenseAccountingStatus, tourExpenseAccountingReady, DEFAULT_EXPENSES, STANDARD_EXPENSE_DESCRIPTIONS, standardExpenseDescription, upgradeStandardDescriptions, guideFeeWhtRule, feeIsWhtFree, type Expense, jobCostBreakdown, uncategorisedExpenseRows, stampReviewTaxFree } from "@/lib/jobsheet";

describe("jobsheet — fixed standard expense descriptions", () => {
  it("offers the three guide-inclusive labels in their canonical spelling", () => {
    expect(STANDARD_EXPENSE_DESCRIPTIONS.map((x) => x.description)).toEqual([
      "Water (Inc. Guide)", "Bus (Inc. Guide)", "Ferry (Inc. Guide)",
    ]);
  });

  it("recognises legacy short labels without capturing unrelated descriptions", () => {
    expect(standardExpenseDescription("Water")?.description).toBe("Water (Inc. Guide)");
    expect(standardExpenseDescription("Bus")?.description).toBe("Bus (Inc. Guide)");
    expect(standardExpenseDescription("Ferry")?.description).toBe("Ferry (Inc. Guide)");
    expect(standardExpenseDescription("Private bus charter")).toBeNull();
    expect(standardExpenseDescription("Grand Palace")).toBeNull();
  });
});

describe("jobsheet — fill down expense pax", () => {
  const rows = [
    { description: "Water (Inc. Guide)", price: 10, pax: null },
    { description: "Grand Palace", price: 500, pax: null },
    { description: "Lotus (Inc. Guide)", price: 10, pax: null },
  ];
  it("sets ticket lines to the guest count and (Inc. Guide) lines to +1", () => {
    const out = fillDownExpensePax(rows, 4);
    expect(out.map((e) => e.pax)).toEqual([5, 4, 5]);
  });
  it("floors and clamps a bad count to 0 without going negative", () => {
    expect(fillDownExpensePax(rows, -3).map((e) => e.pax)).toEqual([1, 0, 1]);
    expect(fillDownExpensePax(rows, 2.9).map((e) => e.pax)).toEqual([3, 2, 3]);
  });
  it("does not mutate the input rows", () => {
    fillDownExpensePax(rows, 6);
    expect(rows.every((e) => e.pax === null)).toBe(true);
  });
});

describe("jobsheet — food tour default expenses (owner 2026-12-10)", () => {
  const names = (rows: { description: string }[]) => rows.map((e) => e.description);
  it("gives a food tour Water and the food total only — by id or by name", () => {
    for (const rows of [defaultExpensesForTour("", "T-009"), defaultExpensesForTour("Any renamed title", "T-007"), defaultExpensesForTour("Eat Like a Local — China Town", null)]) {
      expect(names(rows)).toEqual(["Water (Inc. Guide)", FOOD_COST_DESCRIPTION]);
    }
  });
  it("leaves the food row empty until the guide reports it", () => {
    const food = defaultExpensesForTour("", "T-008").find((e) => e.description === FOOD_COST_DESCRIPTION)!;
    expect(food.price).toBeNull();
    expect(food.expenseType).toBe("meal");
  });
  it("keeps the temple set for other tours", () => {
    const rows = names(defaultExpensesForTour("Wat Phra Kaew & Grand Palace", "T-001"));
    expect(rows).toContain("Grand Palace");
    expect(rows).toContain("Ferry (Inc. Guide)");
    expect(rows).not.toContain(FOOD_COST_DESCRIPTION);
  });
});

describe("jobsheet — lotus fee only for Wat Pho & Wat Arun tours", () => {
  const hasLotus = (name: string) => defaultExpensesForTour(name).some((e) => /lotus/i.test(e.description));
  it("includes the lotus fee when the tour visits both Wat Pho and Wat Arun", () => {
    expect(hasLotus("Wat Phra Kaew & Grand Palace, Wat Pho & Wat Arun")).toBe(true);
    expect(hasLotus("Wat Pho & Wat Arun Guided Tour")).toBe(true);
  });
  it("drops the lotus fee for tours that don't visit both temples", () => {
    expect(hasLotus("Wat Phra Kaew & Grand Palace")).toBe(false); // no Wat Arun
    expect(hasLotus("Wat Pho Evening Visit with Temple Cats")).toBe(false); // no Wat Arun
    expect(hasLotus("Eat Like a Local — China Town")).toBe(false);
    expect(hasLotus("")).toBe(false);
  });
});

describe("jobsheet — money math", () => {
  it("expenseAmount = price × pax, guarding nulls", () => {
    expect(expenseAmount({ description: "Water", price: 10, pax: 6 })).toBe(60);
    expect(expenseAmount({ description: "x", price: null, pax: 5 })).toBe(0);
    expect(expenseAmount({ description: "x", price: 10, pax: null })).toBe(0);
  });

  it("computeTotals applies withholding tax and sums correctly", () => {
    const t = computeTotals(
      [{ description: "Water", price: 10, pax: 6 }], // 60
      { price: 1000, time: 1, whtPct: 3 },
    );
    expect(t.totalExpenses).toBe(60);
    expect(t.gross).toBe(1000);
    expect(t.wht).toBe(30); // 3% of 1000
    expect(t.netGuideFee).toBe(970); // 1000 - 30
    expect(t.grandTotal).toBe(1030); // 60 + 970
  });

  it("handles an empty sheet with the default fee", () => {
    const t = computeTotals([], DEFAULT_GUIDE_FEE);
    expect(t.totalExpenses).toBe(0);
    expect(t.grandTotal).toBe(t.netGuideFee);
  });

  it("makeRef builds the FOLK-BKK reference", () => {
    expect(makeRef("2026-06-08", 2)).toBe("FOLK-BKK-20260608-02");
    expect(makeRef("2026-12-31", 11)).toBe("FOLK-BKK-20261231-11");
  });

  it("thb formats Thai baht with two decimals", () => {
    expect(thb(1030)).toBe("฿1,030.00");
    expect(thb(0)).toBe("฿0.00");
  });
});

describe("applyReportedAttendance", () => {
  const mk = (rows: [number, "included" | "not" | ""][]) =>
    rows.map(([p, t], i) => ({ name: `b${i}`, bookingNo: `B${i}`, bookedPax: p, actualPax: null, tickets: t, status: "" }));

  it("removes absent guests from the largest group first and re-syncs included tickets", () => {
    const bookings = mk([[5, "included"], [3, "included"]]);
    const expenses = [{ description: "Grand Palace entrance", price: 500, pax: 8 }, { description: "Lunch", price: 200, pax: 8 }];
    const out = applyReportedAttendance(bookings, expenses, 2);
    const total = out.bookings.reduce((s, b) => s + (b.actualPax ?? 0), 0);
    expect(total).toBe(6); // 8 booked - 2 absent
    const gp = out.expenses.find((e) => e.description.startsWith("Grand Palace"))!;
    expect(gp.pax).toBe(6); // attraction tickets follow actual attendance
    const lunch = out.expenses.find((e) => e.description === "Lunch")!;
    expect(lunch.pax).toBe(8); // non-attraction expense untouched
  });

  it("only counts included-ticket guests for attraction pax", () => {
    const bookings = mk([[4, "included"], [4, "not"]]);
    const out = applyReportedAttendance(bookings, [{ description: "Wat Pho fee", price: 100, pax: 0 }], 0);
    const wp = out.expenses[0];
    expect(wp.pax).toBe(4); // only the 'included' group
  });

  it("never drives a group below zero", () => {
    const out = applyReportedAttendance(mk([[2, "included"]]), [], 10);
    expect(out.bookings[0].actualPax).toBe(0);
  });
});

describe("noShowStatus — whole vs partial vs present", () => {
  it("none absent → present (empty status)", () => {
    expect(noShowStatus(0, 8)).toBe("");
  });
  it("some absent → partial (booked 8, 3 didn't come)", () => {
    expect(noShowStatus(3, 8)).toBe("partial");
  });
  it("all absent → whole no-show", () => {
    expect(noShowStatus(8, 8)).toBe("no-show");
  });
  it("over-count clamps to whole no-show, and null pax with any absent reads as no-show", () => {
    expect(noShowStatus(9, 8)).toBe("no-show");
    expect(noShowStatus(1, null)).toBe("no-show");
  });
});

describe("syncAttractionTickets", () => {
  it("re-syncs attraction ticket pax to included guests who came, leaving other expenses alone", () => {
    const bookings = [
      { name: "a", bookingNo: "A", bookedPax: 8, actualPax: 5, tickets: "included" as const, status: "partial" },
      { name: "b", bookingNo: "B", bookedPax: 3, actualPax: 3, tickets: "not" as const, status: "" },
    ];
    const out = syncAttractionTickets(bookings, [{ description: "Grand Palace entrance", price: 500, pax: 11 }, { description: "Lunch", price: 200, pax: 11 }]);
    expect(out.find((e) => e.description.startsWith("Grand Palace"))!.pax).toBe(5); // only the 5 who came on the included booking
    expect(out.find((e) => e.description === "Lunch")!.pax).toBe(11); // untouched
  });

  it("leaves attraction ticket pax unchanged while any guest row is unknown", () => {
    const bookings = [
      { name: "a", bookingNo: "A", bookedPax: 2, actualPax: 2, tickets: "included" as const, status: "" },
      { name: "b", bookingNo: "B", bookedPax: 3, actualPax: 2, tickets: "" as const, status: "partial" },
    ];
    const expenses = [{ description: "Grand Palace entrance", price: 500, pax: 5 }, { description: "Lunch", price: 200, pax: 5 }];
    expect(syncAttractionTickets(bookings, expenses)).toEqual(expenses);
  });
});

describe("jobsheet — finance approval", () => {
  it("toggles between unapproved and APPROVED", () => {
    expect(toggleApproval(null)).toBe("APPROVED");
    expect(toggleApproval(undefined)).toBe("APPROVED");
    expect(toggleApproval("APPROVED")).toBe(null);
  });
  it("isApproved is true only for APPROVED", () => {
    expect(isApproved("APPROVED")).toBe(true);
    expect(isApproved(null)).toBe(false);
    expect(isApproved(undefined)).toBe(false);
    expect(isApproved("DRAFT")).toBe(false);
  });
});

describe("jobsheet — enriched expense fields don't change the payout math", () => {
  it("computeTotals bills price × pax and ignores unit / category / paidBy / estimate metadata", () => {
    const plain = computeTotals([{ description: "Grand Palace", price: 500, pax: 4 }], DEFAULT_GUIDE_FEE);
    const enriched = computeTotals(
      [{
        description: "Grand Palace", price: 500, pax: 4,
        unit: "คน", expenseType: "entrance", paidBy: "guide", reimbursementRequired: true,
        estimatedAmount: 480, actualAmount: 500, receiptUrl: "https://drive.example/x", notes: "kept receipt",
      }],
      DEFAULT_GUIDE_FEE,
    );
    expect(enriched.totalExpenses).toBe(2000); // 500 × 4 — the extra fields are inert
    expect(enriched.grandTotal).toBe(plain.grandTotal);
  });
});

describe("jobsheet — receiptDriveName", () => {
  it("names a guide's receipt apart from the operator's row of the same number", () => {
    const operator = receiptDriveName({ ref: "FOLK-BKK-20260808-01", guideId: "G-001", date: "2026-08-08", slotIdx: 0, index: 0, description: "Grand Palace", ext: "jpg" });
    const guide = receiptDriveName({ ref: "FOLK-BKK-20260808-01", guideId: "G-001", date: "2026-08-08", slotIdx: 0, index: 0, description: "Grand Palace", ext: "jpg", from: "guide" });
    expect(guide).toBe("FOLK-BKK-20260808-01 — guide receipt G1 Grand Palace — G-001 — 2026-08-08 — slot 0.jpg");
    expect(guide).not.toBe(operator);
  });

  it("is unique per expense row (ref + E<n>) even for identical descriptions", () => {
    const a = receiptDriveName({ ref: "FOLK-BKK-20260808-01", guideId: "G-001", date: "2026-08-08", slotIdx: 0, index: 0, description: "Grand Palace", ext: "jpg" });
    const b = receiptDriveName({ ref: "FOLK-BKK-20260808-01", guideId: "G-001", date: "2026-08-08", slotIdx: 0, index: 1, description: "Grand Palace", ext: "jpg" });
    expect(a).toBe("FOLK-BKK-20260808-01 — receipt E1 Grand Palace — G-001 — 2026-08-08 — slot 0.jpg");
    expect(a).not.toBe(b); // same description, different row → a different Drive file
  });
  it("says NO-JOB without a ref and sanitises the description", () => {
    const n = receiptDriveName({ ref: null, guideId: "G-002", date: "2026-08-08", slotIdx: 0, index: 2, description: 'Taxi / airport "run"', ext: "pdf" });
    expect(n).toBe("NO-JOB — receipt E3 Taxi airport run — G-002 — 2026-08-08 — slot 0.pdf");
  });
});

describe("expense categories — accounting mapping", () => {
  it("resolves the stored short key AND the canonical code to the same category", () => {
    expect(expenseCategory({ expenseType: "entrance" })).toBe("entrance");
    expect(expenseCategory({ expenseType: "ENTRANCE_TICKET" })).toBe("entrance");
    // Matching is case-insensitive, so a code typed in any case resolves; a DISPLAY
    // LABEL that isn't also a code (e.g. "Meal / Refreshment") does not.
    expect(expenseCategory({ expenseType: "entrance_ticket" })).toBe("entrance");
    expect(expenseCategory({ expenseType: "Meal / Refreshment" })).toBe(null);
    expect(expenseCategory({ expenseType: "TRANSPORTATION" })).toBe("transport");
    expect(expenseCategory({ expenseType: "MEAL_REFRESHMENT" })).toBe("meal");
    expect(expenseCategory({ expenseType: "OTHER_TOUR_COST" })).toBe("other");
  });

  it("treats an untagged legacy row as uncategorised, never as a default", () => {
    expect(expenseCategory({})).toBe(null);
    expect(expenseCategory({ expenseType: "" })).toBe(null);
    expect(expenseCategory({ expenseType: "guide_fee" })).toBe(null); // not a tour-expense category
    expect(expenseCategoryLabel({})).toBe("Uncategorised");
  });

  it("never infers a category from the description", () => {
    // A row literally described as a Grand Palace ticket is still uncategorised
    // until someone sets the key — descriptions are free text, not accounting keys.
    expect(expenseCategory({ expenseType: undefined } as never)).toBe(null);
    expect(expenseAccountingStatus({ expenseType: undefined })).toBe("REVIEW");
  });

  it("OTHER_TOUR_COST is never auto-approved for accounting", () => {
    expect(expenseAccountingStatus({ expenseType: "other" })).toBe("REVIEW");
    expect(expenseAccountingStatus({ expenseType: "OTHER_TOUR_COST" })).toBe("REVIEW");
    expect(expenseAccountingStatus({ expenseType: "entrance" })).toBe("READY");
    expect(expenseAccountingStatus({ expenseType: "transport" })).toBe("READY");
    expect(expenseAccountingStatus({ expenseType: "meal" })).toBe("READY");
  });

  it("sheet readiness needs every billed row categorised — review rewards excluded", () => {
    const ready: Expense[] = [
      { description: "Grand Palace", price: 500, pax: 2, expenseType: "entrance" },
      { description: "Boat", price: 100, pax: 2, expenseType: "transport" },
      { description: "Review reward", price: 50, pax: 1 }, // guide compensation, not tour cost
    ];
    expect(tourExpenseAccountingReady(ready)).toBe(true);

    const oneUntagged = [...ready, { description: "Parking", price: 40, pax: 1 } as Expense];
    expect(tourExpenseAccountingReady(oneUntagged)).toBe(false);

    const oneOther = [...ready, { description: "Tip", price: 40, pax: 1, expenseType: "other" } as Expense];
    expect(tourExpenseAccountingReady(oneOther)).toBe(false);

    // Zero-amount rows are template placeholders, not costs — they don't block sync.
    expect(tourExpenseAccountingReady([...ready, { description: "Ferry", price: null, pax: null } as Expense])).toBe(true);
    // An empty sheet is not "ready", it is empty.
    expect(tourExpenseAccountingReady([])).toBe(false);
  });

  it("the standard template ships categorised, so new sheets start ready", () => {
    expect(DEFAULT_EXPENSES.every((e) => expenseCategory(e) !== null)).toBe(true);
  });

  it("VAT/WHT metadata on an expense changes no total", () => {
    const fee = { price: 1000, time: 1, whtPct: 3 };
    const plain: Expense[] = [{ description: "Grand Palace", price: 500, pax: 2 }];
    const taxed: Expense[] = [{ description: "Grand Palace", price: 500, pax: 2, vat: "vat7", wht: "wht3" }];
    expect(computeTotals(taxed, fee)).toEqual(computeTotals(plain, fee));
  });
});

describe("job-sheet document totals add up", () => {
  // Regression guard for a real defect in the Drive job sheet: its expense TABLE
  // filtered review rewards out while its summary line printed computeTotals()
  // .totalExpenses (which includes them) next to a separate "Review Reward" line —
  // so the reward was counted twice and the visible items did not sum to the
  // printed Total. Any document that lists a Review Reward separately must take
  // its "Tour Expenses" figure from jobCostBreakdown().tourExpenses.
  const fee = { price: 1500, time: 1, whtPct: 3 };
  const expenses: Expense[] = [
    { description: "Grand Palace ticket", price: 500, pax: 1, expenseType: "entrance" },
    { description: "Boat to Wat Arun", price: 200, pax: 1, expenseType: "transport" },
    { description: "Drinking water", price: 60, pax: 1, expenseType: "meal" },
    { description: "Review reward", price: 100, pax: 1 },
  ];

  it("tourExpenses excludes the review reward that totalExpenses includes", () => {
    const t = computeTotals(expenses, fee);
    const cost = jobCostBreakdown(expenses, fee, null, []);
    expect(cost.tourExpenses).toBe(760);   // what the expense table lists
    expect(t.totalExpenses).toBe(860);     // + the reward, for the payout
    expect(cost.reviewOwn).toBe(100);
  });

  it("the summary's line items sum to Total Company Cost", () => {
    const t = computeTotals(expenses, fee);
    const cost = jobCostBreakdown(expenses, fee, null, []);
    expect(cost.tourExpenses + cost.reviewOwn + t.gross).toBe(cost.jobExpenses);
    // Using totalExpenses here instead is the double-count that was shipped.
    expect(t.totalExpenses + cost.reviewOwn + t.gross).not.toBe(cost.jobExpenses);
  });

  it("Net Pay to Guide still reimburses the reward — the split is presentation only", () => {
    const t = computeTotals(expenses, fee);
    // The reward is paid in full and withheld on: 3% of the fee AND of the ฿100
    // reward, so the net fee carries ฿48, not ฿45 (owner decision 2026-09-23).
    expect(t.whtBase).toBe(1600);
    expect(t.wht).toBe(48);
    expect(t.grandTotal).toBe(860 + (1500 - 48)); // expenses incl. reward + net fee
  });
});

describe("receipt identity for legacy refs", () => {
  it.each([null, "FOLK-BKK-20300513-01"])("separates guides and slots for ref %s", (ref) => {
    const opts = { ref, guideId: "G-001", date: "2030-05-13", slotIdx: 0, index: 0, description: "Grand Palace", ext: "jpg" };
    const names = [opts, { ...opts, guideId: "G-002" }, { ...opts, slotIdx: 1 }].map(receiptDriveName);
    expect(new Set(names).size).toBe(3);
    expect(receiptDriveName(opts)).toBe(names[0]);
  });
});

describe("Drive names never collide for different jobs", () => {
  const job = { ref: "FOLK-BKK-20300101-01", guideName: "Guide Same", date: "2030-01-01", guideId: "G-TEST1", slotIdx: 0 };
  it("two sheets sharing a legacy ref get different document names — same display name or same guide on another slot", () => {
    const names = [job, { ...job, guideId: "G-TEST2" }, { ...job, slotIdx: 2 }].map((j) => jobSheetDriveName(j));
    expect(new Set(names).size).toBe(3);
    expect(jobSheetDriveName(job, ".pdf")).toBe("FOLK-BKK-20300101-01 — Guide Same — 2030-01-01 — G-TEST1 — slot 0.pdf");
    expect(jobSheetDriveName(job)).toBe(jobSheetDriveName({ ...job })); // the same job still replaces its own document
  });
  it("split-payment slips are one file per transfer", () => {
    const o = { guideId: "G-TEST1", guideName: "Guide Same", date: "2030-01-01", slotIdx: 0, seq: 1, ext: "jpg" };
    expect(splitSlipDriveName({ ...o, uniqueId: "a" })).not.toBe(splitSlipDriveName({ ...o, uniqueId: "b" }));
    expect(splitSlipDriveName({ ...o, uniqueId: "a" })).not.toBe(splitSlipDriveName({ ...o, slotIdx: 2, uniqueId: "a" }));
  });
  it("a combined slip is named by its exact set of jobs, in any order", () => {
    const hash = (s: string) => s; // identity keeps the test readable
    const base = { guideId: "G-TEST1", guideName: "Guide Same", dateLabel: "1 Jan 2030", ext: "jpg" };
    const ab = combinedSlipDriveName({ ...base, jobs: [{ date: "2030-01-01", slotIdx: 0 }, { date: "2030-01-01", slotIdx: 2 }] }, hash);
    const ba = combinedSlipDriveName({ ...base, jobs: [{ date: "2030-01-01", slotIdx: 2 }, { date: "2030-01-01", slotIdx: 0 }] }, hash);
    const other = combinedSlipDriveName({ ...base, jobs: [{ date: "2030-01-01", slotIdx: 0 }, { date: "2030-01-01", slotIdx: 3 }] }, hash);
    expect(ab).toBe(ba);
    expect(ab).not.toBe(other);
  });
});

describe("jobsheet — adopting a guide's reported expenses", () => {
  const official: Expense[] = [
    { description: "Water (Inc. Guide)", price: 10, pax: 8, paidBy: "company" },
    { description: "Bus (Inc. Guide)", price: 15, pax: 8 },
  ];
  it("takes the guide's figures and payer for a line the operator left without one", () => {
    expect(adoptReportedLine(official[1], { description: "Bus (Inc. Guide)", price: 15, pax: 5, paidBy: "guide" }))
      .toEqual({ description: "Bus (Inc. Guide)", price: 15, pax: 5, paidBy: "guide" });
  });
  it("keeps a payer the operator already recorded", () => {
    expect(adoptReportedLine(official[0], { description: "Water (Inc. Guide)", price: 10, pax: 5, paidBy: "guide" }))
      .toEqual({ description: "Water (Inc. Guide)", price: 10, pax: 5, paidBy: "company" });
  });
  it("copies a blank from the guide verbatim", () => {
    expect(adoptReportedLine(official[1], { description: "Bus (Inc. Guide)", price: null, pax: null })).toMatchObject({ price: null, pax: null });
    expect(adoptReportedLine(official[1], { description: "Bus (Inc. Guide)", price: 15, pax: 0 }).paidBy).toBeUndefined();
  });
  it("adopting the whole report keeps recorded payers and takes the guide's elsewhere", () => {
    const out = adoptReportedExpenses(official, [
      { description: " water (inc. guide) ", price: 10, pax: 5, paidBy: "guide" },
      { description: "Bus (Inc. Guide)", price: 15, pax: 5, paidBy: "guide" },
      { description: "Taxi", price: 100, pax: 1, paidBy: "guide" },
    ]);
    expect(out.map((e) => [e.pax, e.paidBy])).toEqual([[5, "company"], [5, "guide"], [1, "guide"]]);
  });
  it("rows a company advance or the company paid stay: the guide never reports them", () => {
    const official: Expense[] = [
      { description: "Water (Inc. Guide)", price: 10, pax: null },
      { description: "Temple ticket (example)", price: 500, pax: 2, expenseType: "entrance", paidBy: "advance" },
      { description: "Boat (example)", price: 50, pax: 2, paidBy: "company" },
    ];
    const out = adoptReportedExpenses(official, [{ description: "Water", price: 10, pax: 8 }]);
    expect(out.map((e) => e.description)).toEqual(["Temple ticket (example)", "Boat (example)", "Water"]);
    expect(out[0]).toEqual(official[1]);
    expect(droppedByAdoption(official, [{ description: "Water", price: 10, pax: 8 }]).map((e) => e.description)).toEqual(["Water (Inc. Guide)"]);
  });
  it("adoption carries where the payer came from, so a default stays marked unconfirmed", () => {
    const reported: Expense = { description: "Bus (Inc. Guide)", price: 15, pax: 5, paidBy: "guide", paidBySource: "default-after-tour" };
    expect(adoptReportedLine(official[1], reported)).toMatchObject({ paidBy: "guide", paidBySource: "default-after-tour" });
    expect(adoptReportedExpenses(official, [reported]).find((e) => e.description === "Bus (Inc. Guide)")).toMatchObject({ paidBy: "guide", paidBySource: "default-after-tour" });
    // The operator's own payer wins and is labelled as the operator's.
    expect(adoptReportedExpenses(official, [{ ...reported, description: "Water (Inc. Guide)" }])[0]).toMatchObject({ paidBy: "company", paidBySource: "operator" });
  });
});

describe("guideFeeOrStandard — an entered zero fee is a fee of zero", () => {
  it("keeps ฿0 — a job run together with another pays no fee of its own", () => {
    const zero = { price: 0, time: 1, whtPct: 0 };
    expect(guideFeeOrStandard(zero)).toBe(zero);
    expect(computeTotals([], guideFeeOrStandard(zero))).toMatchObject({ gross: 0, wht: 0, netGuideFee: 0 });
  });
  it("keeps 0 × no price as zero, not the standard fee", () => {
    const none = { price: null, time: 0, whtPct: null };
    expect(computeTotals([], guideFeeOrStandard(none)).gross).toBe(0);
  });
  it("gives the standard fee only when no fee was entered at all", () => {
    expect(guideFeeOrStandard({})).toBe(DEFAULT_GUIDE_FEE);
    expect(guideFeeOrStandard(null)).toBe(DEFAULT_GUIDE_FEE);
    expect(guideFeeOrStandard({ price: null, time: 1, whtPct: 3 })).toBe(DEFAULT_GUIDE_FEE);
    const entered = { price: 1300, time: 1, whtPct: 3 };
    expect(guideFeeOrStandard(entered)).toBe(entered);
  });
});

describe("uncategorisedExpenseRows — rows a PEAK document would refuse", () => {
  it("names billed rows with no category, numbered as the sheet numbers them", () => {
    const rows = [
      { description: "Water", price: 10, pax: 2 },
      { description: "Review reward", price: 50, pax: 1 },
      { description: "Bus", price: 15, pax: 3, expenseType: "transport" },
      { description: "Ferry", price: 5.5, pax: 4 },
      { description: "Blank", price: null, pax: null },
    ] as Expense[];
    expect(uncategorisedExpenseRows(rows)).toEqual([
      { rowNo: 1, description: "Water", amount: 20 },
      { rowNo: 3, description: "Ferry", amount: 22 },
    ]);
  });
  it("an unrecognised category counts as none", () => {
    expect(uncategorisedExpenseRows([{ description: "Tuk-tuk", price: 40, pax: 1, expenseType: "rickshaw" }] as Expense[])).toHaveLength(1);
  });
  it("a fully categorised sheet has none", () => {
    expect(uncategorisedExpenseRows([{ description: "Bus", price: 15, pax: 3, expenseType: "transport" }] as Expense[])).toEqual([]);
  });
});


describe("review rows carry no tax from 2026-10-06 — stampReviewTaxFree and computeTotals", () => {
  const ferry = { description: "Ferry", price: 15, pax: 2 } as Expense;
  const r50 = (pax: number, taxFree?: boolean) => ({ description: "Review reward", price: 50, pax, ...(taxFree ? { taxFree: true } : {}) }) as Expense;
  const fee = { price: 1000, time: 1, whtPct: 3 };
  it("a review row the sheet did not have is tax-free; an old one stays taxed wherever it moves", () => {
    const { rows, added } = stampReviewTaxFree([ferry, r50(2)], [r50(2), ferry, r50(4)]);
    expect(added).toBe(1);
    expect(rows.map((r) => r.taxFree === true)).toEqual([false, false, true]);
  });
  it("a changed count is a new row (tax-free); a tax-free row re-saved stays tax-free", () => {
    expect(stampReviewTaxFree([r50(2)], [r50(3)]).rows[0].taxFree).toBe(true);
    expect(stampReviewTaxFree([r50(2, true)], [r50(2)]).rows[0].taxFree).toBe(true);
  });
  it("what a browser sends for taxFree is ignored — an old taxed row cannot be made tax-free, and no other row carries it", () => {
    const { rows } = stampReviewTaxFree([r50(2)], [r50(2, true), { ...ferry, taxFree: true } as Expense]);
    expect(rows[0].taxFree).toBeUndefined();
    expect(rows[1].taxFree).toBeUndefined();
  });
  it("a tax-free review is paid in full; an old one is still withheld on with the fee", () => {
    const now = computeTotals([r50(4, true)], fee);
    expect({ base: now.whtBase, wht: now.wht, onReview: now.whtOnReview, review: now.reviewReward }).toEqual({ base: 1000, wht: 30, onReview: 0, review: 200 });
    const before = computeTotals([r50(4)], fee);
    expect({ base: before.whtBase, wht: before.wht, onReview: before.whtOnReview }).toEqual({ base: 1200, wht: 36, onReview: 6 });
  });
});

describe("upgrading old short names on Save", () => {
  const stamp = { paidBy: "guide", paidBySource: "operator", paidByBy: "u_ops", paidByAt: "2030-01-01T00:00:00.000Z" };
  it("upgrades an unprotected row's old name to the fixed label and type", () => {
    const [w] = upgradeStandardDescriptions([{ description: "Water", price: 10, pax: 2 } as Expense]);
    expect(w.description).toBe("Water (Inc. Guide)");
    expect(w.expenseType).toBe(standardExpenseDescription("Water")!.expenseType);
  });
  it("leaves a protected row exactly as it is — a confirmed payer, a waiver, a certificate request or a settlement", () => {
    const rows = [
      { description: "Water", price: 10, pax: 2, ...stamp },
      { description: "Bus", price: 15, pax: 3, evidenceWaiver: { waived: true } },
      { description: "Ferry", price: 5.5, pax: 4, certificateRequest: { requested: true } },
      { description: "Water", price: 10, pax: 1, advanceSettlement: { id: "s1" } },
    ] as unknown as Expense[];
    expect(upgradeStandardDescriptions(rows)).toEqual(rows);
  });
  it("on a mixed sheet upgrades only the unprotected rows", () => {
    const out = upgradeStandardDescriptions([{ description: "Bus", price: 15, pax: 3, ...stamp }, { description: "Bus", price: 15, pax: 3 }] as unknown as Expense[]);
    expect(out.map((e) => e.description)).toEqual(["Bus", "Bus (Inc. Guide)"]);
  });
  it("leaves other descriptions alone", () => {
    const rows = [{ description: "Grand Palace", price: 500, pax: 2 }] as Expense[];
    expect(upgradeStandardDescriptions(rows)).toEqual(rows);
  });
});

describe("guide fee under ฿1,000 — no withholding (owner 2026-10-25)", () => {
  it("a half fee or a ฿500 fee takes 0%", () => {
    expect(guideFeeWhtRule({ price: 1000, time: 0.5, whtPct: 3 })).toEqual({ price: 1000, time: 0.5, whtPct: 0 });
    expect(guideFeeWhtRule({ price: 500, time: 1, whtPct: 3 }).whtPct).toBe(0);
    expect(feeIsWhtFree({ price: 999, time: 1, whtPct: 3 })).toBe(true);
  });
  it("exactly ฿1,000 or more keeps the rate entered", () => {
    expect(guideFeeWhtRule({ price: 1000, time: 1, whtPct: 3 }).whtPct).toBe(3);
    expect(guideFeeWhtRule({ price: 1500, time: 1, whtPct: 5 }).whtPct).toBe(5);
    expect(feeIsWhtFree({ price: 1000, time: 1, whtPct: 3 })).toBe(false);
  });
  it("taken back up from under ฿1,000, the rule's 0% becomes the standard 3%", () => {
    expect(guideFeeWhtRule({ price: 1000, time: 1, whtPct: 0 }, { price: 1000, time: 0.5, whtPct: 0 }).whtPct).toBe(3);
  });
  it("a 0% entered on a full fee is the operator's and stays", () => {
    expect(guideFeeWhtRule({ price: 1200, time: 1, whtPct: 0 }, { price: 1200, time: 1, whtPct: 3 }).whtPct).toBe(0);
  });
});


describe("foodCostRows — a food tour's one food total against the advance", () => {
  it("with no advance, the guide's own money, paid back", () => {
    expect(foodCostRows(1850, 0)).toEqual([expect.objectContaining({ description: FOOD_COST_DESCRIPTION, price: 1850, pax: 1, expenseType: "meal", paidBy: "guide" })]);
  });
  it("within the advance, from the advance — the rest is returned", () => {
    expect(foodCostRows(1850, 2000)).toEqual([expect.objectContaining({ price: 1850, paidBy: "advance" })]);
    expect(foodCostRows(2000, 2000)).toEqual([expect.objectContaining({ price: 2000, paidBy: "advance" })]);
  });
  it("above the advance, the advance in full and the difference as the guide's own money", () => {
    expect(foodCostRows(2100, 2000)).toEqual([
      expect.objectContaining({ description: FOOD_COST_DESCRIPTION, price: 2000, paidBy: "advance" }),
      expect.objectContaining({ description: FOOD_COST_OVER_DESCRIPTION, price: 100, paidBy: "guide" }),
    ]);
  });
  it("nothing spent is nothing reported, and the form reopens on what was sent", () => {
    expect(foodCostRows(0, 2000)).toEqual([]);
    expect(reportedFoodCost(foodCostRows(2100, 2000))).toBe(2100);
  });
});

describe("defaultExpensesForTour — Private tour (owner 2026-12-23)", () => {
  it("guests pay their own temple tickets: no ticket rows; Water, Ferry, Lotus and Bus stay", () => {
    const rows = defaultExpensesForTour("Private · Grand Palace, Wat Pho & Wat Arun", "T-010").map((e) => e.description);
    expect(rows).not.toContain("Grand Palace");
    expect(rows).not.toContain("Wat Pho");
    expect(rows).not.toContain("Wat Arun");
    expect(rows).toEqual(expect.arrayContaining(["Water (Inc. Guide)", "Ferry (Inc. Guide)", "Bus (Inc. Guide)"]));
  });
  it("the shared tour keeps its ticket rows", () => {
    expect(defaultExpensesForTour("Wat Phra Kaew & Grand Palace, Wat Pho & Wat Arun", "T-001").map((e) => e.description)).toContain("Grand Palace");
  });
});
