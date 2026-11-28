import { UsageError, retryTime } from './api.mjs';

export const GEMINI_USAGE_URL = 'https://gemini.google.com/usage';
export const GEMINI_QUERY_SIGNATURE = '2/oee4e7iJB+YlSRDtGuxpv36rfWVddgii370z2JvCuVM=';
export const GEMINI_QUERY_VARIABLES = Object.freeze({
  g1Request: { entrypoints: [] },
  workspaceRequest: { recommendationsForSurfaceRequests: [] },
});

const POOL_CONFIG = Object.freeze({
  GXU_FIVE_HOURLY: { id: 'main:five_hourly', group: '', windowSeconds: 5 * 3600 },
  GXU_WEEKLY: { id: 'main:weekly', group: '', windowSeconds: 7 * 86400 },
});

function parseGraphqlPayload(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) throw new UsageError('schema');
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    throw new UsageError('schema');
  }
}

export function normalizeGeminiUsage(payload, now = Date.now()) {
  const chunks = Array.isArray(payload) ? payload : [payload];
  const root = chunks[0];
  if (!root || typeof root !== 'object') throw new UsageError('schema');

  const errors = Array.isArray(root.errors) ? root.errors : [];
  const usageError = errors.find(err => {
    const path = Array.isArray(err?.path) ? err.path : [];
    return path.includes('getUsageInfo') || path.length === 0;
  });

  if (usageError) {
    const grpcCode = usageError.extensions?.status?.code;
    const errorType = usageError.errorType;
    if (grpcCode === 7 || grpcCode === 16) throw new UsageError('auth');
    if (errorType === 'VALIDATION_ERROR' || grpcCode === 3 || grpcCode === 5) throw new UsageError('endpoint');
  }

  const viewer = root.data?.viewer;
  const info = viewer?.rpcs?.getUsageInfo;
  if (!info || typeof info !== 'object') {
    if (errors.length) throw new UsageError('auth');
    throw new UsageError('schema');
  }

  if (!Array.isArray(info.pools) || info.pools.length > 20) throw new UsageError('schema');

  const extraPools = viewer?.if_extra_usage_enabled?.rpcs?.getUsageInfo?.pools;
  const creditsByType = new Map();
  if (Array.isArray(extraPools)) {
    for (const item of extraPools) {
      if (item && typeof item.poolType === 'string' && item.remainingCredits != null) {
        creditsByType.set(item.poolType, String(item.remainingCredits));
      }
    }
  }

  const windows = [];
  for (const pool of info.pools) {
    if (!pool || typeof pool !== 'object' || typeof pool.poolType !== 'string') throw new UsageError('schema');
    const ratio = pool.percentageUsed;
    const refreshIso = pool.gxu?.windowRefreshesAt;
    const resetAt = typeof refreshIso === 'string' ? Date.parse(refreshIso) : NaN;
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1 || !Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8640000000000000) {
      throw new UsageError('schema');
    }
    const usedPercent = Math.round(ratio * 1000) / 10;
    const remainingPercent = Math.round((100 - usedPercent) * 10) / 10;
    const config = POOL_CONFIG[pool.poolType] ?? {
      id: `extra:${pool.poolType.slice(0, 40)}`,
      group: pool.poolType.slice(0, 40),
      windowSeconds: 5 * 3600,
    };
    const remainingCredits = creditsByType.get(pool.poolType) ?? (pool.remainingCredits == null ? null : String(pool.remainingCredits));
    windows.push({
      id: config.id,
      group: config.group,
      usedPercent,
      remainingPercent,
      windowSeconds: config.windowSeconds,
      resetAt,
      remainingCredits,
    });
  }

  // Keep 5-hour window before weekly window for consistent presentation.
  windows.sort((a, b) => a.windowSeconds - b.windowSeconds);

  const limitReached = windows.some(w => w.remainingPercent <= 0);
  return {
    fetchedAt: now,
    planType: typeof info.subscriptionTier === 'string' ? info.subscriptionTier.slice(0, 40) : 'unknown',
    allowed: !limitReached,
    limitReached,
    windows,
    extraUsageEnabled: typeof info.useOverageAiCredits === 'boolean' ? info.useOverageAiCredits : null,
    credits: null,
    availableResetCount: null,
    resetCards: null,
  };
}

export function extractGeminiEmailFromHtml(html) {
  if (typeof html !== 'string' || !html) return '';
  const match = html.match(/"oPEP7c":"([^"\\]+@[^"\\]+)"/);
  return match ? match[1] : '';
}

async function resolveGeminiIdentity({ fetcher, previousUsage, manual, now }) {
  const freshEnough = previousUsage?.identity
    && previousUsage.identity !== 'gemini:default'
    && !manual
    && now() - (previousUsage.identityCheckedAt ?? 0) < 300000;
  if (freshEnough) {
    return {
      identity: previousUsage.identity,
      label: previousUsage.label,
      identityCheckedAt: previousUsage.identityCheckedAt ?? now(),
    };
  }
  try {
    const response = await fetcher(GEMINI_USAGE_URL, {
      credentials: 'include',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new UsageError('auth');
    }
    if (response.ok) {
      const html = await response.text();
      const email = extractGeminiEmailFromHtml(html);
      if (email) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`gemini:${email.toLowerCase()}`));
        const identity = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        const [local, domain] = email.split('@');
        const label = domain ? `${local.slice(0, 2)}•••@${domain}` : '当前 Google 账号';
        return { identity, label, identityCheckedAt: now() };
      }
    }
  } catch (error) {
    if (error instanceof UsageError) throw error;
  }
  return {
    identity: previousUsage?.identity ?? 'gemini:default',
    label: previousUsage?.label ?? '当前 Google 账号',
    identityCheckedAt: now(),
  };
}

export async function readGeminiUsage({
  fetcher = globalThis.fetch.bind(globalThis),
  onIdentity = async () => {},
  now = Date.now,
  previousUsage = null,
  manual = false,
} = {}) {
  const url = `https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery?query_signature=${encodeURIComponent(GEMINI_QUERY_SIGNATURE)}&variables=${encodeURIComponent(JSON.stringify(GEMINI_QUERY_VARIABLES))}`;
  let response;
  try {
    response = await fetcher(url, {
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    throw new UsageError(['TimeoutError', 'AbortError'].includes(error?.name) ? 'timeout' : 'network');
  }
  if (!response.ok) {
    if (response.status === 401) throw new UsageError('auth');
    if (response.status === 403) throw new UsageError('forbidden');
    if (response.status === 429) throw new UsageError('rate_limit', retryTime(response.headers.get('Retry-After'), now()));
    throw new UsageError(response.status >= 500 ? 'server' : 'endpoint');
  }
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('json')) throw new UsageError('challenge');
  const payload = parseGraphqlPayload(await response.text());
  const normalized = normalizeGeminiUsage(payload, now());

  const { identity, label, identityCheckedAt } = await resolveGeminiIdentity({ fetcher, previousUsage, manual, now });
  await onIdentity({ identity, label });
  return { ...normalized, identity, label, identityCheckedAt };
}
