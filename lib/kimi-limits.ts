import { z } from "zod";
import type { ProviderLimitWindow } from "./provider-limits";
import { normalizeKimiUsageSource } from "./host-scripts.generated";

// Contract: MoonshotAI/kimi-cli, src/kimi_cli/ui/shell/usage.py & /coding/v1/usages.
// Compiled by generate:collectors; keep self-contained for the enrolled host.
export function normalizeKimiUsage(payload: unknown): ProviderLimitWindow[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Kimi usage response had an unexpected shape.");
  }
  const data = payload as Record<string, any>;
  const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value * 10) / 10));
  const num = (value: unknown): number | null => {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
    return null;
  };
  const isoDate = (value: unknown): string | null => {
    if (typeof value !== "string" || !value.trim()) return null;
    const normalized = value.trim().replace(/(\.\d{3})\d+(?=(?:Z|[+-]\d{2}:?\d{2})$)/, "$1");
    const parsed = Date.parse(normalized);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  };
  const resetFrom = (obj: Record<string, any>): string | null => {
    for (const key of ["reset_time", "resetTime", "reset_at", "resetAt"]) {
      const parsed = isoDate(obj[key]);
      if (parsed) return parsed;
    }
    for (const key of ["reset_in", "resetIn", "ttl"]) {
      const seconds = num(obj[key]);
      if (seconds !== null && seconds > 0) return new Date(Date.now() + seconds * 1000).toISOString();
    }
    return null;
  };
  const rowFromCounts = (obj: Record<string, any>, fallbackLabel: string): ProviderLimitWindow | null => {
    const limit = num(obj.limit);
    let used = num(obj.used);
    if (used === null) {
      const remaining = num(obj.remaining);
      if (remaining !== null && limit !== null) used = Math.max(0, limit - remaining);
    }
    const ratio = num(obj.used_ratio ?? obj.usedRatio);
    let usedPercent: number | null = null;
    if (ratio !== null) {
      usedPercent = clamp(ratio <= 1 ? ratio * 100 : ratio);
    } else if (limit !== null && limit > 0 && used !== null) {
      usedPercent = clamp((used / limit) * 100);
    }
    if (usedPercent === null) return null;
    const label = typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim()
      : typeof obj.title === "string" && obj.title.trim()
        ? obj.title.trim()
        : fallbackLabel;
    return { label, usedPercent, resetsAt: resetFrom(obj) };
  };
  const durationLabel = (item: Record<string, any>, detail: Record<string, any>, win: Record<string, any>, index: number): string => {
    for (const key of ["name", "title", "scope"]) {
      const candidate = item[key] ?? detail[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
    const duration = num(win.duration ?? item.duration ?? detail.duration);
    const unit = String(win.timeUnit ?? item.timeUnit ?? detail.timeUnit ?? "").toUpperCase();
    if (duration !== null && duration > 0) {
      if (unit.includes("MINUTE")) {
        if (duration === 300) return "Five-hour limit";
        if (duration >= 60 && duration % 60 === 0) return `${duration / 60}h limit`;
        return `${duration}m limit`;
      }
      if (unit.includes("HOUR")) return duration === 5 ? "Five-hour limit" : `${duration}h limit`;
      if (unit.includes("DAY")) return duration === 7 ? "Weekly limit" : `${duration}d limit`;
      return `${duration}s limit`;
    }
    return `Limit #${index + 1}`;
  };

  const windows: ProviderLimitWindow[] = [];
  const seen = new Set<string>();
  const pushUnique = (window: ProviderLimitWindow | null) => {
    if (!window) return;
    const key = window.label.trim().toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    windows.push(window);
  };

  const usages = data.usages && typeof data.usages === "object" && !Array.isArray(data.usages)
    ? data.usages as Record<string, any>
    : null;
  if (usages) {
    const named: Array<[string, string]> = [
      ["limit_5h", "Five-hour limit"],
      ["limit_week", "Weekly limit"],
      ["limit_weekly", "Weekly limit"],
      ["limit_month_code", "Monthly (Code)"],
      ["limit_month_total", "Monthly (Total)"],
      ["limit_month", "Monthly limit"],
    ];
    for (const [key, label] of named) {
      const entry = usages[key];
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        pushUnique(rowFromCounts(entry, label));
      }
    }
  }

  if (data.usage && typeof data.usage === "object" && !Array.isArray(data.usage)) {
    pushUnique(rowFromCounts(data.usage as Record<string, any>, "Weekly limit"));
  }

  if (Array.isArray(data.limits)) {
    data.limits.forEach((rawItem: unknown, index: number) => {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) return;
      const item = rawItem as Record<string, any>;
      const detail = item.detail && typeof item.detail === "object" && !Array.isArray(item.detail)
        ? item.detail as Record<string, any>
        : item;
      const win = item.window && typeof item.window === "object" && !Array.isArray(item.window)
        ? item.window as Record<string, any>
        : {};
      const label = durationLabel(item, detail, win, index);
      pushUnique(rowFromCounts(detail, label));
    });
  }

  if (!windows.length) throw new Error("Kimi usage response contained no limit windows.");
  return windows;
}

export const kimiLimitSnapshotSchema = z.object({
  accountIdentity: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  accountEmail: z.string().min(1).max(200).nullable(),
  planLabel: z.string().min(1).max(100).nullable(),
  windows: z.array(z.object({
    label: z.string().min(1).max(100),
    usedPercent: z.number().min(0).max(100),
    resetsAt: z.string().nullable(),
  })).min(1).max(8),
});

export function kimiLimitsCommand() {
  const script = `
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const normalize = ${normalizeKimiUsageSource};
const CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098';
const DEFAULT_BASE_URL = 'https://api.kimi.com/coding/v1';
const DEFAULT_OAUTH_HOST = 'https://auth.kimi.com';

function isAllowedHost(urlText) {
  try {
    const parsed = new URL(urlText);
    if (parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    return h === 'kimi.com' || h.endsWith('.kimi.com') || h === 'moonshot.cn' || h.endsWith('.moonshot.cn') || h === 'moonshot.ai' || h.endsWith('.moonshot.ai');
  } catch { return false; }
}

function readJwtClaims(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : null;
  } catch { return null; }
}

function resolveBaseUrl(shareDir) {
  try {
    const cfg = fs.readFileSync(path.join(shareDir, 'config.toml'), 'utf8');
    const sec = cfg.match(/\\[providers\\."managed:kimi-code"\\]([\\s\\S]*?)(?:\\n\\[|$)/);
    const m = sec && sec[1].match(/^\\s*base_url\\s*=\\s*"([^"]+)"/m);
    if (m && m[1] && isAllowedHost(m[1])) return m[1].replace(/\\/+$/, '');
  } catch {}
  return DEFAULT_BASE_URL;
}

function oauthHeaders(shareDir) {
  let deviceId = 'bb-usage';
  try {
    const raw = fs.readFileSync(path.join(shareDir, 'device_id'), 'utf8').trim();
    if (raw) deviceId = raw;
  } catch {}
  const clean = (v) => String(v || '').replace(/[^\\x20-\\x7E]/g, '').trim() || 'unknown';
  return {
    'X-Msh-Platform': 'kimi_cli',
    'X-Msh-Version': '1.0.0',
    'X-Msh-Device-Name': clean(os.hostname()),
    'X-Msh-Device-Model': clean(os.platform() + ' ' + os.arch()),
    'X-Msh-Os-Version': clean(os.release()),
    'X-Msh-Device-Id': clean(deviceId),
    'Content-Type': 'application/x-www-form-urlencoded',
  };
}

async function readBoundedText(response, maxBytes) {
  let body = '';
  const reader = response.body.getReader();
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    body += Buffer.from(part.value).toString('utf8');
    if (body.length > maxBytes) { await reader.cancel(); throw new Error('Kimi response was too large.'); }
  }
  return body;
}

async function refreshToken(shareDir, credPath, cred) {
  if (typeof cred.refresh_token !== 'string' || !cred.refresh_token.trim()) return null;
  const host = (process.env.KIMI_CODE_OAUTH_HOST || process.env.KIMI_OAUTH_HOST || DEFAULT_OAUTH_HOST).replace(/\\/+$/, '');
  if (!isAllowedHost(host)) return null;
  let res;
  try {
    res = await fetch(host + '/api/oauth/token', {
      method: 'POST',
      headers: oauthHeaders(shareDir),
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        grant_type: 'refresh_token',
        refresh_token: cred.refresh_token,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch { return null; }
  if (!res.ok) return null;
  let payload;
  try { payload = JSON.parse(await readBoundedText(res, 65536)); } catch { return null; }
  if (!payload || typeof payload.access_token !== 'string' || !payload.access_token) return null;
  const expiresIn = Number(payload.expires_in);
  const next = {
    access_token: payload.access_token,
    refresh_token: typeof payload.refresh_token === 'string' && payload.refresh_token ? payload.refresh_token : cred.refresh_token,
    expires_at: Number.isFinite(expiresIn) ? (Date.now() / 1000) + expiresIn : cred.expires_at,
    scope: typeof payload.scope === 'string' ? payload.scope : (cred.scope || ''),
    token_type: typeof payload.token_type === 'string' ? payload.token_type : (cred.token_type || 'Bearer'),
  };
  try {
    const tmpPath = credPath + '.bb-tmp-' + process.pid;
    fs.writeFileSync(tmpPath, JSON.stringify(next), { mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, credPath);
  } catch {}
  return next;
}

(async () => {
  const shareDir = process.env.KIMI_SHARE_DIR || path.join(os.homedir(), '.kimi');
  const credPath = path.join(shareDir, 'credentials', 'kimi-code.json');
  let cred;
  try { cred = JSON.parse(fs.readFileSync(credPath, 'utf8')); }
  catch (e) {
    if (e && e.code === 'ENOENT') { console.log('__BB_USAGE_ERROR__:no-kimi-credential'); return; }
    throw new Error('Kimi credentials file could not be read or was invalid JSON.');
  }
  if (!cred || typeof cred !== 'object' || (!cred.access_token && !cred.refresh_token)) {
    console.log('__BB_USAGE_ERROR__:no-kimi-credential');
    return;
  }
  const expiresAt = Number(cred.expires_at);
  const isExpired = !cred.access_token || (Number.isFinite(expiresAt) && expiresAt * 1000 - Date.now() < 60000);
  if (isExpired && cred.refresh_token) {
    const refreshed = await refreshToken(shareDir, credPath, cred);
    if (refreshed) cred = refreshed;
  }
  if (typeof cred.access_token !== 'string' || !cred.access_token) {
    throw new Error('Kimi login expired. Run kimi login and refresh.');
  }

  const usageUrl = resolveBaseUrl(shareDir) + '/usages';
  const fetchUsages = (token) => fetch(usageUrl, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });

  let response;
  try { response = await fetchUsages(cred.access_token); }
  catch { throw new Error('Kimi usage request failed.'); }

  if (response.status === 401 && cred.refresh_token) {
    const refreshed = await refreshToken(shareDir, credPath, cred);
    if (refreshed && refreshed.access_token) {
      cred = refreshed;
      try { response = await fetchUsages(cred.access_token); }
      catch { throw new Error('Kimi usage request failed.'); }
    }
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error('Kimi login expired (HTTP ' + response.status + '). Run kimi login and refresh.');
  }
  if (!response.ok) {
    throw new Error('Kimi usage request returned HTTP ' + response.status + '.');
  }

  let payload;
  try { payload = JSON.parse(await readBoundedText(response, 262144)); }
  catch { throw new Error('Kimi usage response was not valid JSON.'); }

  const windows = normalize(payload);
  const claims = readJwtClaims(cred.access_token);
  const accountEmail = claims && typeof claims.email === 'string' && claims.email.trim() ? claims.email.trim() : null;
  const sub = claims && (claims.sub || claims.uid || claims.user_id || accountEmail);
  const accountIdentity = sub ? crypto.createHash('sha256').update(JSON.stringify(['kimi', String(sub)])).digest('hex') : null;
  console.log('__BB_USAGE_BEGIN__');
  console.log(JSON.stringify({ accountIdentity, accountEmail, planLabel: 'Kimi Code', windows }));
  console.log('__BB_USAGE_END__:0');
})().catch(e => { console.log('__BB_USAGE_ERROR__:' + (e && e.message ? e.message : String(e))); process.exitCode = 1; });`;
  return `set +x; if ! command -v node >/dev/null 2>&1; then printf '%s\\n' '__BB_USAGE_ERROR__:Node.js is required to collect Kimi limits.'; exit 127; fi; node -e '${script.replace(/'/g, `'\\''`)}'`;
}
