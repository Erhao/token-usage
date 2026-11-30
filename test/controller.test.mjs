import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../extension/controller.mjs';
import { normalizeUsage, UsageError } from '../extension/api.mjs';
import { normalizeAntigravityUsage } from '../extension/antigravity-api.mjs';
import { DEFAULT_SETTINGS, toolbarPresentation, isStale, formatPercent } from '../extension/model.mjs';
import { rawUsage, rawAntigravityUsage, deferred } from './fixtures.mjs';

const stamp = 1794463200000;
const chatgptUsage = id => ({ ...normalizeUsage(rawUsage(), stamp), identity: id, label: `${id}•••@example.test` });
const antigravityUsage = (id, opts) => ({ ...normalizeAntigravityUsage(rawAntigravityUsage(opts), stamp), identity: id, label: `${id}•••@gmail.com` });

function fixture(options = {}) {
  let saved = {
    settings: {
      ...DEFAULT_SETTINGS,
      providers: { chatgpt: { connected: true }, antigravity: { connected: false } },
    },
    ...options.saved,
  };
  let clock = stamp;
  const storage = {
    get: async () => structuredClone(saved),
    set: async value => { saved = structuredClone(value); },
  };
  const controller = createController({
    storage,
    fetchers: {
      chatgpt: options.fetchChatGPT ?? (async () => chatgptUsage('a')),
      antigravity: options.fetchAntigravity ?? (async () => antigravityUsage('g')),
    },
    hasPermissions: {
      chatgpt: options.hasChatGPTPermission ?? (async () => true),
      antigravity: options.hasAntigravityPermission ?? (async () => true),
    },
    now: () => clock,
    ...options,
  });
  return { controller, tick: ms => { clock += ms; }, stored: () => saved };
}

test('migrates legacy v0.2.0 single-provider storage seamlessly to chatgpt provider', async () => {
  const { controller } = fixture({
    saved: {
      settings: { connected: true, autoRefresh: false, interval: 120, showBadge: true, theme: 'dark' },
      state: { status: 'ready', usage: chatgptUsage('legacy'), error: null, failures: 0, retryAt: 0, lastAttempt: stamp },
    },
  });
  await controller.ready;
  const snap = controller.snapshot();
  assert.equal(snap.settings.providers.chatgpt.connected, true);
  assert.equal(snap.settings.providers.antigravity.connected, false);
  assert.equal(snap.settings.interval, 120);
  assert.equal(snap.settings.theme, 'dark');
  assert.equal(snap.providers.chatgpt.usage.identity, 'legacy');
});

test('rapid manual and timer refreshes collapse into one network request per provider', async () => {
  const wait = deferred(); let calls = 0;
  const { controller } = fixture({ fetchChatGPT: async () => { calls++; return wait.promise; } });
  const a = controller.refresh('chatgpt'), b = controller.refresh('chatgpt', { manual: true });
  await new Promise(r => setImmediate(r)); assert.equal(calls, 1);
  wait.resolve(chatgptUsage('a')); await Promise.all([a, b]);
  assert.equal(controller.snapshot().providers.chatgpt.status, 'ready');
});

test('late fetch cannot repopulate storage after disconnect', async () => {
  const wait = deferred(); const { controller, stored } = fixture({ fetchChatGPT: () => wait.promise });
  const job = controller.refresh('chatgpt'); await new Promise(r => setImmediate(r));
  await controller.disconnect('chatgpt'); wait.resolve(chatgptUsage('a')); await job;
  assert.equal(stored().providers.chatgpt.usage, null);
  assert.equal(stored().settings.providers.chatgpt.connected, false);
});

test('reconnect while discarded fetch is still running starts a fresh job', async () => {
  const old = deferred(); let calls = 0;
  const { controller } = fixture({ fetchChatGPT: () => ++calls === 1 ? old.promise : Promise.resolve(chatgptUsage('b')) });
  const first = controller.refresh('chatgpt'); await new Promise(r => setImmediate(r)); await controller.disconnect('chatgpt');
  await controller.connect('chatgpt'); old.resolve(chatgptUsage('a')); await first;
  assert.equal(controller.snapshot().providers.chatgpt.usage.identity, 'b');
});

test('account switch clears old data before new account request fails', async () => {
  const { controller, stored } = fixture({
    saved: { providers: { chatgpt: { usage: chatgptUsage('a') }, antigravity: null } },
    fetchChatGPT: async ({ onIdentity }) => { await onIdentity({ identity: 'b' }); throw new UsageError('server'); },
  });
  await controller.refresh('chatgpt');
  assert.equal(stored().providers.chatgpt.usage, null);
});

test('401 clears cached quota, network failure keeps explicitly stale quota', async () => {
  for (const code of ['auth', 'network']) {
    const { controller } = fixture({
      saved: { providers: { chatgpt: { usage: chatgptUsage('a') }, antigravity: null } },
      fetchChatGPT: async () => { throw new UsageError(code); },
    });
    await controller.refresh('chatgpt');
    const { providers, settings } = controller.snapshot();
    assert.equal(!!providers.chatgpt.usage, code === 'network');
    assert.equal(isStale(providers.chatgpt, settings, stamp), true);
    assert.equal(toolbarPresentation(providers, settings, stamp).badge.text, '!');
  }
});

test('server Retry-After survives worker restart and cannot be bypassed by manual clicks', async () => {
  let calls = 0;
  const { controller, stored } = fixture({ fetchChatGPT: async () => { calls++; throw new UsageError('rate_limit', stamp + 3600000); } });
  await controller.refresh('chatgpt'); await controller.refresh('chatgpt', { manual: true }); assert.equal(calls, 1);
  const restarted = fixture({ saved: stored(), fetchChatGPT: async () => { calls++; return chatgptUsage('a'); } });
  await restarted.controller.refresh('chatgpt', { manual: true }); assert.equal(calls, 1);
  restarted.tick(3600001); await restarted.controller.refresh('chatgpt'); assert.equal(calls, 2);
});

test('paused background still permits manual refresh; settings never overwrite connection', async () => {
  let calls = 0; const { controller } = fixture({ fetchChatGPT: async () => { calls++; return chatgptUsage('a'); } });
  await controller.updateSettings({ autoRefresh: false, connected: false, providers: { chatgpt: { connected: false } }, interval: -1, theme: 'bad' });
  await controller.refresh('chatgpt'); assert.equal(calls, 0);
  await controller.refresh('chatgpt', { manual: true }); assert.equal(calls, 1);
  assert.equal(controller.snapshot().settings.providers.chatgpt.connected, true);
  assert.equal(controller.snapshot().settings.interval, 60);
});

test('providers operate independently: Antigravity error does not block or erase ChatGPT', async () => {
  const { controller } = fixture({
    saved: {
      settings: { ...DEFAULT_SETTINGS, providers: { chatgpt: { connected: true }, antigravity: { connected: true } } },
    },
    fetchChatGPT: async () => chatgptUsage('c1'),
    fetchAntigravity: async () => { throw new UsageError('auth'); },
  });
  await controller.refreshAll({ manual: true });
  const snap = controller.snapshot();
  assert.equal(snap.providers.chatgpt.status, 'ready');
  assert.equal(snap.providers.chatgpt.usage.windows[0].remainingPercent, 90);
  assert.equal(snap.providers.antigravity.status, 'error');
  assert.equal(snap.providers.antigravity.error, 'auth');
  const pres = toolbarPresentation(snap.providers, snap.settings, stamp);
  assert.equal(pres.mode, 'bars-badge');
  assert.equal(pres.active.length, 2);
  assert.equal(pres.active[0].status, 'ok');
  assert.equal(pres.active[1].status, 'error');
  assert.equal(pres.badge.text, '!');
});

test('toolbarPresentation implements Option A (bars + lowest badge) and Option B (columns when badge hidden)', () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    showBadge: true,
    badgeSource: 'lowest',
    providers: { chatgpt: { connected: true }, antigravity: { connected: true } },
  };
  const providers = {
    chatgpt: { status: 'ready', usage: chatgptUsage('a'), error: null },
    antigravity: { status: 'ready', usage: antigravityUsage('g', { geminiFiveHour: 0.64, claudeFiveHour: 0.72 }), error: null },
  };
  const optA = toolbarPresentation(providers, settings, stamp);
  assert.equal(optA.mode, 'bars-badge');
  assert.equal(optA.badge.text, '64%');
  assert.equal(optA.badge.color, '#96701f');
  assert.match(optA.badge.title, /ChatGPT.*90%/);
  assert.match(optA.badge.title, /Antigravity.*64%/);

  // Override badgeSource to chatgpt
  const onlyGpt = toolbarPresentation(providers, { ...settings, badgeSource: 'chatgpt' }, stamp);
  assert.equal(onlyGpt.badge.text, '90%');
  assert.equal(onlyGpt.badge.color, '#0d8a6a');

  // Low quota turns badge red
  const lowProviders = {
    ...providers,
    antigravity: { status: 'ready', usage: antigravityUsage('g', { claudeFiveHour: 0.08 }), error: null },
  };
  const lowPres = toolbarPresentation(lowProviders, settings, stamp);
  assert.equal(lowPres.badge.text, '8%');
  assert.equal(lowPres.badge.color, '#b4232b');

  // Hiding badge switches to Option B full-canvas columns
  const optB = toolbarPresentation(providers, { ...settings, showBadge: false }, stamp);
  assert.equal(optB.mode, 'columns');
  assert.equal(optB.badge.text, '');
  assert.match(optB.badge.title, /ChatGPT.*90%/);
  assert.match(optB.badge.title, /Antigravity.*64%/);
});

test('revoked host permission clears cached data for only the affected provider', async () => {
  const { controller } = fixture({
    saved: {
      settings: { ...DEFAULT_SETTINGS, providers: { chatgpt: { connected: true }, antigravity: { connected: true } } },
      providers: {
        chatgpt: { usage: chatgptUsage('a'), error: 'rate_limit', retryAt: stamp + 500000 },
        antigravity: { usage: antigravityUsage('g'), status: 'ready' },
      },
    },
  });
  await controller.permissionRevoked('chatgpt');
  assert.equal(controller.snapshot().providers.chatgpt.usage, null);
  assert.equal(controller.snapshot().providers.chatgpt.error, 'permission');
  assert.equal(controller.snapshot().providers.antigravity.usage.identity, 'g');
});

test('storage failure is surfaced instead of claiming successful persistence', async () => {
  const { controller } = fixture({ storage: { get: async () => ({}), set: async () => { throw new Error('disk full'); } } });
  const result = await controller.connect('chatgpt');
  assert.equal(result.storageError, true);
  assert.equal(result.providers.chatgpt.error, 'storage');
});

test('stopped worker loading state is recovered and forward clock correction releases cooldown', async () => {
  const { controller } = fixture({
    saved: {
      providers: {
        chatgpt: { status: 'loading', usage: chatgptUsage('a'), lastAttempt: stamp + 3600000, retryAt: stamp + 7200000 },
      },
    },
  });
  await controller.ready;
  assert.equal(controller.snapshot().providers.chatgpt.status, 'ready');
  assert.equal(controller.snapshot().providers.chatgpt.retryAt, 0);
});

test('corrupt cached window is discarded before it can break the popup', async () => {
  const { controller } = fixture({
    saved: { providers: { chatgpt: { usage: { ...chatgptUsage('a'), windows: [{ id: 'main:primary', resetAt: 'bad' }] } } } },
  });
  await controller.ready;
  assert.equal(controller.snapshot().providers.chatgpt.usage, null);
});

test('automatic retry recovers from a network failure and clears backoff', async () => {
  let calls = 0;
  const { controller, tick } = fixture({ fetchChatGPT: async () => { if (++calls === 1) throw new UsageError('network'); return chatgptUsage('a'); } });
  await controller.refresh('chatgpt'); assert.equal(controller.snapshot().providers.chatgpt.error, 'network');
  tick(60001); await controller.refresh('chatgpt');
  assert.equal(controller.snapshot().providers.chatgpt.status, 'ready');
  assert.equal(controller.snapshot().providers.chatgpt.retryAt, 0);
  assert.equal(controller.snapshot().providers.chatgpt.failures, 0);
});

test('rounding never falsely claims zero remaining or fully unused quota', () => {
  assert.equal(formatPercent(0), '0'); assert.equal(formatPercent(100), '100');
  assert.equal(formatPercent(0.001), '<0.1'); assert.equal(formatPercent(99.999), '>99.9');
});
