import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverCredentials, discoveryMessage } from '../scripts/native/discover.mjs';
test('discovery distinguishes no credentials, malformed credentials and multiple accounts without leaking secrets', async () => {
 const home = await mkdtemp(join(tmpdir(),'tu-discovery-'));
 try {
  let d = await discoverCredentials(home);
  assert.match(discoveryMessage(d,'darwin'),/0 个/);
  assert.match(discoveryMessage(d,'darwin'),/钥匙串/);
  const a = join(home,'.gemini/antigravity');await mkdir(a,{recursive:true});
  await writeFile(join(a,'antigravity-oauth-token'),'{');
  d = await discoverCredentials(home);assert.match(discoveryMessage(d,'darwin'),/格式不支持/);
  const credential = JSON.stringify({token:{access_token:'secret-123'},id_token_email:'private@example.test'});
  await writeFile(join(a,'antigravity-oauth-token'),credential);
  d = await discoverCredentials(home);assert.equal(d.filter(x=>x.status==='supported').length,1);
  const b = join(home,'.t3/userdata/providers/antigravity/profile/antigravity-acp');await mkdir(b,{recursive:true});
  await writeFile(join(b,'antigravity-oauth-token'),credential);
  d = await discoverCredentials(home);assert.match(discoveryMessage(d,'darwin'),/2 个/);
  assert.ok(!JSON.stringify(d).includes('secret-123'));assert.ok(!JSON.stringify(d).includes('private@example.test'));
 } finally {await rm(home,{recursive:true,force:true})}
});
