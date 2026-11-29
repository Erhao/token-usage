import { readAntigravityUsage } from './antigravity-api.mjs';
import { readUsage } from './api.mjs';
import { readGeminiUsage } from './gemini-api.mjs';
import { createController } from './controller.mjs';
import { PROVIDERS, PROVIDER_META, isProviderId, toolbarPresentation } from './model.mjs';
import { renderActionIcon } from './icon.mjs';

const ALARM = 'token-usage-refresh';
const STATIC_ICONS = { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' };

async function applyToolbar({ providers, settings }) {
  const presentation = toolbarPresentation(providers, settings);
  let imageData = null;
  try {
    imageData = renderActionIcon(presentation);
  } catch {
    imageData = null;
  }
  const tasks = [
    chrome.action.setIcon(imageData ? { imageData } : { path: STATIC_ICONS }),
    chrome.action.setBadgeText({ text: presentation.badge.text }),
    chrome.action.setBadgeBackgroundColor({ color: presentation.badge.color }),
    chrome.action.setTitle({ title: presentation.badge.title }),
  ];
  if (typeof chrome.action.setBadgeTextColor === 'function') {
    tasks.push(chrome.action.setBadgeTextColor({ color: '#ffffff' }));
  }
  await Promise.all(tasks);
}

const controller = createController({
  storage: chrome.storage.local,
  fetchers: {
    chatgpt: readUsage,
    gemini: readGeminiUsage,
    antigravity: readAntigravityUsage,
  },
  hasPermissions: {
    antigravity: () => chrome.permissions.contains({ permissions: ['nativeMessaging'] }),
    chatgpt: () => chrome.permissions.contains({ origins: [PROVIDER_META.chatgpt.origin] }),
    gemini: () => chrome.permissions.contains({ origins: [PROVIDER_META.gemini.origin] }),
  },
  onChange: applyToolbar,
});

async function schedule() {
  await controller.ready;
  const { settings } = controller.snapshot();
  // Keep a one-minute heartbeat even when paused, so stale badge/icon values expire.
  const alarm = await chrome.alarms.get(ALARM);
  if (!alarm || alarm.periodInMinutes !== 1) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  return settings;
}

// Register synchronously before async startup, so worker restarts lose no events.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) return false;
  (async () => {
    await controller.ready;
    const provider = isProviderId(message?.provider) ? message.provider : 'chatgpt';
    switch (message?.type) {
      case 'get': return controller.snapshot();
      case 'refresh': return message?.provider ? controller.refresh(provider, { manual: true }) : controller.refreshAll({ manual: true });
      case 'connect': return controller.connect(provider);
      case 'settings': {
        const result = await controller.updateSettings(message.value ?? {});
        await schedule();
        return result;
      }
      case 'disconnect': return controller.disconnect(provider);
      case 'openSite':
      case 'openChatGPT': {
        // Fixed allowlisted destinations only: no untrusted URLs / token-bearing navigation.
        const meta = PROVIDER_META[message?.type === 'openChatGPT' ? 'chatgpt' : provider];
        const tabs = await chrome.tabs.query({ url: meta.origin });
        const existing = tabs.find(tab => tab.url === meta.usageUrl);
        if (existing) {
          await chrome.tabs.update(existing.id, { active: true });
          await chrome.windows.update(existing.windowId, { focused: true });
        } else {
          await chrome.tabs.create({ url: meta.usageUrl });
        }
        return { opened: true };
      }
      default: return { error: 'unknown_message' };
    }
  })().then(respond, () => respond({ error: 'internal' }));
  return true;
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== ALARM) return;
  void (async () => {
    await controller.ready;
    const { providers, settings } = controller.snapshot();
    const now = Date.now();
    await Promise.all(PROVIDERS.map(id => {
      if (settings.providers[id].connected && now - providers[id].lastAttempt >= settings.interval * 1000) {
        return controller.refresh(id);
      }
      return null;
    }));
    await applyToolbar(controller.snapshot());
  })().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  void schedule().then(() => controller.refreshAll()).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  void schedule().catch(() => {});
});

chrome.permissions.onRemoved.addListener(() => {
  void Promise.all(PROVIDERS.map(id =>
    chrome.permissions.contains({ origins: [PROVIDER_META[id].origin] })
      .then(allowed => allowed ? undefined : controller.permissionRevoked(id)),
  )).catch(() => {});
});

void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
void schedule().catch(() => {});
