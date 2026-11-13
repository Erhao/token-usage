function schemaError() { const error = new Error('schema'); error.code = 'schema'; throw error; }
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const titles = new Map([['Full reset', '全量重置卡'], ['Rate-limit reset', '额度重置卡']]);
const statuses = new Map([['available', 'available'], ['consumed', 'consumed'], ['redeemed', 'consumed'], ['used', 'consumed'], ['expired', 'expired'], ['revoked', 'revoked']]);
const descriptions = new Map([["Thanks for using Codex! You've been granted one free rate limit reset.", '系统赠送的一次免费额度重置。']]);
function timestamp(value) {
  if (value == null) return null;
  const time = typeof value === 'number' ? (value < 100000000000 ? value * 1000 : value)
    : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || time < 0 || time > 8640000000000000) schemaError();
  return time;
}

// The documented reset-credit schema uses credits + camelCase fields; accept
// the same fields in the web API's snake_case spelling. IDs are only used to
// remove duplicates and never leave this parser or enter persisted UI data.
export function normalizeResetCards(data, now = Date.now()) {
  if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'credits') || data.credits != null && !Array.isArray(data.credits)) schemaError();
  const seen = new Set();
  const items = [];
  for (const card of (data.credits ?? []).slice(0, 200)) {
    if (!card || typeof card !== 'object' || Array.isArray(card)) schemaError();
    if (typeof card.id === 'string' && card.id) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
    }
    const title = text(card.title, 120);
    const type = text(card.reset_type ?? card.resetType, 80);
    const status = statuses.get(card.status) ?? 'unknown';
    items.push({
      title: titles.get(title) ?? (title || '额度重置卡'),
      type, status,
      description: descriptions.get(card.description) ?? text(card.description, 300),
      expiresAt: timestamp(card.expires_at ?? card.expiresAt),
      grantedAt: timestamp(card.granted_at ?? card.grantedAt),
      supportedByPlan: typeof card.is_supported_by_plan === 'boolean' ? card.is_supported_by_plan : null,
      redeemStartedAt: timestamp(card.redeem_started_at),
      redeemedAt: timestamp(card.redeemed_at),
    });
  }
  items.sort((a, b) => Number(b.status === 'available') - Number(a.status === 'available') || (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  const count = data.available_count ?? data.availableCount;
  return {
    status: 'ready', items, fetchedAt: now, error: null, retryAt: 0,
    availableCount: Number.isSafeInteger(count) && count >= 0 ? count : null,
    truncated: (data.credits?.length ?? 0) > 200,
  };
}
