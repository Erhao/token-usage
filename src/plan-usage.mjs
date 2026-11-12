// Browser-side, read-only probe. Returns usage only; never returns credentials.
// Verified in a logged-in chatgpt.com page. Extension-origin fetch is unverified.
export async function readPlanUsage(fetcher = globalThis.fetch.bind(globalThis)) {
  const base = 'https://chatgpt.com';
  async function get(path, options) {
    const response = await fetcher(base + path, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      ...options,
    });
    if (!response.ok) {
      const error = new Error(`Usage request failed: HTTP ${response.status}`);
      error.status = response.status;
      const retryAfter = response.headers.get('Retry-After');
      if (retryAfter) error.retryAfter = retryAfter;
      throw error;
    }
    return response.json();
  }

  const session = await get('/api/auth/session', { credentials: 'include' });
  const accessToken = session.accessToken ?? session.access_token;
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new Error('ChatGPT sign-in required');
  }
  const usage = await get('/backend-api/wham/usage', {
    credentials: 'omit',
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  function window(value) {
    if (value == null) return null;
    if (![value.used_percent, value.limit_window_seconds, value.reset_at]
      .every(Number.isFinite)) {
      throw new Error('Unexpected usage window format');
    }
    return {
      usedPercent: value.used_percent,
      remainingPercent: 100 - value.used_percent,
      windowSeconds: value.limit_window_seconds,
      resetAt: new Date(value.reset_at * 1000).toISOString(),
    };
  }

  return {
    fetchedAt: new Date().toISOString(),
    planType: usage.plan_type ?? null,
    allowed: usage.rate_limit?.allowed ?? null,
    limitReached: usage.rate_limit?.limit_reached ?? null,
    primary: window(usage.rate_limit?.primary_window),
    secondary: window(usage.rate_limit?.secondary_window),
    credits: usage.credits ? {
      balance: usage.credits.balance,
      hasCredits: usage.credits.has_credits,
      unlimited: usage.credits.unlimited,
    } : null,
    availableResetCount: usage.rate_limit_reset_credits?.available_count ?? null,
  };
}
