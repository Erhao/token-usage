import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../extension/controller.mjs';
import { normalizeUsage, UsageError } from '../extension/api.mjs';
import { DEFAULT_SETTINGS, badgeFor, isStale, formatPercent } from '../extension/model.mjs';
import { rawUsage, deferred } from './fixtures.mjs';
const stamp = 1794463200000;
const usage = id => ({ ...normalizeUsage(rawUsage(), stamp), identity: id, label: `${id}•••@example.test` });
function fixture(options = {}) {
  let saved = { settings: { ...DEFAULT_SETTINGS, connected: true }, ...options.saved };
  let clock = stamp;
  const storage = { get: async () => structuredClone(saved), set: async value => { saved = structuredClone(value); } };
  const controller = createController({ storage, fetchUsage: async () => usage('a'), hasPermission: async () => true, now: () => clock, ...options });
  return { controller, tick: ms => { clock += ms; }, stored: () => saved };
}
test('rapid manual and timer refreshes collapse into one network request', async () => {
  const wait = deferred(); let calls = 0;
  const { controller } = fixture({ fetchUsage: async () => { calls++; return wait.promise; } });
  const a = controller.refresh(), b = controller.refresh({ manual: true });
  await new Promise(r => setImmediate(r)); assert.equal(calls, 1);
  wait.resolve(usage('a')); await Promise.all([a, b]);
  assert.equal(controller.snapshot().state.status, 'ready');
});
test('late fetch cannot repopulate storage after disconnect', async () => {
  const wait = deferred(); const { controller, stored } = fixture({ fetchUsage: () => wait.promise });
  const job = controller.refresh(); await new Promise(r => setImmediate(r));
  await controller.disconnect(); wait.resolve(usage('a')); await job;
  assert.equal(stored().state.usage, null); assert.equal(stored().settings.connected, false);
});
test('reconnect while discarded fetch is still running starts a fresh job', async () => {
  const old = deferred(); let calls = 0;
  const { controller } = fixture({ fetchUsage: () => ++calls === 1 ? old.promise : Promise.resolve(usage('b')) });
  const first = controller.refresh(); await new Promise(r => setImmediate(r)); await controller.disconnect();
  await controller.connect(); old.resolve(usage('a')); await first;
  assert.equal(controller.snapshot().state.usage.identity, 'b');
});
test('account switch clears old data before new account request fails', async () => {
  const { controller, stored } = fixture({ saved: { state: { usage: usage('a') } }, fetchUsage: async ({ onIdentity }) => { await onIdentity({ identity: 'b' }); throw new UsageError('server'); } });
  await controller.refresh(); assert.equal(stored().state.usage, null);
});
test('401 clears cached quota, network failure keeps explicitly stale quota', async () => {
  for (const code of ['auth', 'network']) {
    const { controller } = fixture({ saved: { state: { usage: usage('a') } }, fetchUsage: async () => { throw new UsageError(code); } });
    await controller.refresh(); const { state, settings } = controller.snapshot();
    assert.equal(!!state.usage, code === 'network'); assert.equal(isStale(state, settings, stamp), true);
    assert.equal(badgeFor(state, settings, stamp).text, '!');
  }
});
test('server Retry-After survives worker restart and cannot be bypassed by manual clicks', async () => {
  let calls = 0;
  const { controller, stored } = fixture({ fetchUsage: async () => { calls++; throw new UsageError('rate_limit', stamp + 3600000); } });
  await controller.refresh(); await controller.refresh({ manual: true }); assert.equal(calls, 1);
  const restarted = fixture({ saved: stored(), fetchUsage: async () => { calls++; return usage('a'); } });
  await restarted.controller.refresh({ manual: true }); assert.equal(calls, 1);
  restarted.tick(3600001); await restarted.controller.refresh(); assert.equal(calls, 2);
});
test('paused background still permits manual refresh; settings never overwrite connection', async () => {
  let calls = 0; const { controller } = fixture({ fetchUsage: async () => { calls++; return usage('a'); } });
  await controller.updateSettings({ autoRefresh: false, connected: false, interval: -1, theme: 'bad' });
  await controller.refresh(); assert.equal(calls, 0);
  await controller.refresh({ manual: true }); assert.equal(calls, 1);
  assert.equal(controller.snapshot().settings.connected, true); assert.equal(controller.snapshot().settings.interval, 60);
});
test('revoked host permission clears cached data even during backoff', async () => {
  const { controller } = fixture({ saved: { state: { usage: usage('a'), error: 'rate_limit', retryAt: stamp + 500000 } } });
  await controller.permissionRevoked(); assert.equal(controller.snapshot().state.usage, null); assert.equal(controller.snapshot().state.error, 'permission');
});
test('storage failure is surfaced instead of claiming successful persistence', async () => {
  const { controller } = fixture({ storage: { get: async () => ({}), set: async () => { throw new Error('disk full'); } } });
  const result = await controller.connect(); assert.equal(result.state.error, 'storage');
});
test('stopped worker loading state is recovered and forward clock correction releases cooldown', async () => {
  const { controller } = fixture({ saved: { state: { status: 'loading', usage: usage('a'), lastAttempt: stamp + 3600000, retryAt: stamp + 7200000 } } });
  await controller.ready; assert.equal(controller.snapshot().state.status, 'ready'); assert.equal(controller.snapshot().state.retryAt, 0);
});
test('badge chooses limiting main window, excludes unrelated review quota, expires at reset', () => {
  const u = usage('a'), second = { ...u.windows[0], id: 'main:secondary', remainingPercent: 2.5 };
  u.windows.push(second, { ...second, id: 'review:primary', remainingPercent: 0 });
  const state = { status: 'ready', usage: u };
  assert.equal(badgeFor(state, DEFAULT_SETTINGS, stamp).text, '');
  const settings = { ...DEFAULT_SETTINGS, connected: true };
  assert.equal(badgeFor(state, settings, stamp).text, '2%');
  assert.equal(badgeFor(state, settings, stamp + 120001).text, '!');
  second.remainingPercent = 0.1; assert.equal(badgeFor(state, settings, stamp).text, '<1%');
});
test('corrupt cached window is discarded before it can break the popup', async () => {
  const { controller } = fixture({ saved: { state: { usage: { ...usage('a'), windows: [{ id: 'main:primary', resetAt: 'bad' }] } } } });
  await controller.ready; assert.equal(controller.snapshot().state.usage, null);
});
test('automatic retry recovers from a network failure and clears backoff', async () => {
  let calls = 0;
  const { controller, tick } = fixture({ fetchUsage: async () => { if (++calls === 1) throw new UsageError('network'); return usage('a'); } });
  await controller.refresh(); assert.equal(controller.snapshot().state.error, 'network');
  tick(60001); await controller.refresh();
  assert.equal(controller.snapshot().state.status, 'ready'); assert.equal(controller.snapshot().state.retryAt, 0); assert.equal(controller.snapshot().state.failures, 0);
});
test('rounding never falsely claims zero remaining or fully unused quota', () => {
  assert.equal(formatPercent(0), '0'); assert.equal(formatPercent(100), '100');
  assert.equal(formatPercent(0.001), '<0.1'); assert.equal(formatPercent(99.999), '>99.9');
});
