// SPDX-License-Identifier: AGPL-3.0-only
// t1587 (decision 299): 0A#7 as BEHAVIOUR. The old guard test in t1158 matched source strings (it broke when withIdem got a 5th parameter in t1490).
// Layers asserted here by what they do: (1) the same Idempotency-Key replays the stored answer and pays once, a different request under that key is refused;
// (2) the same payee + same amount under a different key is held as a possible duplicate (t1280), nothing sent; (3) two simultaneous copies pay once (claim);
// (5) a repeated AI request with the same dedupe key returns the existing card (mandates dedupe). Layer 3 (deposit once per tx + log index) is covered by the ledger / deposit tests.
import test from 'node:test';import assert from 'node:assert/strict';import {engineFor,direct} from './helpers/v5-fixture.mjs';
let n=0;const idem=()=>'idem-t1587-'+(++n)+'-xxxx';
const fresh=()=>'0x'+[...crypto.getRandomValues(new Uint8Array(20))].map(b=>b.toString(16).padStart(2,'0')).join('');
const approveAll=M=>{for(const p of M.proposals())M.approve(p.id,()=>true);};
function world(){const e=engineFor();const M=e.engine.mandates;M.propose({items:[{kind:'agent_limits',agentId:'a1',daily:'5',monthly:'50'}]});approveAll(M);const P=fresh();M.remember(P,'Shop');return {e,P};}
const pay=(e,P,amount,ref,key)=>e.engine.pay({agentId:'a1',request:direct(amount,ref,P),idempotencyKey:key});

test('layer 1: same Idempotency-Key replays the stored answer and pays once; the same key with a different request is refused',async()=>{
  const {e,P}=world();const key=idem();const r1=await pay(e,P,'60000','o1',key);assert.equal(r1.state,'paid',JSON.stringify(r1));const w=e.s.writes.length;assert.ok(w>0);
  const r2=await pay(e,P,'60000','o1',key);assert.equal(r2.state,'paid');assert.equal(r2.purchaseKey,r1.purchaseKey);assert.equal(e.s.writes.length,w,'replay sent nothing');
  const r3=await pay(e,P,'70000','o1',key);assert.equal(r3.state,'rejected');assert.equal(r3.reason,'idempotency_key_reused_with_different_request');assert.equal(e.s.writes.length,w);
  const r4=await e.engine.pay({agentId:'a1',request:direct('60000','o1',P),idempotencyKey:'short'});assert.equal(r4.reason,'idempotency_key_required','a missing / malformed key is refused, never paid');assert.equal(e.s.writes.length,w);});
test('layer 2: same payee and same amount under a NEW key is held as a possible duplicate, nothing sent',async()=>{
  const {e,P}=world();const r1=await pay(e,P,'60000','o1',idem());assert.equal(r1.state,'paid');const w=e.s.writes.length;
  const r2=await pay(e,P,'60000','o2',idem());assert.equal(r2.state,'rejected');assert.equal(r2.reason,'POSSIBLE_DUPLICATE_PURCHASE');assert.equal(r2.nothingPaid,true);assert.equal(e.s.writes.length,w);});
test('layer 3/4: two simultaneous copies of one purchase under different keys pay exactly once (claim inside BEGIN IMMEDIATE)',async()=>{
  const {e,P}=world();const rs=await Promise.all([pay(e,P,'60000','o1',idem()),pay(e,P,'60000','o2',idem())]);
  assert.equal(rs.filter(r=>r.state==='paid').length,1,JSON.stringify(rs));assert.equal(rs.filter(r=>r.state==='rejected').length,1,JSON.stringify(rs));
  assert.equal(e.s.writes.length,1,'one on-chain write only');});
test('layer 5: the same AI request (same dedupe key) returns the existing pending card, no second request',()=>{
  const e=engineFor();const M=e.engine.mandates;const it=[{kind:'agent_limits',agentId:'a2',daily:'1',monthly:'10'}];
  const a=M.propose({items:it,by:'a2',dedupe:'same-card'});const b=M.propose({items:it,by:'a2',dedupe:'same-card'});
  assert.equal(b.id,a.id);assert.equal(b.idempotent,true);assert.equal(M.proposals().filter(p=>p.state==='pending').length,1);});
