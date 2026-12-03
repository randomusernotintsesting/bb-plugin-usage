import { describe, expect, it } from "vitest";
import { antigravityLimitSnapshotSchema, normalizeAntigravityLimits } from "./antigravity-limits";

describe("normalizeAntigravityLimits", () => {
  // fetchAvailableModels only reports quotas for the helper Flash/Lite models
  // (summaries, monitors, tab completion), not the Gemini models a user picks.
  // Their shared pool must not surface as the plan's Gemini limit.
  it("ignores helper Gemini model quotas from fetchAvailableModels", () => {
    const result = normalizeAntigravityLimits({
      codeAssist: {
        currentTier: { id: "free-tier", name: "Antigravity" },
        paidTier: { id: "g1-ultra-lite-tier", name: "Google AI Ultra" },
      },
      summary: {
        groups: [
          {
            displayName: "Claude and GPT models",
            buckets: [
              { bucketId: "3p-weekly", displayName: "Weekly Limit Remaining", window: "weekly", resetTime: "2026-12-05T08:00:57Z", remainingFraction: 1 },
              { bucketId: "3p-5h", displayName: "Five Hour Limit Remaining", window: "5h", remainingFraction: 0.9 },
            ],
          },
        ],
      },
      models: {
        models: {
          "gemini-3-flash": { displayName: "Gemini 3 Flash", quotaInfo: { remainingFraction: 0.12701194, resetTime: "2026-12-08T06:04:02Z" } },
          "gemini-4-hydrogen-sonar": { quotaInfo: { remainingFraction: 0.12701194, resetTime: "2026-12-08T06:04:02Z" } },
          "tab_flash_lite_preview": { quotaInfo: { remainingFraction: 1 } },
          "claude-opus-5-5-high": { displayName: "Claude Opus 5.5 (High)", quotaInfo: { remainingFraction: 0.9, resetTime: "2026-12-03T12:00:34Z" } },
        },
      },
    });
    expect(result).toEqual({
      planLabel: "Google AI Ultra",
      windows: [
        { label: "5h · Claude & GPT", usedPercent: 10, resetsAt: "2026-12-03T12:00:34.000Z" },
        { label: "Weekly · Claude & GPT", usedPercent: 0, resetsAt: "2026-12-05T08:00:57.000Z" },
      ],
    });
    expect(antigravityLimitSnapshotSchema.parse({
      accountIdentity: null,
      accountEmail: "user@example.com",
      ...result,
    }).windows).toHaveLength(2);
  });

  it("falls back to Claude & GPT model quotas when the summary is unavailable", () => {
    const result = normalizeAntigravityLimits({
      models: {
        models: {
          "gemini-3-flash": { quotaInfo: { remainingFraction: 0.1, resetTime: "2026-12-08T06:04:02Z" } },
          "claude-opus-5-5-high": { quotaInfo: { remainingFraction: 0.75, resetTime: "2026-12-03T12:00:34Z" } },
        },
      },
    });
    expect(result.windows).toEqual([
      { label: "5h · Claude & GPT", usedPercent: 25, resetsAt: "2026-12-03T12:00:34.000Z" },
    ]);
  });

  it("uses summary groups directly when both Gemini and Claude & GPT are present", () => {
    const result = normalizeAntigravityLimits({
      summary: {
        groups: [
          {
            displayName: "Gemini models",
            buckets: [{ window: "weekly", remainingFraction: 0.25, resetTime: "2026-12-01T00:00:00Z" }],
          },
          {
            displayName: "Claude and GPT models",
            buckets: [{ window: "weekly", remainingFraction: 0.5, resetTime: "2026-12-02T00:00:00Z" }],
          },
        ],
      },
    });
    expect(result).toEqual({
      planLabel: "Antigravity",
      windows: [
        { label: "Weekly · Gemini", usedPercent: 75, resetsAt: "2026-12-01T00:00:00.000Z" },
        { label: "Weekly · Claude & GPT", usedPercent: 50, resetsAt: "2026-12-02T00:00:00.000Z" },
      ],
    });
  });

  it("throws when neither summary nor models contain quota windows", () => {
    expect(() => normalizeAntigravityLimits({ summary: { groups: [] }, models: { models: {} } })).toThrow("no limit windows");
  });
});
