import { readUsage } from './api.mjs';
import { createController } from './controller.mjs';
import { badgeFor } from './model.mjs';

const ORIGIN = { origins: ['https://chatgpt.com/*'] };
const ALARM = 'token-usage-refresh';
const controller = createController({
  storage: chrome.storage.local,
  fetchUsage: readUsage,
  hasPermission: () => chrome.permissions.contains(ORIGIN),
  onChange: async ({ state, settings }) => {
    const badge = badgeFor(state, settings);
    await Promise.all([
      chrome.action.setBadgeText({ text: badge.text }),
      chrome.action.setBadgeBackgroundColor({ color: badge.color }),
      chrome.action.setTitle({ title: badge.title }),
    ]);
  },
});

async function schedule() {
  await controller.ready;
  const { settings } = controller.snapshot();
  // Keep a one-minute heartbeat even when paused, so stale badge values expire.
  const alarm = await chrome.alarms.get(ALARM);
  if (!alarm || alarm.periodInMinutes !== 1) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  return settings;
}

// Register synchronously before async startup, so worker restarts lose no events.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) return false;
  (async () => {
    await controller.ready;
    switch (message?.type) {
      case 'get': return controller.snapshot();
      case 'refresh': return controller.refresh({ manual: true });
      case 'connect': return controller.connect();
      case 'settings': {
        const result = await controller.updateSettings(message.value ?? {});
        await schedule(); return result;
      }
      case 'disconnect': return controller.disconnect();
      case 'openChatGPT': {
        // A fixed destination only: no untrusted URLs / token-bearing navigation.
        const url = 'https://chatgpt.com/settings/usage?tab=overview';
        const tabs = await chrome.tabs.query({ url: 'https://chatgpt.com/*' });
        const existing = tabs.find(tab => tab.url === url);
        if (existing) {
          await chrome.tabs.update(existing.id, { active: true });
          await chrome.windows.update(existing.windowId, { focused: true });
        }
        else await chrome.tabs.create({ url });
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
    const { state, settings } = controller.snapshot();
    if (Date.now() - state.lastAttempt >= settings.interval * 1000) await controller.refresh();
    const latest = controller.snapshot();
    const badge = badgeFor(latest.state, latest.settings);
    await chrome.action.setBadgeText({ text: badge.text });
    await chrome.action.setBadgeBackgroundColor({ color: badge.color });
    await chrome.action.setTitle({ title: badge.title });
  })().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { void schedule().then(() => controller.refresh()).catch(() => {}); });
chrome.runtime.onInstalled.addListener(() => { void schedule().catch(() => {}); });
chrome.permissions.onRemoved.addListener(() => {
  void chrome.permissions.contains(ORIGIN).then(allowed => allowed ? undefined : controller.permissionRevoked()).catch(() => {});
});
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
void schedule().catch(() => {});
