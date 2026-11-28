import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGeminiUsage,
  readGeminiUsage,
  extractGeminiEmailFromHtml,
} from '../extension/gemini-api.mjs';
import { rawGeminiUsage, json } from './fixtures.mjs';

test('normalizeGeminiUsage converts 0..1 ratio to percent, sorts 5h before weekly, and reads credits', () => {
  const now = 1795872000000;
  const result = normalizeGeminiUsage(rawGeminiUsage({ fiveHourUsed: 0.365, weeklyUsed: 0.1, tier: 'TIER1', overage: true }), now);
  assert.equal(result.planType, 'TIER1');
  assert.equal(result.extraUsageEnabled, true);
  assert.equal(result.limitReached, false);
  assert.equal(result.windows.length, 2);
  assert.equal(result.windows[0].id, 'main:five_hourly');
  assert.equal(result.windows[0].windowSeconds, 18000);
  assert.equal(result.windows[0].usedPercent, 36.5);
  assert.equal(result.windows[0].remainingPercent, 63.5);
  assert.equal(result.windows[0].remainingCredits, '1536');
  assert.equal(result.windows[1].id, 'main:weekly');
  assert.equal(result.windows[1].windowSeconds, 604800);
  assert.equal(result.windows[1].remainingPercent, 90);
});

test('normalizeGeminiUsage maps gRPC permission denied to auth and validation errors to endpoint', () => {
  assert.throws(
    () => normalizeGeminiUsage([{
      data: { viewer: { rpcs: { getUsageInfo: null } } },
      errors: [{ path: ['viewer', 'rpcs', 'getUsageInfo'], extensions: { status: { code: 7 } } }],
    }]),
    { code: 'auth' },
  );
  assert.throws(
    () => normalizeGeminiUsage([{
      data: null,
      errors: [{ path: [], errorType: 'VALIDATION_ERROR', extensions: { status: { code: 3 } } }],
    }]),
    { code: 'endpoint' },
  );
});

test('normalizeGeminiUsage rejects out-of-range ratios or invalid timestamps as schema', () => {
  assert.throws(() => normalizeGeminiUsage(rawGeminiUsage({ fiveHourUsed: 1.5 })), { code: 'schema' });
  assert.throws(() => normalizeGeminiUsage(rawGeminiUsage({ fiveHourUsed: -0.1 })), { code: 'schema' });
  const badDate = rawGeminiUsage();
  badDate[0].data.viewer.rpcs.getUsageInfo.pools[0].gxu.windowRefreshesAt = 'not-a-date';
  assert.throws(() => normalizeGeminiUsage(badDate), { code: 'schema' });
});

test('extractGeminiEmailFromHtml extracts oPEP7c email safely', () => {
  assert.equal(extractGeminiEmailFromHtml('window.WIZ_global_data={"oPEP7c":"alice@gmail.com","x":1};'), 'alice@gmail.com');
  assert.equal(extractGeminiEmailFromHtml('<html>no email</html>'), '');
});

test('readGeminiUsage reads GraphQL usage and hashes masked email from /usage HTML', async () => {
  const seen = [];
  const fetcher = async url => {
    if (url.includes('executeQuery')) return json(rawGeminiUsage({ fiveHourUsed: 0.25, weeklyUsed: 0.05 }));
    return new Response('<html>{"oPEP7c":"alice@gmail.com"}</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const usage = await readGeminiUsage({
    fetcher,
    onIdentity: async id => seen.push(id),
    now: () => 1795872000000,
  });
  assert.equal(usage.label, 'al•••@gmail.com');
  assert.match(usage.identity, /^[0-9a-f]{64}$/);
  assert.equal(seen.length, 1);
  assert.equal(usage.windows[0].remainingPercent, 75);
});

test('readGeminiUsage surfaces HTTP, timeout, network, challenge, and redirect-to-login failures', async () => {
  await assert.rejects(() => readGeminiUsage({ fetcher: async () => new Response('', { status: 401 }) }), { code: 'auth' });
  await assert.rejects(() => readGeminiUsage({ fetcher: async () => new Response('', { status: 403 }) }), { code: 'forbidden' });
  await assert.rejects(() => readGeminiUsage({ fetcher: async () => new Response('', { status: 429, headers: { 'Retry-After': '120' } }) }), { code: 'rate_limit' });
  await assert.rejects(() => readGeminiUsage({ fetcher: async () => new Response('', { status: 503 }) }), { code: 'server' });
  await assert.rejects(() => readGeminiUsage({ fetcher: async () => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }) }), { code: 'challenge' });
  await assert.rejects(() => readGeminiUsage({ fetcher: async () => { throw new DOMException('timeout', 'TimeoutError'); } }), { code: 'timeout' });
  await assert.rejects(() => readGeminiUsage({ fetcher: async () => { throw new TypeError('offline'); } }), { code: 'network' });
  await assert.rejects(() => readGeminiUsage({
    fetcher: async url => url.includes('executeQuery')
      ? json(rawGeminiUsage())
      : new Response('', { status: 302, headers: { location: 'https://accounts.google.com/' } }),
  }), { code: 'auth' });
});
