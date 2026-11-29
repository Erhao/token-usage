import {
  PROVIDERS,
  PROVIDER_META,
  errorCopyFor,
  formatPercent,
  isStale,
  providerSummary,
  windowLabel,
  windowPeriodLabel,
} from './model.mjs';
import { resetCardPresentation } from './reset-card-view.mjs';

const $ = id => document.getElementById(id);
let current, activeProvider = 'chatgpt', busy = false, settingsView = false, action = null, secondaryAction = null;
let settingsQueue = Promise.resolve();

const when = timestamp => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(timestamp);
const cardDate = timestamp => new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(timestamp);
const safeText = (id, text) => { $(id).textContent = text; };

function showFeedback(text = '') {
  safeText('feedback', text);
  $('feedback').hidden = !text;
}

async function message(type, payload = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...payload });
  if (!result || (result.error && !result.providers)) {
    throw new Error('连接扩展后台失败，请关闭此面板后重新打开，或在扩展管理页重新加载。');
  }
  return result;
}

async function run(type, payload = {}) {
  if (busy) return;
  busy = true; showFeedback(); updateButtons();
  try {
    current = await message(type, payload);
    render();
  } catch (error) {
    showFeedback(error.message);
  } finally {
    busy = false; updateButtons();
  }
}

function activeState() {
  return current?.providers?.[activeProvider];
}

function updateButtons() {
  const state = activeState();
  const loading = busy || state?.status === 'loading';
  const cooldown = state?.error === 'rate_limit' && state.retryAt > Date.now();
  $('refresh').disabled = loading || cooldown;
  safeText('refresh', loading ? '更新中…' : cooldown ? '等待重试' : '刷新');
  $('connect').disabled = loading;
  $('notice-action').disabled = loading;
}

function notice(title, text, primaryLabel, primaryAction, secondaryLabel, nextAction) {
  $('notice').hidden = false; safeText('notice-title', title); safeText('notice-text', text);
  $('notice-action').hidden = !primaryLabel; safeText('notice-action', primaryLabel ?? ''); action = primaryAction;
  $('notice-secondary').hidden = !secondaryLabel; safeText('notice-secondary', secondaryLabel ?? ''); secondaryAction = nextAction;
}

function renderTabs(now) {
  for (const id of PROVIDERS) {
    const tab = $(`tab-${id}`);
    const stat = $(`tab-${id}-stat`);
    const summary = providerSummary(id, current.providers[id], current.settings, now);
    tab.setAttribute('aria-selected', String(id === activeProvider));
    stat.className = 'tab-stat';
    if (!summary.connected) {
      stat.textContent = '未连接';
    } else if (summary.status === 'loading') {
      stat.textContent = '读取中…';
    } else if (summary.status === 'error') {
      stat.textContent = '!';
      stat.classList.add('err');
    } else if (summary.status === 'empty') {
      stat.textContent = '—';
    } else {
      stat.textContent = summary.remaining > 0 && summary.remaining < 1 ? '<1%' : `${Math.floor(summary.remaining)}%`;
      if (summary.status === 'low') stat.classList.add('low');
    }
  }
}

function render() {
  if (!current) return;
  const { settings } = current;
  const state = activeState();
  const meta = PROVIDER_META[activeProvider];
  const connected = settings.providers[activeProvider].connected;
  const usage = state.usage;
  const now = Date.now();

  document.documentElement.dataset.theme = settings.theme;
  document.querySelector('main').dataset.provider = activeProvider;
  $('overview').hidden = settingsView;
  $('settings').hidden = !settingsView;
  $('settings-button').setAttribute('aria-expanded', String(settingsView));
  $('settings-button').textContent = settingsView ? '关闭设置' : '设置';

  renderTabs(now);

  $('onboarding').hidden = connected;
  $('refresh').hidden = !connected;
  $('data').hidden = !usage;

  safeText('onboarding-title', `连接 ${meta.name} 套餐用量`);
  safeText('onboarding-text', `不用再翻找用量页面。连接当前浏览器已登录的 ${meta.name} 账号后，即可在工具栏实时查看剩余额度和重置时间。`);
  safeText('connect', `连接 ${meta.name} 账号`);
  safeText('onboarding-meta', `仅连接 ${meta.host}；令牌不落盘，用量留在本机。无需 API Key。`);
  safeText('account', usage ? `${planLabel(activeProvider, usage.planType)} · ${usage.label}` : `${meta.name} · 当前浏览器账号`);
  safeText('scope', meta.scopeNote);
  $('native-setup').hidden = activeProvider !== 'antigravity';
  safeText('native-install-command', `node scripts/native/install.mjs --extension-id ${chrome.runtime.id}`);
  if (activeProvider === 'antigravity') {
    safeText('onboarding-text', '连接本机 Antigravity 登录，查看各模型组的 5 小时和每周剩余额度。首次使用需安装下方连接器。');
    safeText('connect', '连接本机账号');
    safeText('onboarding-meta', '桌面模式需保持应用打开；插件只接收额度和遮蔽后的账号信息。');
    if (!usage) safeText('account', 'Antigravity · 本机客户端账号');
  }
  safeText('open-site', activeProvider === 'antigravity' ? '官方额度查看说明 ↗' : `在 ${meta.name} 官网查看 ↗`);

  $('notice').hidden = true;
  if (state.error) {
    const [title, text] = errorCopyFor(activeProvider, state.error);
    const login = ['auth', 'forbidden', 'challenge'].includes(state.error);
    const waiting = state.error === 'rate_limit' && state.retryAt > now;
    notice(
      title,
      waiting ? `${text} 最早可在 ${when(state.retryAt)} 重试。` : text,
      login ? `打开 ${meta.name}` : state.error === 'permission' ? '扩展管理' : waiting ? null : '重试',
      login ? () => openSite(activeProvider) : state.error === 'permission' ? openExtensions : () => run('refresh', { provider: activeProvider }),
      login ? '重新连接' : null,
      () => run('refresh', { provider: activeProvider }),
    );
  } else if (connected && !usage) {
    notice(
      state.status === 'loading' || busy ? `正在读取 ${meta.name} 套餐额度` : '还没有读取到额度',
      `首次连接可能需要几秒钟。若尚未登录，请先打开 ${meta.name}。`,
      `打开 ${meta.name}`,
      () => openSite(activeProvider),
    );
  } else if (usage && isStale(state, settings, now)) {
    notice(
      '显示的是上次读取的数据',
      '数据已过期，或额度重置时间已到。刷新成功后才能确认当前剩余额度。',
      '立即刷新',
      () => run('refresh', { provider: activeProvider }),
    );
  } else if (usage?.limitReached || usage?.allowed === false) {
    notice(
      activeProvider === 'antigravity' ? '部分模型组额度已用尽' : '套餐额度已受限',
      activeProvider === 'antigravity' ? '请查看下方各组剩余值。同组模型共享限额，其他仍有额度的组可继续使用。' : '当前套餐的用量达到限制。请在官网查看适用窗口与恢复时间。',
      '在官网查看',
      () => openSite(activeProvider),
    );
  }

  const container = $('windows');
  container.replaceChildren();
  container.setAttribute('aria-busy', String(state.status === 'loading'));
  const renderWindowRow = (w, grouped = false) => {
    const row = $('window-template').content.firstElementChild.cloneNode(true);
    const title = grouped ? windowPeriodLabel(w) : windowLabel(w);
    row.querySelector('h2').textContent = title;
    const pct = row.querySelector('.percent');
    pct.append(document.createTextNode(`${formatPercent(w.remainingPercent)}%`));
    const small = document.createElement('small');
    small.textContent = '剩余';
    pct.append(small);
    const meter = row.querySelector('.meter');
    meter.setAttribute('aria-label', `${windowLabel(w)}剩余`);
    meter.setAttribute('aria-valuenow', String(w.remainingPercent));
    meter.querySelector('span').style.width = `${w.remainingPercent}%`;
    row.querySelector('.used').textContent = `已用 ${formatPercent(w.usedPercent)}%`;
    const time = row.querySelector('time');
    if (w.resetAt != null) time.dateTime = new Date(w.resetAt).toISOString();
    time.textContent = w.resetAt == null ? '重置时间未提供' : `${w.resetAt <= now ? '重置时间已到，待确认' : '重置于'} ${when(w.resetAt)}`;
    row.classList.toggle('low', w.remainingPercent <= 10);
    row.classList.toggle('expired', w.resetAt != null && w.resetAt <= now);
    return row;
  };
  const groupSections = new Map();
  for (const w of usage?.windows ?? []) {
    if (!w.group) {
      container.append(renderWindowRow(w, false));
      continue;
    }
    let entry = groupSections.get(w.group);
    if (!entry) {
      const section = document.createElement('section');
      section.className = 'quota-group';
      const head = document.createElement('div');
      head.className = 'quota-group-head';
      const heading = document.createElement('h2');
      heading.className = 'quota-group-title';
      heading.textContent = w.group;
      const stat = document.createElement('span');
      stat.className = 'quota-group-stat';
      head.append(heading, stat);
      const body = document.createElement('div');
      body.className = 'quota-group-body';
      section.append(head, body);
      container.append(section);
      entry = { section, stat, body, minRemaining: w.remainingPercent };
      groupSections.set(w.group, entry);
    } else if (w.remainingPercent < entry.minRemaining) {
      entry.minRemaining = w.remainingPercent;
    }
    entry.body.append(renderWindowRow(w, true));
  }
  for (const entry of groupSections.values()) {
    entry.stat.textContent = `${formatPercent(entry.minRemaining)}% 剩余`;
    entry.stat.classList.toggle('low', entry.minRemaining <= 10);
  }
  $('no-windows').hidden = !usage || usage.windows.length > 0;

  if (activeProvider === 'chatgpt') {
    $('credits-row').hidden = false;
    $('extra-usage-row').hidden = true;
    $('reset-cards').hidden = false;
    const balance = usage?.credits?.balance == null ? null : Number(usage.credits.balance);
    safeText('credits', usage?.credits?.unlimited ? '不限量' : balance == null ? '未提供' : balance > 0 && balance < 0.01 ? '<0.01' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(balance));
    renderResetCards(usage, now);
  } else {
    $('credits-row').hidden = true;
    $('extra-usage-row').hidden = false;
    $('reset-cards').hidden = true;
    const extra = usage?.extraUsageEnabled;
    safeText('extra-usage', extra === true ? '已开启' : extra === false ? '已关闭' : '未提供');
  }

  safeText('freshness', usage ? `${state.error || isStale(state, settings, now) ? '上次成功' : '更新于'} ${when(usage.fetchedAt)}` : '尚未成功读取');
  const next = state.retryAt > now
    ? `重试不早于 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(state.retryAt)}`
    : !settings.autoRefresh ? '自动刷新已暂停'
    : `每 ${settings.interval / 60} 分钟更新`;
  safeText('next-update', connected ? next : '未连接');

  for (const id of ['autoRefresh', 'showBadge']) $(id).checked = settings[id];
  $('interval').value = String(settings.interval);
  $('interval').disabled = !settings.autoRefresh;
  $('badgeSource').value = settings.badgeSource;
  $('badgeSource').disabled = !settings.showBadge;
  $('theme').value = settings.theme;
  for (const id of PROVIDERS) {
    $(`disconnect-${id}`).disabled = !settings.providers[id].connected;
  }
  updateButtons();
}

function renderResetCards(usage, now) {
  const count = usage?.availableResetCount;
  const info = usage?.resetCards;
  const items = info?.items ?? [];
  safeText('resets', count == null ? '数量未提供' : `${count} 张可用`);
  let msg = '';
  if (!info) msg = '刷新后读取每张卡的类型与到期时间。';
  else if (info.status === 'error') {
    const reason = info.error === 'rate_limit' ? `重置卡请求暂时受限${info.retryAt > now ? `，最早可在 ${when(info.retryAt)} 重试` : ''}。`
      : info.error === 'schema' ? '重置卡信息格式发生变化，请在官网查看。'
      : ['auth', 'forbidden', 'challenge'].includes(info.error) ? '请在官网确认登录或完成验证后，重新刷新重置卡。'
      : info.error === 'endpoint' ? '此账号暂时无法读取重置卡明细，请在官网查看。'
      : '重置卡明细暂时读取失败，稍后会重试。';
    msg = `${reason}${items.length ? '以下为上次成功读取的信息。' : ''}`;
  } else if (!items.length) msg = count === 0 ? '暂无可用重置卡。' : count > 0 ? '已返回可用数量，但尚未提供卡片明细。' : '当前账号未提供重置卡信息。';
  else if (count > items.filter(card => card.status === 'available').length) msg = '接口仅返回部分卡片明细，完整信息请在官网查看。';
  safeText('reset-cards-message', msg);
  $('reset-card-list').replaceChildren();
  $('more-reset-card-list').replaceChildren();
  for (const [index, card] of items.entries()) {
    const view = resetCardPresentation(card, now);
    const row = document.createElement('li');
    row.className = 'reset-card';
    row.classList.toggle('urgent', view.urgent);
    const head = document.createElement('div');
    head.className = 'reset-card-head';
    const title = document.createElement('h3');
    title.textContent = view.title;
    const status = document.createElement('span');
    status.className = 'reset-card-state';
    status.textContent = view.status;
    head.append(title, status);
    row.append(head);
    if (card.description) { const p = document.createElement('p'); p.textContent = card.description; row.append(p); }
    const deadline = document.createElement('p');
    deadline.append(document.createTextNode(view.deadlineLabel));
    if (card.expiresAt != null) {
      const time = document.createElement('time');
      time.dateTime = new Date(card.expiresAt).toISOString();
      time.textContent = ` ${cardDate(card.expiresAt)}`;
      deadline.append(time);
    }
    if (view.countdown) deadline.append(document.createTextNode(` · ${view.countdown}`));
    row.append(deadline);
    if (card.grantedAt != null) { const p = document.createElement('p'); p.textContent = `获得于 ${cardDate(card.grantedAt)}`; row.append(p); }
    if (card.redeemedAt != null) { const p = document.createElement('p'); p.textContent = `兑换于 ${cardDate(card.redeemedAt)}`; row.append(p); }
    (index < 3 ? $('reset-card-list') : $('more-reset-card-list')).append(row);
  }
  $('more-reset-cards').hidden = items.length <= 3;
  safeText('more-reset-cards-label', `查看其余 ${Math.max(0, items.length - 3)} 张卡片`);
  $('reset-cards-freshness').hidden = info?.status !== 'error' || !info?.fetchedAt;
  if (info?.fetchedAt) safeText('reset-cards-freshness', `重置卡上次成功读取：${when(info.fetchedAt)}`);
}

function planLabel(providerId, plan) {
  if (providerId === 'antigravity') return 'Antigravity';
  if (providerId === 'gemini') {
    return ({
      TIER1: 'Gemini Pro',
      TIER2: 'Gemini Ultra',
      TIER_HELIUM: 'Gemini Plus',
      FREE: 'Gemini Free',
      TIER0: 'Gemini Free',
    })[plan] ?? `Gemini · ${plan}`;
  }
  return ({
    prolite: 'ChatGPT Pro 100',
    pro: 'ChatGPT Pro',
    plus: 'ChatGPT Plus',
    free: 'ChatGPT Free',
    team: 'ChatGPT Business',
    business: 'ChatGPT Business',
    enterprise: 'ChatGPT Enterprise',
    edu: 'ChatGPT Edu',
  })[plan] ?? `ChatGPT · ${plan}`;
}

async function openSite(providerId = activeProvider) {
  const meta = PROVIDER_META[providerId];
  try {
    await message('openSite', { provider: providerId });
  } catch {
    showFeedback(`无法打开官网，请手动访问 ${meta.host} 登录或查看用量。`);
  }
}

async function openExtensions() {
  try {
    await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
  } catch {
    showFeedback('请手动打开 chrome://extensions，找到 Token Usage 并允许访问所需站点。');
  }
}

for (const id of PROVIDERS) {
  $(`tab-${id}`).addEventListener('click', () => {
    activeProvider = id;
    showFeedback();
    render();
  });
  $(`disconnect-${id}`).addEventListener('click', async () => {
    try {
      current = await message('disconnect', { provider: id });
      settingsView = false;
      activeProvider = id;
      render();
      showFeedback(`已断开 ${PROVIDER_META[id].name} 并清除本地额度缓存。`);
    } catch {
      showFeedback('清除失败，请重试。');
    }
  });
}

$('settings-button').addEventListener('click', () => { settingsView = !settingsView; render(); });
$('back').addEventListener('click', () => { settingsView = false; render(); });
$('connect').addEventListener('click', () => run('connect', { provider: activeProvider }));
$('refresh').addEventListener('click', () => run('refresh', { provider: activeProvider }));
$('notice-action').addEventListener('click', () => action?.());
$('notice-secondary').addEventListener('click', () => secondaryAction?.());
$('open-site').addEventListener('click', () => openSite(activeProvider));
$('open-reset-site').addEventListener('click', () => openSite('chatgpt'));
$('settings-form').addEventListener('submit', event => event.preventDefault());
$('settings-form').addEventListener('change', event => {
  const el = event.target;
  const value = { [el.id]: el.type === 'checkbox' ? el.checked : el.id === 'interval' ? Number(el.value) : el.value };
  safeText('save-status', '保存中…');
  settingsQueue = settingsQueue.then(async () => {
    current = await message('settings', { value });
    render();
    safeText('save-status', current.storageError ? '保存失败，请检查可用空间后重试' : '已保存');
  }).catch(() => {
    safeText('save-status', '保存失败，请重试');
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !current) return;
  if (changes.providers) current.providers = changes.providers.newValue;
  if (changes.settings) current.settings = changes.settings.newValue;
  render();
});

safeText('version', `v${chrome.runtime.getManifest().version}`);

try {
  current = await message('get');
  activeProvider = PROVIDERS.find(id => current.settings.providers[id].connected) ?? 'chatgpt';
  render();
  for (const id of PROVIDERS) {
    const st = current.providers[id];
    const connected = current.settings.providers[id].connected;
    const needsCards = id === 'chatgpt' && !st.usage?.resetCards;
    if (connected && current.settings.autoRefresh && (st.error || needsCards || isStale(st, current.settings))) {
      void message('refresh', { provider: id }).then(next => { current = next; render(); }).catch(() => {});
    }
  }
} catch {
  showFeedback('无法连接扩展后台，请重新打开面板或在扩展管理页重新加载。');
}

setInterval(() => { if (current) render(); }, 15000);
