import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeResetCards } from '../extension/reset-cards.mjs';
const now = Date.UTC(2026, 10, 13);
test('documented camelCase credit details preserve deadlines without storing opaque IDs', () => {
  const result = normalizeResetCards({ availableCount: 4, credits: [{ id: 'opaque-card', resetType: 'codexRateLimits', status: 'available', title: 'Rate-limit reset', grantedAt: now / 1000, expiresAt: now / 1000 + 3600, description: 'Reset eligible windows' }] }, now);
  assert.equal(result.items[0].expiresAt, now + 3600000);
  assert.equal(result.items[0].title, '额度重置卡');
  assert.equal(result.availableCount, 4, 'count is not derived from a possibly capped detail list');
  assert.ok(!JSON.stringify(result).includes('opaque-card'));
});
test('snake_case fields and ISO timestamps normalize to milliseconds', () => {
  const result = normalizeResetCards({ credits: [{ reset_type: 'full', title: 'Full reset', status: 'available', expires_at: '2026-11-14T08:00:00+08:00', granted_at: now }] }, now);
  assert.equal(result.items[0].title, '全量重置卡');
  assert.equal(result.items[0].grantedAt, now);
  assert.equal(result.items[0].expiresAt, Date.UTC(2026, 10, 14));
});
test('observed web response handles microsecond dates, plan eligibility and gift copy', () => {
  const result = normalizeResetCards({ available_count: 1, history_enabled: true, credits: [{ title: 'Full reset', reset_type: 'codex_rate_limits', status: 'available', description: "Thanks for using Codex! You've been granted one free rate limit reset.", expires_at: '2026-11-30T20:34:54.053898Z', granted_at: '2026-10-31T20:34:54.053898Z', is_supported_by_plan: false, redeem_started_at: null, redeemed_at: null }] });
  assert.equal(result.items[0].expiresAt, Date.parse('2026-11-30T20:34:54.053Z'));
  assert.equal(result.items[0].supportedByPlan, false);
  assert.equal(result.items[0].description, '系统赠送的一次免费额度重置。');
});
test('counts-only, no cards, and missing deadlines remain distinct from permanent cards', () => {
  assert.deepEqual(normalizeResetCards({ available_count: 2, credits: null }).items, []);
  assert.equal(normalizeResetCards({ available_count: 0, credits: [] }).availableCount, 0);
  assert.equal(normalizeResetCards({ credits: [{ status: 'available' }] }).items[0].expiresAt, null);
});
test('duplicate IDs are removed but distinct cards with the same title and deadline are retained', () => {
  const card = { id: 'a', status: 'available', title: 'Full reset', expires_at: now };
  assert.equal(normalizeResetCards({ credits: [card, card, { ...card, id: 'b' }] }).items.length, 2);
});
test('available cards sort by nearest expiry, followed by historical entries', () => {
  const result = normalizeResetCards({ credits: [{ status: 'consumed', expires_at: now }, { status: 'available', expires_at: null }, { status: 'available', expires_at: now + 1000 }] });
  assert.equal(result.items[0].expiresAt, now + 1000);
  assert.equal(result.items[1].expiresAt, null);
  assert.equal(result.items[2].status, 'consumed');
});
test('prototype-like title and status values are harmless display strings', () => {
  const result = normalizeResetCards({ credits: [{ title: '__proto__', status: 'constructor' }] });
  assert.equal(result.items[0].title, '__proto__');
  assert.equal(result.items[0].status, 'unknown');
  assert.doesNotThrow(() => structuredClone(result));
});
for (const data of [{}, { credits: {} }, { credits: [null] }, { credits: [{ expires_at: 'invalid' }] }, { credits: [{ expires_at: -1 }] }]) {
  test(`invalid card details do not manufacture an expiry: ${JSON.stringify(data)}`, () => assert.throws(() => normalizeResetCards(data), { code: 'schema' }));
}
