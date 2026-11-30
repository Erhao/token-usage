import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTIGRAVITY_API_KEY,
  ANTIGRAVITY_ORIGIN,
  buildFirstPartyAuthHeader,
  normalizeAntigravityUsage,
  parseAntigravityProfile,
  readAntigravityUsage,
} from '../extension/antigravity-api.mjs';
import { settingsOf, isStale, toolbarPresentation } from '../extension/model.mjs';
import { rawAntigravityProfile, rawAntigravityUsage, json } from './fixtures.mjs';

const objectSummary = () => ({
  groups: [
    {
      displayName: 'Gemini Models',
      buckets: [
        { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0, resetTime: '2030-01-01T00:00:00Z' },
        { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.65068406 },
      ],
    },
    {
      displayName: 'Claude and GPT models',
      buckets: [
        { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
        { bucketId: 'disabled-bucket', window: '5h', remainingFraction: 0, disabled: true },
      ],
    },
  ],
});

test('Antigravity object and JSPB array shapes preserve exhausted group, fractions and absent reset', () => {
  const fromObject = normalizeAntigravityUsage(objectSummary(), 1000);
  assert.equal(fromObject.limitReached, true);
  assert.equal(fromObject.windows.length, 3);
  assert.equal(fromObject.windows[0].remainingPercent, 0);
  assert.equal(fromObject.windows[1].remainingPercent, 65.068406);
  assert.equal(fromObject.windows[2].resetAt, null);
  assert.equal(isStale({ usage: fromObject }, settingsOf(), 1001), false);

  const fromJspb = normalizeAntigravityUsage(rawAntigravityUsage({ geminiFiveHour: 0, claudeReset: null }), 1000);
  assert.equal(fromJspb.limitReached, true);
  assert.equal(fromJspb.windows.length, 4);
  assert.equal(fromJspb.windows[0].group, 'Gemini Models');
  assert.equal(fromJspb.windows[0].remainingPercent, 0);
  assert.ok(fromJspb.windows[0].resetAt > 1000);
  assert.equal(fromJspb.windows[2].group, 'Claude and GPT models');
  assert.equal(fromJspb.windows[2].resetAt, null);
});

test('missing fraction, unknown periods, duplicates and empty reports are rejected', () => {
  for (const mutate of [
    s => delete s.groups[0].buckets[0].remainingFraction,
    s => { s.groups[0].buckets[0].window = 'daily'; s.groups[0].buckets[0].bucketId = 'weird'; },
    s => s.groups[0].buckets.push(s.groups[0].buckets[0]),
    s => { s.groups = []; },
  ]) {
    const s = objectSummary();
    mutate(s);
    assert.throws(() => normalizeAntigravityUsage(s), { code: 'schema' });
  }
});

test('buildFirstPartyAuthHeader computes SAPISIDHASH schemes and returns null when signed out', async () => {
  assert.equal(await buildFirstPartyAuthHeader({}), null);
  const header = await buildFirstPartyAuthHeader({
    sapisid: 'sid-a',
    sapisid1p: 'sid-1p',
    sapisid3p: 'sid-3p',
    origin: ANTIGRAVITY_ORIGIN,
    nowSeconds: 1700000000,
  });
  assert.match(header, /^SAPISIDHASH 1700000000_[a-f0-9]{40} SAPISID1PHASH 1700000000_[a-f0-9]{40} SAPISID3PHASH 1700000000_[a-f0-9]{40}$/);
});

test('parseAntigravityProfile extracts email and plan from JSPB array or object', () => {
  assert.deepEqual(parseAntigravityProfile(rawAntigravityProfile()), { email: 'ag-user@gmail.com', planName: 'AI Pro' });
  assert.deepEqual(parseAntigravityProfile({ email: 'User@Example.COM', plan: { displayName: 'Ultra' } }), { email: 'user@example.com', planName: 'Ultra' });
  assert.throws(() => parseAntigravityProfile([]), { code: 'auth' });
});

test('readAntigravityUsage calls profile then quota with SAPISIDHASH and never returns raw email or cookies', async () => {
  const calls = [];
  let seenIdentity = null;
  const usage = await readAntigravityUsage({
    now: () => 1700000000000,
    getCookie: async name => ({ SAPISID: 'secret-sapisid', '__Secure-3PAPISID': 'secret-3p' })[name] ?? null,
    onIdentity: async id => { seenIdentity = id; },
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body, credentials: init.credentials });
      if (url.endsWith('/GetUserProfile')) return json(rawAntigravityProfile({ email: 'private-ag@gmail.com', planName: 'AI Pro' }));
      if (url.endsWith('/GetUserQuotaSummary')) return json(rawAntigravityUsage({ geminiFiveHour: 0.42 }));
      return new Response('not found', { status: 404 });
    },
  });

  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /GetUserProfile$/);
  assert.match(calls[1].url, /GetUserQuotaSummary$/);
  for (const call of calls) {
    assert.equal(call.credentials, 'include');
    assert.equal(call.body, '[]');
    assert.equal(call.headers['X-Goog-Api-Key'], ANTIGRAVITY_API_KEY);
    assert.equal(call.headers['X-Origin'], ANTIGRAVITY_ORIGIN);
    assert.equal(call.headers['Content-Type'], 'application/json+protobuf');
    assert.match(call.headers.Authorization, /^SAPISIDHASH 1700000000_[a-f0-9]{40} SAPISID3PHASH 1700000000_[a-f0-9]{40}$/);
  }
  assert.equal(usage.planType, 'AI Pro');
  assert.equal(usage.label, 'pr•••@gmail.com');
  assert.match(usage.identity, /^[a-f0-9]{64}$/);
  assert.deepEqual(seenIdentity, { identity: usage.identity, label: usage.label });
  const serialized = JSON.stringify(usage);
  for (const secret of ['secret-sapisid', 'secret-3p', 'private-ag@gmail.com']) {
    assert.ok(!serialized.includes(secret));
  }
});

test('readAntigravityUsage classifies missing cookies and RPC errors accurately', async () => {
  await assert.rejects(
    readAntigravityUsage({ getCookie: async () => null, fetchImpl: async () => { throw new Error('should not fetch'); } }),
    { code: 'auth' },
  );
  for (const [status, body, expected] of [
    [401, '[16,"unauth"]', 'auth'],
    [403, '[16,"unauth"]', 'auth'],
    [403, '[7,"denied"]', 'forbidden'],
    [429, '[8,"exhausted"]', 'rate_limit'],
    [503, '[14,"down"]', 'server'],
    [404, '', 'endpoint'],
  ]) {
    await assert.rejects(
      readAntigravityUsage({
        getCookie: async name => name === 'SAPISID' ? 'sid' : null,
        fetchImpl: async () => new Response(body, { status }),
      }),
      { code: expected },
    );
  }
});

test('Antigravity participates in dual-provider toolbar and legacy connections are preserved', () => {
  const s = settingsOf({ connected: true, providers: { antigravity: { connected: true } } });
  assert.equal(s.providers.chatgpt.connected, true);
  assert.equal(s.providers.antigravity.connected, true);
  const u = { ...normalizeAntigravityUsage(objectSummary()), identity: 'a'.repeat(64), label: 'ab•••@gmail.com' };
  const p = toolbarPresentation({ chatgpt: {}, antigravity: { usage: u } }, s);
  assert.equal(p.active.length, 2);
  assert.ok(p.active.some(x => x.id === 'antigravity'));
});
