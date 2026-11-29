import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { normalizeAntigravityUsage, readAntigravityUsage } from '../extension/antigravity-api.mjs';
import { readQuota, serve } from '../scripts/native/host.mjs';
import { settingsOf, isStale, toolbarPresentation } from '../extension/model.mjs';
const summary = () => ({ groups: [ { displayName: 'Gemini Models', buckets: [
  { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0, resetTime: '2030-01-01T00:00:00Z' },
  { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: .65068406 },
]}, { displayName: 'Claude and GPT models', buckets: [
  { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
]} ] });
test('Antigravity real shape preserves exhausted group, weekly fraction and absent reset', () => {
 const u = normalizeAntigravityUsage(summary(), 1000);
 assert.equal(u.limitReached, true); assert.equal(u.windows[0].remainingPercent, 0);
 assert.equal(u.windows[1].remainingPercent, 65.068406); assert.equal(u.windows[2].resetAt, null);
 assert.equal(isStale({usage:u}, settingsOf(), 1001), false);
});
test('missing fraction, unknown periods, duplicates and empty reports are not full quotas', () => {
 for(const mutate of [s=>delete s.groups[0].buckets[0].remainingFraction,s=>s.groups[0].buckets[0].window='daily',s=>s.groups[0].buckets.push(s.groups[0].buckets[0]),s=>s.groups=[]]) {
  const s=summary();mutate(s);assert.throws(()=>normalizeAntigravityUsage(s));
 }
});
test('native unavailable is distinct from auth and identity changes are reported', async () => {
 await assert.rejects(readAntigravityUsage({send:async()=>{throw Error('missing')}}), {code:'native'});
 await assert.rejects(readAntigravityUsage({send:async()=>({error:'auth'})}), {code:'auth'});
 let seen; await readAntigravityUsage({send:async()=>({summary:summary(), identity:'a'.repeat(64),label:'ab•••@example.test'}),onIdentity:async x=>{seen=x}});
 assert.equal(seen.identity,'a'.repeat(64));
});
test('native host whitelists fields and never emits credentials', async () => {
 const dir=await mkdtemp(join(tmpdir(),'tu-native-'));const tokenFile=join(dir,'token.json');
 try {
  await writeFile(tokenFile,JSON.stringify({token:{access_token:'secret123',refresh_token:'refresh123'},id_token_email:'tester@example.test'}));
  const result=await readQuota({tokenFile},async t=>{assert.equal(t,'secret123');return {status:200,body:JSON.stringify({...summary(),token:'leak'})}});
  assert.ok(result.summary);assert.match(result.identity,/^[a-f0-9]{64}$/);
  for(const secret of ['secret123','refresh123','tester@','leak']) assert.ok(!JSON.stringify(result).includes(secret));
  assert.deepEqual(await readQuota({tokenFile},async()=>({status:401})),{error:'auth'});
 } finally {await rm(dir,{recursive:true,force:true})}
});
test('native framing handles split input and rejects unsupported operations', async () => {
 const input=new PassThrough(),output=new PassThrough();const chunks=[];output.on('data',x=>chunks.push(x));
 let called=false;const running=serve(input,output,async()=>{called=true;return {ok:true}});
 const body=Buffer.from(JSON.stringify({type:'exec',version:1}));const header=Buffer.alloc(4);header.writeUInt32LE(body.length);
 input.write(header.subarray(0,2));input.write(Buffer.concat([header.subarray(2),body]));input.end();await running;
 const result=Buffer.concat(chunks);assert.equal(result.readUInt32LE(),result.length-4);assert.equal(called,false);assert.deepEqual(JSON.parse(result.subarray(4)),{error:'native'});
});
test('third provider participates in toolbar and legacy connections are preserved',()=>{
 const s=settingsOf({connected:true,providers:{antigravity:{connected:true}}});
 assert.equal(s.providers.chatgpt.connected,true);assert.equal(s.providers.gemini.connected,false);
 const u={...normalizeAntigravityUsage(summary()),identity:'a'.repeat(64),label:'local'};
 const p=toolbarPresentation({chatgpt:{},antigravity:{usage:u}},s);
 assert.equal(p.active.length,2);assert.ok(p.active.some(x=>x.id==='antigravity'));
});
