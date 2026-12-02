import { describe, expect, it } from "vitest";
import { formatBytes, lastDays, shortDate, trendOf } from "./format";

describe("formatBytes", () => {
  it("uses bytes below 1 KB and scales with one decimal below 10", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1,023 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(20 * 1024 * 1024)).toBe("20 MB");
  });
});

describe("trendOf", () => {
  it("reports the direction and the size of the change", () => {
    expect(trendOf(150, 100)).toEqual({ direction: "up", percent: 50 });
    expect(trendOf(80, 100)).toEqual({ direction: "down", percent: 20 });
  });

  it("reports no change, and a new value when the previous period was empty", () => {
    expect(trendOf(100, 100)).toEqual({ direction: "flat" });
    expect(trendOf(0, 0)).toEqual({ direction: "flat" });
    expect(trendOf(5, 0)).toEqual({ direction: "new" });
  });
});

describe("lastDays", () => {
  it("returns the inclusive UTC range ending today", () => {
    const now = new Date("2026-03-10T15:00:00Z");
    expect(lastDays(7, now)).toEqual({ from: "2026-03-04", to: "2026-03-10" });
    expect(lastDays(1, now)).toEqual({ from: "2026-03-10", to: "2026-03-10" });
  });
});

describe("shortDate", () => {
  it("formats a log date without shifting it across the day boundary", () => {
    expect(shortDate("2026-03-03")).toBe("Mar 3");
  });
});
