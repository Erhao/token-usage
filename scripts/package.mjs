import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createZip, packageUpdater } from './release/updater-package.mjs';
const version = JSON.parse(await readFile('extension/manifest.json')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid version');
const entries = [];
async function walk(dir, prefix = '') {
  for (const ent of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix + ent.name;
    if (ent.isSymbolicLink()) throw new Error('Symlinks are not allowed in releases');
    if (ent.isDirectory()) await walk(join(dir, ent.name), name + '/');
    else entries.push({ name, data: await readFile(join(dir, ent.name)) });
  }
}
await walk('extension');
await mkdir('release', { recursive: true });
const name = `token-usage-extension-${version}.zip`, zip = createZip(entries);
await writeFile(join('release', name), zip);
await writeFile(join('release', name + '.sha256'), `${createHash('sha256').update(zip).digest('hex')}  ${name}\n`);
await packageUpdater(process.cwd(), 'release');
console.log(`已生成 release/${name} 和 token-usage-updater.zip（均含 SHA256 校验文件）。`);
const connectorFiles = ['scripts/native/install.mjs', 'scripts/native/discover.mjs', 'scripts/native/host.mjs', 'scripts/native/desktop.mjs', 'extension/antigravity-api.mjs', 'extension/api.mjs', 'extension/reset-cards.mjs', 'docs/antigravity-connector.md'];
const connectorZip = createZip(await Promise.all(connectorFiles.map(async name => ({ name, data: await readFile(name) }))));
const connectorName = 'token-usage-antigravity-connector.zip';
await writeFile(join('release', connectorName), connectorZip);
await writeFile(join('release', `${connectorName}.sha256`), `${createHash('sha256').update(connectorZip).digest('hex')}  ${connectorName}\n`);
