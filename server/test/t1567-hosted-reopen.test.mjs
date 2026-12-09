// SPDX-License-Identifier: AGPL-3.0-only
// decision 273 (owner t1567 "[zh]"): production Hosted re-opens ONLY with KIPURSE_ONRAMP_HOSTED=1 + HEADLESS=live.
import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createOnramp,hostedMode,applePayMode} from '../src/v5/onramp.mjs';import {createMemoryKV} from '../src/v5/store.mjs';

const W='0x1111111111111111111111111111111111111111',O='0x2222222222222222222222222222222222222222';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'hr-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'ZmFrZQ=='}));return f;};
const base=()=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_HEADLESS:'live',KIPURSE_ONRAMP_KEY_FILE:keyFile()});
const open=()=>({...base(),KIPURSE_ONRAMP_HOSTED:'1'});
function fake(resp){const calls=[];return {calls,fetchFn:async(u,i)=>{calls.push({p:new URL(u).pathname,host:new URL(u).host,m:i.method,body:i.body?JSON.parse(i.body):null});const r=typeof resp==='function'?resp():resp;return {ok:r[0]<300,status:r[0],json:async()=>r[1]};}};}
const OKURL='https://pay.coinbase.com/buy/select-asset?sessionToken=SESS';

test('hostedMode: default production stays closed; only the explicit flag "1" with HEADLESS=live opens it',()=>{
  assert.equal(hostedMode(base()),'off');
  for(const v of ['0','','true','on','yes','2','01'])assert.equal(hostedMode({...base(),KIPURSE_ONRAMP_HOSTED:v}),'off',JSON.stringify(v));
  assert.equal(hostedMode(open()),'live');
  assert.equal(hostedMode({...open(),KIPURSE_ONRAMP_HEADLESS:'sandbox'}),'sandbox','sandbox review server unchanged');
  assert.equal(hostedMode({...open(),KIPURSE_ONRAMP_HEADLESS:'off'}),'off');
  assert.equal(hostedMode({...open(),KIPURSE_ONRAMP_ENABLED:'0'}),'off');
  assert.equal(applePayMode(open()),'live','Apple Pay Headless untouched');
});

test('flag on: session() creates a Coinbase v2 session for THIS wallet, USDC on Base, kp- ref, redirect back to the app',async()=>{
  const f=fake([201,{session:{onrampUrl:OKURL}}]);const kv=createMemoryKV();
  const o=createOnramp({env:open(),fetchFn:f.fetchFn,jwt:async()=>'J',kv,balanceOf:async()=>5n});
  const [st,j]=await o.session(W,{clientIp:'203.0.113.9'});
  assert.equal(st,200,JSON.stringify(j));assert.equal(j.ok,true);assert.equal(j.url,OKURL);assert.match(j.ref,/^kp-[0-9a-f]{24}$/);
  assert.equal(j.asset,'USDC');assert.equal(j.network,'base');
  assert.equal('wallet' in j||'destinationAddress' in j,false,'response does not echo an address');
  assert.equal(f.calls.length,1);const c=f.calls[0];
  assert.equal(c.host,'api.cdp.coinbase.com');assert.equal(c.p,'/platform/v2/onramp/sessions');assert.equal(c.m,'POST');
  assert.equal(c.body.destinationAddress,W);assert.equal(c.body.destinationNetwork,'base');assert.equal(c.body.purchaseCurrency,'USDC');
  assert.equal(c.body.partnerUserRef,j.ref);assert.equal(c.body.redirectUrl,'kipurse://deposit-done?onramp='+j.ref);
  assert.equal(c.body.clientIp,'203.0.113.9');
  for(const k of Object.keys(c.body))assert.ok(!/email|phone/i.test(k),'no email / phone field sent: '+k);
});

test('flag on: wrong-destination guard — Coinbase echoing another destination is refused (502), nothing stored',async()=>{
  for(const echo of [{session:{onrampUrl:OKURL,destinationAddress:O}},{session:{onrampUrl:OKURL},destinationAddress:O}]){
    const f=fake([201,echo]);const kv=createMemoryKV();
    const o=createOnramp({env:open(),fetchFn:f.fetchFn,jwt:async()=>'J',kv,balanceOf:async()=>5n});
    const [st,j]=await o.session(W,{});
    assert.equal(st,502);assert.equal(j.error,'wrong_destination');assert.equal(j.noMoneyMoved,true);assert.equal('url' in j,false);
  }
  const f2=fake([201,{session:{onrampUrl:OKURL,destinationAddress:W.toUpperCase().replace('0X','0x')}}]);
  const [st2]=await createOnramp({env:open(),fetchFn:f2.fetchFn,jwt:async()=>'J',kv:createMemoryKV(),balanceOf:async()=>5n}).session(W,{});
  assert.equal(st2,200,'same address in different case is fine');
});

test('flag on: non-Coinbase or http onrampUrl, Coinbase rejection, bad wallet => refused, no url',async()=>{
  for(const [r,w] of [[[201,{session:{onrampUrl:'https://evil.example/buy'}}],W],[[201,{session:{onrampUrl:'http://pay.coinbase.com/buy'}}],W],[[400,{error:'bad'}],W],[[201,{session:{onrampUrl:OKURL}}],'nope']]){
    const f=fake(r);const [st,j]=await createOnramp({env:open(),fetchFn:f.fetchFn,jwt:async()=>'J',kv:createMemoryKV(),balanceOf:async()=>5n}).session(w,{});
    assert.ok(st>=400,JSON.stringify(j));assert.equal('url' in j,false);
    if(w==='nope')assert.equal(f.calls.length,0);
  }
});

test('flag on: purchase status for the hosted ref uses Coinbase buy transactions by partnerUserRef and the wallet balance',async()=>{
  let kv=createMemoryKV();
  let bal=5_000_000n;
  const f=fake((p)=>[201,{session:{onrampUrl:OKURL}}]);
  const tx={status:'ONRAMP_TRANSACTION_STATUS_SUCCESS',wallet_address:W,purchase_amount:{value:'20',currency:'USDC'},tx_hash:'0x'+'ab'.repeat(32)};
  const o=createOnramp({env:open(),jwt:async()=>'J',kv,balanceOf:async()=>bal,
    fetchFn:async(u,i)=>{const p=new URL(u).pathname;f.calls.push({p});
      if(p.endsWith('/transactions'))return {ok:true,status:200,json:async()=>({transactions:[tx]})};
      return {ok:true,status:201,json:async()=>({session:{onrampUrl:OKURL}})};}});
  const [,s]=await o.session(W,{});
  bal=25_000_000n;
  const [st,c]=await o.check(W,s.ref);
  assert.equal(st,200,JSON.stringify(c));assert.equal(c.state,'arrived',JSON.stringify(c));
  assert.ok(f.calls.some(x=>x.p.includes('/onramp/v1/buy/user/'+s.ref+'/transactions')),'looks up Coinbase by the hosted ref');
  const [st2,c2]=await o.check(O,s.ref);
  assert.equal(st2,404,'another wallet cannot read this purchase');
});
