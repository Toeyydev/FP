import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
import { agreedDuration, bokunDurationMin } from "@/lib/tour-duration-bokun";

describe("Bókun's duration for a tour", () => {
  it("hours and minutes together; nothing when missing or out of range", () => {
    expect(bokunDurationMin({ durationHours: "4", durationMinutes: "0" })).toBe(240);
    expect(bokunDurationMin({ durationHours: 1, durationMinutes: 30 })).toBe(90);
    expect(bokunDurationMin({})).toBeNull();
    expect(bokunDurationMin(null)).toBeNull();
    expect(bokunDurationMin({ durationDays: 2 })).toBeNull(); // over 720 minutes
  });
  it("the duration most bookings carry — at least 3 of them and 60% of all", () => {
    expect(agreedDuration([{ minutes: 240, n: 218 }, { minutes: 90, n: 3 }, { minutes: 180, n: 1 }])).toBe(240);
    expect(agreedDuration([{ minutes: 90, n: 10 }, { minutes: 240, n: 1 }])).toBe(90);
    expect(agreedDuration([{ minutes: 180, n: 2 }])).toBeNull(); // too few
    expect(agreedDuration([{ minutes: 240, n: 5 }, { minutes: 90, n: 5 }])).toBeNull(); // no agreement
    expect(agreedDuration([])).toBeNull();
  });
});
