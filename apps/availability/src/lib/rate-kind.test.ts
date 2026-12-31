import { describe, expect, it } from "vitest";
import { rateKind, ticketsFromRate } from "./rate-kind";

describe("ticketsFromRate", () => {
  it("maps only explicit ticket inclusion and exclusion", () => {
    for (const title of ["Tour with all entrance tickets", "Entrance tickets included", "Including entrance tickets"]) expect(ticketsFromRate(title)).toBe("included");
    for (const title of ["Tour without tickets", "No tickets included", "Tickets not included"]) expect(ticketsFromRate(title)).toBe("not");
  });

  it("never guesses from generic or missing titles", () => {
    for (const title of ["Standard rate", "Bangkok Grand Palace Wat Pho and Wat Arun Guided Tour", "", null, undefined]) expect(ticketsFromRate(title)).toBe("");
  });
});

describe("a title that excludes the tickets", () => {
  it("is read as not included, however the word is written", () => {
    expect(ticketsFromRate("Private only your group - excluded entrance tickets")).toBe("not");
    expect(ticketsFromRate("Excludes entrance tickets")).toBe("not");
    expect(ticketsFromRate("Private Tour – Your Group Only")).toBe("");
  });
  it("\"Only for you\" — the private rate — has no tickets included (owner, 31 Dec 2026)", () => {
    for (const t of ["Only for you", " only  FOR you "]) {
      expect(rateKind(t), t).toBe("GUIDED_EXPERIENCE");
      expect(ticketsFromRate(t), t).toBe("not");
    }
    expect(rateKind("Only for you with all entrance tickets")).toBe("TICKET_INCLUDED");
  });
});
