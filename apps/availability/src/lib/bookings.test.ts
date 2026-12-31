import { describe, it, expect } from "vitest";
import { FOOD_ROUNDS, isFoodTourId, isPrivateTourId, productKey, normTime, timeToSlot, parseBokun, detectChannel, isCancellation, isChannelProductName, slotAwareTourId, channelOnlyEveningTourId, sameTour, tourFromDuplicate, kinJobTourId, tourForKind } from "@/lib/bookings";
import { isEveningSlot, SLOT_TIMES } from "@/lib/slots";

describe("channel-only bookings — don't default evening tours to Grand Palace", () => {
  it("isChannelProductName flags bare channel names, not real titles", () => {
    expect(isChannelProductName("GetYourGuide")).toBe(true);
    expect(isChannelProductName("Viator.com")).toBe(true);
    expect(isChannelProductName("bokun")).toBe(true);
    expect(isChannelProductName("Eat Like a Local — China Town")).toBe(false);
    expect(isChannelProductName("Bangkok's Classic : Grand Palace , Wat Pho and Wat Arun Guided Tour")).toBe(false);
    expect(isChannelProductName(null)).toBe(false);
  });
  it("isEveningSlot is true only for 16:30+ departures", () => {
    expect(isEveningSlot(0)).toBe(false);  // 08:30
    expect(isEveningSlot(2)).toBe(false);  // 13:30
    expect(isEveningSlot(4)).toBe(false);  // 15:00
    expect(isEveningSlot(5)).toBe(true);   // 16:30 China Town
    expect(isEveningSlot(7)).toBe(true);   // 18:30 China Town
    expect(isEveningSlot(null)).toBe(false);
  });
});

describe("slotAwareTourId — a food tour is filed under the time it departs", () => {
  const at = (t: string) => SLOT_TIMES.indexOf(t);
  it("files a food booking under the food tour of its own time, whichever food tour the name maps to", () => {
    for (const mapped of ["T-007", "T-008", "T-009"]) {
      expect(slotAwareTourId(mapped, at("16:30"))).toBe("T-007");
      expect(slotAwareTourId(mapped, at("17:30"))).toBe("T-008");
      expect(slotAwareTourId(mapped, at("18:30"))).toBe("T-009");
    }
  });
  it("leaves a food tour alone at a time no food tour runs, and never makes a day tour a food tour", () => {
    expect(slotAwareTourId("T-009", at("15:00"))).toBe("T-009");
    expect(slotAwareTourId("T-009", null)).toBe("T-009");
    expect(slotAwareTourId("T-001", at("18:30"))).toBe("T-001");
    expect(slotAwareTourId("T-003", at("16:30"))).toBe("T-003");
  });
});

describe("slotAwareTourId — the combined tour is filed under the time it departs", () => {
  const at = (t: string) => SLOT_TIMES.indexOf(t);
  it("08:30 is T-001 and 13:30 is T-002, whichever of the two the name maps to", () => {
    for (const mapped of ["T-001", "T-002"]) {
      expect(slotAwareTourId(mapped, at("08:30"))).toBe("T-001");
      expect(slotAwareTourId(mapped, at("13:30"))).toBe("T-002");
    }
  });
  it("leaves it alone at a time neither runs (14:00 is still the palace-only tour)", () => {
    expect(slotAwareTourId("T-001", at("10:00"))).toBe("T-001");
    expect(slotAwareTourId("T-002", at("15:00"))).toBe("T-002");
    expect(slotAwareTourId("T-001", at("14:00"))).toBe("T-005");
  });
});

describe("channelOnlyEveningTourId — the food tour times name the tour", () => {
  it("16:30, 17:30 and 18:30 are the food tour of that time; other times name no tour", () => {
    expect(channelOnlyEveningTourId(SLOT_TIMES.indexOf("16:30"))).toBe("T-007");
    expect(channelOnlyEveningTourId(SLOT_TIMES.indexOf("17:30"))).toBe("T-008");
    expect(channelOnlyEveningTourId(SLOT_TIMES.indexOf("18:30"))).toBe("T-009");
    for (const t of ["08:30", "13:30", "15:00"]) expect(channelOnlyEveningTourId(SLOT_TIMES.indexOf(t))).toBeNull();
    expect(channelOnlyEveningTourId(null)).toBeNull();
  });
});

describe("sameTour — one tour under the id of each departure time", () => {
  it("the combined tour's ids are one tour, and the food tour's ids are one tour", () => {
    expect(sameTour("T-001", "T-002")).toBe(true);
    expect(sameTour("T-007", "T-009")).toBe(true);
    expect(sameTour("T-002", "T-002")).toBe(true);
  });
  it("different tours are not", () => {
    expect(sameTour("T-001", "T-005")).toBe(false);
    expect(sameTour("T-002", "T-009")).toBe(false);
    expect(sameTour(null, "T-001")).toBe(false);
  });
});

describe("slotAwareTourId — 14:00 is the palace-only tour", () => {
  const slot1400 = SLOT_TIMES.indexOf("14:00");
  it("remaps the combined day tour (T-001/T-002) to palace-only T-005 at 14:00", () => {
    expect(slotAwareTourId("T-001", slot1400)).toBe("T-005");
    expect(slotAwareTourId("T-002", slot1400)).toBe("T-005");
  });
  it("leaves the combined tour untouched at any other slot", () => {
    expect(slotAwareTourId("T-001", 0)).toBe("T-001");  // 08:30
    expect(slotAwareTourId("T-002", 2)).toBe("T-002");  // 13:30
    expect(slotAwareTourId("T-001", 4)).toBe("T-001");  // 15:00
  });
  it("palace-only runs only at 14:00 — at 13:30 it is the combined T-002, at 08:30 T-001 (owner 2026-10-25)", () => {
    expect(slotAwareTourId("T-005", SLOT_TIMES.indexOf("13:30"))).toBe("T-002");
    expect(slotAwareTourId("T-005", SLOT_TIMES.indexOf("08:30"))).toBe("T-001");
    expect(slotAwareTourId("T-005", SLOT_TIMES.indexOf("10:00"))).toBe("T-005"); // nobody said which tour — left alone
  });
  it("never touches a tour that isn't the combined day tour", () => {
    expect(slotAwareTourId("T-005", slot1400)).toBe("T-005");  // already palace-only
    expect(slotAwareTourId("T-003", slot1400)).toBe("T-003");  // Wat Pho & Wat Arun
  });
  it("passes through null/unknown tour or slot safely", () => {
    expect(slotAwareTourId(null, slot1400)).toBeNull();
    expect(slotAwareTourId(undefined, slot1400)).toBeNull();
    expect(slotAwareTourId("T-001", null)).toBe("T-001");
    expect(slotAwareTourId("T-001", undefined)).toBe("T-001");
  });
});

describe("bookings — helpers", () => {
  it("productKey normalizes whitespace + case", () => {
    expect(productKey("  Old   Town  Walk ")).toBe("old town walk");
  });

  it("normTime accepts dots and pads hours", () => {
    expect(normTime("8.30")).toBe("08:30");
    expect(normTime("13:30")).toBe("13:30");
    expect(normTime("nonsense")).toBeUndefined();
  });

  it("timeToSlot maps exact + nearest", () => {
    expect(timeToSlot("08:30")).toBe(0);
    expect(timeToSlot("17:30")).toBe(6);
    expect(timeToSlot(undefined)).toBeUndefined();
  });

  it("detectChannel reads channel or falls back", () => {
    expect(detectChannel({ bookingChannel: { title: "Viator" } })).toBe("Viator");
    expect(detectChannel({ note: "via GetYourGuide" })).toBe("GetYourGuide");
    expect(detectChannel({})).toBe("Bokun");
  });

  it("isCancellation detects cancel actions", () => {
    expect(isCancellation({ action: "BOOKING_CANCELLED" })).toBe(true);
    expect(isCancellation({ status: "CONFIRMED" })).toBe(false);
  });
});

describe("bookings — parseBokun", () => {
  it("extracts the key fields from a realistic payload", () => {
    const ts = Date.UTC(2026, 5, 13, 17, 0, 0); // 2026-06-13 17:00 UTC
    const raw = {
      bookingId: 12345,
      customer: { firstName: "Anna", lastName: "P" },
      activityBookings: [{
        productConfirmationCode: "ABC123",
        product: { title: "Old Town Food Walk", duration: 3 },
        invoice: { timestamp: ts, lineItems: [{ quantity: 2 }, { quantity: 4 }] },
      }],
    };
    const p = parseBokun(raw);
    expect(p.externalId).toBe("12345");
    expect(p.confirmationCode).toBe("ABC123");
    expect(p.productName).toBe("Old Town Food Walk");
    expect(p.date).toBe("2026-06-13");
    expect(p.startTime).toBe("17:00"); // a departure time of its own since 31 Dec 2026
    expect(p.slotIdx).toBe(SLOT_TIMES.indexOf("17:00"));
    expect(p.pax).toBe(6);
    expect(p.customerName).toBe("Anna P");
    expect(p.durationMin).toBe(180);
  });

  // The booking search returns the same booking in another shape: the channel's code as
  // confirmationCode, plus parentBookingId / productConfirmationCode — the two ids the webhook
  // stored. Invented values.
  it("reads the product code and the channel's cancellation time from a booking-search item", () => {
    const p = parseBokun({
      id: 770001, parentBookingId: 5550001, confirmationCode: "GET-5550001", productConfirmationCode: "ACME-T770001",
      externalBookingReference: "GYGTEST0001", status: "CANCELLED", cancellationDate: Date.UTC(2026, 2, 1, 9, 0), creationDate: Date.UTC(2026, 0, 5),
      startDate: Date.UTC(2026, 3, 10),
    });
    expect(p.confirmationCode).toBe("GET-5550001");
    expect(p.externalId).toBeUndefined();
    expect(p.productConfirmationCode).toBe("ACME-T770001");
    expect(p.cancelledAt).toBe("2026-03-01T09:00:00.000Z");
  });

  it("reads the same code from a webhook payload, where it is also the confirmation code", () => {
    const p = parseBokun({ bookingId: 5550001, cancellationDate: "2026-03-01T09:00:00Z", activityBookings: [{ productConfirmationCode: "ACME-T770001" }] });
    expect(p.externalId).toBe("5550001");
    expect(p.confirmationCode).toBe("ACME-T770001");
    expect(p.productConfirmationCode).toBe("ACME-T770001");
    expect(p.cancelledAt).toBe("2026-03-01T09:00:00.000Z");
  });

  it("has no cancellation time when the channel sends none or an unreadable one", () => {
    expect(parseBokun({ confirmationCode: "GET-5550002" }).cancelledAt).toBeUndefined();
    expect(parseBokun({ confirmationCode: "GET-5550002", cancellationDate: "not a date" }).cancelledAt).toBeUndefined();
    expect(parseBokun({ confirmationCode: "GET-5550002", cancellationDate: 1772355600 }).cancelledAt).toBe("2026-03-01T09:00:00.000Z"); // seconds
  });

  it("never guesses a time zone: a bare date or a time without a zone is unknown", () => {
    expect(parseBokun({ cancellationDate: "2026-03-01" }).cancelledAt).toBeUndefined();
    expect(parseBokun({ cancellationDate: "2026-03-01T16:00:00" }).cancelledAt).toBeUndefined();
    expect(parseBokun({ cancellationDate: "2026-03-01T16:00:00+07:00" }).cancelledAt).toBe("2026-03-01T09:00:00.000Z");
    expect(parseBokun({ cancellationDate: "1772355600000" }).cancelledAt).toBe("2026-03-01T09:00:00.000Z");
  });

  it("reads the Bokun booking id from either shape", () => {
    expect(parseBokun({ parentBookingId: 5550001, confirmationCode: "GET-5550001" }).bokunBookingId).toBe("5550001");
    expect(parseBokun({ bookingId: 5550001 }).bokunBookingId).toBe("5550001");
  });

  // The guest's phone was in the payload all along; nothing read it, so every
  // Booking.phone was empty. These pin down WHERE it may be read from, because the
  // same payload also carries our own number under seller.phoneNumber.
  it("reads the guest's phone from the customer, never the seller's", () => {
    const p = parseBokun({
      seller: { phoneNumber: "+6620000000", emailAddress: "ops@folkpaths.com" },
      customer: { firstName: "Anna", lastName: "P", phoneNumber: "+39333111222", email: "x@reply.getyourguide.com", contactDetailsHidden: false },
      activityBookings: [{ product: { title: "Walk" } }],
    });
    expect(p.phone).toBe("+39333111222");
  });

  it("falls back to the passenger, then the invoice recipient", () => {
    const viaPassenger = parseBokun({
      seller: { phoneNumber: "+6620000000" },
      activityBookings: [{ pricingCategoryBookings: [{ passengerInfo: { phoneNumber: "+4477712345" } }] }],
    });
    expect(viaPassenger.phone).toBe("+4477712345");

    const viaRecipient = parseBokun({
      seller: { phoneNumber: "+6620000000" },
      invoice: { recipient: { phoneNumber: "+15551234567" } },
    });
    expect(viaRecipient.phone).toBe("+15551234567");
  });

  it("drops the phone when the channel says the contact details are hidden", () => {
    // GetYourGuide sets this when the guest's details are withheld. Sending our own
    // number instead would be worse than sending none.
    expect(parseBokun({
      seller: { phoneNumber: "+6620000000" },
      customer: { phoneNumber: "+39333111222", contactDetailsHidden: true },
    }).phone).toBeUndefined();

    expect(parseBokun({
      activityBookings: [{ pricingCategoryBookings: [{ passengerInfo: { phoneNumber: "+4477712345", contactDetailsHidden: true } }] }],
    }).phone).toBeUndefined();
  });

  it("has no phone when the payload carries none — not an empty string", () => {
    expect(parseBokun({ seller: { phoneNumber: "+6620000000" }, customer: { firstName: "A" } }).phone).toBeUndefined();
    expect(parseBokun({ customer: { phoneNumber: "   " } }).phone).toBeUndefined();
  });

  it("returns mostly-undefined for an empty payload (no crash)", () => {
    const p = parseBokun({});
    expect(p.pax).toBeUndefined();
    expect(p.productName).toBeUndefined();
  });
});

// All numbers invented. Shapes follow the production payloads surveyed 2026-09-29.
describe("guest phone — every place a channel may put it, and none it may not", () => {
  const seller = { seller: { phoneNumber: "+6620000000" }, vendor: { phoneNumber: "+6620000001" }, reseller: { phone: "+6620000002" }, supplier: { mobilePhone: "+6620000003" } };

  it("prefers Bokun's linkable international form over the typed number", () => {
    const p = parseBokun({ ...seller, customer: { phoneNumber: "US+1 5550100123", phoneNumberLinkable: "+15550100123", phoneNumberCountryCode: "" } });
    expect(p.phone).toBe("+15550100123");
  });

  it("ignores a malformed linkable form and keeps the typed number", () => {
    expect(parseBokun({ customer: { phoneNumber: "+39 333 0100 123", phoneNumberLinkable: "0333" } }).phone).toBe("+39 333 0100 123");
  });

  for (const key of ["phone", "mobilePhone", "mobileNumber", "mobile", "telephone", "telephoneNumber"]) {
    it(`reads customer.${key}`, () => {
      expect(parseBokun({ ...seller, customer: { [key]: "+66 81 010 0123" } }).phone).toBe("+66 81 010 0123");
    });
  }

  it("reads customer.contactDetails and a top-level contactDetails", () => {
    expect(parseBokun({ ...seller, customer: { contactDetails: { mobilePhone: "+49 151 0100123" } } }).phone).toBe("+49 151 0100123");
    expect(parseBokun({ ...seller, contactDetails: { telephone: "+44 7700 900123" } }).phone).toBe("+44 7700 900123");
  });

  it("the booking customer wins over the passenger and the invoice recipient", () => {
    const p = parseBokun({
      ...seller,
      customer: { mobilePhone: "+61 400 010 012" },
      invoice: { recipient: { phoneNumber: "+15550100999" } },
      activityBookings: [{ pricingCategoryBookings: [{ passengerInfo: { phoneNumber: "+4477700900" } }] }],
    });
    expect(p.phone).toBe("+61 400 010 012");
  });

  it("never falls back to the seller, vendor, reseller or supplier", () => {
    expect(parseBokun({ ...seller, customer: { firstName: "A" } }).phone).toBeUndefined();
    expect(parseBokun({ ...seller }).phone).toBeUndefined();
  });

  it("hidden contact details: no number, and the import is told to clear any old one", () => {
    const p = parseBokun({ ...seller, customer: { phoneNumber: "+39333111222", phoneNumberLinkable: "+39333111222", contactDetailsHidden: true } });
    expect(p.phone).toBeUndefined();
    expect(p.phoneHidden).toBe(true);
    const nested = parseBokun({ customer: { contactDetails: { contactDetailsHidden: true, mobilePhone: "+39333111222" } } });
    expect(nested.phone).toBeUndefined();
    expect(nested.phoneHidden).toBe(true);
  });

  it("the hidden flag counts wherever the guest's details sit — top-level or passenger contactDetails too", () => {
    const top = parseBokun({ customer: { phoneNumber: "+39333111222" }, contactDetails: { contactDetailsHidden: true } });
    expect(top.phone).toBeUndefined();
    expect(top.phoneHidden).toBe(true);
    const pax = parseBokun({ customer: { phoneNumber: "+39333111222" }, activityBookings: [{ pricingCategoryBookings: [{ passengerInfo: { contactDetails: { contactDetailsHidden: true } } }] }] });
    expect(pax.phone).toBeUndefined();
    expect(pax.phoneHidden).toBe(true);
  });

  it("a shown number carries no phoneHidden flag", () => {
    expect(parseBokun({ customer: { phoneNumber: "+39333111222", contactDetailsHidden: false } }).phoneHidden).toBeUndefined();
  });

  it("a numeric phone value is read as text; objects and blanks are not phones", () => {
    expect(parseBokun({ customer: { phone: 66810100123 } }).phone).toBe("66810100123");
    expect(parseBokun({ customer: { phone: { number: "+66810100123" } } }).phone).toBeUndefined();
    expect(parseBokun({ customer: { phone: "  ", mobilePhone: "+66810100123" } }).phone).toBe("+66810100123");
  });
});

describe("tourFromDuplicate — the tour the staying copy takes from a hidden twin", () => {
  const slot = (t: string) => SLOT_TIMES.indexOf(t);
  const channelCopy = { tourId: "T-001", productName: "GetYourGuide" };
  const realName = { tourId: null, productName: "Test Product: Temple Walk No Tickets Included" };

  it("does not take the channel's Grand Palace default at a time no palace tour departs", () => {
    expect(tourFromDuplicate(channelCopy, realName, slot("15:00"))).toBeNull();
    expect(tourFromDuplicate(channelCopy, realName, slot("10:00"))).toBeNull();
    expect(tourFromDuplicate(channelCopy, realName, null)).toBeNull();
  });

  it("still takes it at a palace departure, so a renamed palace product stays on the board (#300)", () => {
    expect(tourFromDuplicate(channelCopy, realName, slot("08:30"))).toBe("T-001");
    expect(tourFromDuplicate(channelCopy, realName, slot("13:30"))).toBe("T-001");
    expect(tourFromDuplicate(channelCopy, realName, slot("14:00"))).toBe("T-001");
  });

  it("takes a tour that came from a real product name at any time", () => {
    expect(tourFromDuplicate({ tourId: "T-004", productName: "Test Product A" }, realName, slot("15:00"))).toBe("T-004");
  });

  it("takes the channel tour when the staying copy has no real product name either", () => {
    expect(tourFromDuplicate(channelCopy, { tourId: null, productName: "Viator" }, slot("15:00"))).toBe("T-001");
  });

  it("never overwrites a tour the staying copy already has, and takes nothing from a copy without one", () => {
    expect(tourFromDuplicate(channelCopy, { ...realName, tourId: "T-004" }, slot("08:30"))).toBeNull();
    expect(tourFromDuplicate({ tourId: null, productName: "GetYourGuide" }, realName, slot("08:30"))).toBeNull();
  });
});

describe("kinJobTourId — a booking meets the guide's job of its tour under the other id", () => {
  it("a 13:30 T-002 booking takes T-001 when the only job there is T-001 (GYG, 23 Dec 2026)", () => {
    expect(kinJobTourId("T-002", ["T-001"])).toBe("T-001");
    expect(kinJobTourId("T-001", ["T-002"])).toBe("T-002");
  });
  it("leaves the booking alone when a job runs its own id", () => {
    expect(kinJobTourId("T-002", ["T-002", "T-001"])).toBeNull();
    expect(kinJobTourId("T-002", ["T-002"])).toBeNull();
  });
  it("never crosses to another tour", () => {
    expect(kinJobTourId("T-002", ["T-005"])).toBeNull();
    expect(kinJobTourId("T-003", ["T-001"])).toBeNull();
  });
  it("does nothing with no tour or no job", () => {
    expect(kinJobTourId(null, ["T-001"])).toBeNull();
    expect(kinJobTourId("T-002", [])).toBeNull();
  });
});

describe("the times Bókun added for the private tours (26 Dec 2026)", () => {
  const slot = (t: string) => SLOT_TIMES.indexOf(t);
  const NAME = "Example : Grand Palace , Wat Pho & Wat Arun";
  it("a booking keeps its real time instead of the nearest old one", () => {
    for (const t of ["07:00", "09:30", "10:30", "12:30"]) expect(SLOT_TIMES[timeToSlot(t)!]).toBe(t);
  });
  it("the combined tour is the morning one until noon, then the afternoon one", () => {
    expect(["09:30", "10:30", "12:30"].map((t) => slotAwareTourId("T-001", slot(t)))).toEqual(["T-001", "T-001", "T-002"]);
  });
  it("at 14:00 it stays the combined tour when the product's name lists all three temples", () => {
    expect(slotAwareTourId("T-001", slot("14:00"), NAME)).toBe("T-002");
    expect(slotAwareTourId("T-001", slot("14:00"), "GetYourGuide")).toBe("T-005");
    expect(slotAwareTourId("T-005", slot("14:00"), "Example Wat Phra Kaew and the Grand Palace")).toBe("T-005");
  });
});

describe("tourForKind — the private combined tour has one code per round", () => {
  const at = (t: string) => SLOT_TIMES.indexOf(t);
  it("a private booking takes the code of its round", () => {
    expect(["08:30", "10:30", "12:30", "14:30"].map((t) => tourForKind("T-001", at(t), true))).toEqual(["T-010", "T-011", "T-012", "T-013"]);
    expect(tourForKind("T-011", at("12:30"), true)).toBe("T-012");
  });
  it("at another time it keeps the join-in code, and a join-in booking never has a private one", () => {
    expect(tourForKind("T-002", at("14:00"), true)).toBe("T-002");
    expect(tourForKind("T-011", at("09:30"), true)).toBe("T-001");
    expect(tourForKind("T-001", at("08:30"), false)).toBe("T-001");
    expect(tourForKind("T-012", at("12:30"), false)).toBe("T-002");
  });
  it("no other tour is touched", () => {
    expect(tourForKind("T-005", at("14:30"), true)).toBe("T-005");
    expect(tourForKind("T-003", at("10:00"), true)).toBe("T-003");
    expect(tourForKind(null, at("08:30"), true)).toBeNull();
  });
});

// Owner, 31 Dec 2026: the food tour also leaves on the hour, and a private food tour has its
// own code at every round.
describe("the food tour — six rounds, join-in and private", () => {
  const at = (t: string) => SLOT_TIMES.indexOf(t);
  it("the old codes keep their times; the new ones are added", () => {
    expect(FOOD_ROUNDS.map(([t, join]) => `${t} ${join}`)).toEqual(["16:00 T-014", "16:30 T-007", "17:00 T-015", "17:30 T-008", "18:00 T-016", "18:30 T-009"]);
    expect(FOOD_ROUNDS.map(([, , own]) => own)).toEqual(["T-017", "T-018", "T-019", "T-020", "T-021", "T-022"]);
    expect(FOOD_ROUNDS.every(([t]) => at(t) >= 0 && isEveningSlot(at(t)))).toBe(true);
  });
  it("a food booking is filed under the code of the time it leaves", () => {
    for (const [t, join] of FOOD_ROUNDS) { expect(slotAwareTourId("T-008", at(t))).toBe(join); expect(channelOnlyEveningTourId(at(t))).toBe(join); }
    expect(slotAwareTourId("T-014", at("13:30"))).toBe("T-014");
  });
  it("a private one takes the private code of its round, and gives it back when unticked", () => {
    for (const [t, join, own] of FOOD_ROUNDS) {
      expect(tourForKind(join, at(t), true)).toBe(own);
      expect(tourForKind(own, at(t), false)).toBe(join);
      expect(tourForKind(join, at(t), false)).toBe(join);
      expect(slotAwareTourId(own, at(t))).toBe(own);
    }
    expect(tourForKind("T-018", at("18:00"), true)).toBe("T-021");
    expect(slotAwareTourId("T-018", at("18:00"))).toBe("T-021");
    expect(tourForKind("T-007", at("18:00"), false)).toBe("T-016");
  });
  it("every one of the twelve is a food tour; only the private six are private codes", () => {
    for (const [, join, own] of FOOD_ROUNDS) {
      expect(isFoodTourId(join) && isFoodTourId(own)).toBe(true);
      expect([isPrivateTourId(join), isPrivateTourId(own)]).toEqual([false, true]);
    }
    expect(isFoodTourId("T-006")).toBe(false);
  });
  it("join-in rounds are one tour under several codes; a private one is its own", () => {
    expect(sameTour("T-014", "T-009")).toBe(true);
    expect(sameTour("T-017", "T-014")).toBe(false);
    expect(sameTour("T-017", "T-018")).toBe(false);
  });
  it("the combined tour's codes are as they were", () => {
    expect(tourForKind("T-001", at("08:30"), true)).toBe("T-010");
    expect(tourForKind("T-010", at("08:30"), false)).toBe("T-001");
  });
});
