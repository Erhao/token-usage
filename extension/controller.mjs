import {
  PROVIDERS,
  DEFAULT_PROVIDER_STATE,
  DEFAULT_SETTINGS,
  isProviderId,
  settingsOf,
  failureState,
} from './model.mjs';
import { UsageError } from './api.mjs';

function isValidUsage(u) {
  if (!u) return true;
  const validTime = t => t == null || (Number.isFinite(t) && t >= 0 && t <= 8640000000000000);
  if (!Array.isArray(u.windows) || !Number.isFinite(u.fetchedAt) || typeof u.label !== 'string' || typeof u.identity !== 'string' || typeof u.planType !== 'string' || u.windows.length > 70) {
    return false;
  }
  const validWindows = u.windows.every(w =>
    w && typeof w.id === 'string' && typeof w.group === 'string'
    && [w.usedPercent, w.remainingPercent, w.windowSeconds].every(Number.isFinite)
    && w.usedPercent >= 0 && w.usedPercent <= 100 && w.remainingPercent >= 0 && w.remainingPercent <= 100
    && Math.abs(w.usedPercent + w.remainingPercent - 100) < 0.0001
    && w.windowSeconds > 0 && (w.resetAt === null || (Number.isFinite(w.resetAt) && w.resetAt > 0 && w.resetAt <= 8640000000000000))
  );
  if (!validWindows) return false;
  if (!validTime(u.identityCheckedAt)) return false;
  return true;
}

function sanitizeProviderState(candidate, connected, time) {
  if (!connected || !candidate || typeof candidate !== 'object') return { ...DEFAULT_PROVIDER_STATE };
  if (!isValidUsage(candidate.usage)) return { ...DEFAULT_PROVIDER_STATE };
  const state = { ...DEFAULT_PROVIDER_STATE, ...candidate };
  if (state.usage?.resetCards) {
    const info = state.usage.resetCards;
    const validTime = t => t == null || (Number.isFinite(t) && t >= 0 && t <= 8640000000000000);
    if (!['ready', 'error'].includes(info.status) || !Array.isArray(info.items) || info.items.length > 200 || !validTime(info.fetchedAt) || !validTime(info.retryAt)
      || info.items.some(card => !card || typeof card.title !== 'string' || typeof card.description !== 'string' || typeof card.status !== 'string' || !validTime(card.expiresAt) || !validTime(card.grantedAt) || !validTime(card.redeemStartedAt) || !validTime(card.redeemedAt))) {
      state.usage = { ...state.usage, resetCards: null };
    }
  }
  if (state.status === 'loading') state.status = state.usage ? 'ready' : 'idle';
  if (state.lastAttempt > time + 60000) state.lastAttempt = 0, state.retryAt = 0, state.failures = 0;
  return state;
}

// All storage writes and user mutations are serialized; per-provider refresh jobs
// run independently so one provider's backoff or outage never blocks the other.
export function createController({
  storage,
  fetchers,
  hasPermissions,
  onChange = async () => {},
  now = Date.now,
}) {
  let providers = {
    chatgpt: { ...DEFAULT_PROVIDER_STATE },
    gemini: { ...DEFAULT_PROVIDER_STATE },
    antigravity: { ...DEFAULT_PROVIDER_STATE },
  };
  let settings = settingsOf(DEFAULT_SETTINGS);
  let storageError = false;
  const flights = { chatgpt: null, gemini: null, antigravity: null };
  const generations = { chatgpt: 0, gemini: 0, antigravity: 0 };
  let queue = Promise.resolve();

  const serialize = fn => {
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  };

  const snapshot = () => ({
    providers: structuredClone(providers),
    settings: structuredClone(settings),
    storageError,
  });

  async function save() {
    try {
      await storage.set({ providers, settings });
      storageError = false;
    } catch {
      storageError = true;
      for (const id of PROVIDERS) {
        if (settings.providers[id].connected) {
          providers[id] = { ...providers[id], error: 'storage', status: 'error' };
        }
      }
    }
    await onChange(snapshot());
  }

  const ready = serialize(async () => {
    try {
      const saved = await storage.get(['providers', 'state', 'settings']);
      settings = settingsOf(saved?.settings);
      const time = now();
      const rawProviders = saved?.providers && typeof saved.providers === 'object'
        ? saved.providers
        : { chatgpt: saved?.state, gemini: null, antigravity: null };
      for (const id of PROVIDERS) {
        providers[id] = sanitizeProviderState(rawProviders[id], settings.providers[id].connected, time);
      }
      storageError = false;
    } catch {
      storageError = true;
      for (const id of PROVIDERS) {
        providers[id] = { ...DEFAULT_PROVIDER_STATE, status: 'error', error: 'storage' };
      }
    }
    await onChange(snapshot());
  });

  async function refresh(providerId = 'chatgpt', { manual = false } = {}) {
    if (!isProviderId(providerId)) return snapshot();
    await ready;
    if (flights[providerId]) return flights[providerId];

    const run = async () => {
      let ticket;
      const proceed = await serialize(async () => {
        const time = now();
        const st = providers[providerId];
        if (!settings.providers[providerId].connected || (!manual && !settings.autoRefresh)) return false;
        if (st.retryAt > time && (!manual || st.error === 'rate_limit')) return false;
        if (manual && st.lastAttempt && time - st.lastAttempt < 3000) return false;
        ticket = generations[providerId];
        providers[providerId] = { ...st, status: 'loading', lastAttempt: time };
        await save();
        return true;
      });
      if (!proceed) return snapshot();
      try {
        if (!await hasPermissions[providerId]()) throw new UsageError('permission');
        const usage = await fetchers[providerId]({
          previousUsage: providers[providerId].usage,
          manual,
          onIdentity: async account => serialize(async () => {
            if (ticket !== generations[providerId]) return;
            const currentUsage = providers[providerId].usage;
            if (currentUsage && currentUsage.identity !== account.identity) {
              providers[providerId] = { ...providers[providerId], usage: null };
              await save();
            }
          }),
        });
        await serialize(async () => {
          if (ticket !== generations[providerId]) return;
          providers[providerId] = {
            ...providers[providerId],
            status: 'ready',
            usage,
            error: null,
            failures: 0,
            retryAt: 0,
          };
          await save();
        });
      } catch (error) {
        await serialize(async () => {
          if (ticket !== generations[providerId]) return;
          providers[providerId] = failureState(providers[providerId], error, now());
          await save();
        });
      }
      return snapshot();
    };

    const task = run();
    flights[providerId] = task;
    try { return await task; } finally { if (flights[providerId] === task) flights[providerId] = null; }
  }

  async function refreshAll({ manual = false } = {}) {
    await ready;
    await Promise.all(PROVIDERS.map(id => refresh(id, { manual })));
    return snapshot();
  }

  return {
    ready,
    snapshot,
    refresh,
    refreshAll,
    async connect(providerId = 'chatgpt') {
      if (!isProviderId(providerId)) return snapshot();
      await ready;
      await serialize(async () => {
        settings = {
          ...settings,
          providers: { ...settings.providers, [providerId]: { connected: true } },
        };
        await save();
      });
      return refresh(providerId, { manual: true });
    },
    async updateSettings(patch) {
      await ready;
      await serialize(async () => {
        settings = settingsOf({
          ...settings,
          ...patch,
          // Never allow settings updates to overwrite provider connection state.
          providers: settings.providers,
        });
        await save();
      });
      return snapshot();
    },
    async disconnect(providerId = 'chatgpt') {
      if (!isProviderId(providerId)) return snapshot();
      await ready;
      await serialize(async () => {
        generations[providerId]++;
        flights[providerId] = null;
        settings = {
          ...settings,
          providers: { ...settings.providers, [providerId]: { connected: false } },
        };
        providers[providerId] = { ...DEFAULT_PROVIDER_STATE };
        await save();
      });
      return snapshot();
    },
    async permissionRevoked(providerId = 'chatgpt') {
      if (!isProviderId(providerId)) return snapshot();
      await ready;
      await serialize(async () => {
        if (!settings.providers[providerId].connected) return;
        generations[providerId]++;
        flights[providerId] = null;
        providers[providerId] = failureState(
          { ...providers[providerId], usage: null },
          new UsageError('permission'),
          now(),
        );
        await save();
      });
      return snapshot();
    },
  };
}
