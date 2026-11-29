export const PROVIDERS = Object.freeze(['chatgpt', 'gemini', 'antigravity']);

export const PROVIDER_META = Object.freeze({
  chatgpt: Object.freeze({
    id: 'chatgpt',
    name: 'ChatGPT',
    origin: 'https://chatgpt.com/*',
    host: 'chatgpt.com',
    usageUrl: 'https://chatgpt.com/settings/usage?tab=overview',
    barColor: '#10a37f',
    badgeColor: '#0d8a6a',
    scopeNote: '额度在 Codex、Work 等功能间共享，不等于普通聊天的 token 总量。',
  }),
  antigravity: Object.freeze({
    id: 'antigravity', name: 'Antigravity',
    origin: 'https://antigravity.google/*', host: 'antigravity.google',
    usageUrl: 'https://antigravity.google/docs/cli/commands/usage',
    barColor: '#d49b35', badgeColor: '#96701f',
    scopeNote: 'Antigravity 独立额度；同组模型共享 5 小时与每周限额，不等于 Gemini 网页用量。',
  }),
  gemini: Object.freeze({
    id: 'gemini',
    name: 'Gemini',
    origin: 'https://gemini.google.com/*',
    host: 'gemini.google.com',
    usageUrl: 'https://gemini.google.com/usage',
    barColor: '#4e86f7',
    badgeColor: '#2f63c8',
    scopeNote: '仅为 Gemini 网页版额度，不包含 Antigravity。',
  }),
});

export const DEFAULT_PROVIDER_STATE = Object.freeze({
  status: 'idle',
  usage: null,
  error: null,
  failures: 0,
  retryAt: 0,
  lastAttempt: 0,
});

export const DEFAULT_SETTINGS = Object.freeze({
  autoRefresh: true,
  interval: 60,
  showBadge: true,
  badgeSource: 'lowest',
  theme: 'system',
  providers: Object.freeze({
    chatgpt: Object.freeze({ connected: false }),
    gemini: Object.freeze({ connected: false }),
    antigravity: Object.freeze({ connected: false }),
  }),
});

export function isProviderId(id) {
  return PROVIDERS.includes(id);
}

export function settingsOf(value = {}) {
  const legacyConnected = value?.connected === true;
  const rawProviders = value?.providers && typeof value.providers === 'object' ? value.providers : {};
  return {
    autoRefresh: value?.autoRefresh !== false,
    interval: [60, 120, 300, 600].includes(value?.interval) ? value.interval : 60,
    showBadge: value?.showBadge !== false,
    badgeSource: ['lowest', 'chatgpt', 'gemini', 'antigravity'].includes(value?.badgeSource) ? value.badgeSource : 'lowest',
    theme: ['system', 'light', 'dark'].includes(value?.theme) ? value.theme : 'system',
    providers: {
      chatgpt: { connected: rawProviders.chatgpt ? rawProviders.chatgpt.connected === true : legacyConnected },
      gemini: { connected: rawProviders.gemini?.connected === true },
      antigravity: { connected: rawProviders.antigravity?.connected === true },
    },
  };
}

export function isStale(state, settings, now = Date.now()) {
  const usage = state?.usage;
  return !usage
    || !!state.error
    || now < usage.fetchedAt - 60000
    || now - usage.fetchedAt > Math.max(settings.interval * 2000, 120000)
    || usage.windows.some(w => w.resetAt != null && w.resetAt <= now);
}

export function limitingWindow(usage) {
  return usage?.windows
    .filter(w => w.id.startsWith('main:'))
    .reduce((a, b) => !a || b.remainingPercent < a.remainingPercent ? b : a, null) ?? null;
}

export function formatPercent(n) {
  if (n > 0 && n < 0.1) return '<0.1';
  if (n < 100 && n > 99.9) return '>99.9';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(n);
}

export function windowPeriodLabel(window) {
  const s = window.windowSeconds;
  const period = s % 604800 === 0 ? `${s / 604800} 周`
    : s % 86400 === 0 ? `${s / 86400} 天`
    : s % 3600 === 0 ? `${s / 3600} 小时`
    : `${Math.ceil(s / 60)} 分钟`;
  return s === 604800 ? '每周额度' : `${period}额度`;
}

export function windowLabel(window) {
  return `${window.group ? `${window.group} · ` : ''}${windowPeriodLabel(window)}`;
}

export function providerSummary(id, state, settings, now = Date.now()) {
  const connected = settings.providers?.[id]?.connected === true;
  if (!connected) return { id, connected: false, status: 'disconnected', remaining: null, window: null };
  if (state?.status === 'loading' && !state?.usage) {
    return { id, connected: true, status: 'loading', remaining: null, window: null };
  }
  if (state?.error || isStale(state, settings, now)) {
    return { id, connected: true, status: 'error', remaining: null, window: null };
  }
  const w = limitingWindow(state.usage);
  if (!w) return { id, connected: true, status: 'empty', remaining: null, window: null };
  return {
    id,
    connected: true,
    status: w.remainingPercent <= 10 ? 'low' : 'ok',
    remaining: w.remainingPercent,
    window: w,
  };
}

function formatBadgePercent(remaining) {
  return remaining > 0 && remaining < 1 ? '<1%' : `${Math.floor(remaining)}%`;
}

function tooltipLine(summary) {
  const name = PROVIDER_META[summary.id].name;
  if (summary.status === 'loading') return `${name}：读取中…`;
  if (summary.status === 'error') return `${name}：数据待更新`;
  if (summary.status === 'empty') return `${name}：未提供额度窗口`;
  return `${name}：${windowLabel(summary.window)}剩余 ${formatPercent(summary.remaining)}%`;
}

export function toolbarPresentation(providersState, settings, now = Date.now()) {
  const summaries = PROVIDERS.map(id => providerSummary(id, providersState?.[id] ?? DEFAULT_PROVIDER_STATE, settings, now));
  const active = summaries.filter(s => s.connected);

  if (!active.length) {
    return {
      mode: 'static',
      active: [],
      badge: { text: '', color: '#626262', title: 'Token Usage · 查看套餐额度' },
    };
  }

  const title = `Token Usage\n${active.map(tooltipLine).join('\n')}`;
  const mode = settings.showBadge ? 'bars-badge' : 'columns';

  if (!settings.showBadge) {
    return { mode, active, badge: { text: '', color: '#626262', title } };
  }

  let picked = null;
  if (settings.badgeSource !== 'lowest') {
    const preferred = active.find(s => s.id === settings.badgeSource);
    if (preferred) picked = preferred;
  }

  if (!picked) {
    const errored = active.find(s => s.status === 'error');
    const loading = active.find(s => s.status === 'loading');
    const measurable = active.filter(s => s.remaining != null);
    if (errored) picked = errored;
    else if (loading && !measurable.length) picked = loading;
    else if (measurable.length) {
      picked = measurable.reduce((a, b) => b.remaining < a.remaining ? b : a);
    } else {
      picked = active[0];
    }
  }

  let text = '';
  let color = '#626262';
  if (picked.status === 'loading') {
    text = '…';
  } else if (picked.status === 'error') {
    text = '!';
  } else if (picked.status === 'empty') {
    text = '—';
  } else {
    text = formatBadgePercent(picked.remaining);
    color = picked.remaining <= 10 ? '#b4232b' : PROVIDER_META[picked.id].badgeColor;
  }

  return { mode, active, badge: { text, color, title } };
}

export function failureState(previous, error, now = Date.now()) {
  const code = typeof error?.code === 'string' ? error.code : 'internal';
  const failures = Math.min((previous.failures || 0) + 1, 12);
  const delay = ['auth', 'forbidden', 'challenge', 'schema', 'endpoint'].includes(code)
    ? 900000
    : Math.min(3600000, 60000 * 2 ** (failures - 1));
  return {
    ...previous,
    usage: ['auth', 'permission', 'desktop', 'desktop_multiple', 'desktop_endpoint'].includes(code) ? null : previous.usage,
    status: 'error',
    error: code,
    failures,
    lastAttempt: now,
    retryAt: Math.max(now + delay, error?.retryAt || 0),
  };
}

export function errorCopyFor(providerId, code) {
  if (providerId === 'antigravity') {
    if (code === 'desktop') return ['请打开 Antigravity 桌面应用', '连接器未发现可用的 macOS 桌面后台。请打开 Antigravity 并完成登录后重试。'];
    if (code === 'desktop_multiple') return ['发现多个桌面后台', '请仅保留需要监控的 Antigravity 桌面实例，然后重试。连接器不会猜测账号。'];
    if (code === 'desktop_endpoint') return ['桌面额度接口尚不可用', '已发现桌面应用，但无法验证账号及额度。请等待应用启动完成后重试；仍失败请运行连接器 --diagnose，不要发送令牌或原始进程参数。'];
    if (code === 'native') return ['需要本地连接器', '请按下方安装说明安装 Antigravity 连接器，然后重新连接。'];
    if (code === 'auth') return ['本机登录已失效', '请在 Antigravity / T3 Code 中重新认证或刷新登录后重试；连接器不会自动发起登录。'];
  }
  const meta = PROVIDER_META[providerId] ?? PROVIDER_META.chatgpt;
  const map = {
    auth: [`请登录 ${meta.name}`, `无法读取登录状态：可能尚未登录、会话过期，或浏览器拦截了登录 Cookie。打开官网确认登录后，再回来点“重新连接”。`],
    permission: ['需要站点访问权限', `请在扩展详情中允许访问 ${meta.host}，再回来重新连接。`],
    forbidden: ['需要在官网完成验证', `${meta.name} 暂时拒绝了请求。请打开官网，完成登录或安全验证后重试。`],
    challenge: ['需要在官网完成验证', `接口返回了验证页面。请在 ${meta.name} 官网完成验证后重试。`],
    network: [`暂时连不上 ${meta.name}`, '请检查网络和代理。连接恢复后会自动重试，也可以手动刷新。'],
    timeout: ['这次请求超时了', `${meta.name} 响应较慢。稍后会自动重试，你也可以检查代理后刷新。`],
    rate_limit: ['请求暂时受限', '已暂停请求，等待服务端允许后再试。连续点击不会加快恢复。'],
    server: [`${meta.name} 服务暂时不可用`, '用量服务返回错误，稍后会自动重试。'],
    endpoint: ['用量接口暂时不可用', '接口可能已调整。请在官网查看用量，并检查插件更新。'],
    schema: ['用量数据格式发生变化', '暂时无法可靠地显示新数据。请在官网查看，并检查插件更新。'],
    storage: ['无法保存本机数据', '请检查浏览器可用空间或重启浏览器后重试。'],
    internal: ['暂时无法更新', '请重试；如果一直出现，请重新加载扩展。'],
  };
  return map[code] ?? map.internal;
}
