import test from 'node:test';import assert from 'node:assert/strict';
import * as OR from '../src/v5/onramp.mjs';
import {readFileSync} from 'node:fs';
test('t1397: buyUrl (hosted Coinbase buy page) stays removed', () => { assert.equal(OR.buyUrl,undefined); });
test('t1401/t864: per-wallet session limiter (10 / 10 min), wallets independent', () => {
  let t=0;const hit=OR.sessionLimiter({now:()=>t});for(let i=0;i<10;i++)assert.ok(hit('0xA'));assert.ok(!hit('0xa'));assert.ok(hit('0xB'));t+=10*60e3+1;assert.ok(hit('0xA'));
});
test('t864/t1388: launcher: onramp status accepts read-grant phones; the hosted session route is closed (503, no money moved) and never reaches Coinbase', () => {
  const src=readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  const line=src.split('\n').find(l=>l.includes("'/phone/onramp/session'"));
  assert.ok(line.includes('PS.checkRead'));assert.ok(line.includes('503'));assert.ok(line.includes('noMoneyMoved:true'));
  assert.ok(!line.includes('ONRAMP.session')&&!line.includes('PGATE')&&!line.includes('ONRLIM'));
  assert.ok(src.split('\n').find(l=>l.includes("'/phone/onramp/status'")).includes('PS.checkRead'));
  assert.ok(!src.split('\n').find(l=>l.includes("'/phone/onramp/applepay")).includes('checkRead'),'Apple Pay stays approver-only');
});
