// SPDX-License-Identifier: AGPL-3.0-only
// KIP-PQA decision 286: the engine hook. A held payment is retry_later (nothing sent, nothing claimed, the Idempotency-Key row is NOT stored),
// survives a process restart, and the SAME key pays exactly once after KeySet (0A#7 five layers untouched).
import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {cfgFor,mockChain,direct} from './helpers/v5-fixture.mjs';import {createEngineV5} from '../src/v5/engine.mjs';
import {createMemoryKV} from '../src/v5/store.mjs';import {createKeyChange} from '../src/v5/key-change.mjs';
const pays=s=>s.writes.filter(w=>w.fn==='payDirect').length;
const stored=(e,k)=>e.ledger.db.prepare(`SELECT response FROM idempotency WHERE idem_key=?`).get(k)?.response??null;
function rig(){const kv=createMemoryKV();const t={ms:Date.now()};const W='0x00000000000000000000000000000000000a11ce';
  const seat={k:{x:1n,y:2n}};
  // a key change already opened by the owner's phone session (state as begin() leaves it; no kind-6 entries needed for the engine path)
  kv.put('v55keychange:'+W,{status:'changing',startedAt:t.ms,deadline:t.ms+600e3,oldKey:{x:'0x1',y:'0x2'},newKey:{x:'0x3',y:'0x4'},pending:[],dropped:[]});
  const mkKC=()=>createKeyChange({kv,wallet:W,adapter:'0x0000000000000000000000000000000000000001',chainId:8453,seatKey:async()=>seat.k,trustEpoch:async()=>0n,nowS:async()=>Math.floor(t.ms/1000),now:()=>t.ms});
  const m=mockChain();const dir=mkdtempSync(join(tmpdir(),'kpqa-'));const seen=[];
  // simulate a phone-signed payment (kind 6 / 4) by forcing needsPhoneSig; seen[] records what the engine itself passed
  const mkE=KC=>{const cfg=cfgFor({keyChangeHold:a=>{seen.push(a);return KC.hold({...a,needsPhoneSig:true});}});return createEngineV5(cfg,{ledgerFile:join(dir,'l.sqlite'),client:m.client,agentDefault:'a1'});};
  return {kv,t,seat,mkKC,mkE,m,seen};}

test('held while changing: retry_later, nothing sent, not stored; restart; KeySet; same key pays once', async()=>{
  const R=rig();let KC=R.mkKC();let E=R.mkE(KC);const k='idem-kpqa-1';
  const r=await E.pay({agentId:'owner',request:direct('20000','kpqa-1'),idempotencyKey:k});
  assert.equal(r.state,'retry_later',JSON.stringify(r));assert.equal(r.reason,'key_change_in_progress');assert.equal(r.nothingPaid,true);
  assert.ok(r.retryAfterSec>0);assert.match(r.say_to_user,/正在换手机钥匙/);assert.equal(pays(R.m.s),0);assert.equal(stored(E,k),null,'transient: not the key\'s final answer');
  assert.equal(R.seen[0].needsPhoneSig,false,'a plain direct payment is not flagged by the engine itself');
  // restart: new KeyChange + new engine over the same KV / ledger file
  KC=R.mkKC();E=R.mkE(KC);
  assert.equal((await E.pay({agentId:'owner',request:direct('20000','kpqa-1'),idempotencyKey:k})).state,'retry_later','still held after restart');assert.equal(pays(R.m.s),0);
  R.seat.k={x:3n,y:4n};   // KeySet(newKey)
  const p=await E.pay({agentId:'owner',request:direct('20000','kpqa-1'),idempotencyKey:k});assert.equal(p.state,'paid',JSON.stringify(p));assert.equal(pays(R.m.s),1);
  const p2=await E.pay({agentId:'owner',request:direct('20000','kpqa-1'),idempotencyKey:k});assert.equal(p2.state,'paid');assert.equal(pays(R.m.s),1,'replayed, never paid twice');
  assert.equal(KC.status().status,'done');});

test('deadline passed without KeySet: not held any more, pays with the old key once', async()=>{
  const R=rig();const KC=R.mkKC();const E=R.mkE(KC);const k='idem-kpqa-2';
  assert.equal((await E.pay({agentId:'owner',request:direct('20000','kpqa-2'),idempotencyKey:k})).state,'retry_later');
  R.t.ms+=600e3;const p=await E.pay({agentId:'owner',request:direct('20000','kpqa-2'),idempotencyKey:k});assert.equal(p.state,'paid',JSON.stringify(p));assert.equal(pays(R.m.s),1);
  assert.equal(KC.status().status,'not_completed');assert.match(KC.status().message.zh,/换钥匙没完成/);});
