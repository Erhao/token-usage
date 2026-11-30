import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { cp, mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:https';
import { createZip } from '../scripts/release/updater-package.mjs';
import { update, rollback } from '../scripts/update/update-extension.mjs';
import { rawUsage, rawResetCards, rawAntigravityProfile, rawAntigravityUsage, session } from './fixtures.mjs';

const root = await mkdtemp(join(tmpdir(), 'tu-browser-'));
const target = join(root, 'fixed-extension');
await cp('extension', target, { recursive: true });
const originalVersion = JSON.parse(await readFile(join(target, 'manifest.json'))).version;
const [major, minor] = originalVersion.split('.').map(Number);
const testVersion = `${major}.${minor + 1}.0`;
await mkdir('test-results', { recursive: true });
let context;
const errors = [];
let sessionCookieSeen = false, usageCookieSeen = false, bearerSeen = false;
const antigravityRequests = [];
let antigravityRateLimited = false;
let antigravityFiveHour = 0;
const antigravityCookie = 'synthetic-google-3p-cookie';
const authServer = createServer({
  key: await readFile('scripts/update/fixtures/proxy-test-key.pem'),
  cert: await readFile('scripts/update/fixtures/proxy-test-cert.pem'),
}, async (request, response) => {
  if (request.headers.host?.startsWith('aicode.clients6.google.com:')) {
    const method = request.url.split('/').at(-1);
    const isProfile = method === 'GetUserProfile';
    const origin = request.headers.origin;
    let body = '';
    for await (const chunk of request) body += chunk;
    const validRequest = request.method === 'POST'
      && ['GetUserProfile', 'GetUserQuotaSummary'].includes(method)
      && request.url === `/$rpc/google.gca.aicode.v1alpha.JetskiRemoteAgentProxyService/${method}`
      && request.headers['content-type'] === 'application/json+protobuf' && body === '[]';
    const time = request.headers.authorization?.match(/^SAPISIDHASH (\d+)_/)?.[1];
    const hash = createHash('sha1').update(`${time} ${antigravityCookie} ${origin}`).digest('hex');
    const validSignature = request.headers.authorization === `SAPISIDHASH ${time}_${hash} SAPISID3PHASH ${time}_${hash}`;
    const cookieSeen = (request.headers.cookie ?? '').includes(`__Secure-3PAPISID=${antigravityCookie}`);
    const xOrigin = request.headers['x-origin'];
    const referer = request.headers.referer;
    antigravityRequests.push({ method, origin, referer, xOrigin, validRequest, validSignature, cookieSeen });
    const rateLimited = !isProfile && antigravityRateLimited;
    let status = 200;
    let payload = isProfile ? rawAntigravityProfile()
      : rawAntigravityUsage({ geminiFiveHour: antigravityFiveHour, geminiWeekly: 0.65, claudeFiveHour: 1, claudeReset: null });
    if (xOrigin !== undefined || !validRequest) {
      status = 400;
      payload = [3, xOrigin !== undefined ? "Bad request: Origin doesn't match Host for XD3." : 'unexpected RPC request'];
    } else if (!validSignature || !cookieSeen) {
      status = 401;
      payload = [16, 'unauthenticated'];
    } else if (rateLimited) {
      status = 503;
      payload = [8, 'synthetic-private-response'];
    }
    response.writeHead(status, {
      'Content-Type': 'application/json+protobuf',
      ...(rateLimited ? { 'Retry-After': '600' } : {}),
    });
    response.end(JSON.stringify(payload));
    return;
  }
  const isSession = request.url === '/api/auth/session';
  if (isSession) sessionCookieSeen = (request.headers.cookie ?? '').includes('synthetic-cookie');
  else { usageCookieSeen = !!request.headers.cookie; bearerSeen = request.headers.authorization === 'Bearer private-test-token'; }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(isSession ? session() : request.url === '/backend-api/wham/rate-limit-reset-credits' ? rawResetCards() : rawUsage()));
});
await new Promise(done => authServer.listen(0, '127.0.0.1', done));
try {
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    headless: true, channel: 'chromium',
    // TLS bypass applies ONLY to this isolated synthetic-cookie test profile.
    ignoreHTTPSErrors: true,
    ...(process.env.TU_CHROMIUM_EXECUTABLE ? { executablePath: process.env.TU_CHROMIUM_EXECUTABLE } : {}),
    args: [`--disable-extensions-except=${target}`, `--load-extension=${target}`, '--no-proxy-server', '--ignore-certificate-errors', '--host-resolver-rules=MAP chatgpt.com 127.0.0.1, MAP aicode.clients6.google.com 127.0.0.1'],
    viewport: { width: 390, height: 850 },
  });
  const manager = await context.newPage();
  await manager.goto('chrome://extensions');
  const info = await manager.evaluate(() => new Promise(done => chrome.developerPrivate.getExtensionsInfo({}, done)));
  const id = info.find(item => item.name === 'Token Usage')?.id;
  assert.ok(id, 'extension is installed');
  let page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`chrome-extension://${id}/popup.html`);
  let worker = context.serviceWorkers().find(w => w.url().startsWith(`chrome-extension://${id}/`)) || await context.waitForEvent('serviceworker');
  await page.locator('#connect').waitFor({ state: 'visible' });
  await page.screenshot({ path: 'test-results/onboarding.png', fullPage: true });
  console.log('PASS: real Manifest V3 worker and onboarding load with minimum permissions');

  async function scenario(mode = 'success', data = rawUsage(), cards = rawResetCards(), antigravityData = rawAntigravityUsage()) {
    await worker.evaluate(({ mode, data, cards, antigravityData, antigravityProfile }) => {
      globalThis.testMode = mode;
      globalThis.testData = data;
      globalThis.testCards = cards;
      globalThis.testAntigravityData = antigravityData;
      globalThis.testAntigravityProfile = antigravityProfile;
      globalThis.testRequests = [];
      chrome.cookies.get = async ({ name }) => {
        if (globalThis.testMode === 'ag_auth') return null;
        if (name === 'SAPISID') return { value: 'synthetic-sapisid-secret' };
        return null;
      };
      globalThis.fetch = async (url, options = {}) => {
        const parsed = new URL(url);
        globalThis.testRequests.push({ host: parsed.host, path: parsed.pathname, credentials: options.credentials });
        if (globalThis.testMode === 'network') throw new TypeError('Failed to fetch');
        if (globalThis.testMode === 'timeout') throw new DOMException('time', 'TimeoutError');

        if (parsed.host === 'aicode.clients6.google.com') {
          if (globalThis.testMode === 'ag_auth') {
            return new Response('[16,"unauthenticated"]', { status: 401, headers: { 'Content-Type': 'application/json+protobuf' } });
          }
          if (parsed.pathname.endsWith('/GetUserProfile')) {
            return new Response(JSON.stringify(globalThis.testAntigravityProfile), { status: 200, headers: { 'Content-Type': 'application/json+protobuf' } });
          }
          return new Response(JSON.stringify(globalThis.testAntigravityData), { status: 200, headers: { 'Content-Type': 'application/json+protobuf' } });
        }

        const isSession = String(url).endsWith('/session');
        const resets = String(url).endsWith('/rate-limit-reset-credits');
        let body = isSession ? { accessToken: 'browser-test-secret', user: { id: 'browser-test-user', email: 'browser@example.test' } } : resets ? globalThis.testCards : globalThis.testData;
        let status = 200;
        if (globalThis.testMode === 'auth') body = {};
        if (!isSession && globalThis.testMode === 'forbidden') status = 403;
        if (!isSession && globalThis.testMode === 'rate_limit') status = 429;
        if (!isSession && globalThis.testMode === 'server') status = 503;
        if (!isSession && globalThis.testMode === 'schema') body = { changed: true };
        if (resets && globalThis.testMode === 'reset_server') status = 503;
        if (resets && globalThis.testMode === 'reset_rate_limit') status = 429;
        if (resets && globalThis.testMode === 'reset_schema') body = { changed: true };
        return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Retry-After': '600' } });
      };
    }, { mode, data, cards, antigravityData, antigravityProfile: rawAntigravityProfile() });
  }
  async function reset(provider = 'chatgpt') {
    await page.evaluate(p => chrome.runtime.sendMessage({ type: 'disconnect', provider: p }), provider);
    await page.locator(`#tab-${provider}`).click();
    await page.locator('#connect').waitFor({ state: 'visible' });
  }

  // Exercise the browser's actual cross-origin fetch/cookie rules first (before scenario overrides fetch).
  await context.addCookies([{ name: '__Secure-next-auth.session-token', value: 'synthetic-cookie', domain: 'chatgpt.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  await worker.evaluate(port => {
    const realFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (url, options) => {
      const destination = new URL(url);
      if (['chatgpt.com', 'aicode.clients6.google.com'].includes(destination.hostname)) {
        destination.port = port;
      }
      return realFetch(destination, options);
    };
  }, authServer.address().port);
  await page.locator('#connect').click();
  await page.waitForFunction(() => document.querySelector('.percent')?.textContent.includes('90%'));
  assert.equal(sessionCookieSeen, true, 'Chrome sends secure HttpOnly SameSite=Lax session cookies from the extension with host permission');
  assert.equal(usageCookieSeen, false); assert.equal(bearerSeen, true);
  await context.clearCookies();
  console.log('PASS: actual extension cross-origin fetch sends a secure HttpOnly session cookie and omits cookies on the bearer request');
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '90%');
  assert.equal(await page.locator('.reset-card').count(), 2);
  assert.match(await page.locator('#resets').textContent(), /2 张可用/);
  assert.match(await page.locator('.reset-card').first().textContent(), /全量重置卡.*可用/);
  assert.equal(await page.locator('.reset-card.urgent').count(), 1);
  assert.equal((await context.pages()).filter(p => p.url().startsWith('https://chatgpt.com')).length, 0);

  // Verify Antigravity grouped cards, zero quota, missing reset time, narrow popup
  await context.addCookies([{ name: '__Secure-3PAPISID', value: antigravityCookie, domain: '.google.com', path: '/', secure: true, sameSite: 'None' }]);
  await page.locator('#tab-antigravity').click();
  await page.locator('#connect').click();
  await page.waitForFunction(() => document.querySelector('#tab-antigravity-stat').textContent === '0%');
  const antigravityRequestPair = ['GetUserProfile', 'GetUserQuotaSummary'].map(method => ({
    method, origin: 'https://antigravity.google.com', referer: 'https://antigravity.google.com/', xOrigin: undefined, validRequest: true, validSignature: true, cookieSeen: true,
  }));
  assert.deepEqual(antigravityRequests, antigravityRequestPair);
  assert.equal(await page.locator('#windows .quota-group').count(), 2);
  assert.deepEqual(await page.locator('#windows .quota-group-title').allTextContents(), ['Gemini Models', 'Claude and GPT models']);
  assert.match(await page.locator('#windows .quota-group').first().locator('.quota h2').first().textContent(), /^5 小时额度$/);
  assert.match(await page.locator('#windows').textContent(), /重置时间未提供/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/antigravity-light.png', fullPage: true });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 320, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 390, height: 850 });

  antigravityFiveHour = 0.31;
  await page.waitForTimeout(3100);
  await page.locator('#refresh').click();
  await page.waitForFunction(() => document.querySelector('#tab-antigravity-stat').textContent === '31%');
  assert.deepEqual(antigravityRequests.slice(2), antigravityRequestPair);

  // A quota RPC can be rate-limited after a successful profile read, even with HTTP 503.
  antigravityRateLimited = true;
  await page.waitForTimeout(3100);
  await page.locator('#refresh').click();
  await page.waitForFunction(() => document.querySelector('#notice-title').textContent === '请求暂时受限');
  assert.equal(await page.locator('#windows .quota-group').count(), 2);
  assert.equal(await page.locator('#refresh').isDisabled(), true);
  const limited = await worker.evaluate(async () => (await chrome.storage.local.get('providers')).providers.antigravity);
  assert.equal(limited.retryAt - limited.lastAttempt >= 599000, true);
  assert.deepEqual(limited.rpcError, { method: 'GetUserQuotaSummary', httpStatus: 503, rpcCode: 8 });
  assert.ok(!JSON.stringify(limited).includes('synthetic-private-response'));
  assert.ok(!JSON.stringify(limited).includes(antigravityCookie));
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'refresh', provider: 'antigravity' }));
  assert.equal(antigravityRequests.length, 6, 'manual refresh respects the RPC cooldown');
  await reset('antigravity');
  await context.clearCookies();
  console.log('PASS: Antigravity browser cookie signing, grouped quotas, and rate limit after successful refresh');

  // Now connect Antigravity alongside ChatGPT and verify dual-provider toolbar badge & UI!
  await scenario('success', rawUsage(), rawResetCards(), rawAntigravityUsage({ geminiFiveHour: 0.64, geminiWeekly: 0.88 }));
  await page.locator('#tab-antigravity').click();
  await page.locator('#connect').click();
  await page.waitForFunction(() => document.querySelector('.percent')?.textContent.includes('64%'));
  assert.match(await page.locator('#account').textContent(), /Antigravity · AI Pro · ag•••@gmail\.com/);
  assert.equal(await page.locator('#facts').isHidden(), true);
  assert.equal(await page.locator('#reset-cards').isHidden(), true);
  assert.equal(await page.locator('#tab-chatgpt-stat').textContent(), '90%');
  assert.equal(await page.locator('#tab-antigravity-stat').textContent(), '64%');
  // Lowest across ChatGPT (90%) and Antigravity (64%) is 64%
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '64%');
  console.log('PASS: dual-provider ChatGPT + Antigravity connected, lowest badge 64%, masked Google email');

  // Verify badgeSource setting + hiding badge (Option B vertical bars)
  await page.locator('#settings-button').click();
  await page.locator('#badgeSource').selectOption('chatgpt');
  await page.waitForFunction(() => document.querySelector('#save-status').textContent === '已保存');
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '90%');
  await page.locator('#showBadge').uncheck();
  await page.waitForFunction(() => document.querySelector('#save-status').textContent === '已保存');
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '');
  assert.equal(await page.locator('#badgeSource').isDisabled(), true);
  await page.locator('#showBadge').check();
  await page.locator('#badgeSource').selectOption('lowest');
  await page.waitForFunction(() => document.querySelector('#save-status').textContent === '已保存');
  await page.locator('#back').click();
  console.log('PASS: badgeSource override and showBadge toggle (Option A <-> Option B)');

  // Verify single-side Antigravity auth error preserves ChatGPT data
  await scenario('ag_auth');
  await page.waitForTimeout(3100);
  await page.locator('#refresh').click();
  await page.waitForFunction(() => document.querySelector('#notice-title').textContent === '请登录 Antigravity');
  assert.equal(await page.locator('#tab-chatgpt-stat').textContent(), '90%');
  assert.equal(await page.locator('#tab-antigravity-stat').textContent(), '!');
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '!');
  await reset('antigravity');
  await page.locator('#tab-chatgpt').click();
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '90%');
  console.log('PASS: single-side Antigravity auth failure isolates error without clearing ChatGPT');

  const stored = await worker.evaluate(() => chrome.storage.local.get(null));
  assert.ok(!JSON.stringify(stored).includes('browser-test-secret'));
  assert.ok(!JSON.stringify(stored).includes('browser@example.test'));
  assert.ok(!JSON.stringify(stored).includes('ag-user@gmail.com'));
  assert.ok(!JSON.stringify(stored).includes('synthetic-sapisid-secret'));
  assert.ok(!JSON.stringify(stored).includes('must-not-be-stored'));
  assert.ok(!JSON.stringify(stored).includes('private-test-token'));
  assert.ok(!JSON.stringify(stored).includes('fixture-card-a'));
  await page.screenshot({ path: 'test-results/usage-light.png', fullPage: true });
  console.log('PASS: background-only requests without any provider tab, no stored tokens or raw emails');

  await page.locator('#settings-button').click();
  await page.locator('#autoRefresh').uncheck();
  await page.waitForFunction(() => document.querySelector('#save-status').textContent === '已保存');
  await page.locator('#interval').isDisabled().then(value => assert.equal(value, true));
  await page.locator('#theme').selectOption('dark');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.screenshot({ path: 'test-results/settings-dark.png', fullPage: true });
  await page.locator('#back').click();
  assert.match(await page.locator('#next-update').textContent(), /暂停/);
  await page.screenshot({ path: 'test-results/usage-dark.png', fullPage: true });
  console.log('PASS: autosaved pause and theme settings, readable dark mode');

  await scenario('network');
  await page.waitForTimeout(3100);
  await page.locator('#refresh').click();
  await page.waitForFunction(() => document.querySelector('#notice-title').textContent === '暂时连不上 ChatGPT');
  assert.match(await page.locator('.percent').textContent(), /90%/);
  assert.match(await page.locator('#freshness').textContent(), /上次成功/);
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '!');
  await page.screenshot({ path: 'test-results/stale-offline.png', fullPage: true });
  console.log('PASS: offline refresh keeps the last quota visibly stale and replaces the numeric badge');

  for (const [mode, title] of [
    ['auth', '请登录 ChatGPT'], ['forbidden', '需要在官网完成验证'],
    ['rate_limit', '请求暂时受限'], ['network', '暂时连不上 ChatGPT'],
    ['timeout', '这次请求超时了'], ['server', 'ChatGPT 服务暂时不可用'],
    ['schema', '用量数据格式发生变化'],
  ]) {
    await reset('chatgpt'); await scenario(mode); await page.locator('#connect').click();
    await page.waitForFunction(title => document.querySelector('#notice-title').textContent === title, title);
    if (mode === 'rate_limit') {
      assert.equal(await page.locator('#refresh').isDisabled(), true);
      assert.equal(await page.locator('#notice-action').isHidden(), true);
    }
    if (mode === 'auth') assert.equal(await page.locator('#data').isHidden(), true);
    await page.screenshot({ path: `test-results/error-${mode}.png`, fullPage: true });
    console.log(`PASS: ${mode} state has explanation and recovery controls`);
  }

  await reset('chatgpt');
  const multiple = rawUsage();
  multiple.rate_limit.secondary_window = { used_percent: 97.5, limit_window_seconds: 18000, reset_at: Math.floor(Date.now() / 1000) + 3600 };
  await scenario('success', multiple); await page.locator('#connect').click();
  await page.waitForFunction(() => document.querySelectorAll('.quota').length === 2);
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '2%');
  assert.equal(await page.locator('.meter').nth(1).getAttribute('aria-valuenow'), '2.5');
  await page.setViewportSize({ width: 320, height: 850 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'test-results/multiple-windows-320.png', fullPage: true });
  console.log('PASS: limiting window, fractional percentage, 320px layout without horizontal overflow');

  await reset('chatgpt'); await scenario('success', { rate_limit: null, plan_type: 'free' });
  await page.locator('#connect').click(); await page.locator('#no-windows').waitFor({ state: 'visible' });
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '—');
  console.log('PASS: unsupported / missing allowance is not shown as 0% or unlimited');

  for (const mode of ['reset_server', 'reset_rate_limit', 'reset_schema']) {
    await reset('chatgpt'); await scenario(mode); await page.locator('#connect').click();
    await page.waitForFunction(() => document.querySelector('#reset-cards-message').textContent.includes('重置卡'));
    assert.match(await page.locator('.percent').textContent(), /90%/);
    assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '90%');
    assert.equal(await page.locator('#notice').isHidden(), true);
  }
  await reset('chatgpt'); await scenario('success', { ...rawUsage(), rate_limit_reset_credits: { available_count: 0 } }, { available_count: 0, credits: [] });
  await page.locator('#connect').click();
  await page.waitForFunction(() => document.querySelector('#reset-cards-message').textContent === '暂无可用重置卡。');
  assert.match(await page.locator('#resets').textContent(), /0 张可用/);
  const many = rawResetCards(); many.credits.push({ ...many.credits[0], id: 'c', expires_at: null }, { id: 'd', title: '<img src=x onerror=alert(1)>', status: 'consumed', expires_at: null });
  many.available_count = 3;
  await reset('chatgpt'); await scenario('success', { ...rawUsage(), rate_limit_reset_credits: { available_count: 3 } }, many); await page.locator('#connect').click();
  await page.waitForFunction(() => document.querySelectorAll('.reset-card').length === 4);
  assert.equal(await page.locator('#reset-card-list .reset-card').count(), 3);
  await page.locator('#more-reset-cards summary').click();
  assert.match(await page.locator('#more-reset-card-list').textContent(), /已使用/);
  assert.equal(await page.locator('#reset-cards img').count(), 0);
  assert.match(await page.locator('#reset-cards').textContent(), /未注明到期时间/);
  await page.screenshot({ path: 'test-results/reset-cards-expanded.png', fullPage: true });
  console.log('PASS: reset-card deadlines, independent failures, zero cards, overflow disclosure and untrusted titles');

  // A real on-disk updater roundtrip with actual Chromium extension reloads.
  const preferencesBefore = await worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  const entries = [];
  async function walk(directory, prefix = '') {
    for (const ent of await readdir(directory, { withFileTypes: true })) {
      const name = prefix + ent.name;
      if (ent.isDirectory()) await walk(join(directory, ent.name), name + '/');
      else {
        let data = await readFile(join(directory, ent.name));
        if (name === 'manifest.json') data = Buffer.from(JSON.stringify({ ...JSON.parse(data), version: testVersion }));
        entries.push({ name, data });
      }
    }
  }
  await walk(target);
  const archive = createZip(entries), name = `token-usage-extension-${testVersion}.zip`;
  const fetchImpl = async url => url.endsWith('/latest')
    ? new Response(JSON.stringify({ tag_name: `extension-v${testVersion}`, assets: [{ name }, { name: name + '.sha256' }] }))
    : url.endsWith('.sha256') ? new Response(`${createHash('sha256').update(archive).digest('hex')}  ${name}\n`) : new Response(archive);
  await manager.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  async function reload(expected) {
    const result = await manager.evaluate(id => new Promise(done => chrome.developerPrivate.reload(id, { failQuietly: true }, () => done(chrome.runtime.lastError?.message ?? null))), id);
    assert.equal(result, null);
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`chrome-extension://${id}/popup.html`);
    assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), expected);
    assert.deepEqual(await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings), preferencesBefore);
    worker = context.serviceWorkers().find(w => w.url().startsWith(`chrome-extension://${id}/`)) || await context.waitForEvent('serviceworker');
  }
  await update(target, { fetchImpl }); await reload(testVersion);
  await rollback(target); await reload(originalVersion);
  console.log('PASS: updater + browser reload + rollback preserve the real extension ID and saved settings');
  assert.deepEqual(errors, []);
  console.log('PASS: no popup JavaScript errors');
} catch (error) {
  const visible = context?.pages().find(p => p.url().endsWith('/popup.html'));
  if (visible && !visible.isClosed()) console.error('Browser state at failure:', await visible.locator('body').innerText().catch(() => 'unavailable'));
  throw error;
} finally {
  await context?.close();
  await new Promise(done => authServer.close(done));
  await rm(root, { recursive: true, force: true });
}
