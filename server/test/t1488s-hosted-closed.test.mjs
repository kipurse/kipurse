// SPDX-License-Identifier: AGPL-3.0-only
// t1488s (owner 10:12 PM CT 12-01 "[zh]"): Hosted web top-up is hard-closed in production; Apple Pay Headless stays live.
import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
import {createOnramp,createApplePay,hostedMode,applePayMode,refuseEmailOnrampIfNotSandbox} from '../src/v5/onramp.mjs';import {createMemoryKV} from '../src/v5/store.mjs';
const W='0x1111111111111111111111111111111111111111';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'hc-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const prod=()=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_HEADLESS:'live',KIPURSE_ONRAMP_KEY_FILE:keyFile()});   // exactly the production env: no 48, ENABLED=1, HEADLESS=live
const here=dirname(fileURLToPath(import.meta.url));

test('production env (ENABLED=1, HEADLESS=live): Hosted is off, Apple Pay is live',()=>{
  const e=prod();assert.equal(hostedMode(e),'off');assert.equal(applePayMode(e),'live');
  for(const m of ['live','LIVE','1','on','true','','nope',undefined])assert.equal(hostedMode({...e,KIPURSE_ONRAMP_HEADLESS:m}),'off',String(m));
  assert.equal(hostedMode({...e,KIPURSE_ONRAMP_HEADLESS:'sandbox'}),'sandbox','sandbox review server keeps its (fail-closed 403) behaviour');
  assert.equal(hostedMode({...e,KIPURSE_ONRAMP_ENABLED:'0',KIPURSE_ONRAMP_HEADLESS:'sandbox'}),'off');
});
test('production: Hosted session() never reaches Coinbase, with a valid wallet, a valid amount, any mode string',async()=>{
  let calls=0;const f=async()=>{calls++;throw new Error('no network expected');};
  for(const m of ['live','sandbox','off',undefined]){
    const env={...prod(),KIPURSE_ONRAMP_HEADLESS:m};
    const o=createOnramp({env,fetchFn:f,jwt:async()=>'J',kv:createMemoryKV()});
    const [st,j]=await o.session(W,{amount:25,clientIp:'1.2.3.4'});
    assert.ok(st===503||(m==='sandbox'&&st===403),m+' '+st);assert.equal(j.ok,false);assert.equal(j.noMoneyMoved,true);assert.equal('url' in j,false);
    if(m!=='sandbox')assert.equal(j.error,'hosted_disabled');
  }
  assert.equal(calls,0);
});
test('Apple Pay Headless is untouched: live mode still reaches orderEmbedded behind the gates (5–2500 enforced, no Hosted involved)',async()=>{
  const calls=[];const kv=createMemoryKV();
  const a=createApplePay({env:prod(),kv,fetchFn:async(u)=>{calls.push(new URL(u).pathname);throw new Error('stop after first call');},jwt:async()=>'J',log:()=>{}});
  assert.equal(a.mode(),'live');
  const [s1,o1]=await a.orderEmbedded(W,{amount:4});assert.equal(s1,400);assert.equal(o1.error,'bad_amount');
  const [s2,o2]=await a.orderEmbedded(W,{amount:2501});assert.equal(s2,400);assert.equal(o2.error,'bad_amount');
  assert.equal(calls.length,0,'out-of-range amounts never call Coinbase');
  await a.orderEmbedded(W,{amount:25}).catch(()=>{});
  assert.ok(calls.every(p=>!/onramp\/sessions/.test(p)),'Apple Pay never uses the Hosted sessions endpoint: '+calls.join(','));
});
test('email sandbox users still cannot use Hosted in production',()=>{
  const r=refuseEmailOnrampIfNotSandbox('hosted',prod());assert.equal(r[0],503);
});
test('launcher: /phone/onramp/session checks off => 503 hosted_disabled BEFORE the verified gate / limiter / session(); no live path in source',()=>{
  const src=readFileSync(join(here,'../mainnet/mainnet-owner-launch.mjs'),'utf8');
  const line=src.split('\n').find(l=>l.includes("'/phone/onramp/session'")&&l.includes('ONRAMP.session('));assert.ok(line);
  const iOff=line.indexOf("hostedMode(ENV)==='off'"),iGate=line.indexOf('PGATE('),iLim=line.indexOf('ONRLIM(w)'),iSess=line.indexOf('ONRAMP.session(');
  assert.ok(iOff>0&&iOff<iGate&&iGate<iLim&&iLim<iSess);
  assert.ok(line.includes("error:'hosted_disabled'")&&line.slice(iOff,iGate).includes('503'));
  const on=readFileSync(join(here,'../src/v5/onramp.mjs'),'utf8');
  assert.equal(on.includes("/platform/v2/onramp/sessions',{method:'POST'"),false,'the live Hosted POST is removed');
  assert.ok(!/m==='live'\)return/.test(on.slice(on.indexOf('async session('),on.indexOf('async check('))));
});
