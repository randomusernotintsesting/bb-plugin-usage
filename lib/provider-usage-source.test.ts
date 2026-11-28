import { describe, expect, it } from "vitest";
import {
  classifyUsageErrorStatus,
  decodeUsageResourceId,
  encodeUsageResourceId,
  mapWindowsForProviderUsage,
} from "./provider-usage-source";

describe("provider-usage source helpers", () => {
  it("round-trips resource IDs safely", () => {
    const encoded = encodeUsageResourceId("host_123", "kimi");
    expect(decodeUsageResourceId(encoded)).toEqual({ machineId: "host_123", source: "kimi" });
    expect(decodeUsageResourceId("invalid")).toBeNull();
    expect(decodeUsageResourceId(JSON.stringify(["host_123", "codex"]))).toBeNull();
  });

  it("maps Kimi and Antigravity windows into provider-usage.v1 format", () => {
    expect(mapWindowsForProviderUsage("kimi", [
      { label: "Five-hour limit", usedPercent: 0, resetsAt: "2026-11-28T10:16:04.000Z" },
      { label: "Monthly (Code)", usedPercent: 21.1, resetsAt: "2026-12-19T00:00:00.000Z" },
    ])).toEqual([
      { kind: "five-hour", id: "kimi-0", label: "Five-hour limit", usedPercent: 0, resetsAt: "2026-11-28T10:16:04.000Z", model: null, cost: null },
      { kind: "custom", id: "kimi-1", label: "Monthly (Code)", usedPercent: 21.1, resetsAt: "2026-12-19T00:00:00.000Z", model: null, cost: null },
    ]);

    expect(mapWindowsForProviderUsage("antigravity", [
      { label: "5h · Gemini", usedPercent: 34.9, resetsAt: "2026-11-28T10:16:08.000Z" },
      { label: "Weekly · Claude & GPT", usedPercent: 0, resetsAt: null },
    ])).toEqual([
      { kind: "custom", id: "antigravity-0", label: "5h · Gemini", usedPercent: 34.9, resetsAt: "2026-11-28T10:16:08.000Z", model: null, cost: null },
      { kind: "weekly", id: "antigravity-1", label: "Weekly · Claude & GPT", usedPercent: 0, resetsAt: null, model: "Claude & GPT", cost: null },
    ]);
  });

  it("classifies absence, auth expiry, and generic errors", () => {
    expect(classifyUsageErrorStatus("no-kimi-credential")).toBe("unauthenticated");
    expect(classifyUsageErrorStatus("no-antigravity-credential")).toBe("unauthenticated");
    expect(classifyUsageErrorStatus("Kimi login expired (HTTP 401).")).toBe("expired");
    expect(classifyUsageErrorStatus("Network timeout")).toBe("error");
  });
});
