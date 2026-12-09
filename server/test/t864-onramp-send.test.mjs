import test from 'node:test';import assert from 'node:assert/strict';
import * as OR from '../src/v5/onramp.mjs';
import {readFileSync} from 'node:fs';
test('t1421: buyUrl is sandbox hosted only: USDC on Base, no send-from-Coinbase-balance preselect', () => { assert.equal(typeof OR.buyUrl,'function'); const u=new URL(OR.buyUrl('T',{ref:'sandbox-kp-'+'ab'.repeat(12)})); assert.equal(u.origin+u.pathname,'https://pay.coinbase.com/buy/select-asset'); assert.equal(u.searchParams.get('defaultAsset'),'USDC'); assert.equal(u.searchParams.get('defaultNetwork'),'base'); assert.equal(u.searchParams.get('defaultPaymentMethod'),null); assert.equal(u.searchParams.get('defaultExperience'),null); });
test('t1401/t864: per-wallet session limiter (10 / 10 min), wallets independent', () => {
  let t=0;const hit=OR.sessionLimiter({now:()=>t});for(let i=0;i<10;i++)assert.ok(hit('0xA'));assert.ok(!hit('0xa'));assert.ok(hit('0xB'));t+=10*60e3+1;assert.ok(hit('0xA'));
});
test('t864/t1475: launcher: onramp status accepts read-grant phones; hosted session is 503 when off (no money moved)', () => {
  const src=readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  const line=src.split('\n').find(l=>l.includes("'/phone/onramp/session'"));
  assert.ok(line.includes('PS.checkRead'));assert.ok(line.includes('503'));assert.ok(line.includes('noMoneyMoved:true'));
  assert.ok(line.includes("hostedMode(ENV)==='off'"));assert.ok(line.includes("error:'hosted_disabled'"));assert.ok(line.includes('ONRAMP.session(w,'));assert.ok(line.includes('PGATE'));
  assert.ok(src.split('\n').find(l=>l.includes("'/phone/onramp/status'")).includes('PS.checkRead'));
  assert.ok(!src.split('\n').find(l=>l.includes("'/phone/onramp/applepay")).includes('checkRead'),'Apple Pay stays approver-only');
});
