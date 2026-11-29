import { mkdir, readFile, writeFile, readdir, cp } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const option = key => args.includes(key) ? args[args.indexOf(key) + 1] : null;
const id = option('--extension-id');
if (!/^[a-p]{32}$/.test(id ?? '')) throw new Error('用法：node scripts/native/install.mjs --extension-id 扩展ID [--token-file 登录文件路径]');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const home = homedir(), destination = join(home, '.token-usage', 'antigravity-connector');
let tokenFile = option('--token-file');
if (!tokenFile) {
  const candidates = [];
  const base = join(home, '.t3/userdata/providers/antigravity');
  for (const name of await readdir(base).catch(() => [])) candidates.push(join(base, name, 'antigravity-acp/antigravity-oauth-token'));
  for (const name of ['antigravity', 'antigravity-cli']) candidates.push(join(home, '.gemini', name, 'antigravity-oauth-token'));
  const found = [];
  for (const p of candidates) { try { const d = JSON.parse(await readFile(p, 'utf8')); if (d.token?.access_token && d.id_token_email) found.push(p); } catch {} }
  if (found.length !== 1) throw new Error('未找到唯一登录文件。请用 --token-file 指定 Antigravity 的文件登录凭据路径（不是令牌内容）。');
  tokenFile = found[0];
}
tokenFile = resolve(tokenFile);
const data = JSON.parse(await readFile(tokenFile, 'utf8'));
if (!data.token?.access_token || !data.id_token_email) throw new Error('登录文件格式不支持；需要 Antigravity 文件登录凭据。');
await mkdir(join(destination, 'scripts/native'), { recursive: true, mode: 0o700 });
await mkdir(join(destination, 'extension'), { recursive: true });
for (const file of ['scripts/native/host.mjs', 'extension/antigravity-api.mjs', 'extension/api.mjs', 'extension/reset-cards.mjs']) {
  await cp(join(root, file), join(destination, file));
}
await writeFile(join(destination, 'scripts/native/config.json'), JSON.stringify({ tokenFile }), { mode: 0o600 });
const windows = process.platform === 'win32';
const launcher = join(destination, windows ? 'host.cmd' : 'host.sh');
const host = join(destination, 'scripts/native/host.mjs');
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
await writeFile(launcher, windows ? `@echo off\r\n"${process.execPath}" "${host}"\r\n` : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(host)}\n`, { mode: 0o700 });
const name = 'com.token_usage.antigravity';
const manifest = JSON.stringify({ name, description: 'Token Usage Antigravity quota reader', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }, null, 2);
const folders = process.platform === 'darwin' ? ['Library/Application Support/Google/Chrome/NativeMessagingHosts', 'Library/Application Support/Microsoft Edge/NativeMessagingHosts', 'Library/Application Support/Chromium/NativeMessagingHosts']
  : ['.config/google-chrome/NativeMessagingHosts', '.config/microsoft-edge/NativeMessagingHosts', '.config/chromium/NativeMessagingHosts'];
if (windows) {
  const manifestPath = join(destination, `${name}.json`);
  await writeFile(manifestPath, manifest);
  for (const browser of ['Google\\Chrome', 'Microsoft\\Edge', 'Chromium']) execFileSync('reg', ['add', `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${name}`, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
} else {
  for (const folder of folders) {
    await mkdir(join(home, folder), { recursive: true });
    await writeFile(join(home, folder, `${name}.json`), manifest, { mode: 0o600 });
  }
}
console.log('本地连接器已安装。重新加载扩展后，选择 Antigravity → 连接本机账号。不会复制登录令牌。');
