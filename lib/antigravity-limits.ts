import { z } from "zod";
import type { ProviderLimitWindow } from "./provider-limits";
import { normalizeAntigravityLimitsSource } from "./host-scripts.generated";

// Contract: Google Cloud Code Assist Antigravity v1internal APIs
// (loadCodeAssist, retrieveUserQuotaSummary, fetchAvailableModels).
// Compiled by generate:collectors; keep self-contained for the enrolled host.
export function normalizeAntigravityLimits(input: unknown): { planLabel: string | null; windows: ProviderLimitWindow[] } {
  const payload = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, any>
    : null;
  if (!payload) throw new Error("Antigravity quota response had an unexpected shape.");

  const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value * 10) / 10));
  const isoDate = (value: unknown): string | null => {
    if (typeof value !== "string" || !value.trim()) return null;
    const normalized = value.trim().replace(/(\.\d{3})\d+(?=(?:Z|[+-]\d{2}:?\d{2})$)/, "$1");
    const parsed = Date.parse(normalized);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  };
  const familyFor = (text: string): "gemini" | "claude-gpt" | null => {
    const lower = text.toLowerCase();
    if (!lower || lower.startsWith("tab_") || lower.includes("tab_")) return null;
    if (lower.includes("gemini")) return "gemini";
    if (lower.includes("claude") || lower.includes("gpt")) return "claude-gpt";
    return null;
  };
  const familyLabel = (family: "gemini" | "claude-gpt") => family === "gemini" ? "Gemini" : "Claude & GPT";

  const modelFamilies: Record<"gemini" | "claude-gpt", { minRemaining: number; resetTime: string | null } | null> = {
    gemini: null,
    "claude-gpt": null,
  };
  const modelsMap = payload.models?.models;
  if (modelsMap && typeof modelsMap === "object" && !Array.isArray(modelsMap)) {
    for (const [modelId, rawInfo] of Object.entries(modelsMap)) {
      const info = rawInfo && typeof rawInfo === "object" && !Array.isArray(rawInfo) ? rawInfo as Record<string, any> : null;
      const quota = info?.quotaInfo && typeof info.quotaInfo === "object" ? info.quotaInfo as Record<string, any> : null;
      if (!quota) continue;
      const remaining = typeof quota.remainingFraction === "number" && Number.isFinite(quota.remainingFraction)
        ? quota.remainingFraction
        : null;
      if (remaining === null) continue;
      const family = familyFor(modelId) ?? familyFor(typeof info?.displayName === "string" ? info.displayName : "");
      // Gemini quotas here belong to helper Flash/Lite models (summaries,
      // monitors, tab completion), not the plan's selectable Gemini models.
      if (family !== "claude-gpt") continue;
      const resetTime = isoDate(quota.resetTime);
      const current = modelFamilies[family];
      if (!current || remaining < current.minRemaining || (remaining === current.minRemaining && !current.resetTime && resetTime)) {
        modelFamilies[family] = { minRemaining: remaining, resetTime: resetTime ?? current?.resetTime ?? null };
      }
    }
  }

  type TaggedWindow = ProviderLimitWindow & { order: number; family: string };
  const tagged: TaggedWindow[] = [];
  const seenLabels = new Set<string>();
  const seenFamilies = new Set<string>();
  const addWindow = (label: string, usedPercent: number, resetsAt: string | null, family: string, order: number) => {
    const key = label.trim().toLowerCase();
    if (seenLabels.has(key)) return;
    seenLabels.add(key);
    seenFamilies.add(family);
    tagged.push({ label, usedPercent: clamp(usedPercent), resetsAt, family, order });
  };

  const groups = Array.isArray(payload.summary?.groups) ? payload.summary.groups : [];
  for (const rawGroup of groups) {
    if (!rawGroup || typeof rawGroup !== "object" || Array.isArray(rawGroup)) continue;
    const group = rawGroup as Record<string, any>;
    const groupName = typeof group.displayName === "string" ? group.displayName.trim() : "";
    const family = familyFor(groupName);
    const displayFamily = family ? familyLabel(family) : groupName;
    const familyOrder = family === "gemini" ? 0 : family === "claude-gpt" ? 10 : 20;
    const buckets = Array.isArray(group.buckets) ? group.buckets : [];
    for (const rawBucket of buckets) {
      if (!rawBucket || typeof rawBucket !== "object" || Array.isArray(rawBucket)) continue;
      const bucket = rawBucket as Record<string, any>;
      const remaining = typeof bucket.remainingFraction === "number" && Number.isFinite(bucket.remainingFraction)
        ? bucket.remainingFraction
        : null;
      if (remaining === null) continue;
      const winRaw = typeof bucket.window === "string" ? bucket.window.toLowerCase() : "";
      const bucketLabelRaw = typeof bucket.displayName === "string" ? bucket.displayName.toLowerCase() : "";
      const isFiveHour = winRaw === "5h" || winRaw === "five-hour" || bucketLabelRaw.includes("five hour") || bucketLabelRaw.includes("5-hour") || bucketLabelRaw.includes("5h");
      const isWeekly = winRaw === "weekly" || winRaw === "7d" || bucketLabelRaw.includes("weekly");
      const prefix = isFiveHour ? "5h" : isWeekly ? "Weekly" : (typeof bucket.displayName === "string" && bucket.displayName.trim() ? bucket.displayName.trim() : "Quota");
      const label = displayFamily ? `${prefix} · ${displayFamily}` : prefix;
      const fallbackReset = isFiveHour && family ? modelFamilies[family]?.resetTime ?? null : null;
      const resetsAt = isoDate(bucket.resetTime) ?? fallbackReset;
      const windowOrder = isFiveHour ? 0 : isWeekly ? 1 : 2;
      addWindow(label, (1 - remaining) * 100, resetsAt, family ?? (displayFamily || "other"), familyOrder + windowOrder);
    }
  }

  for (const family of ["gemini", "claude-gpt"] as const) {
    const modelQuota = modelFamilies[family];
    if (!modelQuota || seenFamilies.has(family)) continue;
    const order = family === "gemini" ? 0 : 10;
    addWindow(`5h · ${familyLabel(family)}`, (1 - modelQuota.minRemaining) * 100, modelQuota.resetTime, family, order);
  }

  tagged.sort((a, b) => a.order - b.order);
  const windows: ProviderLimitWindow[] = tagged.map(({ label, usedPercent, resetsAt }) => ({ label, usedPercent, resetsAt }));
  if (!windows.length) throw new Error("Antigravity quota response contained no limit windows.");

  const paidTierName = typeof payload.codeAssist?.paidTier?.name === "string" ? payload.codeAssist.paidTier.name.trim() : "";
  const currentTierName = typeof payload.codeAssist?.currentTier?.name === "string" ? payload.codeAssist.currentTier.name.trim() : "";
  const planLabel = paidTierName || currentTierName || "Antigravity";
  return { planLabel, windows };
}

export const antigravityLimitSnapshotSchema = z.object({
  accountIdentity: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  accountEmail: z.string().min(1).max(200).nullable(),
  planLabel: z.string().min(1).max(100).nullable(),
  windows: z.array(z.object({
    label: z.string().min(1).max(100),
    usedPercent: z.number().min(0).max(100),
    resetsAt: z.string().nullable(),
  })).min(1).max(10),
});

export function antigravityLimitsCommand() {
  const script = `
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const normalize = ${normalizeAntigravityLimitsSource};
const PRIMARY_BASE = 'https://daily-cloudcode-pa.googleapis.com/v1internal:';
const FALLBACK_BASE = 'https://cloudcode-pa.googleapis.com/v1internal:';
const USER_AGENT = 'Antigravity/1.2.11';

function decodeKeyringBlob(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('go-keyring-base64:')) {
    return Buffer.from(trimmed.slice('go-keyring-base64:'.length), 'base64').toString('utf8');
  }
  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length % 2 === 0) {
    try {
      const text = Buffer.from(trimmed, 'hex').toString('utf8');
      if (text.trim().startsWith('{')) return text;
    } catch {}
  }
  return trimmed;
}

function readStoredToken() {
  const filePath = process.env.ANTIGRAVITY_TOKEN_PATH || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw new Error('Antigravity token file could not be read or was invalid JSON.');
  }
  if (process.platform === 'darwin') {
    const r = cp.spawnSync('security', ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w'], {
      encoding: 'utf8', timeout: 5000,
    });
    if (r.status === 0 && r.stdout && r.stdout.trim()) {
      const text = decodeKeyringBlob(r.stdout);
      if (text) return JSON.parse(text);
    }
  }
  if (process.platform === 'win32') {
    const ps = 'Add-Type -TypeDefinition @"\\nusing System;using System.Runtime.InteropServices;using System.Text;\\npublic static class C{[DllImport("Advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CredReadW(string t,uint ty,uint f,out IntPtr p);[DllImport("Advapi32.dll")]static extern void CredFree(IntPtr p);[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct CR{public uint F,T;public string TN,C;public ulong LW;public uint BS;public IntPtr B;public uint P,AC;public IntPtr A;public string TA,U;}public static string R(string t){IntPtr p;if(!CredReadW(t,1,0,out p))return null;try{var c=Marshal.PtrToStructure<CR>(p);if(c.BS==0)return "";var b=new byte[c.BS];Marshal.Copy(c.B,b,0,(int)c.BS);return Encoding.UTF8.GetString(b);}finally{CredFree(p);}}}\\n"@ -ErrorAction Stop; $v=[C]::R("gemini:antigravity"); if($v){Write-Output $v}else{exit 1}';
    const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 8000, windowsHide: true,
    });
    if (r.status === 0 && r.stdout && r.stdout.trim()) {
      const text = decodeKeyringBlob(r.stdout);
      if (text) return JSON.parse(text);
    }
  }
  return null;
}

function isExpired(stored) {
  const expiry = stored && stored.token && stored.token.expiry;
  if (typeof expiry !== 'string' || !expiry) return false;
  const ms = Date.parse(expiry.replace(/(\\.\\d{3})\\d+/, '$1'));
  return Number.isFinite(ms) && ms - Date.now() < 60000;
}

function refreshViaAgyCli() {
  const candidates = [path.join(os.homedir(), '.local', 'bin', 'agy'), 'agy'];
  for (const bin of candidates) {
    try {
      const r = cp.spawnSync(bin, ['models'], {
        encoding: 'utf8', timeout: 10000, windowsHide: true,
        env: { ...process.env, NO_COLOR: '1' },
      });
      if (!r.error) return;
    } catch {}
  }
}

function readEmail(stored) {
  if (typeof stored?.id_token_email === 'string' && stored.id_token_email.trim()) return stored.id_token_email.trim();
  const idToken = stored?.id_token;
  if (typeof idToken === 'string' && idToken.includes('.')) {
    try {
      const claims = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
      if (typeof claims?.email === 'string' && claims.email.trim()) return claims.email.trim();
    } catch {}
  }
  return null;
}

async function readBoundedText(response, maxBytes) {
  let body = '';
  const reader = response.body.getReader();
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    body += Buffer.from(part.value).toString('utf8');
    if (body.length > maxBytes) { await reader.cancel(); throw new Error('Antigravity response was too large.'); }
  }
  return body;
}

async function postInternal(endpoint, token, bodyObj) {
  const opts = {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify(bodyObj),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  };
  try {
    const res = await fetch(PRIMARY_BASE + endpoint, opts);
    if (res.ok || res.status === 401 || res.status === 403) return res;
  } catch {}
  return fetch(FALLBACK_BASE + endpoint, opts);
}

(async () => {
  let stored = readStoredToken();
  if (!stored || !stored.token || typeof stored.token.access_token !== 'string' || !stored.token.access_token) {
    console.log('__BB_USAGE_ERROR__:no-antigravity-credential');
    return;
  }
  if (isExpired(stored)) {
    refreshViaAgyCli();
    try {
      const refreshed = readStoredToken();
      if (refreshed?.token?.access_token) stored = refreshed;
    } catch {}
  }

  let token = stored.token.access_token;
  let loadRes = await postInternal('loadCodeAssist', token, { metadata: { ideType: 'ANTIGRAVITY' } });
  if (loadRes.status === 401) {
    refreshViaAgyCli();
    try {
      const refreshed = readStoredToken();
      if (refreshed?.token?.access_token) { stored = refreshed; token = refreshed.token.access_token; }
    } catch {}
    loadRes = await postInternal('loadCodeAssist', token, { metadata: { ideType: 'ANTIGRAVITY' } });
  }
  if (loadRes.status === 401 || loadRes.status === 403) {
    throw new Error('Antigravity login expired (HTTP ' + loadRes.status + '). Sign in to agy and refresh.');
  }

  let codeAssist = null;
  if (loadRes.ok) {
    try { codeAssist = JSON.parse(await readBoundedText(loadRes, 262144)); } catch {}
  }
  const project = typeof codeAssist?.cloudaicompanionProject === 'string' && codeAssist.cloudaicompanionProject.trim()
    ? codeAssist.cloudaicompanionProject.trim()
    : 'aicode-consumers';

  const [summaryRes, modelsRes] = await Promise.all([
    postInternal('retrieveUserQuotaSummary', token, { project }).catch(() => null),
    postInternal('fetchAvailableModels', token, { project }).catch(() => null),
  ]);
  if ((summaryRes && (summaryRes.status === 401 || summaryRes.status === 403)) || (modelsRes && (modelsRes.status === 401 || modelsRes.status === 403))) {
    throw new Error('Antigravity login expired. Sign in to agy and refresh.');
  }

  let summary = null;
  let models = null;
  if (summaryRes && summaryRes.ok) {
    try { summary = JSON.parse(await readBoundedText(summaryRes, 262144)); } catch {}
  }
  if (modelsRes && modelsRes.ok) {
    try { models = JSON.parse(await readBoundedText(modelsRes, 524288)); } catch {}
  }
  if (!summary && !models) {
    const code = summaryRes?.status || modelsRes?.status || 'network';
    throw new Error('Antigravity quota request failed (' + code + ').');
  }

  const normalized = normalize({ summary, models, codeAssist });
  const accountEmail = readEmail(stored);
  const accountIdentity = accountEmail
    ? crypto.createHash('sha256').update(JSON.stringify(['antigravity', accountEmail.toLowerCase()])).digest('hex')
    : null;
  console.log('__BB_USAGE_BEGIN__');
  console.log(JSON.stringify({ accountIdentity, accountEmail, planLabel: normalized.planLabel, windows: normalized.windows }));
  console.log('__BB_USAGE_END__:0');
})().catch(e => { console.log('__BB_USAGE_ERROR__:' + (e && e.message ? e.message : String(e))); process.exitCode = 1; });`;
  return `set +x; if ! command -v node >/dev/null 2>&1; then printf '%s\\n' '__BB_USAGE_ERROR__:Node.js is required to collect Antigravity limits.'; exit 127; fi; node -e '${script.replace(/'/g, `'\\''`)}'`;
}
