// SPDX-License-Identifier: AGPL-3.0-only
// t1421 (decision 201) + re-review R1. t1488s: Hosted is hard-closed in production (HEADLESS=live no longer opens it); sandbox stays fail-closed.
import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
import * as OR from '../src/v5/onramp.mjs';const {createOnramp,buyUrl,hostedMode}=OR;import {createMemoryKV} from '../src/v5/store.mjs';

const W='0x1111111111111111111111111111111111111111',O='0x2222222222222222222222222222222222222222';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'hs-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const env=m=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:m});
function fake(routes){const calls=[];return {calls,fetchFn:async(u,i)=>{const p=new URL(u).pathname;calls.push({p,m:i.method,body:i.body?JSON.parse(i.body):null,host:new URL(u).host});const r=routes(p,i);return {ok:r[0]<300,status:r[0],json:async()=>r[1]};}};}

test('hostedMode: off | sandbox only; live never opens Hosted (t1488s)',()=>{
  assert.equal(hostedMode({}),'off');
  assert.equal(hostedMode(env('live')),'off');
  assert.equal(hostedMode(env('off')),'off');
  assert.equal(hostedMode(env('sandbox')),'sandbox');
  assert.equal(hostedMode(env('nope')),'off');
});

test('buyUrl: USDC on Base, partnerUserRef, no Apple Pay / send defaults, no token leak in extras',()=>{
  const u=new URL(buyUrl('TOK',{amount:25,ref:'sandbox-kp-'+'ab'.repeat(12)}));
  assert.equal(u.origin+u.pathname,'https://pay.coinbase.com/buy/select-asset');
  assert.equal(u.searchParams.get('sessionToken'),'TOK');
  assert.equal(u.searchParams.get('defaultNetwork'),'base');
  assert.equal(u.searchParams.get('defaultAsset'),'USDC');
  assert.equal(u.searchParams.get('presetFiatAmount'),'25');
  assert.match(u.searchParams.get('partnerUserRef'),/^sandbox-kp-[0-9a-f]{24}$/);
  assert.equal(u.searchParams.get('defaultPaymentMethod'),null);
  assert.equal(u.searchParams.get('defaultExperience'),null);
});

test('t1442 / decision 212: sandbox is fail-closed and never calls Coinbase; off stays 503',async()=>{
  const f=fake(()=>[201,{session:{onrampUrl:'https://pay.coinbase.com/buy?sessionToken=SESS'}}]);
  const off=createOnramp({env:env('off'),fetchFn:f.fetchFn,jwt:async()=>'J',kv:createMemoryKV()});
  const [st0,o0]=await off.session(W,{amount:20,clientIp:'1.2.3.4'});
  assert.equal(st0,503);assert.equal(o0.error,'hosted_disabled');assert.equal(o0.noMoneyMoved,true);assert.equal(f.calls.length,0);

  const on=createOnramp({env:env('sandbox'),fetchFn:f.fetchFn,jwt:async()=>'J',kv:createMemoryKV()});
  const [st,o]=await on.session(W,{amount:20,clientIp:'1.2.3.4'});
  assert.equal(st,403,JSON.stringify(o));
  assert.equal(o.error,'hosted_disabled_on_sandbox');
  assert.equal(o.ok,false);
  assert.equal(o.noMoneyMoved,true);
  assert.equal(f.calls.length,0,'must not POST /platform/v2/onramp/sessions');
  assert.equal('url' in o,false);
  const [zh,en]=String(o.message||'').split(' / ');
  assert.ok(zh.includes('评审沙盒已关闭网页充值'));
  assert.ok(en.startsWith('Hosted Onramp is closed on this review sandbox'));
  assert.equal(/[一-鿿]/.test(en),false);
});

test('t1488s: HEADLESS=live is CLOSED for Hosted: 503 hosted_disabled, no Coinbase call, for any wallet / amount / ip',async()=>{
  const f=fake(()=>[201,{session:{onrampUrl:'https://pay.coinbase.com/buy?sessionToken=SESS'}}]);
  const on=createOnramp({env:env('live'),fetchFn:f.fetchFn,jwt:async()=>'J',kv:createMemoryKV()});
  for(const [w,a] of [[W,20],[O,500],[W,2500],[W,undefined],['nope',20]]){
    const [st,o]=await on.session(w,{amount:a,clientIp:'1.2.3.4'});
    assert.equal(st,503,JSON.stringify(o));assert.equal(o.ok,false);assert.equal(o.error,'hosted_disabled');assert.equal(o.noMoneyMoved,true);
    assert.equal('url' in o,false);assert.equal('ref' in o,false);
    const [zh,en]=String(o.message||'').split(' / ');assert.ok(zh.includes('网页版充值已关闭'));assert.ok(en.startsWith('Web top-up is closed'));assert.equal(/[一-鿿]/.test(en),false);
  }
  assert.equal(f.calls.length,0,'live Hosted must never POST /platform/v2/onramp/sessions');
});

test('t1442: even a bad wallet or a would-be Coinbase rejection never reaches Coinbase',async()=>{
  const f=fake(()=>[200,{session:{onrampUrl:'https://pay.coinbase.com/buy?sessionToken=T'}}]);
  const a=createOnramp({env:env('sandbox'),fetchFn:f.fetchFn,jwt:async()=>'J',kv:createMemoryKV()});
  const [st,o]=await a.session('nope',{amount:20});
  assert.equal(st,403);assert.equal(o.error,'hosted_disabled_on_sandbox');assert.equal(o.noMoneyMoved,true);
  assert.equal(f.calls.length,0);
});

test('launcher: hosted session is closed unless sandbox (off => 503 hosted_disabled); destination is the phone session wallet, never a client address',()=>{
  const s=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../mainnet/mainnet-owner-launch.mjs'),'utf8');
  assert.match(s,/pathname==='\/phone\/onramp\/session'/);
  assert.match(s,/hostedMode\(ENV\)==='off'\)return j\(503,\{ok:false,error:'hosted_disabled'/);
  assert.equal(s.includes("hostedMode(process.env)!=='sandbox'"),false);
  assert.match(s,/ONRAMP\.session\(w,/);
  assert.match(s,/const w=R\.wallet;/);   // t1528: phone session only, the email-sandbox wallet is gone
  assert.ok(!/fallbackUrl/.test(s.split('\n').find(x=>x.includes('/phone/onramp/session'))||''));
});
