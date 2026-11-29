import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// Inspect only known credential locations. Never print credential contents.
export async function discoverCredentials(home) {
  const candidates = [];
  const roots = [join(home, '.t3/userdata/providers/antigravity')];
  const diagnostics = [];
  for (const base of roots) {
    let names = [];
    try { names = await readdir(base); }
    catch (e) { if (e.code !== 'ENOENT') diagnostics.push({ path: base, status: 'unreadable' }); }
    for (const name of names) candidates.push(join(base, name, 'antigravity-acp/antigravity-oauth-token'));
  }
  for (const name of ['antigravity', 'antigravity-cli', 'antigravity-acp']) candidates.push(join(home, '.gemini', name, 'antigravity-oauth-token'));
  for (const path of candidates) {
    try {
      const value = JSON.parse(await readFile(path, 'utf8'));
      const valid = typeof value.token?.access_token === 'string' && value.token.access_token.length > 0
        && typeof value.id_token_email === 'string' && value.id_token_email.includes('@');
      diagnostics.push({ path, status: valid ? 'supported' : 'unsupported' });
    } catch (e) {
      diagnostics.push({ path, status: e.code === 'ENOENT' ? 'missing' : e instanceof SyntaxError ? 'unsupported' : 'unreadable' });
    }
  }
  return diagnostics;
}

export function discoveryMessage(diagnostics, platform) {
  const found = diagnostics.filter(x => x.status === 'supported');
  if (found.length > 1) return `找到 ${found.length} 个登录文件，请用 --token-file 指定其中一个：\n${found.map(x => x.path).join('\n')}`;
  const abnormal = diagnostics.filter(x => ['unsupported', 'unreadable'].includes(x.status));
  if (abnormal.length) return `未找到可用登录文件。以下位置格式不支持或不可读取：\n${abnormal.map(x => `${x.status}: ${x.path}`).join('\n')}\n运行 --diagnose 查看路径检查结果。请勿粘贴登录文件内容。`;
  return '没有找到文件登录凭据（0 个），不是多个账号冲突。\n'
    + (platform === 'darwin' ? 'macOS 登录可能存于钥匙串，0.4.0 的文件连接器无法读取；这条结果不代表你没有登录。\n' : '')
    + '请确认 Antigravity 登录位于这台电脑；另一台电脑的登录文件不会自动同步。运行 --diagnose 查看检查路径。请勿导出或粘贴令牌。';
}
