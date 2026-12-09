import { parseApiDate, formatApiDate, toLocalDateKey } from "../dateUtils";

describe("parseApiDate", () => {
  it("returns null for missing or unparseable values", () => {
    expect(parseApiDate(undefined)).toBeNull();
    expect(parseApiDate(null)).toBeNull();
    expect(parseApiDate("")).toBeNull();
    expect(parseApiDate("not-a-date")).toBeNull();
  });

  it("parses a valid ISO timestamp", () => {
    const parsed = parseApiDate("2026-03-14T18:30:00.000Z");
    expect(parsed).not.toBeNull();
    expect(parsed?.toISOString()).toBe("2026-03-14T18:30:00.000Z");
  });
});

describe("formatApiDate", () => {
  it("falls back instead of throwing on invalid input", () => {
    expect(formatApiDate("garbage", "yyyy-MM-dd", "n/a")).toBe("n/a");
    expect(formatApiDate(undefined, "yyyy-MM-dd", "n/a")).toBe("n/a");
    expect(formatApiDate(null, "yyyy-MM-dd", "n/a")).toBe("n/a");
  });

  it("formats a valid date", () => {
    expect(formatApiDate("2026-03-14", "yyyy-MM-dd")).toBe("2026-03-14");
  });
});

describe("toLocalDateKey", () => {
  it("uses local calendar fields", () => {
    expect(toLocalDateKey(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  });

  it("pads single-digit months and days", () => {
    expect(toLocalDateKey(new Date(2026, 8, 9, 0, 0))).toBe("2026-09-09");
  });
});
