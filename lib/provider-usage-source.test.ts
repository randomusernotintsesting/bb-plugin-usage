import { describe, expect, it } from "vitest";
import {
  classifyUsageErrorStatus,
  decodeUsageResourceId,
  encodeUsageResourceId,
  mapWindowsForProviderUsage,
} from "./provider-usage-source";

describe("provider-usage source helpers", () => {
  it("round-trips resource IDs safely", () => {
    const encoded = encodeUsageResourceId("host_123", "antigravity");
    expect(decodeUsageResourceId(encoded)).toEqual({ machineId: "host_123", source: "antigravity" });
    expect(decodeUsageResourceId("invalid")).toBeNull();
    expect(decodeUsageResourceId(JSON.stringify(["host_123", "codex"]))).toBeNull();
    expect(decodeUsageResourceId(JSON.stringify(["host_123", "kimi"]))).toBeNull();
  });

  it("maps Antigravity windows into provider-usage.v1 format", () => {
    expect(mapWindowsForProviderUsage([
      { label: "5h · Claude & GPT", usedPercent: 10, resetsAt: "2026-11-28T10:16:08.000Z" },
      { label: "Weekly · Claude & GPT", usedPercent: 0, resetsAt: null },
    ])).toEqual([
      { kind: "custom", id: "antigravity-0", label: "5h · Claude & GPT", usedPercent: 10, resetsAt: "2026-11-28T10:16:08.000Z", model: null, cost: null },
      { kind: "weekly", id: "antigravity-1", label: "Weekly · Claude & GPT", usedPercent: 0, resetsAt: null, model: "Claude & GPT", cost: null },
    ]);
  });

  it("classifies absence, auth expiry, and generic errors", () => {
    expect(classifyUsageErrorStatus("no-antigravity-credential")).toBe("unauthenticated");
    expect(classifyUsageErrorStatus("Antigravity login expired (HTTP 401).")).toBe("expired");
    expect(classifyUsageErrorStatus("Network timeout")).toBe("error");
  });
});
