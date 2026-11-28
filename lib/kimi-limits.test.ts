import { describe, expect, it } from "vitest";
import { kimiLimitSnapshotSchema, normalizeKimiUsage } from "./kimi-limits";

describe("normalizeKimiUsage", () => {
  it("parses the live usages object without duplicating the 5-hour limit from limits[]", () => {
    const windows = normalizeKimiUsage({
      limits: [
        {
          window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
          detail: { limit: "100", remaining: "100", resetTime: "2026-11-28T10:16:04.724138Z" },
        },
      ],
      usages: {
        limit_5h: { used_ratio: 0, reset_time: "2026-11-28T10:16:04Z" },
        limit_month_total: { used_ratio: 0.2111, reset_time: "2026-12-19T00:00:00Z" },
        limit_month_code: { used_ratio: 0.2105, reset_time: "2026-12-19T00:00:00Z" },
      },
    });
    expect(windows).toEqual([
      { label: "Five-hour limit", usedPercent: 0, resetsAt: "2026-11-28T10:16:04.000Z" },
      { label: "Monthly (Code)", usedPercent: 21.1, resetsAt: "2026-12-19T00:00:00.000Z" },
      { label: "Monthly (Total)", usedPercent: 21.1, resetsAt: "2026-12-19T00:00:00.000Z" },
    ]);
    expect(kimiLimitSnapshotSchema.parse({
      accountIdentity: null,
      accountEmail: null,
      planLabel: "Kimi Code",
      windows,
    }).windows).toHaveLength(3);
  });

  it("falls back to legacy usage and limits[] shapes", () => {
    const windows = normalizeKimiUsage({
      usage: { limit: 100, used: 35, reset_at: "2026-12-01T00:00:00.123456789Z" },
      limits: [
        {
          window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
          detail: { limit: "100", remaining: "60", resetTime: "2026-11-28T10:16:04Z" },
        },
      ],
    });
    expect(windows).toEqual([
      { label: "Weekly limit", usedPercent: 35, resetsAt: "2026-12-01T00:00:00.123Z" },
      { label: "Five-hour limit", usedPercent: 40, resetsAt: "2026-11-28T10:16:04.000Z" },
    ]);
  });

  it("throws when payload has no limit windows", () => {
    expect(() => normalizeKimiUsage({})).toThrow("no limit windows");
    expect(() => normalizeKimiUsage(null)).toThrow("unexpected shape");
  });
});
