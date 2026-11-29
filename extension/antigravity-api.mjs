import { UsageError } from './api.mjs';

export const NATIVE_HOST = 'com.token_usage.antigravity';

export function normalizeAntigravityUsage(payload, now = Date.now()) {
  if (!Array.isArray(payload?.groups) || !payload.groups.length || payload.groups.length > 10) throw new UsageError('schema');
  const windows = [], ids = new Set();
  for (const group of payload.groups) {
    if (typeof group.displayName !== 'string' || !Array.isArray(group.buckets)) throw new UsageError('schema');
    for (const bucket of group.buckets) {
      if (bucket.disabled === true) continue;
      const seconds = { '5h': 18000, weekly: 604800 }[bucket.window];
      const fraction = bucket.remainingFraction;
      const resetAt = bucket.resetTime == null ? null : Date.parse(bucket.resetTime);
      if (!seconds || typeof bucket.bucketId !== 'string' || ids.has(bucket.bucketId)
        || !Number.isFinite(fraction) || fraction < 0 || fraction > 1
        || (resetAt !== null && (!Number.isFinite(resetAt) || resetAt <= 0))) throw new UsageError('schema');
      ids.add(bucket.bucketId);
      const remainingPercent = fraction * 100;
      windows.push({ id: `main:${bucket.bucketId.slice(0, 80)}`, group: group.displayName.slice(0, 80),
        remainingPercent, usedPercent: 100 - remainingPercent, windowSeconds: seconds, resetAt });
    }
  }
  if (!windows.length || windows.length > 70) throw new UsageError('schema');
  const limitReached = windows.some(w => w.remainingPercent === 0);
  return { fetchedAt: now, planType: 'quota', windows, limitReached, allowed: !limitReached,
    credits: null, extraUsageEnabled: null, availableResetCount: null, resetCards: null };
}

export async function readAntigravityUsage({ onIdentity = async () => {},
  send = message => chrome.runtime.sendNativeMessage(NATIVE_HOST, message), now = Date.now } = {}) {
  let result;
  try { result = await send({ type: 'usage', version: 1 }); }
  catch { throw new UsageError('native'); }
  if (result?.error) {
    const code = ['desktop', 'desktop_multiple', 'desktop_endpoint', 'auth', 'network', 'timeout', 'rate_limit', 'server', 'schema', 'native'].includes(result.error) ? result.error : 'native';
    throw new UsageError(code, Number.isFinite(result.retryAt) ? result.retryAt : 0);
  }
  if (!/^[a-f0-9]{64}$/.test(result?.identity ?? '') || typeof result?.label !== 'string' || result.label.length > 100) throw new UsageError('schema');
  await onIdentity({ identity: result.identity, label: result.label });
  return { ...normalizeAntigravityUsage(result.summary, now()), identity: result.identity, label: result.label };
}
