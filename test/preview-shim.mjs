// This file is test/demo code, deliberately excluded from release archives.
import { DEFAULT_SETTINGS } from '../extension/model.mjs';
import { normalizeUsage } from '../extension/api.mjs';
import { rawUsage } from './fixtures.mjs';
let settings = { ...DEFAULT_SETTINGS, connected: true };
let state = { status: 'ready', usage: { ...normalizeUsage(rawUsage()), label: '界面演示 · 示例数据', identity: 'demo' }, error: null, failures: 0, retryAt: 0, lastAttempt: Date.now() };
state.usage.resetCards = { status: 'ready', fetchedAt: Date.now(), items: [
  { title: '全量重置卡', status: 'available', description: '界面演示卡片', grantedAt: Date.now() - 3 * 86400000, expiresAt: Date.now() + 5 * 3600000 },
  { title: '全量重置卡', status: 'available', grantedAt: Date.now() - 86400000, expiresAt: Date.now() + 7 * 86400000 },
] };
globalThis.chrome = {
  runtime: {
    id: 'visual-preview', getManifest: () => ({ version: '0.2.0' }),
    sendMessage: async ({ type, value }) => {
      if (type === 'settings') settings = { ...settings, ...value };
      if (type === 'disconnect') { settings.connected = false; state.usage = null; }
      return { state: structuredClone(state), settings: { ...settings } };
    },
  },
  storage: { onChanged: { addListener() {} } },
  tabs: { create: async () => {} },
};
await import('../extension/popup.mjs');
