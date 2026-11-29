import { readDesktopQuota } from './desktop.mjs';
import { discoverCredentials, discoveryMessage } from './discover.mjs';
import { mkdir, readFile, writeFile, cp } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const option = key => args.includes(key) ? args[args.indexOf(key) + 1] : null;
const home = homedir();
if (args.includes('--diagnose')) {
  console.log(JSON.stringify({ platform: process.platform, credentials: await discoverCredentials(home), ...(process.platform === 'darwin' ? { desktop: await readDesktopQuota() } : {}) }, null, 2));
  process.exit(0);
}
const id = option('--extension-id');
if (!/^[a-p]{32}$/.test(id ?? '')) throw new Error('用法：node scripts/native/install.mjs --extension-id 扩展ID [--token-file 登录文件路径]');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const destination = join(home, '.token-usage', 'antigravity-connector');
const source = option('--source');
if (source && !['desktop', 'file'].includes(source)) throw new Error('--source 仅支持 desktop 或 file');
let tokenFile = option('--token-file');
const desktop = source === 'desktop' || (!source && !tokenFile && process.platform === 'darwin');
if (desktop && process.platform !== 'darwin') throw new Error('桌面连接目前仅支持 macOS');
if (!desktop && !tokenFile) {
  const diagnostics = await discoverCredentials(home);
  const found = diagnostics.filter(x => x.status === 'supported');
  if (found.length !== 1) {
    console.error(discoveryMessage(diagnostics, process.platform));
    process.exit(1);
  }
  tokenFile = found[0].path;
}
if (!desktop) {
tokenFile = resolve(tokenFile);
const data = JSON.parse(await readFile(tokenFile, 'utf8'));
if (!data.token?.access_token || !data.id_token_email) throw new Error('登录文件格式不支持；需要 Antigravity 文件登录凭据。');
}
await mkdir(join(destination, 'scripts/native'), { recursive: true, mode: 0o700 });
await mkdir(join(destination, 'extension'), { recursive: true });
for (const file of ['scripts/native/host.mjs', 'scripts/native/desktop.mjs', 'extension/antigravity-api.mjs', 'extension/api.mjs', 'extension/reset-cards.mjs']) {
  await cp(join(root, file), join(destination, file));
}
await writeFile(join(destination, 'scripts/native/config.json'), JSON.stringify(desktop ? { source: 'desktop' } : { source: 'file', tokenFile }), { mode: 0o600 });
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
if (desktop) console.log('已选择 macOS 桌面应用模式：请保持 Antigravity 打开并已登录，无需 token 文件。');
console.log('本地连接器已安装。重新加载扩展后，选择 Antigravity → 连接本机账号。不会复制登录令牌。');
