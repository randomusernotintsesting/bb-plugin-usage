import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ProviderLimitWindow } from "./provider-limits";

export const PROVIDER_USAGE_LIST_RESOURCES = "provider-usage.v1.listResources";
export const PROVIDER_USAGE_GET_RESOURCE = "provider-usage.v1.getResource";

const planSchema = z.object({
  id: z.string().min(1),
  multiplier: z.number().int().positive().nullable(),
});

const windowSchema = z.object({
  kind: z.enum(["five-hour", "daily", "weekly", "custom"]),
  id: z.string().min(1),
  label: z.string().min(1),
  usedPercent: z.number().nonnegative(),
  resetsAt: z.string().nullable(),
  model: z.string().nullable(),
  cost: z.object({
    usedUsdCents: z.number().nonnegative(),
    limitUsdCents: z.number().positive(),
  }).nullable(),
});

const usageStateSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    plan: planSchema.nullable(),
    accountEmail: z.string().nullable(),
    planLabel: z.string().nullable(),
    windows: z.array(windowSchema),
  }),
  z.object({ status: z.literal("not_installed"), plan: z.null(), accountEmail: z.null(), planLabel: z.null() }),
  z.object({ status: z.literal("unauthenticated"), plan: z.null(), accountEmail: z.null(), planLabel: z.null() }),
  z.object({ status: z.literal("expired"), plan: z.null(), accountEmail: z.null(), planLabel: z.null() }),
  z.object({
    status: z.literal("error"),
    plan: z.null(),
    accountEmail: z.null(),
    planLabel: z.null(),
    message: z.string(),
  }),
]);

export const providerUsageSourceContract = defineRpcContract({
  [PROVIDER_USAGE_LIST_RESOURCES]: {
    input: z.object({}),
    output: z.object({
      label: z.string().min(1).optional(),
      resources: z.array(z.object({
        accountKey: z.string().min(1).nullable(),
        id: z.string().min(1),
        providerId: z.string().min(1),
        label: z.string().min(1),
        scope: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("shared") }),
          z.object({ kind: z.literal("host"), hostId: z.string().min(1), hostName: z.string().min(1) }),
        ]),
      })),
    }),
  },
  [PROVIDER_USAGE_GET_RESOURCE]: {
    input: z.object({
      resourceId: z.string().min(1),
      refresh: z.boolean(),
    }),
    output: z.object({
      accountKey: z.string().min(1).nullable(),
      observedAt: z.number().int().nonnegative().nullable(),
      usage: usageStateSchema,
    }),
  },
});

export type UsageSourceProvider = "kimi" | "antigravity";

export function encodeUsageResourceId(machineId: string, source: UsageSourceProvider) {
  return JSON.stringify([machineId, source]);
}

export function decodeUsageResourceId(resourceId: string): { machineId: string; source: UsageSourceProvider } | null {
  try {
    const parsed = JSON.parse(resourceId);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [machineId, source] = parsed;
    if (typeof machineId !== "string" || !machineId) return null;
    if (source !== "kimi" && source !== "antigravity") return null;
    return { machineId, source };
  } catch {
    return null;
  }
}

export function mapWindowsForProviderUsage(source: UsageSourceProvider, windows: ProviderLimitWindow[]) {
  return windows.map((window, index) => {
    const lower = window.label.toLowerCase();
    if (source === "kimi") {
      if (lower === "five-hour limit" || lower === "5h limit") {
        return {
          kind: "five-hour" as const,
          id: `kimi-${index}`,
          label: window.label,
          usedPercent: window.usedPercent,
          resetsAt: window.resetsAt,
          model: null,
          cost: null,
        };
      }
      if (lower === "weekly limit") {
        return {
          kind: "weekly" as const,
          id: `kimi-${index}`,
          label: window.label,
          usedPercent: window.usedPercent,
          resetsAt: window.resetsAt,
          model: null,
          cost: null,
        };
      }
      return {
        kind: "custom" as const,
        id: `kimi-${index}`,
        label: window.label,
        usedPercent: window.usedPercent,
        resetsAt: window.resetsAt,
        model: null,
        cost: null,
      };
    }

    const model = lower.includes("gemini")
      ? "Gemini"
      : lower.includes("claude") || lower.includes("gpt")
        ? "Claude & GPT"
        : null;
    if (lower.startsWith("weekly")) {
      return {
        kind: "weekly" as const,
        id: `antigravity-${index}`,
        label: window.label,
        usedPercent: window.usedPercent,
        resetsAt: window.resetsAt,
        model,
        cost: null,
      };
    }
    return {
      kind: "custom" as const,
      id: `antigravity-${index}`,
      label: window.label,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt,
      model: null,
      cost: null,
    };
  });
}

export function classifyUsageErrorStatus(message: string | null): "unauthenticated" | "expired" | "error" {
  if (!message) return "error";
  if (message === "no-kimi-credential" || message === "no-antigravity-credential") return "unauthenticated";
  if (/\b(?:401|403)\b|expired|unauthori[sz]ed|sign in|login/i.test(message)) return "expired";
  return "error";
}
