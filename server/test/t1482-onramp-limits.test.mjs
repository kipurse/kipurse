// SPDX-License-Identifier: AGPL-3.0-only
// t1482 / decision 217: Apple Pay Headless (embedded) amount follows Coinbase (min ~$5, product max $2,500), not a fixed $500.
// Coinbase enforces each user's own weekly / lifetime limit; we map its errors to clear [zh] / English text and send nothing fake.
import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createApplePay,applePayLimits,COINBASE_GUEST_MIN_USD,COINBASE_GUEST_MAX_USD,coinbaseOnrampClientError} from '../src/v5/onramp.mjs';import {createMemoryKV} from '../src/v5/store.mjs';
const W='0x1111111111111111111111111111111111111111';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'t1482-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const env=(extra={})=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:'live',...extra});
const mk=(r,e=env())=>{const calls=[];const a=createApplePay({env:e,jwt:async()=>'J',kv:createMemoryKV(),fetchFn:async(u,i)=>{calls.push(i.body?JSON.parse(i.body):null);const x=typeof r==='function'?r():r;return {status:x[0],json:async()=>x[1]};}});return {a,calls};};
const ok=()=>[201,{order:{orderId:'o1',status:'ONRAMP_ORDER_STATUS_PENDING_VERIFICATION',destinationAddress:W,purchaseAmount:'1'},paymentLink:{url:'https://pay.coinbase.com/v2/api-onramp/embedded?x=1'}}];

test('limits: min $5 (Coinbase FAQ), max = Coinbase product max $2,500; no fixed 500',()=>{
  assert.equal(COINBASE_GUEST_MIN_USD,5);assert.equal(COINBASE_GUEST_MAX_USD,2500);
  assert.deepEqual(applePayLimits({}),{min:5,max:2500});
});
test('limits: operator env can only lower the cap, never raise it above Coinbase 2,500, junk ignored',()=>{
  assert.equal(applePayLimits({KIPURSE_ONRAMP_MAX_USD:'1000'}).max,1000);
  assert.equal(applePayLimits({KIPURSE_ONRAMP_MAX_USD:'9999'}).max,2500);
  assert.equal(applePayLimits({KIPURSE_ONRAMP_MAX_USD:'abc'}).max,2500);
  assert.equal(applePayLimits({KIPURSE_ONRAMP_MAX_USD:'1'}).max,2500);   // below min -> ignored
});
test('amounts: 4 / 4.99 / NaN / 2501 refused before Coinbase; 5 / 20 / 500 / 501 / 2500 / 2500.00 accepted',async()=>{
  const {a,calls}=mk(ok);
  for(const bad of [4,4.99,0,-5,'abc',undefined,null,2501,2500.01,1e9]){const [st,j]=await a.orderEmbedded(W,{amount:bad});assert.equal(st,400,String(bad));assert.equal(j.error,'bad_amount');assert.equal(j.min,5);assert.equal(j.max,2500);}
  assert.equal(calls.length,0,'Coinbase must not be called for refused amounts');
  for(const good of [5,20,500,501,1000,2500,'2500.00']){const [st,j]=await a.orderEmbedded(W,{amount:good});assert.equal(st,200,String(good));assert.equal(j.ok,true);}
  assert.deepEqual(calls.map(b=>b.paymentAmount),['5.00','20.00','500.00','501.00','1000.00','2500.00','2500.00']);
});
test('amounts: 501 and 2500 keep every safety field (own wallet, Base, USDC, Apple Pay guest, no email / phone)',async()=>{
  const {a,calls}=mk(ok);for(const amt of [501,2500])await a.orderEmbedded(W,{amount:amt,clientIp:'1.2.3.4'});
  for(const b of calls){assert.equal(b.destinationAddress,W);assert.equal(b.destinationNetwork,'base');assert.equal(b.purchaseCurrency,'USDC');assert.equal(b.paymentCurrency,'USD');assert.equal(b.paymentMethod,'GUEST_CHECKOUT_APPLE_PAY');
    for(const k of ['email','phoneNumber','phoneNumberVerifiedAt','smsVerificationId','emailVerificationId','agreementAcceptedAt'])assert.ok(!(k in b),k);}
});
test('amounts: operator cap env lowers the server max (and says so in bad_amount)',async()=>{
  const {a,calls}=mk(ok,env({KIPURSE_ONRAMP_MAX_USD:'1000'}));
  const [st,j]=await a.orderEmbedded(W,{amount:1001});assert.equal(st,400);assert.equal(j.max,1000);assert.equal(calls.length,0);
  assert.equal((await a.orderEmbedded(W,{amount:1000}))[0],200);
});
test('Coinbase weekly limit error (429 guest_transaction_limit): clear 中文 / English, no Coinbase English, no fake number, no money moved',async()=>{
  const raw="This transaction would exceed the user's weekly guest onramp transaction limit. user@example.com";
  const {a}=mk(()=>[429,{errorType:'guest_transaction_limit',errorMessage:raw}]);
  const [st,e]=await a.orderEmbedded(W,{amount:600});
  assert.equal(st,400);assert.equal(e.ok,false);assert.equal(e.error,'coinbase_guest_transaction_limit');assert.equal(e.noMoneyMoved,true);
  assert.match(e.message,/现在不能直接用 Apple Pay 买/);assert.match(e.message,/isn't available right now/);assert.match(e.message,/钱没有动/);assert.match(e.message,/No money moved/);assert.doesNotMatch(e.message,/7 天|7 days|次数|15|weekly/);
  assert.equal(e.message.includes('exceed the user'),false);assert.equal(e.message.includes('user@example.com'),false);
  assert.equal(/\$|美元|USD|\d{3,}/.test(e.message),false,'no invented dollar figure');
  assert.ok(!JSON.stringify(e).includes('FAKE'));
});
test('Coinbase lifetime count (guest_transaction_count): mapped, point to Coinbase-wallet transfer, no money moved',async()=>{
  const {a}=mk(()=>[429,{errorType:'guest_transaction_count',errorMessage:'raw english'}]);const [st,e]=await a.orderEmbedded(W,{amount:50});
  assert.equal(st,400);assert.equal(e.error,'coinbase_guest_transaction_count');assert.equal(e.noMoneyMoved,true);assert.match(e.message,/现在不能直接用 Apple Pay 买/);assert.match(e.message,/isn't available right now/);assert.doesNotMatch(e.message,/次数|15|guest purchases/);assert.match(e.message,/Coinbase 钱包转入/);assert.equal(e.message.includes('raw english'),false);
});
test('official daily limit errors (daily_transaction_limit_exceeded / daily_amount_limit_exceeded): honest 中文 / English, no invented figures, no Coinbase English, no money moved',async()=>{
  const types=['daily_transaction_limit_exceeded','daily_amount_limit_exceeded'];
  const msgs=[];
  for(const typ of types){
    const raw='This would exceed the daily transaction limit of 10. user@example.com';
    const {a}=mk(()=>[429,{errorType:typ,errorMessage:raw}]);const [st,e]=await a.orderEmbedded(W,{amount:50});
    assert.equal(st,400,typ);assert.equal(e.ok,false);assert.equal(e.error,'coinbase_'+typ);assert.equal(e.noMoneyMoved,true);
    assert.match(e.message,/今天/);assert.match(e.message,/daily buying limit/);assert.match(e.message,/钱没有动/);assert.match(e.message,/No money moved/);
    assert.match(e.message,/明天再试/);assert.match(e.message,/Try again tomorrow/);assert.match(e.message,/Coinbase 钱包转入/);assert.match(e.message,/Move in from Coinbase Wallet/);
    assert.equal(e.message.includes('daily transaction limit of 10'),false);assert.equal(e.message.includes('user@example.com'),false);
    assert.equal(/\d/.test(e.message),false,'no invented figure in '+typ);
    msgs.push(e.message);
  }
  assert.equal(msgs[0],msgs[1],'both official daily types share the same honest text');
});
test('guest_daily_transaction_count is an unofficial alias of the official daily-limit message',()=>{
  const official=coinbaseOnrampClientError(429,{errorType:'daily_transaction_limit_exceeded'}).message;
  const amount=coinbaseOnrampClientError(429,{errorType:'daily_amount_limit_exceeded'}).message;
  const alias=coinbaseOnrampClientError(429,{errorType:'guest_daily_transaction_count'}).message;
  assert.equal(official,amount);assert.equal(alias,official);
  assert.match(alias,/daily buying limit/);assert.match(alias,/今天/);assert.equal(/\d/.test(alias),false);
});
test('limit errors: every mapped message is 中文 / English with 钱没有动 / No money moved',()=>{
  for(const typ of ['guest_transaction_limit','guest_transaction_count','daily_transaction_limit_exceeded','daily_amount_limit_exceeded','guest_daily_transaction_count']){
    const e=coinbaseOnrampClientError(429,{errorType:typ});
    const [zh,en]=e.message.split(' / ');assert.ok(/[\u4e00-\u9fff]/.test(zh)&&/[A-Za-z]/.test(en),typ);assert.match(e.message,/钱没有动/);assert.match(e.message,/No money moved/);
  }
});
test('no hard-coded 500 cap left in the Apple Pay order path',()=>{
  const s=readFileSync(new URL('../src/v5/onramp.mjs',import.meta.url),'utf8');
  assert.equal(/a>500\b|max:500\b/.test(s),false);assert.match(s,/applePayLimits\(env\)/);
});
