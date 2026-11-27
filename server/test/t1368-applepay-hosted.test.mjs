// SPDX-License-Identifier: AGPL-3.0-only
// t1368 (decision 172): "[zh]" = the Coinbase-hosted buy page (one-time session token), Apple Pay preselected, destination = the session wallet only.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createOnramp,buyUrl} from '../src/v5/onramp.mjs';import {createMemoryKV} from '../src/v5/store.mjs';
const W='0x1111111111111111111111111111111111111111',O='0x2222222222222222222222222222222222222222';
const env=()=>{const d=mkdtempSync(join(tmpdir(),'ap-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return {KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:f};};
test('applePay:true preselects Apple Pay; default and "send" do not; still USDC / base / this wallet only',async()=>{
  let body;const o=createOnramp({env:env(),kv:createMemoryKV(),jwt:async()=>'J',fetchFn:async(u,i)=>{body=JSON.parse(i.body);return {ok:true,status:200,json:async()=>({token:'TOK'})};}});
  const [st,j]=await o.session(W,{amount:20,redirectUrl:'kipurse://deposit-done',clientIp:'1.2.3.4',applePay:true});
  assert.equal(st,200);const u=new URL(j.url);assert.equal(u.host,'pay.coinbase.com');assert.equal(u.pathname,'/buy/select-asset');
  assert.equal(u.searchParams.get('defaultPaymentMethod'),'APPLE_PAY');assert.equal(u.searchParams.get('defaultAsset'),'USDC');assert.equal(u.searchParams.get('defaultNetwork'),'base');
  assert.deepEqual(body.addresses,[{address:W,blockchains:['base']}]);assert.deepEqual(body.assets,['USDC']);assert.ok(!JSON.stringify(j).includes(O));
  const [,p]=await o.session(W,{});assert.equal(new URL(p.url).searchParams.get('defaultPaymentMethod'),null);
  assert.equal(new URL(buyUrl('T',{applePay:true,experience:'send'})).searchParams.get('defaultPaymentMethod'),null);
  assert.equal(new URL(buyUrl('T',{applePay:'yes'})).searchParams.get('defaultPaymentMethod'),null,'only boolean true');});
test('the client cannot pick the destination: the launcher passes only the phone session wallet and the applePay flag',()=>{
  const L=fs.readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  const m=L.match(/ONRAMP\.session\(R\.wallet,\{([^}]*)\}\)/);assert.ok(m,'session call found');
  assert.match(m[1],/applePay:b\?\.applePay===true/);assert.ok(!/address|wallet:|to:/.test(m[1].replace('R.wallet','')),'no client-chosen address field');
  assert.match(L,/\/phone\/onramp\/session[\s\S]{0,900}PGATE\(R\.owner/,'Coinbase Verified Account gate (t635) is still in front of session creation');});
test('no phone / email collection on the hosted path: session takes no contact fields',()=>{
  const S=fs.readFileSync(new URL('../src/v5/onramp.mjs',import.meta.url),'utf8');const i=S.indexOf('async session(');const seg=S.slice(i,S.indexOf('async check(',i));
  assert.ok(!/phone|email|otp/i.test(seg),'session() never mentions phone / email');});
