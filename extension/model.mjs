export const DEFAULT_SETTINGS = Object.freeze({ connected: false, autoRefresh: true, interval: 60, showBadge: true, theme: 'system' });
export const DEFAULT_STATE = Object.freeze({ status: 'idle', usage: null, error: null, failures: 0, retryAt: 0, lastAttempt: 0 });
export function settingsOf(value = {}) {
  return {
    connected: value.connected === true,
    autoRefresh: value.autoRefresh !== false,
    interval: [60, 120, 300, 600].includes(value.interval) ? value.interval : 60,
    showBadge: value.showBadge !== false,
    theme: ['system', 'light', 'dark'].includes(value.theme) ? value.theme : 'system',
  };
}
export function isStale(state, settings, now = Date.now()) {
  const usage = state.usage;
  return !usage || !!state.error || now < usage.fetchedAt - 60000 || now - usage.fetchedAt > Math.max(settings.interval * 2000, 120000) || usage.windows.some(w => w.resetAt <= now);
}
export function limitingWindow(usage) {
  return usage?.windows.filter(w => w.id.startsWith('main:')).reduce((a, b) => !a || b.remainingPercent < a.remainingPercent ? b : a, null) ?? null;
}
export function formatPercent(n) {
  if (n > 0 && n < 0.1) return '<0.1';
  if (n < 100 && n > 99.9) return '>99.9';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(n);
}
export function windowLabel(window) {
  const s = window.windowSeconds;
  const period = s % 604800 === 0 ? `${s / 604800} 周` : s % 86400 === 0 ? `${s / 86400} 天` : s % 3600 === 0 ? `${s / 3600} 小时` : `${Math.ceil(s / 60)} 分钟`;
  return `${window.group ? `${window.group} · ` : ''}${s === 604800 ? '每周额度' : `${period}额度`}`;
}
export function badgeFor(state, settings, now = Date.now()) {
  if (!settings.connected || !settings.showBadge) return { text: '', color: '#626262', title: 'Token Usage · 查看套餐额度' };
  if (state.error || isStale(state, settings, now)) return { text: state.status === 'loading' && !state.usage ? '…' : '!', color: '#626262', title: 'Token Usage · 数据待更新，请点击查看' };
  const w = limitingWindow(state.usage);
  if (!w) return { text: '—', color: '#626262', title: 'Token Usage · 当前账号未提供套餐额度窗口' };
  return { text: w.remainingPercent > 0 && w.remainingPercent < 1 ? '<1%' : `${Math.floor(w.remainingPercent)}%`, color: w.remainingPercent <= 10 ? '#b4232b' : '#245f9e', title: `Token Usage · ${windowLabel(w)}剩余 ${formatPercent(w.remainingPercent)}%` };
}
export function failureState(previous, error, now = Date.now()) {
  const code = typeof error?.code === 'string' ? error.code : 'internal';
  const failures = Math.min((previous.failures || 0) + 1, 12);
  const delay = ['auth', 'forbidden', 'challenge', 'schema', 'endpoint'].includes(code) ? 900000 : Math.min(3600000, 60000 * 2 ** (failures - 1));
  return { ...previous, usage: ['auth', 'permission'].includes(code) ? null : previous.usage, status: 'error', error: code, failures, lastAttempt: now, retryAt: Math.max(now + delay, error?.retryAt || 0) };
}
export const ERROR_COPY = {
  auth: ['请登录 ChatGPT', '无法读取登录状态：可能尚未登录、会话过期，或浏览器拦截了登录 Cookie。打开官网确认登录后，再回来点“重新连接”。'],
  permission: ['需要站点访问权限', '请在扩展详情中允许访问 chatgpt.com，再回来重新连接。'],
  forbidden: ['需要在官网完成验证', 'ChatGPT 暂时拒绝了请求。请打开官网，完成登录或安全验证后重试。'],
  challenge: ['需要在官网完成验证', '接口返回了验证页面。请在 ChatGPT 官网完成验证后重试。'],
  network: ['暂时连不上 ChatGPT', '请检查网络和代理。连接恢复后会自动重试，也可以手动刷新。'],
  timeout: ['这次请求超时了', 'ChatGPT 响应较慢。稍后会自动重试，你也可以检查代理后刷新。'],
  rate_limit: ['请求暂时受限', '已暂停请求，等待服务端允许后再试。连续点击不会加快恢复。'],
  server: ['ChatGPT 服务暂时不可用', '用量服务返回错误，稍后会自动重试。'],
  endpoint: ['用量接口暂时不可用', '接口可能已调整。请在官网查看用量，并检查插件更新。'],
  schema: ['用量数据格式发生变化', '暂时无法可靠地显示新数据。请在官网查看，并检查插件更新。'],
  storage: ['无法保存本机数据', '请检查浏览器可用空间或重启浏览器后重试。'],
  internal: ['暂时无法更新', '请重试；如果一直出现，请重新加载扩展。'],
};
