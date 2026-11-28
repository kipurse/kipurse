import test from 'node:test';import assert from 'node:assert/strict';
import * as OR from '../src/v5/onramp.mjs';
import {readFileSync} from 'node:fs';
test('t1397: buyUrl / sessionLimiter (hosted Coinbase buy page) removed', () => { assert.equal(OR.buyUrl,undefined); assert.equal(OR.sessionLimiter,undefined); });
test('t864/t1388: launcher: onramp status accepts read-grant phones; the hosted session route is closed (503, no money moved) and never reaches Coinbase', () => {
  const src=readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  const line=src.split('\n').find(l=>l.includes("'/phone/onramp/session'"));
  assert.ok(line.includes('PS.checkRead'));assert.ok(line.includes('503'));assert.ok(line.includes('noMoneyMoved:true'));
  assert.ok(!line.includes('ONRAMP.session')&&!line.includes('PGATE')&&!line.includes('ONRLIM'));
  assert.ok(src.split('\n').find(l=>l.includes("'/phone/onramp/status'")).includes('PS.checkRead'));
  assert.ok(!src.split('\n').find(l=>l.includes("'/phone/onramp/applepay")).includes('checkRead'),'Apple Pay stays approver-only');
});
