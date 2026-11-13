import { normalizeResetCards } from './reset-cards.mjs';

export class UsageError extends Error {
  constructor(code, retryAt = 0) { super(code); this.code = code; this.retryAt = retryAt; }
}

export function retryTime(value, now = Date.now()) {
  if (!value) return 0;
  const seconds = /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  const time = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(value);
  return Number.isFinite(time) && time > now && time <= 8640000000000000 ? time : 0;
}

export function normalizeUsage(data, now = Date.now()) {
  if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'rate_limit')) throw new UsageError('schema');
  function window(value, id, group) {
    if (value == null) return null;
    const { used_percent: used, limit_window_seconds: seconds, reset_at: reset } = value;
    if (![used, seconds, reset].every(Number.isFinite) || used < 0 || used > 100 || seconds <= 0 || reset <= 0 || reset > 8640000000000) throw new UsageError('schema');
    return { id, group, usedPercent: used, remainingPercent: 100 - used, windowSeconds: seconds, resetAt: reset * 1000 };
  }
  function windows(limit, prefix, group = '') {
    if (limit != null && (typeof limit !== 'object' || Array.isArray(limit))) throw new UsageError('schema');
    return [window(limit?.primary_window, `${prefix}:primary`, group), window(limit?.secondary_window, `${prefix}:secondary`, group)].filter(Boolean);
  }
  const primary = windows(data.rate_limit, 'main');
  const additional = data.additional_rate_limits;
  if (additional != null && (!Array.isArray(additional) || additional.length > 30)) throw new UsageError('schema');
  const extra = (additional ?? []).flatMap((item, index) => {
    if (!item || typeof item !== 'object') throw new UsageError('schema');
    return windows(item.rate_limit, `extra${index}`, String(item.limit_name ?? item.metered_feature ?? '其他额度').slice(0, 80));
  });
  const review = windows(data.code_review_rate_limit, 'review', '代码审查');
  const balance = data.credits?.balance;
  if (balance != null && (String(balance).trim() === '' || !Number.isFinite(Number(balance)) || Number(balance) < 0)) throw new UsageError('schema');
  return {
    fetchedAt: now,
    planType: typeof data.plan_type === 'string' ? data.plan_type.slice(0, 40) : 'unknown',
    allowed: data.rate_limit?.allowed ?? null,
    limitReached: data.rate_limit?.limit_reached === true,
    windows: [...primary, ...extra, ...review],
    credits: data.credits ? { balance: balance == null ? null : String(balance), unlimited: data.credits.unlimited === true } : null,
    availableResetCount: Number.isSafeInteger(data.rate_limit_reset_credits?.available_count) && data.rate_limit_reset_credits.available_count >= 0 ? data.rate_limit_reset_credits.available_count : null,
  };
}

// No token leaves this function or enters extension storage / logs.
export async function readUsage({ fetcher = globalThis.fetch.bind(globalThis), onIdentity = async () => {}, now = Date.now, previousUsage = null, manual = false } = {}) {
  async function get(path, options) {
    let response;
    try {
      response = await fetcher(`https://chatgpt.com${path}`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000), ...options });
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
    try { return await response.json(); } catch { throw new UsageError('schema'); }
  }
  // A rejected token gets exactly one fresh session lookup, never an unbounded retry.
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await get('/api/auth/session', { credentials: 'include' });
    const token = session?.accessToken ?? session?.access_token;
    if (typeof token !== 'string' || !token || token.length > 32768) throw new UsageError('auth');
    const rawIdentity = session.user?.id ?? session.user?.email;
    if (typeof rawIdentity !== 'string' || !rawIdentity) throw new UsageError('schema');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawIdentity));
    const identity = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
    const email = typeof session.user?.email === 'string' ? session.user.email : '';
    const [local, domain] = email.split('@');
    const label = domain ? `${local.slice(0, 2)}•••@${domain}` : '当前 ChatGPT 账号';
    await onIdentity({ identity, label });
    try {
      const data = await get('/backend-api/wham/usage', { credentials: 'omit', headers: { Authorization: `Bearer ${token}` } });
      const usage = { ...normalizeUsage(data, now()), identity, label };
      const previous = previousUsage?.identity === identity ? previousUsage.resetCards : null;
      // Reset-card errors have their own cooldown. They never turn a successful
      // quota read into a failure, and their Retry-After cannot be bypassed.
      if (previous?.retryAt > now() && (!manual || previous.error === 'rate_limit')) usage.resetCards = { ...previous };
      else {
        try {
          const details = Array.isArray(data.rate_limit_reset_credits?.credits) ? data.rate_limit_reset_credits
            : await get('/backend-api/wham/rate-limit-reset-credits', { credentials: 'omit', headers: { Authorization: `Bearer ${token}` } });
          usage.resetCards = normalizeResetCards(details, now());
          usage.availableResetCount ??= usage.resetCards.availableCount;
        } catch (error) {
          const code = typeof error?.code === 'string' ? error.code : 'schema';
          const failures = Math.min((previous?.failures ?? 0) + 1, 10);
          const delay = ['auth', 'forbidden', 'challenge', 'endpoint', 'schema'].includes(code) ? 900000 : Math.min(3600000, 60000 * 2 ** (failures - 1));
          usage.resetCards = { status: 'error', error: code, items: previous?.items ?? [], fetchedAt: previous?.fetchedAt ?? null, failures, retryAt: Math.max(now() + delay, error?.retryAt ?? 0) };
        }
      }
      return usage;
    } catch (error) {
      if (error.code !== 'auth' || attempt === 1) throw error;
    }
  }
}
