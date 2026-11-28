// SPDX-License-Identifier: AGPL-3.0-only
// t1407 (decision 192): silent "refresh now" pushes after a wallet's state changes, so the app can poll every 30 s instead of 5 s.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {createSyncNotifier,isStateWrite} from '../src/v5/push-sync.mjs';
const W='0xAbC0000000000000000000000000000000000001',V='0x00000000000000000000000000000000000000b2';
function rig({gap=30000,sync=true}={}){let t=1_000_000;const sent=[],timers=[];
  const push={enabled:true,...(sync?{sync:tokens=>{sent.push(tokens);return Promise.resolve({sent:1});}}:{})};
  const n=createSyncNotifier({push,tokensFor:w=>'tokens:'+w,minGapMs:gap,now:()=>t,
    setTimer:(f,ms)=>{const h={f,at:t+ms,done:false};timers.push(h);return h;},clearTimer:h=>{h.done=true;}});
  const advance=ms=>{t+=ms;for(const h of timers)if(!h.done&&h.at<=t){h.done=true;h.f();}};
  return {n,sent,timers,advance};}

test('first change sends at once; changes inside the gap coalesce into ONE trailing push',()=>{
  const {n,sent,advance}=rig();
  assert.deepEqual(n.changed(W),{sent:true});assert.deepEqual(sent,['tokens:'+W.toLowerCase()]);
  assert.equal(n.changed(W).reason,'coalesced');assert.equal(n.changed(W).reason,'coalesced');assert.equal(sent.length,1);
  advance(29_999);assert.equal(sent.length,1,'not before the gap ends');
  advance(1);assert.equal(sent.length,2,'one trailing push for the changes inside the gap');
  advance(60_000);assert.equal(sent.length,2,'nothing more without new changes');
  assert.deepEqual(n.changed(W),{sent:true});assert.equal(sent.length,3);});

test('wallets are independent; address case does not matter',()=>{
  const {n,sent}=rig();n.changed(W);n.changed(V);n.changed(W.toLowerCase());
  assert.deepEqual(sent,['tokens:'+W.toLowerCase(),'tokens:'+V]);});

test('push module without sync (or push off): nothing is sent, no timers, no error',()=>{
  const {n,sent,timers}=rig({sync:false});assert.deepEqual(n.changed(W),{sent:false,reason:'unsupported'});assert.equal(sent.length,0);assert.equal(timers.length,0);
  const off=createSyncNotifier({push:{enabled:false,sync:()=>{throw Error('must not be called');}},tokensFor:()=>[]});assert.equal(off.changed(W).reason,'unsupported');
  assert.equal(createSyncNotifier({push:null,tokensFor:()=>[]}).changed(W).reason,'unsupported');});

test('a failing push never throws into the request path',()=>{
  const n=createSyncNotifier({push:{enabled:true,sync:()=>{throw Error('apns down');}},tokensFor:()=>[]});assert.deepEqual(n.changed(W),{sent:true});
  const m=createSyncNotifier({push:{enabled:true,sync:()=>Promise.reject(Error('apns down'))},tokensFor:()=>[]});assert.deepEqual(m.changed(W),{sent:true});});

test('erase forgets the wallet and cancels its pending trailing push',()=>{
  const {n,sent,timers,advance}=rig();n.changed(W);n.changed(W);assert.equal(n._state().trailing,1);
  n.forget(W);assert.equal(timers[0].done,true);advance(60_000);assert.equal(sent.length,1);assert.deepEqual(n._state(),{tracked:0,trailing:0});});

test('only successful writes count; reads, failures and housekeeping routes do not',()=>{
  assert.equal(isStateWrite('POST','/mcp',200),true);assert.equal(isStateWrite('POST','/owner/limits',202),true);assert.equal(isStateWrite('DELETE','/owner/agents/x',204),true);
  assert.equal(isStateWrite('GET','/phone/status',200),false);assert.equal(isStateWrite('HEAD','/',200),false);assert.equal(isStateWrite('OPTIONS','/mcp',204),false);
  assert.equal(isStateWrite('POST','/mcp',401),false);assert.equal(isStateWrite('POST','/owner/limits',500),false);
  for(const p of ['/phone/push/register','/oauth/token','/oauth/revoke','/oauth/register','/.well-known/oauth-authorization-server'])assert.equal(isStateWrite('POST',p,200),false,p);});

test('router calls onWrite after the tenant request finishes; launcher wires it to the notifier (no-op without push.sync)',()=>{
  const r=readFileSync(new URL('../src/v5/router.mjs',import.meta.url),'utf8');
  assert.match(r,/onWrite=null/);assert.match(r,/if\(onWrite\)res\.on\('finish',\(\)=>\{try\{onWrite\(r\.wallet,req\.method,r\.path,res\.statusCode,mark0===undefined\?undefined:t\.changeMark\(\)!==mark0\);\}catch\{\}\}\);/);
  const l=readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  assert.match(l,/onWrite:\(w,m,p,st,ch\)=>\{if\(isStateWrite\(m,p,st,ch\)\)SYNC\?\.changed\(w\);\}/);assert.match(l,/const changeMark=\(\)=>/);assert.match(l,/R\.saves=\(R\.saves\?\?0\)\+1/);
  assert.match(l,/SYNC=createSyncNotifier\(\{push:PUSH,tokensFor:pushTokens/);
  assert.match(l,/\{name:'sync-push',forget:\(\)=>SYNC\?\.forget\(R\.wallet\)/,'erase forgets the wallet');});

test('end to end with the real push module: a state change sends ONE silent background push, no text, no amount',async()=>{
  const {createPush}=await import('../src/v5/push.mjs');
  const reqs=[];const connect=()=>({on(){},close(){},request(h){const r={h,body:'',on(ev,f){if(ev==='response')setTimeout(()=>f({':status':200}),0);if(ev==='end')setTimeout(f,1);return r;},end(b){r.body=b;reqs.push(r);}};return r;}});
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),{generateKeyPairSync}=await import('node:crypto');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kp-t1407-'));const kf=path.join(dir,'k.p8');fs.writeFileSync(kf,generateKeyPairSync('ec',{namedCurve:'P-256'}).privateKey.export({type:'pkcs8',format:'pem'}));
  const push=createPush({config:{keyFile:kf,keyId:'K',teamId:'T',topic:'x.y'},connect});
  const tokens={list:()=>[{token:'aa',env:'production'}],remove(){},setEnv(){}};
  const n=createSyncNotifier({push,tokensFor:()=>tokens,minGapMs:30000});
  assert.deepEqual(n.changed(W),{sent:true});assert.equal(n.changed(W).reason,'coalesced');
  await new Promise(r=>setTimeout(r,30));
  assert.equal(reqs.length,1);const q=reqs[0];
  assert.equal(q.h['apns-push-type'],'background');assert.equal(q.h['apns-priority'],'5');
  const body=JSON.parse(q.body);assert.deepEqual(body,{aps:{'content-available':1},kp:{kind:'sync'}});
  n.forget();});

test('t1408c (review MEDIUM): a POST that changed nothing (session challenge, read-only agent call) sends no silent push',()=>{
  assert.equal(isStateWrite('POST','/phone/session/challenge',200,false),false);assert.equal(isStateWrite('POST','/mcp',200,false),false);
  assert.equal(isStateWrite('POST','/mcp',200,true),true);assert.equal(isStateWrite('POST','/mcp',200,undefined),true,'tenant without changeMark: old behaviour');});
test('t1408c: the real router tells onWrite whether the tenant data changed',async()=>{
  const {createAgentRouter,createTenantCache}=await import('../src/v5/router.mjs');const {createMemoryKV,createRateLimiter}=await import('../src/v5/store.mjs');const {createRegistry,createIndex}=await import('../src/v5/tenancy.mjs');
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
  const A='0x1000000000000000000000000000000000000001',O='0x1000000000000000000000000000000000000003';const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kp-sync-'));
  const reg=createRegistry({file:path.join(dir,'r.json')});const kv=createMemoryKV();const index=createIndex(kv);reg.add({wallet:A,owner:O,publicPath:''});
  let mark=0;const tenants=createTenantCache({reg,max:2,load:async rec=>({wallet:rec.wallet,rec,PH:{active:()=>null},reindex(){},close(){},changeMark:()=>String(mark),
    handle:async(req,res,u,J)=>{if(u.pathname==='/write')mark++;J(200,{});}})});
  const rl={ip:createRateLimiter(kv,{perKey:1e9,global:1e9}),tenant:createRateLimiter(kv,{perKey:1e9,global:1e9})};const seen=[];
  const route=createAgentRouter({reg,index,kv,obs:{log(){},metrics:()=>''},tenants,legacy:()=>A,env:{},verifyP256:async()=>false,onboardNew:null,rl,onWrite:(w,m,p,st,ch)=>seen.push([p,ch])});
  const call=url=>new Promise(r=>{const req=(async function*(){})();Object.assign(req,{url,method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}});const fin=[];
    const res={h:{},writeHead(c,h){this.code=c;},setHeader(){},on(e,f){if(e==='finish')fin.push(f);},end(){for(const f of fin)f();r(this.code);},get headersSent(){return this.code!==undefined;},get statusCode(){return this.code;}};route(req,res);});
  await call('/read');await call('/write');
  assert.deepEqual(seen,[['/read',false],['/write',true]]);});
