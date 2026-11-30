import { UsageError, retryTime } from './api.mjs';

export const ANTIGRAVITY_ORIGIN = 'https://antigravity.google.com';
export const ANTIGRAVITY_API_ORIGIN = 'https://aicode.clients6.google.com';
export const ANTIGRAVITY_USAGE_URL = `${ANTIGRAVITY_ORIGIN}/remote?settingsOpen=true&settingsScreen=General`;
export const ANTIGRAVITY_API_KEY = 'AIzaSyCUicsvglkMf8CM2MPlGjopIcIxu3VJEDU';

const RPC_BASE = `${ANTIGRAVITY_API_ORIGIN}/$rpc/google.gca.aicode.v1alpha.JetskiRemoteAgentProxyService`;
const PROFILE_URL = `${RPC_BASE}/GetUserProfile`;
const QUOTA_URL = `${RPC_BASE}/GetUserQuotaSummary`;

async function digestHex(algorithm, text) {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest(algorithm, bytes);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function buildFirstPartyAuthHeader({
  sapisid = null,
  sapisid1p = null,
  sapisid3p = null,
  origin = ANTIGRAVITY_ORIGIN,
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  const parts = [];
  const entries = [
    ['SAPISIDHASH', sapisid],
    ['SAPISID1PHASH', sapisid1p],
    ['SAPISID3PHASH', sapisid3p],
  ];
  for (const [scheme, value] of entries) {
    if (typeof value === 'string' && value.length > 0) {
      const hash = await digestHex('SHA-1', `${nowSeconds} ${value} ${origin}`);
      parts.push(`${scheme} ${nowSeconds}_${hash}`);
    }
  }
  return parts.length ? parts.join(' ') : null;
}

function maskEmail(email) {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '已登录账号';
  return `${local.slice(0, 2)}•••@${domain}`;
}

function parseTimestamp(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    return Date.parse(value);
  }
  if (Array.isArray(value)) {
    const seconds = Number(value[0]);
    const nanos = value.length > 1 && value[1] != null ? Number(value[1]) : 0;
    if (!Number.isFinite(seconds) || !Number.isFinite(nanos)) return NaN;
    return seconds * 1000 + Math.floor(nanos / 1e6);
  }
  if (typeof value === 'object' && value.seconds != null) {
    const seconds = Number(value.seconds);
    const nanos = value.nanos != null ? Number(value.nanos) : 0;
    if (!Number.isFinite(seconds) || !Number.isFinite(nanos)) return NaN;
    return seconds * 1000 + Math.floor(nanos / 1e6);
  }
  return NaN;
}

function normalizeBucket(raw) {
  if (Array.isArray(raw)) {
    const bucketId = raw[0];
    const window = raw[2] || (typeof bucketId === 'string' && bucketId.endsWith('-5h') ? '5h'
      : typeof bucketId === 'string' && bucketId.endsWith('-weekly') ? 'weekly' : undefined);
    return {
      bucketId,
      window,
      remainingFraction: raw[3],
      resetTime: raw[5],
      disabled: raw[7] === true || raw[7] === 1,
    };
  }
  if (!raw || typeof raw !== 'object') throw new UsageError('schema');
  const bucketId = raw.bucketId;
  const window = raw.window || (typeof bucketId === 'string' && bucketId.endsWith('-5h') ? '5h'
    : typeof bucketId === 'string' && bucketId.endsWith('-weekly') ? 'weekly' : undefined);
  return {
    bucketId,
    window,
    remainingFraction: raw.remaining?.remainingFraction ?? raw.remainingFraction,
    resetTime: raw.resetTime ?? raw.remaining?.resetTime,
    disabled: raw.disabled === true,
  };
}

function extractGroups(payload) {
  if (Array.isArray(payload)) {
    const summary = payload[0];
    const response = Array.isArray(summary) ? summary[0] : null;
    const rawGroups = Array.isArray(response) ? response[1] : null;
    if (!Array.isArray(rawGroups)) throw new UsageError('schema');
    return rawGroups.map(group => {
      if (!Array.isArray(group)) throw new UsageError('schema');
      return {
        displayName: group[1],
        buckets: Array.isArray(group[0]) ? group[0].map(normalizeBucket) : null,
      };
    });
  }
  const source = payload?.summary?.response ?? payload?.response ?? payload?.quotaSummary ?? payload;
  if (!Array.isArray(source?.groups)) throw new UsageError('schema');
  return source.groups.map(group => ({
    displayName: group?.displayName,
    buckets: Array.isArray(group?.buckets) ? group.buckets.map(normalizeBucket) : null,
  }));
}

export function parseAntigravityProfile(payload) {
  let email = null;
  let planName = null;
  if (Array.isArray(payload)) {
    email = typeof payload[0] === 'string' ? payload[0] : null;
    const plan = Array.isArray(payload[1]) ? payload[1] : null;
    if (plan) {
      planName = (typeof plan[1] === 'string' && plan[1]) || (typeof plan[0] === 'string' && plan[0]) || null;
    }
  } else if (payload && typeof payload === 'object') {
    email = typeof payload.email === 'string' ? payload.email : null;
    planName = (typeof payload.plan?.displayName === 'string' && payload.plan.displayName)
      || (typeof payload.plan?.id === 'string' && payload.plan.id) || null;
  }
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) throw new UsageError('auth');
  return { email: email.toLowerCase(), planName };
}

export function normalizeAntigravityUsage(payload, now = Date.now()) {
  const groups = extractGroups(payload);
  if (!groups.length || groups.length > 10) throw new UsageError('schema');
  const windows = [];
  const ids = new Set();
  for (const group of groups) {
    if (typeof group.displayName !== 'string' || !group.displayName || !Array.isArray(group.buckets)) {
      throw new UsageError('schema');
    }
    for (const bucket of group.buckets) {
      if (bucket.disabled === true) continue;
      const seconds = { '5h': 18000, weekly: 604800 }[bucket.window];
      const fraction = bucket.remainingFraction;
      const resetAt = parseTimestamp(bucket.resetTime);
      if (!seconds || typeof bucket.bucketId !== 'string' || !bucket.bucketId || ids.has(bucket.bucketId)
        || typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1
        || (resetAt !== null && (!Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8640000000000000))) {
        throw new UsageError('schema');
      }
      ids.add(bucket.bucketId);
      const remainingPercent = fraction * 100;
      windows.push({
        id: `main:${bucket.bucketId.slice(0, 80)}`,
        group: group.displayName.slice(0, 80),
        remainingPercent,
        usedPercent: 100 - remainingPercent,
        windowSeconds: seconds,
        resetAt,
      });
    }
  }
  if (!windows.length || windows.length > 70) throw new UsageError('schema');
  const limitReached = windows.some(w => w.remainingPercent === 0);
  return {
    fetchedAt: now,
    planType: 'quota',
    windows,
    limitReached,
    allowed: !limitReached,
    credits: null,
    extraUsageEnabled: null,
    availableResetCount: null,
    resetCards: null,
  };
}

function classifyRpcError(response, text, now) {
  if (response.status === 401) return new UsageError('auth');
  if (response.status === 429) return new UsageError('rate_limit', retryTime(response.headers.get('retry-after'), now));
  if (response.status === 404 || response.status === 410) return new UsageError('endpoint');
  if (response.status >= 500) return new UsageError('server');

  try {
    const parsed = JSON.parse(text);
    const code = Array.isArray(parsed) ? parsed[0] : parsed?.error?.code ?? parsed?.code;
    if (code === 16) return new UsageError('auth');
    if (code === 7) return new UsageError('forbidden');
    if (code === 8) return new UsageError('rate_limit', retryTime(response.headers.get('retry-after'), now));
    if (code === 5 || code === 12) return new UsageError('endpoint');
    if (code === 14 || code === 4) return new UsageError('server');
  } catch {}

  if (response.status === 403) return new UsageError('forbidden');
  return new UsageError('server');
}

async function rpcCall(url, authHeader, { fetchImpl, timeoutMs, now }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        Accept: '*/*',
        Authorization: authHeader,
        'Content-Type': 'application/json+protobuf',
        'X-Goog-Api-Key': ANTIGRAVITY_API_KEY,
        'X-Goog-AuthUser': '0',
        'X-Origin': ANTIGRAVITY_ORIGIN,
        'X-User-Agent': 'grpc-web-javascript/0.1',
      },
      body: '[]',
    });
    const text = await response.text();
    if (!response.ok) throw classifyRpcError(response, text, now());
    try {
      return JSON.parse(text);
    } catch {
      throw new UsageError('schema');
    }
  } catch (error) {
    if (error instanceof UsageError) throw error;
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new UsageError('timeout');
    throw new UsageError('network');
  } finally {
    clearTimeout(timer);
  }
}

async function defaultGetCookie(name) {
  const cookie = await chrome.cookies.get({ url: `${ANTIGRAVITY_ORIGIN}/`, name });
  return cookie?.value ?? null;
}

export async function readAntigravityUsage({
  fetchImpl = globalThis.fetch,
  getCookie = defaultGetCookie,
  onIdentity = async () => {},
  now = Date.now,
  timeoutMs = 15000,
} = {}) {
  const [sapisid, sapisid1p, sapisid3p] = await Promise.all([
    getCookie('SAPISID'),
    getCookie('__Secure-1PAPISID'),
    getCookie('__Secure-3PAPISID'),
  ]);
  const authHeader = await buildFirstPartyAuthHeader({
    sapisid,
    sapisid1p,
    sapisid3p,
    origin: ANTIGRAVITY_ORIGIN,
    nowSeconds: Math.floor(now() / 1000),
  });
  if (!authHeader) throw new UsageError('auth');

  const profilePayload = await rpcCall(PROFILE_URL, authHeader, { fetchImpl, timeoutMs, now });
  const profile = parseAntigravityProfile(profilePayload);
  const identity = await digestHex('SHA-256', `antigravity:${profile.email}`);
  const label = maskEmail(profile.email);
  await onIdentity({ identity, label });

  const quotaPayload = await rpcCall(QUOTA_URL, authHeader, { fetchImpl, timeoutMs, now });
  const normalized = normalizeAntigravityUsage(quotaPayload, now());
  return {
    ...normalized,
    planType: profile.planName || normalized.planType,
    identity,
    label,
  };
}
