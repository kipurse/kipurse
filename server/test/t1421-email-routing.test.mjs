// SPDX-License-Identifier: AGPL-3.0-only
// t1421 review B1/B2: kpe_ routes through real tenancy.mjs + createAgentRouter; live Apple Pay is refused; nothing is paid.
import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createEmailSignin,emailHash,sandboxWallet,SANDBOX_OTP} from '../src/v5/email-signin.mjs';
import {createAgentRouter,createTenantCache} from '../src/v5/router.mjs';
import {createMemoryKV,createRateLimiter} from '../src/v5/store.mjs';
import {createRegistry,createIndex,resolveTenant} from '../src/v5/tenancy.mjs';
import {createEmailOnrampHandler,refuseEmailOnrampIfNotSandbox,applePayMode} from '../src/v5/onramp.mjs';

const A='0x1000000000000000000000000000000000000001',O='0x1000000000000000000000000000000000000003';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'er-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const env=(headless)=>({KIPURSE_EMAIL_SIGNIN:'sandbox',KIPURSE_EMAIL_SIGNIN_PEPPER:'test-pepper',KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:headless});

function call(route,{url,method='POST',headers={},body=''}){return new Promise(r=>{const req=(async function*(){if(body)yield body;})();Object.assign(req,{url,method,headers,socket:{remoteAddress:'127.0.0.1'}});
  const res={h:{},code:0,body:'',writeHead(c,h){this.code=c;this.h=h||{};},end(s){this.body=s||'';r({code:this.code,headers:this.h,body:this.body,json:()=>{try{return JSON.parse(this.body||'{}');}catch{return {};}}});},setHeader(){},on(){}};
  Promise.resolve(route(req,res)).catch(e=>r({code:500,body:String(e)}));});}

async function issued(flags){
  const e=createEmailSignin({env:flags,kv:createMemoryKV()});
  const [,j]=await e.start('reviewer@sandbox.test','203.0.113.9');
  const [,out]=await e.verify('reviewer@sandbox.test',SANDBOX_OTP,j.challengeId);
  return {e,token:out.token,wallet:out.wallet};
}

test('resolveTenant: /t/<sandbox>/onramp is email_sandbox, not unknown_wallet; a different /t/ is wrong_wallet',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ten-'));const reg=createRegistry({file:join(dir,'r.json')});
  const kv=createMemoryKV();const index=createIndex(kv);
  reg.add({wallet:A,owner:O,publicPath:''});
  const flags=env('sandbox');const {wallet}=await issued(flags);
  const url=new URL('/t/'+wallet+'/phone/onramp/applepay/embedded','http://x');
  const miss=resolveTenant({url,headers:{},reg,index,defaultWallet:A});
  assert.equal(miss.error,'unknown_wallet');assert.equal(miss.status,404);
  const hit=resolveTenant({url,headers:{},reg,index,defaultWallet:A,emailWallet:wallet});
  assert.equal(hit.error,undefined);assert.equal(hit.rec.emailSandbox,true);
  assert.equal(hit.path,'/phone/onramp/applepay/embedded');assert.equal(String(hit.wallet).toLowerCase(),wallet);
  const other=resolveTenant({url:new URL('/t/'+A.toLowerCase()+'/phone/onramp/applepay/embedded','http://x'),headers:{},reg,index,defaultWallet:A,emailWallet:wallet});
  assert.equal(other.error,'wrong_wallet');assert.equal(other.status,403);
  const bare=resolveTenant({url:new URL('/phone/onramp/applepay/embedded','http://x'),headers:{},reg,index,defaultWallet:A,emailWallet:wallet});
  assert.equal(bare.rec.emailSandbox,true);assert.equal(bare.via,'email_sandbox');
});

test('createAgentRouter: /t/<sandbox>/phone/onramp/applepay/embedded with kpe_ is not unknown_wallet; other paths forbidden',async()=>{
  const flags=env('sandbox');const {e,token,wallet}=await issued(flags);
  const dir=mkdtempSync(join(tmpdir(),'rt-'));const reg=createRegistry({file:join(dir,'r.json')});
  const kv=createMemoryKV();const index=createIndex(kv);
  reg.add({wallet:A,owner:O,publicPath:''});
  let reached=null;
  const tenants=createTenantCache({reg,max:4,load:async rec=>({wallet:rec.wallet,rec,PH:{active:()=>null},reindex(){},close(){},handle:async(req,res,u,J)=>{reached=rec.wallet;J(200,{via:'tenant',w:rec.wallet});}})});
  const rl={ip:createRateLimiter(kv,{perKey:1e9,global:1e9}),tenant:createRateLimiter(kv,{perKey:1e9,global:1e9})};
  const sandboxOnramp=async(req,res,u,J,es)=>{J(200,{ok:true,via:'email_onramp',path:u.pathname,wallet:es.wallet});};
  const route=createAgentRouter({reg,index,kv,obs:{log(){},metrics:()=>''},tenants,legacy:()=>A,env:{},verifyP256:async()=>false,onboardNew:null,rl,emailSignin:e,sandboxOnramp});
  const auth={authorization:'Bearer '+token};
  const r=await call(route,{url:'/t/'+wallet+'/phone/onramp/applepay/embedded',headers:auth,body:'{"amount":10}'});
  const j=r.json();
  assert.equal(r.code,200,r.body);assert.equal(j.via,'email_onramp');assert.equal(j.path,'/phone/onramp/applepay/embedded');assert.equal(j.wallet,wallet);
  assert.equal(reached,null,'must not load a registered tenant');
  const bare=await call(route,{url:'/phone/onramp/session',headers:auth,body:'{}'});
  assert.equal(bare.code,200);assert.equal(bare.json().via,'email_onramp');
  const owner=await call(route,{url:'/t/'+A.toLowerCase()+'/phone/onramp/applepay/embedded',headers:auth,body:'{}'});
  assert.equal(owner.code,403);assert.equal(owner.json().error,'wrong_wallet');
  const wd=await call(route,{url:'/t/'+wallet+'/owner/withdraw/prepare',headers:auth,body:'{}'});
  assert.equal(wd.code,403);assert.equal(wd.json().error,'email_sandbox_forbidden');
});

test('email + Apple Pay live: startup refused; route with leftover kpe_ is 503 and never calls Coinbase',async()=>{
  assert.equal(applePayMode(env('live')),'live');
  const [st,body]=refuseEmailOnrampIfNotSandbox('applepay',env('live'));
  assert.equal(st,503);assert.equal(body.error,'email_onramp_not_sandbox');assert.equal(body.noMoneyMoved,true);
  // Issue a token while sandbox is on, then serve routes with HEADLESS=live.
  const onFlags=env('sandbox');const {e,token,wallet}=await issued(onFlags);
  const live=env('live');
  const handler=createEmailOnrampHandler({env:live,kv:createMemoryKV(),fetchFn:async()=>{throw new Error('must not call Coinbase');},jwt:async()=>'J'});
  const dir=mkdtempSync(join(tmpdir(),'lv-'));const reg=createRegistry({file:join(dir,'r.json')});
  const kv=createMemoryKV();const index=createIndex(kv);reg.add({wallet:A,owner:O,publicPath:''});
  const tenants=createTenantCache({reg,max:4,load:async rec=>({wallet:rec.wallet,rec,PH:{active:()=>null},reindex(){},close(){},handle:async(req,res,u,J)=>J(500,{via:'tenant'})})});
  const rl={ip:createRateLimiter(kv,{perKey:1e9,global:1e9}),tenant:createRateLimiter(kv,{perKey:1e9,global:1e9})};
  // check() uses the same env as the issuer here; use a live emailSignin that still holds no tokens, and pass the sandbox issuer for auth
  // (B1 defense is the handler, which uses live env). The issuer still has on()=true so the token is accepted, then the handler refuses.
  const route=createAgentRouter({reg,index,kv,obs:{log(){},metrics:()=>''},tenants,legacy:()=>A,env:{},verifyP256:async()=>false,onboardNew:null,rl,emailSignin:e,sandboxOnramp:handler});
  const r=await call(route,{url:'/t/'+wallet+'/phone/onramp/applepay/embedded',headers:{authorization:'Bearer '+token},body:'{"amount":10}'});
  const j=r.json();
  assert.equal(r.code,503,r.body);assert.equal(j.error,'email_onramp_not_sandbox');assert.equal(j.noMoneyMoved,true);
  const s=await call(route,{url:'/phone/onramp/session',headers:{authorization:'Bearer '+token},body:'{"amount":10}'});
  assert.equal(s.code,503);assert.equal(s.json().noMoneyMoved,true);
});

test('t1421 re-review R2: kpe_ may poll /phone/onramp/status for the pinned sandbox wallet only',async()=>{
  const flags=env('sandbox');const {e,token,wallet}=await issued(flags);
  const dir=mkdtempSync(join(tmpdir(),'st-'));const reg=createRegistry({file:join(dir,'r.json')});
  const kv=createMemoryKV();const index=createIndex(kv);
  reg.add({wallet:A,owner:O,publicPath:''});
  const handler=createEmailOnrampHandler({env:flags,kv,fetchFn:async()=>({ok:true,json:async()=>({transactions:[]})}),jwt:async()=>'J'});
  const tenants=createTenantCache({reg,max:4,load:async rec=>({wallet:rec.wallet,rec,PH:{active:()=>null},reindex(){},close(){},handle:async(req,res,u,J)=>J(500,{via:'tenant'})})});
  const rl={ip:createRateLimiter(kv,{perKey:1e9,global:1e9}),tenant:createRateLimiter(kv,{perKey:1e9,global:1e9})};
  const route=createAgentRouter({reg,index,kv,obs:{log(){},metrics:()=>''},tenants,legacy:()=>A,env:{},verifyP256:async()=>false,onboardNew:null,rl,emailSignin:e,sandboxOnramp:handler});
  const auth={authorization:'Bearer '+token};
  const forbid=await call(route,{url:'/owner/withdraw/prepare',headers:auth,body:'{}'});
  assert.equal(forbid.code,403);assert.equal(forbid.json().error,'email_sandbox_forbidden');
  const bad=await call(route,{url:'/phone/onramp/status',headers:auth,body:JSON.stringify({ref:'nope'})});
  assert.equal(bad.code,400,bad.body);assert.equal(bad.json().error,'bad_ref');
  const missing=await call(route,{url:'/t/'+wallet+'/phone/onramp/status',headers:auth,body:JSON.stringify({ref:'sandbox-kp-'+'a'.repeat(24)})});
  assert.equal(missing.code,404,missing.body);assert.equal(missing.json().error,'unknown_ref');
  const ref='sandbox-kp-'+'b'.repeat(24);
  kv.put('onramp:'+String(wallet).toLowerCase()+':'+ref,{created:Date.now(),balBefore:'0'},7*86400e3);
  const ok=await call(route,{url:'/phone/onramp/status',headers:auth,body:JSON.stringify({ref})});
  assert.equal(ok.code,200,ok.body);assert.equal(ok.json().ok,true);assert.equal(ok.json().ref,ref);
});
