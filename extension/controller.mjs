import { DEFAULT_STATE, DEFAULT_SETTINGS, settingsOf, failureState } from './model.mjs';
import { UsageError } from './api.mjs';

// All storage writes and user mutations are serialized; clear/disconnect cannot
// be undone by a late fetch. Timers and popup refreshes share one in-flight job.
export function createController({ storage, fetchUsage, hasPermission, onChange = async () => {}, now = Date.now }) {
  let state = { ...DEFAULT_STATE }, settings = { ...DEFAULT_SETTINGS };
  let flight = null, generation = 0, queue = Promise.resolve();
  const serialize = fn => { const task = queue.then(fn); queue = task.catch(() => {}); return task; };
  const snapshot = () => ({ state: structuredClone(state), settings: { ...settings } });
  async function save() {
    try { await storage.set({ state, settings }); }
    catch { state = { ...state, error: 'storage', status: 'error' }; }
    await onChange(snapshot());
  }
  const ready = serialize(async () => {
    try {
      const saved = await storage.get(['state', 'settings']);
      settings = settingsOf(saved.settings);
      const candidate = saved.state;
      // Discard incompatible caches rather than rendering corrupted local data.
      const u = candidate?.usage;
      const validUsage = !u || (Array.isArray(u.windows) && Number.isFinite(u.fetchedAt) && typeof u.label === 'string' && typeof u.identity === 'string' && typeof u.planType === 'string' && u.windows.length <= 70 && u.windows.every(w =>
        w && typeof w.id === 'string' && typeof w.group === 'string' && [w.usedPercent, w.remainingPercent, w.windowSeconds, w.resetAt].every(Number.isFinite)
        && w.usedPercent >= 0 && w.usedPercent <= 100 && w.remainingPercent >= 0 && w.remainingPercent <= 100
        && Math.abs(w.usedPercent + w.remainingPercent - 100) < 0.000001 && w.windowSeconds > 0 && w.resetAt > 0 && w.resetAt <= 8640000000000000));
      if (!validUsage) state = { ...DEFAULT_STATE };
      else state = { ...DEFAULT_STATE, ...candidate };
      if (state.usage?.resetCards) {
        const info = state.usage.resetCards;
        const validTime = t => t == null || Number.isFinite(t) && t >= 0 && t <= 8640000000000000;
        if (!['ready', 'error'].includes(info.status) || !Array.isArray(info.items) || info.items.length > 200 || !validTime(info.fetchedAt) || !validTime(info.retryAt)
          || info.items.some(card => !card || typeof card.title !== 'string' || typeof card.description !== 'string' || typeof card.status !== 'string' || !validTime(card.expiresAt) || !validTime(card.grantedAt) || !validTime(card.redeemStartedAt) || !validTime(card.redeemedAt))) {
          state.usage = { ...state.usage, resetCards: null };
        }
      }
      if (state.status === 'loading') state.status = state.usage ? 'ready' : 'idle';
      if (state.lastAttempt > now() + 60000) state = { ...state, lastAttempt: 0, retryAt: 0, failures: 0 };
      if (!settings.connected) state = { ...DEFAULT_STATE };
    } catch { state = { ...DEFAULT_STATE, status: 'error', error: 'storage' }; }
    await onChange(snapshot());
  });
  async function refresh({ manual = false } = {}) {
    await ready;
    if (flight) return flight;
    const run = async () => {
      let ticket;
      const proceed = await serialize(async () => {
        const time = now();
        if (!settings.connected || (!manual && !settings.autoRefresh)) return false;
        if (state.retryAt > time && (!manual || state.error === 'rate_limit')) return false;
        if (manual && state.lastAttempt && time - state.lastAttempt < 3000) return false;
        ticket = generation;
        state = { ...state, status: 'loading', lastAttempt: time };
        await save();
        return true;
      });
      if (!proceed) return snapshot();
      try {
        if (!await hasPermission()) throw new UsageError('permission');
        const usage = await fetchUsage({ previousUsage: state.usage, manual, onIdentity: async account => serialize(async () => {
          if (ticket !== generation) return;
          if (state.usage && state.usage.identity !== account.identity) {
            state = { ...state, usage: null };
            await save();
          }
        }) });
        await serialize(async () => {
          if (ticket !== generation) return;
          state = { ...state, status: 'ready', usage, error: null, failures: 0, retryAt: 0 };
          await save();
        });
      } catch (error) {
        await serialize(async () => {
          if (ticket !== generation) return;
          state = failureState(state, error, now());
          await save();
        });
      }
      return snapshot();
    };
    const task = run();
    flight = task;
    try { return await task; } finally { if (flight === task) flight = null; }
  }
  return {
    ready, snapshot, refresh,
    async connect() {
      await ready;
      await serialize(async () => { settings = { ...settings, connected: true }; await save(); });
      return refresh({ manual: true });
    },
    async updateSettings(patch) {
      await ready;
      await serialize(async () => {
        settings = settingsOf({ ...settings, ...patch, connected: settings.connected });
        await save();
      });
      return snapshot();
    },
    async disconnect() {
      await ready;
      await serialize(async () => {
        generation++;
        flight = null;
        settings = { ...settings, connected: false };
        state = { ...DEFAULT_STATE };
        await save();
      });
      return snapshot();
    },
    async permissionRevoked() {
      await ready;
      await serialize(async () => {
        generation++; flight = null;
        state = failureState({ ...state, usage: null }, new UsageError('permission'), now());
        await save();
      });
      return snapshot();
    },
  };
}
