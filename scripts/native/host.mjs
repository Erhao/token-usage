import { readDesktopQuota } from './desktop.mjs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeAntigravityUsage } from '../../extension/antigravity-api.mjs';

// No browser-provided paths, commands, URLs or credentials are accepted.
export async function readQuota(config, request = curlRequest) {
  if (config.source === 'desktop') return readDesktopQuota();
  let credential;
  try { credential = JSON.parse(await readFile(config.tokenFile, 'utf8')); } catch { return { error: 'auth' }; }
  const token = credential.token?.access_token;
  const email = credential.id_token_email;
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~+\/-]+=*$/.test(token)
    || typeof email !== 'string' || !email.includes('@')) return { error: 'auth' };
  const response = await request(token);
  if (response.error) return response;
  if (response.status === 401 || response.status === 403) return { error: 'auth' };
  if (response.status === 429) return { error: 'rate_limit', retryAt: Math.max(Date.now() + 15 * 60000, response.retryAt || 0) };
  if (response.status !== 200) return { error: 'server' };
  try {
    const summary = JSON.parse(response.body);
    normalizeAntigravityUsage(summary);
    // Only quota fields leave the native process; credentials and descriptions do not.
    const groups = summary.groups.map(g => ({ displayName: g.displayName.slice(0, 80), buckets: g.buckets.filter(b => b.disabled !== true).map(b => ({
      bucketId: b.bucketId, window: b.window, remainingFraction: b.remainingFraction, resetTime: b.resetTime,
    })) }));
    const [local, domain] = email.split('@');
    return { summary: { groups }, identity: createHash('sha256').update(`antigravity:${email.toLowerCase()}`).digest('hex'),
      label: `${local.slice(0, 2)}•••@${domain}` };
  } catch { return { error: 'schema' }; }
}

function curlRequest(token) {
  return new Promise(resolve => {
    // Bearer token is passed on stdin, never in process arguments or logs.
    const child = execFile('curl', ['--disable', '--config', '-', '--silent', '--show-error', '--max-time', '15',
      '--include', '--request', 'POST', '--data', '{}', '--header', 'Content-Type: application/json',
      '--user-agent', 'antigravity/hub/2.25.0 linux/amd64', '--write-out', '\n%{http_code}',
      'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary'],
    { timeout: 18000, maxBuffer: 512 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) return resolve({ error: error.killed || error.code === 28 ? 'timeout' : 'network' });
      const split = stdout.lastIndexOf('\n');
      const raw = stdout.slice(0, split), boundary = raw.lastIndexOf('\r\n\r\n');
      const headers = raw.slice(0, boundary);
      const retry = [...headers.matchAll(/^retry-after:\s*(.+)$/gmi)].at(-1)?.[1]?.trim();
      const retryAt = retry ? (/^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry)) : 0;
      resolve({ status: Number(stdout.slice(split + 1)), body: raw.slice(boundary + 4), retryAt });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`header = "Authorization: Bearer ${token}"\n`);
  });
}

export async function serve(input, output, read) {
  let buffer = Buffer.alloc(0), answered = false;
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length < 4) continue;
    const length = buffer.readUInt32LE(0);
    if (length > 4096 || length === 0) return;
    if (buffer.length < length + 4) continue;
    if (answered) return;
    answered = true;
    let result;
    try {
      const message = JSON.parse(buffer.subarray(4, length + 4));
      result = message.type === 'usage' && message.version === 1 ? await read() : { error: 'native' };
    } catch { result = { error: 'native' }; }
    const body = Buffer.from(JSON.stringify(result));
    const head = Buffer.alloc(4); head.writeUInt32LE(body.length);
    output.write(Buffer.concat([head, body]));
    return;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const configPath = join(dirname(fileURLToPath(import.meta.url)), 'config.json');
  await serve(process.stdin, process.stdout, async () => readQuota(JSON.parse(await readFile(configPath, 'utf8'))));
}
