import { describe, it, expect } from "vitest";
import { pickRows, scanKind, scanTokens } from "@/lib/ticket-scan";

// Scan a guest's ticket (lib/ticket-scan). Every number here is invented.
describe("what a barcode may hold", () => {
  it("is the number itself", () => {
    expect(scanTokens("  GYGTEST7K2P ")).toEqual(["GYGTEST7K2P"]);
    expect(scanTokens("FOLK-T900000001")).toEqual(["FOLK-T900000001"]);
  });
  it("is found inside a link", () => {
    expect(scanTokens("https://tickets.example.test/v/GYGTEST7K2P?lang=en")).toContain("GYGTEST7K2P");
  });
  it("reads the number out of a Viator BR- code", () => {
    expect(scanTokens("BR-9000000012")).toEqual(expect.arrayContaining(["BR-9000000012", "9000000012"]));
  });
  it("is nothing for a blank or a tiny code, and never an endless list", () => {
    expect(scanTokens("   ")).toEqual([]);
    expect(scanTokens("ab")).toEqual([]);
    expect(scanTokens(Array.from({ length: 40 }, (_, i) => `CODE${1000000 + i}`).join(" ")).length).toBeLessThanOrEqual(12);
  });
});

describe("which copy of a booking answers", () => {
  const row = (id: string, status: string, date: string, externalRef: string | null = "GYGTEST7K2P") => ({ id, status, date, externalRef });
  it("the live copy today, not its hidden twin", () => {
    expect(pickRows([row("hidden", "IGNORED", "2099-01-10"), row("live", "ASSIGNED", "2099-01-10")], "2099-01-10").map((r) => r.id)).toEqual(["live"]);
  });
  it("of two live copies today, the one a guide has", () => {
    const rows = [row("waiting", "PENDING", "2099-01-10"), row("held", "OFFERED", "2099-01-10")];
    expect(pickRows(rows, "2099-01-10", new Set(["held"])).map((r) => r.id)).toEqual(["held"]);
  });
  it("a live booking on another day before a cancelled one", () => {
    expect(pickRows([row("gone", "CANCELLED", "2099-01-10"), row("moved", "ASSIGNED", "2099-01-12")], "2099-01-10").map((r) => r.id)).toEqual(["moved"]);
  });
  it("nothing for a booking that was only ever hidden", () => {
    expect(pickRows([row("hidden", "IGNORED", "2099-01-10")], "2099-01-10")).toEqual([]);
  });
  it("one answer per booking number, today's first", () => {
    const rows = [row("b", "ASSIGNED", "2099-01-11", "GYGTEST0002"), row("a", "ASSIGNED", "2099-01-10", "GYGTEST0001"), row("c", "ASSIGNED", "2099-01-10", null)];
    expect(pickRows(rows, "2099-01-10").map((r) => r.id)).toEqual(["a", "c", "b"]);
  });
});

describe("what the screen says", () => {
  const today = "2099-01-10";
  const live = { status: "ASSIGNED", date: today };
  it("mine, another guide's, or nobody's yet", () => {
    expect(scanKind(live, today, "G-901", "G-901")).toBe("MINE");
    expect(scanKind(live, today, "G-902", "G-901")).toBe("OTHER");
    expect(scanKind({ status: "PENDING", date: today }, today, null, "G-901")).toBe("WAITING");
  });
  it("names the guide to the office, which has no guests of its own", () => {
    expect(scanKind(live, today, "G-902", null)).toBe("ASSIGNED");
  });
  it("another day and cancelled come before whose it is", () => {
    expect(scanKind({ status: "ASSIGNED", date: "2099-01-11" }, today, "G-901", "G-901")).toBe("OTHER_DAY");
    expect(scanKind({ status: "CANCELLED", date: today }, today, null, "G-901")).toBe("CANCELLED");
  });
});
