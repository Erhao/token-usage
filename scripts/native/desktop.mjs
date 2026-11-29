import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { normalizeAntigravityUsage } from '../../extension/antigravity-api.mjs';
const exec = promisify(execFile);

export function parseDesktopProcesses(text, uid) {
  return text.split('\n').flatMap(line => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!match || Number(match[1]) !== uid) return [];
    const command = match[3];
    // Desktop app only: never attach to T3, CLI or IDE helpers.
    if (!/\/Antigravity\.app\/Contents\/.*(?:language_server|language-server)/i.test(command)
      || /--app_data_dir(?:=|\s+)antigravity-(?:ide|cli|acp)/.test(command)) return [];
    const flag = name => command.match(new RegExp(`(?:^|\\s)--${name}(?:=|\\s+)([^\\s]+)`))?.[1]?.replace(/^['"]|['"]$/g, '');
    const token = flag('csrf_token');
    if (!token || !/^[\w.-]{8,256}$/.test(token)) return [];
    const port = Number(flag('extension_server_port'));
    return [{ pid: Number(match[2]), token, httpToken: flag('extension_server_csrf_token') || token,
      httpPort: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null }];
  });
}
export function listeningPorts(text) {
  return [...new Set([...text.matchAll(/^n(?:127\.0\.0\.1|\[::1\]|\*|localhost):(\d+)$/gm)].map(m => Number(m[1])))].filter(p => p > 0 && p <= 65535).slice(0, 8);
}
export function desktopSummary(payload) {
  const source = payload?.response ?? payload?.quotaSummary ?? payload;
  if (!Array.isArray(source?.groups)) throw Error('schema');
  const summary = { groups: source.groups.map(group => ({ displayName: group.displayName, buckets: group.buckets?.map(b => ({
    bucketId: b.bucketId,
    window: b.window ?? (b.bucketId?.endsWith('-5h') ? '5h' : b.bucketId?.endsWith('-weekly') ? 'weekly' : undefined),
    remainingFraction: b.remaining?.remainingFraction ?? b.remainingFraction,
    resetTime: b.resetTime ?? b.remaining?.resetTime,
    disabled: b.disabled,
  })) })) };
  normalizeAntigravityUsage(summary);
  return summary;
}
function account(payload) {
  const status = payload?.userStatus ?? payload?.response?.userStatus;
  const email = status?.email;
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+$/.test(email) ? email.toLowerCase() : null;
}
export function localRequest({ port, token, protocol }, method) {
  // Only process-owned loopback ports and fixed read-only methods. Never follow redirects.
  if (!['GetUserStatus', 'RetrieveUserQuotaSummary'].includes(method)
    || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[\w.-]{8,256}$/.test(token)) return Promise.reject(Error('endpoint'));
  return new Promise((resolve, reject) => {
    const transport = protocol === 'http' ? http : https;
    const request = transport.request({ hostname: '127.0.0.1', port, method: 'POST',
      path: `/exa.language_server_pb.LanguageServerService/${method}`,
      // Self-signed local language server only, never remote Google endpoints.
      ...(protocol === 'http' ? {} : { rejectUnauthorized: false }),
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'X-Codeium-Csrf-Token': token } }, response => {
      let size = 0; const chunks = [];
      response.on('data', chunk => { size += chunk.length; if (size > 512 * 1024) request.destroy(Error('size')); else chunks.push(chunk); });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(Error('endpoint'));
        try { resolve(JSON.parse(Buffer.concat(chunks))); } catch { reject(Error('schema')); }
      });
    });
    const timer = setTimeout(() => request.destroy(Error('timeout')), 1800);
    request.on('close', () => clearTimeout(timer)); request.on('error', reject);request.end('{}');
  });
}
export async function readDesktopQuota({ run = exec, request = localRequest, platform = process.platform, uid = process.getuid?.() } = {}) {
  if (platform !== 'darwin') return { error: 'desktop' };
  try {
    const { stdout } = await run('/bin/ps', ['-axo', 'uid=,pid=,command='], { timeout: 3000, maxBuffer: 2 * 1024 * 1024 });
    const processes = parseDesktopProcesses(stdout, uid).slice(0, 4);
    if (!processes.length) return { error: 'desktop' };
    // Multiple desktop backends may represent different accounts; do not choose silently.
    if (processes.length > 1) return { error: 'desktop_multiple' };
    const deadline = Date.now() + 20000;
    for (const process of processes) {
      let ports = [];
      try {
        const result = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(process.pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { timeout: 3000, maxBuffer: 65536 });
        ports = listeningPorts(result.stdout);
      } catch {}
      const targets = ports.map(port => ({ port, token: process.token, protocol: 'https' }));
      if (process.httpPort) targets.push({ port: process.httpPort, token: process.httpToken, protocol: 'http' });
      for (const target of targets) {
        if (Date.now() > deadline) break;
        try {
          const before = account(await request(target, 'GetUserStatus'));
          if (!before) continue;
          const summary = desktopSummary(await request(target, 'RetrieveUserQuotaSummary'));
          const after = account(await request(target, 'GetUserStatus'));
          if (before !== after) return { error: 'auth' };
          const [local, domain] = before.split('@');
          return { summary, identity: createHash('sha256').update(`antigravity:${before}`).digest('hex'), label: `${local.slice(0,2)}•••@${domain}` };
        } catch {}
      }
    }
    return { error: 'desktop_endpoint' };
  } catch { return { error: 'desktop' }; }
}
