import { ERROR_COPY, formatPercent, isStale, windowLabel } from './model.mjs';
import { resetCardPresentation } from './reset-card-view.mjs';
const $ = id => document.getElementById(id);
let current, busy = false, settingsView = false, action = null, secondaryAction = null;
let settingsQueue = Promise.resolve();
const when = timestamp => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(timestamp);
const cardDate = timestamp => new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(timestamp);
const safeText = (id, text) => { $(id).textContent = text; };
function showFeedback(text = '') { safeText('feedback', text); $('feedback').hidden = !text; }
async function message(type, value) {
  const result = await chrome.runtime.sendMessage({ type, value });
  if (!result || result.error && !result.state) throw new Error('连接扩展后台失败，请关闭此面板后重新打开，或在扩展管理页重新加载。');
  return result;
}
async function run(type) {
  if (busy) return;
  busy = true; showFeedback(); updateButtons();
  try { current = await message(type); render(); }
  catch (error) { showFeedback(error.message); }
  finally { busy = false; updateButtons(); }
}
function updateButtons() {
  const state = current?.state;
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
function render() {
  if (!current) return;
  const { state, settings } = current, usage = state.usage, now = Date.now();
  document.documentElement.dataset.theme = settings.theme;
  $('overview').hidden = settingsView; $('settings').hidden = !settingsView;
  $('settings-button').setAttribute('aria-expanded', String(settingsView));
  $('settings-button').textContent = settingsView ? '关闭设置' : '设置';
  $('onboarding').hidden = settings.connected;
  $('refresh').hidden = !settings.connected;
  $('data').hidden = !usage;
  $('disconnect').disabled = !settings.connected;
  safeText('account', usage ? `${planLabel(usage.planType)} · ${usage.label}` : 'ChatGPT · 当前浏览器账号');
  $('notice').hidden = true;
  if (state.error) {
    const [title, text] = ERROR_COPY[state.error] ?? ERROR_COPY.internal;
    const login = ['auth', 'forbidden', 'challenge'].includes(state.error);
    const waiting = state.error === 'rate_limit' && state.retryAt > now;
    notice(title, waiting ? `${text} 最早可在 ${when(state.retryAt)} 重试。` : text,
      login ? '打开 ChatGPT' : state.error === 'permission' ? '扩展管理' : waiting ? null : '重试',
      login ? openSite : state.error === 'permission' ? openExtensions : () => run('refresh'),
      login ? '重新连接' : null, () => run('refresh'));
  } else if (settings.connected && !usage) {
    notice(state.status === 'loading' || busy ? '正在读取套餐额度' : '还没有读取到额度', '首次连接可能需要几秒钟。若尚未登录，请先打开 ChatGPT。', '打开 ChatGPT', openSite);
  } else if (usage && isStale(state, settings, now)) {
    notice('显示的是上次读取的数据', '数据已过期，或额度重置时间已到。刷新成功后才能确认当前剩余额度。', '立即刷新', () => run('refresh'));
  } else if (usage?.limitReached || usage?.allowed === false) {
    notice('套餐额度已受限', '当前套餐的用量达到限制。请在官网查看适用窗口、Credits 和恢复时间。', '在官网查看', openSite);
  }
  const container = $('windows'); container.replaceChildren(); container.setAttribute('aria-busy', String(state.status === 'loading'));
  for (const w of usage?.windows ?? []) {
    const row = $('window-template').content.firstElementChild.cloneNode(true);
    row.querySelector('h2').textContent = windowLabel(w);
    const pct = row.querySelector('.percent'); pct.append(document.createTextNode(`${formatPercent(w.remainingPercent)}%`));
    const small = document.createElement('small'); small.textContent = '剩余'; pct.append(small);
    const meter = row.querySelector('.meter'); meter.setAttribute('aria-label', `${windowLabel(w)}剩余`); meter.setAttribute('aria-valuenow', String(w.remainingPercent));
    meter.querySelector('span').style.width = `${w.remainingPercent}%`;
    row.querySelector('.used').textContent = `已用 ${formatPercent(w.usedPercent)}%`;
    const time = row.querySelector('time'); time.dateTime = new Date(w.resetAt).toISOString(); time.textContent = `${w.resetAt <= now ? '重置时间已到，待确认' : '重置于'} ${when(w.resetAt)}`;
    row.classList.toggle('low', w.remainingPercent <= 10); row.classList.toggle('expired', w.resetAt <= now);
    container.append(row);
  }
  $('no-windows').hidden = !usage || usage.windows.length > 0;
  const balance = usage?.credits?.balance == null ? null : Number(usage.credits.balance);
  safeText('credits', usage?.credits?.unlimited ? '不限量' : balance == null ? '未提供' : balance > 0 && balance < 0.01 ? '<0.01' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(balance));
  renderResetCards(usage, now);
  safeText('freshness', usage ? `${state.error || isStale(state, settings, now) ? '上次成功' : '更新于'} ${when(usage.fetchedAt)}` : '尚未成功读取');
  const next = state.retryAt > now ? `重试不早于 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(state.retryAt)}` : !settings.autoRefresh ? '自动刷新已暂停' : `每 ${settings.interval / 60} 分钟更新`;
  safeText('next-update', settings.connected ? next : '未连接');
  for (const id of ['autoRefresh', 'showBadge']) $(id).checked = settings[id];
  $('interval').value = String(settings.interval); $('interval').disabled = !settings.autoRefresh; $('theme').value = settings.theme;
  updateButtons();
}
function renderResetCards(usage, now) {
  const count = usage?.availableResetCount;
  const info = usage?.resetCards;
  const items = info?.items ?? [];
  safeText('resets', count == null ? '数量未提供' : `${count} 张可用`);
  let message = '';
  if (!info) message = '刷新后读取每张卡的类型与到期时间。';
  else if (info.status === 'error') {
    const reason = info.error === 'rate_limit' ? `重置卡请求暂时受限${info.retryAt > now ? `，最早可在 ${when(info.retryAt)} 重试` : ''}。`
      : info.error === 'schema' ? '重置卡信息格式发生变化，请在官网查看。'
      : ['auth', 'forbidden', 'challenge'].includes(info.error) ? '请在官网确认登录或完成验证后，重新刷新重置卡。'
      : info.error === 'endpoint' ? '此账号暂时无法读取重置卡明细，请在官网查看。'
      : '重置卡明细暂时读取失败，稍后会重试。';
    message = `${reason}${items.length ? '以下为上次成功读取的信息。' : ''}`;
  } else if (!items.length) message = count === 0 ? '暂无可用重置卡。' : count > 0 ? '已返回可用数量，但尚未提供卡片明细。' : '当前账号未提供重置卡信息。';
  else if (count > items.filter(card => card.status === 'available').length) message = '接口仅返回部分卡片明细，完整信息请在官网查看。';
  safeText('reset-cards-message', message);
  $('reset-card-list').replaceChildren(); $('more-reset-card-list').replaceChildren();
  for (const [index, card] of items.entries()) {
    const view = resetCardPresentation(card, now);
    const row = document.createElement('li'); row.className = 'reset-card';
    row.classList.toggle('urgent', view.urgent);
    const head = document.createElement('div'); head.className = 'reset-card-head';
    const title = document.createElement('h3'); title.textContent = view.title;
    const status = document.createElement('span'); status.className = 'reset-card-state'; status.textContent = view.status;
    head.append(title, status); row.append(head);
    if (card.description) { const p = document.createElement('p'); p.textContent = card.description; row.append(p); }
    const deadline = document.createElement('p'); deadline.append(document.createTextNode(view.deadlineLabel));
    if (card.expiresAt != null) { const time = document.createElement('time'); time.dateTime = new Date(card.expiresAt).toISOString(); time.textContent = ` ${cardDate(card.expiresAt)}`; deadline.append(time); }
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
function planLabel(plan) {
  return ({ prolite: 'ChatGPT Pro 100', pro: 'ChatGPT Pro', plus: 'ChatGPT Plus', free: 'ChatGPT Free', team: 'ChatGPT Business', business: 'ChatGPT Business', enterprise: 'ChatGPT Enterprise', edu: 'ChatGPT Edu' })[plan] ?? `ChatGPT · ${plan}`;
}
async function openSite() { try { await message('openChatGPT'); } catch { showFeedback('无法打开官网，请手动访问 chatgpt.com 登录或查看用量。'); } }
async function openExtensions() { try { await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }); } catch { showFeedback('请手动打开 chrome://extensions，找到 Token Usage 并允许访问 chatgpt.com。'); } }
$('settings-button').addEventListener('click', () => { settingsView = !settingsView; render(); });
$('back').addEventListener('click', () => { settingsView = false; render(); });
$('connect').addEventListener('click', () => run('connect'));
$('refresh').addEventListener('click', () => run('refresh'));
$('notice-action').addEventListener('click', () => action?.());
$('notice-secondary').addEventListener('click', () => secondaryAction?.());
$('open-site').addEventListener('click', openSite);
$('open-reset-site').addEventListener('click', openSite);
$('settings-form').addEventListener('submit', event => event.preventDefault());
$('settings-form').addEventListener('change', event => {
  const el = event.target;
  const value = { [el.id]: el.type === 'checkbox' ? el.checked : el.id === 'interval' ? Number(el.value) : el.value };
  safeText('save-status', '保存中…');
  settingsQueue = settingsQueue.then(async () => { current = await message('settings', value); render(); safeText('save-status', current.state.error === 'storage' ? '保存失败，请检查可用空间后重试' : '已保存'); }).catch(() => { safeText('save-status', '保存失败，请重试'); });
});
$('disconnect').addEventListener('click', async () => {
  // This clears a reversible local cache only; no account/logout mutation.
  try { current = await message('disconnect'); settingsView = false; render(); showFeedback('已断开连接并清除额度缓存。'); } catch { showFeedback('清除失败，请重试。'); }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !current) return;
  if (changes.state) current.state = changes.state.newValue;
  if (changes.settings) current.settings = changes.settings.newValue;
  render();
});
safeText('version', `v${chrome.runtime.getManifest().version}`);
try {
  current = await message('get'); render();
  if (current.settings.connected && current.settings.autoRefresh && (current.state.error || !current.state.usage?.resetCards || isStale(current.state, current.settings))) void run('refresh');
} catch { showFeedback('无法连接扩展后台，请重新打开面板或在扩展管理页重新加载。'); }
setInterval(() => { if (current) render(); }, 15000);
