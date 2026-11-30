import { readFile, readdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const manifest = JSON.parse(await readFile('extension/manifest.json'));
const pkg = JSON.parse(await readFile('package.json'));
assert.equal(manifest.version, pkg.version);
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.permissions, ['storage', 'alarms', 'cookies', 'declarativeNetRequestWithHostAccess']);
assert.deepEqual(manifest.host_permissions, ['https://chatgpt.com/*', 'https://antigravity.google.com/*', 'https://aicode.clients6.google.com/*']);
for (const file of [manifest.background.service_worker, manifest.action.default_popup, ...(manifest.declarative_net_request?.rule_resources ?? []).map(r => r.path), ...Object.values(manifest.icons)]) await access(join('extension', file));
async function walk(dir) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, ent.name);
    if (ent.isDirectory()) await walk(path);
    else if (ent.name.endsWith('.mjs')) execFileSync(process.execPath, ['--check', path]);
  }
}
for (const dir of ['extension', 'scripts', 'test']) await walk(dir);
console.log('Manifest、权限、版本与 JavaScript 语法检查通过。');
