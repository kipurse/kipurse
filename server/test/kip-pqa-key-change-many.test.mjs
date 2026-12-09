// SPDX-License-Identifier: AGPL-3.0-only
// decision 287 (t1577s7996, Claude #168): many trusts. No silent cap (hard cap 2000, overflow -> skipped too_many), pages + total,
// batched resign (same changeId, idempotent by id, resumable), nothing applied until all batches are in (or final), never half applied.
import test from 'node:test';import assert from 'node:assert/strict';
import {P256} from 'ox';import {getAddress,keccak256,toHex} from 'viem';
import {KIND,seatDigest,seatBody,seatWrapper,inlineTrustBlob,merchantIdOf,SEAT_V2_INDEX} from '../src/v5/seat-v2.mjs';
import {V55} from '../src/v5/suite-v55.mjs';import {createMemoryKV} from '../src/v5/store.mjs';
import {createKeyChange,decodeInlineBlob,KEY_CHANGE_TTL_MS,MAX_RESIGN_ITEMS,RESIGN_PAGE_MAX} from '../src/v5/key-change.mjs';

const W=getAddress('0x00000000000000000000000000000000000a11ce');const ADAPTER=getAddress(V55.adapter);const CHAIN=8453;const K=W.toLowerCase();
const OLD_SK='0x'+'11'.repeat(32),NEW_SK='0x'+'22'.repeat(32);   // test-only deterministic keys (not secrets)
const pubOf=sk=>{const p=P256.getPublicKey({privateKey:sk});return {x:p.x,y:p.y};};const OLD=pubOf(OLD_SK),NEW=pubOf(NEW_SK);
const NOW=1_800_000_000;
const payeeOf=i=>getAddress('0x'+(0x100000+i).toString(16).padStart(40,'0'));
function putTrust(kv,i){const name='shop'+i;const payee=payeeOf(i);
  const trust={merchant:merchantIdOf(name),name,payees:[payee],signers:[],single:1_000_000n+BigInt(i),daily:5_000_000n,expiry:BigInt(NOW+30*86400+i)};
  const nonce=keccak256(toHex('n'+i)),deadline=trust.expiry;
  const d=seatDigest(KIND.INLINE_TRUST,{wallet:W,adapter:ADAPTER,chainId:CHAIN,epoch:0n,trust,nonce,deadline});const g=P256.sign({payload:d.phoneDigest,privateKey:OLD_SK});
  const sig=seatWrapper({kind:KIND.INLINE_TRUST,body:seatBody(KIND.INLINE_TRUST,{trust,nonce,deadline}),r:g.r,s:g.s,ownerIndex:SEAT_V2_INDEX});
  kv.put('v55inline:'+K+':'+payee.toLowerCase(),{payee,blob:inlineTrustBlob({trust,nonce,deadline,sig,nowS:NOW}),merchant:trust.merchant,name,single:String(trust.single),daily:'5000000',expiry:String(trust.expiry),epoch:'0'});}
function world(n,{multicall=false}={}){
  const kv=createMemoryKV();for(let i=0;i<n;i++)putTrust(kv,i);
  const w={kv,seat:OLD,active:OLD,t:{ms:NOW*1000},reads:0,batched:0,epochOf:new Map()};
  w.mk=()=>createKeyChange({kv,wallet:W,adapter:ADAPTER,chainId:CHAIN,activeKey:()=>w.active,seatKey:async()=>w.seat,
    trustEpoch:async m=>{w.reads++;return w.epochOf.get(m.toLowerCase())??0n;},
    ...(multicall?{trustEpochs:async ms=>{w.batched++;return ms.map(m=>w.epochOf.get(m)??0n);}}:{}),
    nowS:async()=>Math.floor(w.t.ms/1000),now:()=>w.t.ms,
    keySetBlock:async({x})=>BigInt(x)===BigInt(OLD.x)?{block:1001,epoch:1}:BigInt(x)===BigInt(NEW.x)?{block:1002,epoch:2}:null});
  w.KC=w.mk();return w;}
async function moved(w){await w.KC.settle();w.seat=NEW;w.active=NEW;await w.KC.settle();}
const sigsOf=(items)=>items.map(i=>{const g=P256.sign({payload:i.phoneDigest,privateKey:NEW_SK});return {id:i.id,r:'0x'+g.r.toString(16),s:'0x'+g.s.toString(16)};});
async function allPages(w,limit=RESIGN_PAGE_MAX){const out=[];let first=null;
  for(let o=0;;o+=limit){const [c,b]=await w.KC.http({method:'GET',path:'/phone/keychange/items',query:{offset:String(o),limit:String(limit)},req:{},auth:()=>true});
    assert.equal(c,200);first??=b;assert.equal(b.listId,first.listId,'list never shifts between pages');assert.equal(b.total,first.total);out.push(...b.items);if(o+limit>=b.total)break;}
  return {first,items:out};}

test('500 trusts: all 500 offered (no 64 cap), pages of 500 max, one multicall-style batched read', async()=>{
  const w=world(500,{multicall:true});await moved(w);
  assert.equal(w.KC.state().status,'awaiting_resign');
  const {first,items}=await allPages(w,200);
  assert.equal(first.total,500);assert.equal(items.length,500);assert.equal(new Set(items.map(i=>i.id)).size,500);assert.equal(first.overLimit,0);
  assert.equal(first.skippedByReason.too_many,undefined);
  assert.ok(w.batched>=1&&w.reads===0,'epochs read in batches, not 500 single calls');
  const [,big]=await w.KC.http({method:'GET',path:'/phone/keychange/items',query:{offset:'0',limit:'5000'},req:{},auth:()=>true});
  assert.equal(big.items.length,RESIGN_PAGE_MAX,'a page is at most 500');});

test('2001 trusts: 2000 carried, 1 in skipped with reason too_many (shown, never silent)', async()=>{
  const w=world(2001);await moved(w);
  const {first,items}=await allPages(w);
  assert.equal(MAX_RESIGN_ITEMS,2000);assert.equal(first.total,2000);assert.equal(items.length,2000);assert.equal(first.overLimit,1);
  assert.equal(first.skippedByReason.too_many,1);assert.equal(first.skipped.filter(s=>s.reason==='too_many').length,1);
  const all=new Set([...items.map(i=>i.id),...first.skipped.filter(s=>s.reason==='too_many').map(s=>s.id)]);assert.equal(all.size,2001,'every trust is either offered or listed as too_many');});

test('batched resign: same changeId, nothing applied until the last batch; interrupted + resumed; idempotent re-send', async()=>{
  const w=world(500);await moved(w);const {first,items}=await allPages(w);const cid=first.changeId;assert.ok(cid);
  const sigs=sigsOf(items);const before=w.kv.get('v55inline:'+K+':'+payeeOf(0).toLowerCase()).blob;
  const r1=await w.KC.resign({changeId:cid,sigs:sigs.slice(0,200)});assert.equal(r1.complete,false);assert.equal(r1.received,200);assert.equal(r1.missing,300);
  assert.equal(w.kv.get('v55inline:'+K+':'+payeeOf(0).toLowerCase()).blob,before,'not applied after batch 1 (no half apply)');
  assert.equal((await w.KC.hold({needsPhoneSig:true}))?.state,'retry_later','payments still held while batches come in');
  // interruption: a fresh process (restart) resumes; batch 1 re-sent (idempotent), then the rest
  const KC2=w.mk();const r1b=await KC2.resign({changeId:cid,sigs:sigs.slice(0,200)});assert.equal(r1b.received,200,'re-sent batch counted once');
  await assert.rejects(KC2.resign({changeId:'0xdeadbeef',sigs:sigs.slice(200,300)}),e=>e.code==='change_mismatch');
  const r2=await KC2.resign({changeId:cid,sigs:sigs.slice(200,400),dropped:[items[499].id]});assert.equal(r2.complete,false);assert.equal(r2.missing,99);
  assert.equal(w.kv.get('v55inline:'+K+':'+payeeOf(0).toLowerCase()).blob,before);
  const r3=await KC2.resign({changeId:cid,sigs:sigs.slice(400,499)});assert.equal(r3.complete,true);assert.equal(r3.status,'done');assert.equal(r3.kept,499);assert.equal(r3.dropped,1);
  const nb=decodeInlineBlob(w.kv.get('v55inline:'+K+':'+payeeOf(0).toLowerCase()).blob);
  assert.ok(P256.verify({payload:items.find(i=>i.payee===payeeOf(0)).phoneDigest,publicKey:{prefix:4,...NEW},signature:{r:nb.r,s:nb.s}}),'applied under the new key');
  assert.equal(w.kv.get('v55inline:'+K+':'+items[499].payee.toLowerCase()),undefined,'the unticked one is removed');
  const again=await KC2.resign({changeId:cid,sigs:sigs.slice(400,499)});assert.equal(again.already,true,'re-send after done = ok, nothing changes');
  assert.equal(await KC2.hold({needsPhoneSig:true}),null,'released');});

test('a bad signature in a batch refuses that whole batch; nothing from it is stored', async()=>{
  const w=world(50);await moved(w);const {first,items}=await allPages(w);const sigs=sigsOf(items);
  const bad=[...sigs.slice(0,10)];bad[3]={...bad[3],s:'0x'+(BigInt(bad[3].s)^1n).toString(16)};
  await assert.rejects(w.KC.resign({changeId:first.changeId,sigs:bad}),e=>e.code==='resign_refused'&&e.refused.length===1&&e.refused[0].reason==='bad_signature');
  assert.equal((w.KC.state().pending??[]).length,0,'nothing stored from the refused batch');
  await assert.rejects(w.KC.resign({changeId:first.changeId,sigs:[{id:'k6:0xnope:0x1',r:'0x1',s:'0x1'}]}),e=>e.refused[0].reason==='not_offered');});

test('an item untrusted on chain between list and resign is refused (re-evaluated NOW, never revived)', async()=>{
  const w=world(20);await moved(w);const {first,items}=await allPages(w);const sigs=sigsOf(items);
  w.epochOf.set(items[5].merchant.toLowerCase(),1n);   // owner untrusted it meanwhile
  await assert.rejects(w.KC.resign({changeId:first.changeId,sigs:sigs.slice(0,10)}),e=>e.refused.some(r=>r.id===items[5].id&&r.reason==='changed'));});

test('owner taps 完成 (final) before all are in: the signed ones are applied, the rest are reported as not carried', async()=>{
  const w=world(30);await moved(w);const {first,items}=await allPages(w);const sigs=sigsOf(items);
  await w.KC.resign({changeId:first.changeId,sigs:sigs.slice(0,10)});
  const r=await w.KC.resign({changeId:first.changeId,sigs:sigs.slice(10,20),final:true});assert.equal(r.status,'done');assert.equal(r.kept,20);assert.equal(r.notCarried,10);});

test('build 130 client (no changeId): one shot, every item must be signed or dropped, as before', async()=>{
  const w=world(5);await moved(w);const L=await w.KC.list();assert.equal(L.items.length,5);
  await assert.rejects(w.KC.resign({sigs:sigsOf(L.items.slice(0,4))}),e=>e.refused.some(r=>r.reason==='missing_signature'));
  assert.equal((w.KC.state().pending??[]).length,0);
  const r=await w.KC.resign({sigs:sigsOf(L.items)});assert.equal(r.status,'done');assert.equal(r.kept,5);});

test('the 10-minute hold still starts at KeySet detection and is never extended by batches', async()=>{
  const w=world(30);await moved(w);const d0=w.KC.state().deadline;assert.equal(d0,w.t.ms+KEY_CHANGE_TTL_MS);
  const {first,items}=await allPages(w);w.t.ms+=5*60e3;await w.KC.resign({changeId:first.changeId,sigs:sigsOf(items.slice(0,10))});
  assert.equal(w.KC.state().deadline,d0,'deadline unchanged');w.t.ms+=6*60e3;
  assert.equal(await w.KC.hold({needsPhoneSig:true}),null,'not held after 10 minutes');assert.equal(w.KC.status().status,'resign_late');
  const r=await w.KC.resign({changeId:first.changeId,sigs:sigsOf(items.slice(10))});assert.equal(r.status,'done','late re-confirm still works');});

test('t1577b: two syncs at once / a repeated KeySet notice never register the same change twice (same changeId, batches and deadline kept)', async()=>{
  const w=world(300);await w.KC.settle();w.seat=NEW;w.active=NEW;
  await Promise.all([w.KC.settle(),w.KC.settle(),w.KC.sync(),w.KC.http({method:'GET',path:'/phone/keychange/items',query:{offset:'0',limit:'200'},req:{},auth:()=>true})]);
  const s0=w.KC.state();assert.equal(s0.status,'awaiting_resign');const {first,items}=await allPages(w,200);assert.equal(first.changeId,s0.changeId);
  const r=await w.KC.resign({changeId:s0.changeId,sigs:sigsOf(items).slice(0,100)});assert.equal(r.received,100);
  w.t.ms+=60_000;
  const again=await w.KC.onKeySet({oldKey:OLD,newKey:NEW});
  const s1=w.KC.state();assert.equal(s1.changeId,s0.changeId,'same changeId');assert.equal(s1.deadline,s0.deadline,'deadline not reset');assert.equal((s1.pending??[]).length,100,'received batches kept');assert.equal(again.changeId,s0.changeId);
  const KC2=w.mk();await Promise.all([KC2.settle(),KC2.settle()]);assert.equal(KC2.state().changeId,s0.changeId,'a restart does not re-register either');});

test('t1577c (Claude #170): at final the unsigned ones are NOT carried: removed, never paid with the old blob; the signed ones carry the new blob', async()=>{
  const w=world(30);await moved(w);const {first,items}=await allPages(w);const sigs=sigsOf(items);
  const r=await w.KC.resign({changeId:first.changeId,sigs:sigs.slice(0,20),final:true});assert.equal(r.status,'done');assert.equal(r.kept,20);assert.equal(r.notCarried,10);
  const signed=new Set(items.slice(0,20).map(i=>i.payee.toLowerCase()));
  for(const it of items){const k='v55inline:'+K+':'+it.payee.toLowerCase();const e=w.kv.get(k);
    if(signed.has(it.payee.toLowerCase())){assert.ok(e?.blob,'signed one kept');const d=decodeInlineBlob(e.blob);assert.ok(e.rekeyedAt,'re-keyed');}
    else{assert.equal(e,undefined,'not carried -> removed (old blob never used)');assert.equal(await w.KC.blobFor(it.payee,e),e);}}
  assert.equal(w.KC.state().notCarried.length,10);});

test('t1577c: the one over the 2000 cap is removed at done (shown as too_many, never paid with the old blob)', async()=>{
  const w=world(2001);await moved(w);const {first,items}=await allPages(w);const over=first.skipped.find(s=>s.reason==='too_many');assert.ok(over?.payee);
  const sigs=sigsOf(items);let r;for(let i=0;i<sigs.length;i+=500)r=await w.KC.resign({changeId:first.changeId,sigs:sigs.slice(i,i+500)});
  assert.equal(r.status,'done');assert.equal(r.kept,2000);assert.equal(r.overLimit,1);
  assert.equal(w.kv.get('v55inline:'+K+':'+over.payee.toLowerCase()),undefined,'over-the-limit trust removed');
  assert.ok(w.kv.get('v55inline:'+K+':'+items[0].payee.toLowerCase())?.rekeyedAt,'carried ones re-keyed');});
