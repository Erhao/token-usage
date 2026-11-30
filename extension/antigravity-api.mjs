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
  origin = globalThis.location?.origin ?? ANTIGRAVITY_ORIGIN,
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  const parts = [];
  const entries = [
    // The web client's legacy signature falls back to the 3P cookie.
    ['SAPISIDHASH', sapisid || sapisid3p],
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

const RPC_STATUS_NAMES = [
  'OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND',
  'ALREADY_EXISTS', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION',
  'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS',
  'UNAUTHENTICATED',
];
const XD3_ORIGIN_MISMATCH_MESSAGE = "Bad request: Origin doesn't match Host for XD3.";

function rpcStatusCode(value) {
  const code = typeof value === 'string' && /^\d{1,2}$/.test(value) ? Number(value) : value;
  return Number.isInteger(code) && code >= 0 && code < RPC_STATUS_NAMES.length ? code : null;
}

function readRpcStatus(response, payload) {
  const header = rpcStatusCode(response.headers.get('grpc-status'));
  if (header > 0) return header;
  if (Array.isArray(payload)) return rpcStatusCode(payload[0]) ?? header;

  const status = payload?.error ?? payload;
  const named = RPC_STATUS_NAMES.indexOf(status?.status);
  return named >= 0 ? named : rpcStatusCode(status?.code) ?? header;
}

function classifyRpcError(status, rpcCode) {
  if (status === 429) return 'rate_limit';
  if (status === 401 || rpcCode === 16) return 'auth';
  if (rpcCode === 8) return 'rate_limit';
  if (rpcCode === 7) return 'forbidden';
  if (rpcCode === 4) return 'timeout';
  if ([3, 5, 6, 9, 11, 12].includes(rpcCode)) return 'endpoint';
  if (rpcCode > 0) return 'server';
  if (status === 403) return 'forbidden';
  if (status === 408) return 'timeout';
  return status >= 500 ? 'server' : 'endpoint';
}

async function rpcCall(url, authHeader, { fetchImpl, timeoutMs, now }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs);
  try {
    // Use Chrome's Origin. Adding X-Origin triggers Google's XD3 host check.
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
        'X-User-Agent': 'grpc-web-javascript/0.1',
      },
      body: '[]',
    });
    const text = await response.text();
    let payload;
    try {
      // Some Google responses prefix JSON to prevent script inclusion.
      payload = JSON.parse(text.replace(/^\)\]\}'\r?\n/, ''));
    } catch {}
    const rpcCode = readRpcStatus(response, payload);
    if (response.ok && !(rpcCode > 0) && payload !== undefined) return payload;

    const code = !response.ok || rpcCode > 0
      ? classifyRpcError(response.status, rpcCode)
      : response.headers.get('content-type')?.toLowerCase().startsWith('text/html') ? 'challenge' : 'schema';
    const retryAt = ['rate_limit', 'server', 'timeout'].includes(code)
      ? retryTime(response.headers.get('retry-after'), now()) : 0;
    const error = new UsageError(code, retryAt);
    error.rpcError = {
      method: url === PROFILE_URL ? 'GetUserProfile' : 'GetUserQuotaSummary',
      httpStatus: response.status,
      rpcCode,
    };
    const message = Array.isArray(payload) ? payload[1] : (payload?.error ?? payload)?.message;
    const grpcMessage = response.headers.get('grpc-message');
    if (rpcCode === 3 && (message === XD3_ORIGIN_MISMATCH_MESSAGE
      || grpcMessage === XD3_ORIGIN_MISMATCH_MESSAGE
      || grpcMessage === encodeURIComponent(XD3_ORIGIN_MISMATCH_MESSAGE))) {
      error.rpcError.reason = 'XD3_ORIGIN_MISMATCH';
    }
    throw error;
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
