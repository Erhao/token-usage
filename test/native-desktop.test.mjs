import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { parseDesktopProcesses, listeningPorts, desktopSummary, readDesktopQuota, localRequest } from '../scripts/native/desktop.mjs';
const processLine = '501 123 /Applications/Antigravity.app/Contents/Resources/bin/language_server_macos_arm --csrf_token secret-token --extension_server_port 9001 --extension_server_csrf_token http-token';
const groups = [{displayName:'Gemini Models',buckets:[{bucketId:'gemini-5h',remaining:{remainingFraction:0,resetTime:'2030-01-01T00:00:00Z'}}]}];
test('desktop discovery accepts only current user desktop server and reads bound ports',()=>{
 assert.equal(parseDesktopProcesses(processLine,501)[0].httpToken,'http-token');
 assert.deepEqual(parseDesktopProcesses(processLine,502),[]);
 assert.deepEqual(parseDesktopProcesses(processLine.replace('Antigravity.app','Antigravity IDE.app'),501),[]);
 assert.deepEqual(parseDesktopProcesses(processLine.replace('--csrf_token secret-token',''),501),[]);
 assert.deepEqual(listeningPorts('p123\nn127.0.0.1:9000\nn[::1]:9000\nn*:9001\nn10.0.0.1:8000'),[9000,9001]);
});
test('nested desktop summary preserves zero and rejects unknown quota',()=>{
 assert.equal(desktopSummary({response:{groups}}).groups[0].buckets[0].remainingFraction,0);
 assert.throws(()=>desktopSummary({groups:[{displayName:'x',buckets:[{bucketId:'gemini-5h',remaining:{}}]}]}));
});
test('desktop read verifies identity before and after, masks output, never exposes CSRF',async()=>{
 const run=async(cmd)=>({stdout:cmd==='/bin/ps'?processLine:'n127.0.0.1:9000'});
 const request=async(target,method)=>{assert.equal(target.token,'secret-token');return method==='GetUserStatus'?{userStatus:{email:'tester@example.test'}}:{groups}};
 const result=await readDesktopQuota({platform:'darwin',uid:501,run,request});
 assert.ok(result.summary);assert.equal(result.label,'te•••@example.test');assert.ok(!JSON.stringify(result).includes('secret-token'));
 let count=0;
 const switched=await readDesktopQuota({platform:'darwin',uid:501,run,request:async(_,method)=>method==='GetUserStatus'?{userStatus:{email:++count===1?'a@example.test':'b@example.test'}}:{groups}});
 assert.equal(switched.error,'auth');
 assert.equal((await readDesktopQuota({platform:'darwin',uid:501,run:async()=>({stdout:processLine+'\n'+processLine}),request})).error,'desktop_multiple');
 assert.equal((await readDesktopQuota({platform:'darwin',uid:501,run:async()=>({stdout:''}),request})).error,'desktop');
});
test('actual loopback transport sends fixed read-only RPC and CSRF; rejects redirects',async()=>{
 let redirect=false;
 const server=createServer((req,res)=>{
  assert.equal(req.headers['x-codeium-csrf-token'],'secret-token');assert.equal(req.method,'POST');
  assert.equal(req.url,'/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary');
  res.writeHead(redirect?302:200,{'Content-Type':'application/json',Location:'https://example.test'});res.end(JSON.stringify({groups}));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try {
  const target={port:server.address().port,token:'secret-token',protocol:'http'};
  assert.deepEqual(await localRequest(target,'RetrieveUserQuotaSummary'),{groups});
  redirect=true;await assert.rejects(localRequest(target,'RetrieveUserQuotaSummary'));
  await assert.rejects(localRequest(target,'ExecuteCommand'));
 }finally{await new Promise(r=>server.close(r))}
});
