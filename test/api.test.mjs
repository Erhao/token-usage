import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readUsage, normalizeUsage, retryTime } from '../extension/api.mjs';
import { rawUsage, session, json } from './fixtures.mjs';

test('real response shape: weekly primary, zero credits and absent secondary are preserved', () => {
  const usage = normalizeUsage(rawUsage(), 1000);
  assert.equal(usage.windows[0].remainingPercent, 90);
  assert.equal(usage.windows[0].windowSeconds, 604800);
  assert.equal(usage.windows.length, 1);
  assert.equal(usage.credits.balance, '0');
  assert.equal(usage.availableResetCount, 2);
  assert.ok(!JSON.stringify(usage).includes('private@'));
  assert.ok(!JSON.stringify(usage).includes('must-not-be-stored'));
});
test('multiple windows, additional groups, code review, and exhausted allowance', () => {
  const data = rawUsage();
  data.rate_limit.primary_window.used_percent = 100;
  data.rate_limit.secondary_window = { ...data.rate_limit.primary_window, limit_window_seconds: 18000 };
  data.additional_rate_limits = [{ limit_name: '<script>untrusted</script>', rate_limit: data.rate_limit }];
  data.code_review_rate_limit = data.rate_limit;
  assert.equal(normalizeUsage(data).windows.length, 6);
  assert.equal(normalizeUsage(data).windows[0].remainingPercent, 0);
});
test('null windows do not become 0% or an invented unlimited allowance', () => {
  assert.deepEqual(normalizeUsage({ rate_limit: null }).windows, []);
  assert.equal(normalizeUsage({ rate_limit: null }).credits, null);
});
for (const patch of [null, {}, { rate_limit: 'wrong' }, { rate_limit: { primary_window: {} } }, { ...rawUsage(), additional_rate_limits: [null] }, { ...rawUsage(), credits: { balance: 'NaN' } }]) {
  test(`reject incompatible response ${JSON.stringify(patch).slice(0, 70)}`, () => assert.throws(() => normalizeUsage(patch), { code: 'schema' }));
}
for (const used of [-1, 101, NaN, '20']) {
  test(`invalid percentage ${used} cannot produce a trustworthy badge`, () => {
    const d = rawUsage(); d.rate_limit.primary_window.used_percent = used;
    assert.throws(() => normalizeUsage(d), { code: 'schema' });
  });
}
test('read session with cookies then usage with bearer and no cookies; never return credentials', async () => {
  const requests = [], identities = [];
  const result = await readUsage({ onIdentity: a => identities.push(a), fetcher: async (url, opts) => { requests.push({ url, opts }); return json(url.endsWith('/session') ? session() : rawUsage()); } });
  assert.equal(requests[0].opts.credentials, 'include');
  assert.equal(requests[1].opts.credentials, 'omit');
  assert.equal(requests[1].opts.headers.Authorization, 'Bearer private-test-token');
  assert.equal(identities.length, 1);
  assert.match(result.identity, /^[a-f0-9]{64}$/);
  assert.equal(result.label, 'us•••@example.test');
  assert.ok(!JSON.stringify(result).includes('private-test-token'));
});
test('401 renews session once and succeeds; persistent 401 stops after two usage requests', async () => {
  for (const persistent of [false, true]) {
    let sessions = 0, usages = 0;
    const call = readUsage({ fetcher: async url => url.endsWith('/session') ? (++sessions, json(session())) : (++usages, json({}, usages === 1 || persistent ? 401 : 200)) });
    // A successful retry must have a valid usage payload.
    await assert.rejects(call, { code: persistent ? 'auth' : 'schema' });
    assert.equal(sessions, 2); assert.equal(usages, 2);
  }
  let uses = 0;
  const result = await readUsage({ fetcher: async url => url.endsWith('/session') ? json(session()) : (++uses === 1 ? json({}, 401) : json(rawUsage())) });
  assert.equal(result.windows[0].remainingPercent, 90);
});
for (const [status, code] of [[401, 'auth'], [403, 'forbidden'], [429, 'rate_limit'], [500, 'server'], [404, 'endpoint']]) {
  test(`HTTP ${status} gives ${code} without leaking response body`, async () => {
    await assert.rejects(readUsage({ fetcher: async () => json({ secret: 'do-not-show' }, status, { 'Retry-After': '300' }) }), { code, message: code });
  });
}
test('expired browser session / no token requires login', async () => { await assert.rejects(readUsage({ fetcher: async () => json({}) }), { code: 'auth' }); });
test('HTML security challenges and malformed JSON are distinct from network failure', async () => {
  await assert.rejects(readUsage({ fetcher: async () => new Response('<html>Challenge</html>', { headers: { 'content-type': 'text/html' } }) }), { code: 'challenge' });
  await assert.rejects(readUsage({ fetcher: async () => new Response('{', { headers: { 'content-type': 'application/json' } }) }), { code: 'schema' });
  await assert.rejects(readUsage({ fetcher: async () => { throw new TypeError('network credentials=secret'); } }), { code: 'network', message: 'network' });
  await assert.rejects(readUsage({ fetcher: async () => { throw new DOMException('private', 'TimeoutError'); } }), { code: 'timeout' });
});
test('Retry-After handles seconds, HTTP dates, invalid and past times', () => {
  assert.equal(retryTime('120', 1000), 121000);
  assert.equal(retryTime('Thu, 12 Nov 2026 06:00:00 GMT', 1000), Date.parse('2026-11-12T06:00:00Z'));
  assert.equal(retryTime('garbage'), 0); assert.equal(retryTime('Wed, 01 Jan 2020 00:00:00 GMT'), 0);
  assert.equal(retryTime('999999999999999999', 1000), 0);
});
