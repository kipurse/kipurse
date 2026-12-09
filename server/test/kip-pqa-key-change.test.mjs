// SPDX-License-Identifier: AGPL-3.0-only
// KIP-PQA decision 286 plan A: keep the owner's kind-6 trusts when Face ID moves to a new phone key.
// Claude #155 / #156 / #158 conditions are tested here (no extend, no revive, owner-session only, hard deadline, rate limit, restart-while-held).
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {P256} from 'ox';import {getAddress,keccak256,toHex} from 'viem';
import {KIND,seatDigest,seatBody,seatWrapper,inlineTrustBlob,merchantIdOf,SEAT_V2_INDEX,encodeGrantV55} from '../src/v5/seat-v2.mjs';
import {V55} from '../src/v5/suite-v55.mjs';import {createMemoryKV} from '../src/v5/store.mjs';
import {createKeyChange,decodeGrantBytes,decodeInlineBlob,evaluateInline,resignedBlob,needsPhoneSig,KEY_CHANGE_TTL_MS,MAX_STARTS_PER_HOUR} from '../src/v5/key-change.mjs';

const W=getAddress('0x00000000000000000000000000000000000a11ce');const ADAPTER=getAddress(V55.adapter);const CHAIN=8453;
const PAYEE=getAddress('0x000000000000000000000000000000000000beef');const SIGNER=getAddress('0x0000000000000000000000000000000000005157');
// test-only deterministic P-256 keys (not secrets)
const OLD_SK='0x'+'11'.repeat(32),NEW_SK='0x'+'22'.repeat(32),OTHER_SK='0x'+'33'.repeat(32);
const pubOf=sk=>{const p=P256.getPublicKey({privateKey:sk});return {x:p.x,y:p.y};};
const OLD=pubOf(OLD_SK),NEW=pubOf(NEW_SK),OTHER=pubOf(OTHER_SK);
const sign=(sk,d)=>P256.sign({payload:d,privateKey:sk});
const NOW=1_800_000_000;
function mkTrust({name='testshop',signers=[],expiry=BigInt(NOW+30*86400),single=1_000_000n,daily=5_000_000n}={}){
  return {merchant:merchantIdOf(name),name,payees:[PAYEE],signers,single,daily,expiry};}
function mkBlob({sk=OLD_SK,trust=mkTrust(),epoch=0n,nonce=keccak256(toHex('n1')),deadline=trust.expiry}={}){
  const d=seatDigest(KIND.INLINE_TRUST,{wallet:W,adapter:ADAPTER,chainId:CHAIN,epoch,trust,nonce,deadline});const g=sign(sk,d.phoneDigest);
  const sig=seatWrapper({kind:KIND.INLINE_TRUST,body:seatBody(KIND.INLINE_TRUST,{trust,nonce,deadline}),r:g.r,s:g.s,ownerIndex:SEAT_V2_INDEX});
  return {blob:inlineTrustBlob({trust,nonce,deadline,sig,nowS:NOW}),digest:d,trust,nonce,deadline};}
function world({entries,epoch=0n,denied=new Set(),seat=OLD,kv=createMemoryKV(),clock}){
  const w={seat,epoch,denied,kv,t:clock??{ms:NOW*1000}};
  for(const e of entries??[])kv.put('v55inline:'+W.toLowerCase()+':'+PAYEE.toLowerCase(),e);
  w.ep=new Map([[OLD.x,1],[NEW.x,2],[OTHER.x,3]]);   // KeySet epoch of each key (Claude #164)
  w.active=seat;w.mk=()=>createKeyChange({kv,wallet:W,adapter:ADAPTER,chainId:CHAIN,activeKey:()=>w.active,
    keySetBlock:async({x})=>{const e=[...w.ep].find(([k])=>BigInt(k)===BigInt(x));if(w.epochDown)throw new Error('rpc down');return e?{block:1000+e[1],epoch:e[1]}:null;},seatKey:async()=>w.seat,trustEpoch:async()=>w.epoch,
    deniedSigner:async a=>w.denied.has(a.toLowerCase()),nowS:async()=>Math.floor(w.t.ms/1000),now:()=>w.t.ms});
  w.KC=w.mk();return w;}
const entryOf=b=>({payee:PAYEE,blob:b.blob,merchant:b.trust.merchant,name:b.trust.name,single:String(b.trust.single),daily:String(b.trust.daily),expiry:String(b.trust.expiry),epoch:'0'});
const resign=(items,sk=NEW_SK)=>items.map(i=>{const g=sign(sk,i.phoneDigest);return {id:i.id,r:'0x'+g.r.toString(16),s:'0x'+g.s.toString(16)};});
const K=W.toLowerCase();const INL='v55inline:'+K+':'+PAYEE.toLowerCase();

test('list offers the live trust; the item is derived from the blob, struct unchanged', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});const L=await w.KC.list();
  assert.equal(L.items.length,1);assert.equal(L.skipped.length,0);const it=L.items[0];
  assert.equal(it.expiry,String(b.trust.expiry));assert.equal(it.deadline,String(b.deadline));assert.equal(it.nonce,b.nonce);
  assert.equal(it.phoneDigest,b.digest.phoneDigest,'new key signs the SAME digest (key-independent)');});

test('full change: begin -> held -> KeySet(new) -> new blob, same struct; paid path no longer held', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});const L=await w.KC.list();
  const r=await w.KC.begin({x:NEW.x,y:NEW.y,sigs:resign(L.items)});assert.equal(r.kept,1);
  const e=w.kv.get(INL);
  assert.equal((await w.KC.blobFor(PAYEE,e)).blob,b.blob,'before setKey lands: old blob');
  const h=await w.KC.hold({needsPhoneSig:true,idempotencyKey:'idem-1'});assert.equal(h.state,'retry_later');assert.equal(h.nothingPaid,true);
  assert.ok(h.retryAfterSec>0&&h.retryAfter===h.retryAfterSec);assert.match(h.say_to_user,/正在换手机钥匙，几分钟后会自动继续/);
  assert.equal(await w.KC.hold({needsPhoneSig:false}),null,'payments without a phone signature are never held');
  w.seat=NEW;   // setKey landed (KeySet)
  const nb=(await w.KC.blobFor(PAYEE,e)).blob;assert.notEqual(nb,b.blob);
  assert.equal(await w.KC.hold({needsPhoneSig:true,idempotencyKey:'idem-1'}),null,'after KeySet the same key goes through');
  assert.equal(w.KC.status().status,'done');assert.equal(w.kv.get(INL).blob,nb);assert.equal(w.KC.held().length,0);
  const o=decodeInlineBlob(b.blob),n=decodeInlineBlob(nb);
  for(const f of ['merchant','name','single','daily','expiry'])assert.equal(String(n.trust[f]),String(o.trust[f]));
  assert.deepEqual(n.trust.payees,o.trust.payees);assert.deepEqual(n.trust.signers,o.trust.signers);assert.equal(n.nonce,o.nonce);assert.equal(n.deadline,o.deadline);
  assert.ok(P256.verify({payload:b.digest.phoneDigest,publicKey:{prefix:4,...NEW},signature:{r:n.r,s:n.s}}));
  // a second change is now evaluated under the NEW key (chain of changes works)
  const L2=await w.KC.list();assert.equal(L2.items.length,1);});

test('no extend: a new-key signature over a longer expiry / other nonce is refused', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});const L=await w.KC.list();const it=L.items[0];
  const longer=seatDigest(KIND.INLINE_TRUST,{wallet:W,adapter:ADAPTER,chainId:CHAIN,epoch:0n,trust:{...b.trust,expiry:b.trust.expiry+86400n*365n},nonce:b.nonce,deadline:b.deadline+86400n*365n});
  const g=sign(NEW_SK,longer.phoneDigest);
  await assert.rejects(w.KC.begin({x:NEW.x,y:NEW.y,sigs:[{id:it.id,r:g.r,s:g.s}]}),e=>e.code==='resign_refused'&&e.refused[0].reason==='bad_signature');
  const other=seatDigest(KIND.INLINE_TRUST,{wallet:W,adapter:ADAPTER,chainId:CHAIN,epoch:0n,trust:b.trust,nonce:keccak256(toHex('n2')),deadline:b.deadline});
  const g2=sign(NEW_SK,other.phoneDigest);assert.equal(resignedBlob({item:it,r:g2.r,s:g2.s,newKey:NEW,nowS:NOW}).ok,false);
  assert.equal(w.KC.state(),null,'nothing opened');});

test('no revive: cancelled (epoch moved), expired, denied signer, wrong old key, Face ID off are never re-signed', async()=>{
  const b=mkBlob();
  {const w=world({entries:[entryOf(b)],epoch:1n});const L=await w.KC.list();assert.equal(L.items.length,0);assert.equal(L.skipped[0].reason,'epoch_moved');
    const g=sign(NEW_SK,b.digest.phoneDigest);
    await assert.rejects(w.KC.begin({x:NEW.x,y:NEW.y,sigs:[{id:'k6:'+PAYEE.toLowerCase()+':'+b.nonce,r:g.r,s:g.s}]}),e=>e.code==='resign_refused'&&e.refused[0].reason==='not_offered');}
  {const short=mkBlob({trust:mkTrust({expiry:BigInt(NOW+30)})});const w=world({entries:[entryOf(short)]});const L=await w.KC.list();assert.equal(L.items.length,0);assert.equal(L.skipped[0].reason,'expired');}
  // kind 6 carries no signers (checkInlineTrust); the deny-list check in evaluateInline covers any future signer-bearing kind
  assert.throws(()=>mkBlob({trust:mkTrust({signers:[SIGNER]})}),e=>e.code==='inline_trust_payees');
  {const w=world({entries:[entryOf(b)],seat:OTHER});assert.equal((await w.KC.list()).skipped[0].reason,'old_signature_invalid');}
  {const w=world({entries:[entryOf(b)],seat:{x:0n,y:0n}});assert.equal((await w.KC.list()).skipped[0].reason,'no_old_key');}
  assert.equal(evaluateInline({stored:{...entryOf(b),payee:SIGNER},oldKey:OLD,chain:{epoch:0n,nowS:NOW},wallet:W,adapter:ADAPTER,chainId:CHAIN}).reason,'payee_mismatch');});

test('unticked trusts are dropped on KeySet; begin refuses same key, missing signature, busy', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});const L=await w.KC.list();
  await assert.rejects(w.KC.begin({x:OLD.x,y:OLD.y,sigs:[]}),e=>e.code==='same_key');
  await assert.rejects(w.KC.begin({x:NEW.x,y:NEW.y,sigs:[]}),e=>e.code==='resign_refused'&&e.refused[0].reason==='missing_signature');
  await w.KC.begin({x:NEW.x,y:NEW.y,dropped:[L.items[0].id]});
  await assert.rejects(w.KC.begin({x:NEW.x,y:NEW.y,dropped:[L.items[0].id]}),e=>e.code==='key_change_busy','no renewal while open');
  w.seat=NEW;await w.KC.settle();assert.ok(!w.kv.get(INL),'unticked trust removed');});

test('hard 10-minute deadline (stored, checked on read): old blob stays, "not finished" message; late KeySet still promoted', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});const L=await w.KC.list();await w.KC.begin({x:NEW.x,y:NEW.y,sigs:resign(L.items)});
  assert.equal(w.KC.state().deadline,w.t.ms+KEY_CHANGE_TTL_MS);
  w.t.ms+=KEY_CHANGE_TTL_MS;   // no timer: a fresh instance (restarted process) reads the stored deadline
  const KC2=w.mk();assert.equal(await KC2.hold({needsPhoneSig:true,idempotencyKey:'x'}),null,'not held after the deadline');
  const st=KC2.status();assert.equal(st.status,'not_completed');assert.equal(st.message.zh,'换钥匙没完成，已继续用原来的钥匙。');
  assert.equal((await KC2.blobFor(PAYEE,w.kv.get(INL))).blob,b.blob,'old key still in use -> old blob');
  w.seat=NEW;assert.notEqual((await KC2.blobFor(PAYEE,w.kv.get(INL))).blob,b.blob,'a late setKey never makes payments fail');
  await KC2.settle();assert.equal(KC2.status().status,'done');assert.notEqual(w.kv.get(INL).blob,b.blob);});

test('restart while held: state is on disk; still held after restart; pays once the key lands', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});const L=await w.KC.list();await w.KC.begin({x:NEW.x,y:NEW.y,sigs:resign(L.items)});
  assert.equal((await w.KC.hold({needsPhoneSig:true,idempotencyKey:'idem-r'})).state,'retry_later');
  const KC2=w.mk();   // process restart over the same KV
  assert.equal((await KC2.hold({needsPhoneSig:true,idempotencyKey:'idem-r'})).state,'retry_later');assert.equal(KC2.held().length,1);
  w.seat=NEW;assert.equal(await KC2.hold({needsPhoneSig:true,idempotencyKey:'idem-r'}),null);assert.equal(KC2.status().status,'done');});

test('at most 3 starts per hour per wallet (no unlimited renewals)', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});
  for(let i=0;i<MAX_STARTS_PER_HOUR;i++){await w.KC.begin({x:NEW.x,y:NEW.y,dropped:['k6:'+PAYEE.toLowerCase()+':'+b.nonce]});w.KC.cancel();w.t.ms+=1000;}
  await assert.rejects(w.KC.begin({x:NEW.x,y:NEW.y,dropped:[]}),e=>e.code==='key_change_rate_limited');
  w.t.ms+=3600e3;await w.KC.begin({x:NEW.x,y:NEW.y,dropped:['k6:'+PAYEE.toLowerCase()+':'+b.nonce]});assert.equal(w.KC.status().status,'changing');});

test('HTTP: only this tenant\'s own phone session may open a key change (no session / other tenant -> 401)', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});
  const sessA=new Set(['tokA']),sessB=new Set(['tokB']);const PSA=q=>sessA.has(q?.headers?.authorization);   // tenant A's PS.check
  const call=(path,method,tok,body)=>w.KC.http({method,path,body,req:{headers:tok?{authorization:tok}:{}},auth:PSA});
  for(const [p,m] of [['/phone/keychange/begin','POST'],['/phone/keychange/items','GET'],['/phone/keychange/status','GET'],['/phone/keychange/cancel','POST']]){
    assert.equal((await call(p,m,null,{x:NEW.x,y:NEW.y}))[0],401,'no session '+p);
    assert.equal((await call(p,m,[...sessB][0],{x:NEW.x,y:NEW.y}))[0],401,'other tenant '+p);}
  assert.equal(w.KC.state(),null,'nothing opened by an outsider');
  assert.equal((await w.KC.http({method:'POST',path:'/phone/keychange/begin',body:{},req:{},auth:undefined}))[0],401,'no auth hook = refuse');
  const [st,items]=await call('/phone/keychange/items','GET','tokA');assert.equal(st,200);
  const [s2,o2]=await call('/phone/keychange/begin','POST','tokA',{x:'0x'+NEW.x.toString(16),y:'0x'+NEW.y.toString(16),sigs:resign(items.items)});assert.equal(s2,200,JSON.stringify(o2));
  assert.equal((await call('/phone/keychange/begin','POST','tokA',{x:NEW.x,y:NEW.y}))[0],409,'busy');
  assert.equal(await w.KC.http({method:'GET',path:'/phone/enroll',req:{},auth:PSA}),null,'other paths untouched');});

test('needsPhoneSig: kind 6 route, KPTR, kind 5 grant, Face ID approval', ()=>{
  assert.equal(needsPhoneSig({route:{inline:'0x4b505452'}}),true);assert.equal(needsPhoneSig({ownerApproval:{signature:'0x4b505452aa'}}),true);
  assert.equal(needsPhoneSig({signedOrder:{grant:'0x01'}}),true);assert.equal(needsPhoneSig({ownerAsk:true,ownerApproval:{signature:'0x01'}}),true);
  assert.equal(needsPhoneSig({route:{}}),false);});

// Shared digest fixture (Claude #155): the server writes it, the App's Swift test reads the same file and must recompute the same digests.
test('write shared digest fixture for the App', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});const it=(await w.KC.list()).items[0];const g=sign(NEW_SK,it.phoneDigest);
  const rb=resignedBlob({item:it,r:g.r,s:g.s,newKey:NEW,nowS:NOW});assert.ok(rb.ok);
  const fx={note:'KIP-PQA plan A fixture; test-only keys',wallet:W,adapter:ADAPTER,chainId:CHAIN,epoch:'0',nowS:NOW,
    trust:{merchant:b.trust.merchant,name:b.trust.name,payees:b.trust.payees,signers:b.trust.signers,single:String(b.trust.single),daily:String(b.trust.daily),expiry:String(b.trust.expiry)},
    nonce:b.nonce,deadline:String(b.deadline),ownerDigest:b.digest.ownerDigest,phoneDigest:b.digest.phoneDigest,
    oldKey:{x:toHex(OLD.x,{size:32}),y:toHex(OLD.y,{size:32})},newKey:{x:toHex(NEW.x,{size:32}),y:toHex(NEW.y,{size:32})},
    oldBlob:b.blob,item:{id:it.id,phoneDigest:it.phoneDigest},newSig:{r:toHex(g.r,{size:32}),s:toHex(g.s,{size:32})},newBlob:rb.blob};
  // App 130: the full re-confirm list (kind 6 + kind 5) exactly as GET /phone/keychange/items returns it, plus the NEW key's signatures
  {const gg=mkGrant({name:'signer-shop.example'});putGrant(w.kv,gg);const L=(await w.KC.list()).items;fx.items=L;fx.listAdapter=(await w.KC.list()).adapter;fx.itemSigs=L.map(i=>{const z=sign(NEW_SK,i.phoneDigest);return {id:i.id,r:toHex(z.r,{size:32}),s:toHex(z.s,{size:32})};});
   const r=await w.KC.begin({x:NEW.x,y:NEW.y,sigs:fx.itemSigs});assert.equal(r.kept,2,'server accepts exactly these signatures');}
  const f=new URL('./fixtures/kip-pqa-keychange-vectors.json',import.meta.url);
  const prev=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):null;
  if(prev)assert.equal(prev.phoneDigest,fx.phoneDigest,'fixture digest is stable');
  fs.writeFileSync(f,JSON.stringify(fx,null,2)+'\n');});

// ---- kind 5: signed-merchant (signer) trusts in the v54grant store (exampleshop-style) ----
function mkGrant({sk=OLD_SK,epoch=0n,ownerIndex=SEAT_V2_INDEX,name='shop.example',signers=[SIGNER],expiry=BigInt(NOW+90*86400),nonce=keccak256(toHex('g1'))}={}){
  const grant={merchant:merchantIdOf(name),name,signers,single:2_000_000n,daily:10_000_000n,expiry};const deadline=expiry;
  const d=seatDigest(KIND.SIGNER_TRUST,{wallet:W,adapter:ADAPTER,chainId:CHAIN,epoch,grant,nonce,deadline});const g=sign(sk,d.phoneDigest);
  const sig=seatWrapper({kind:KIND.SIGNER_TRUST,body:seatBody(KIND.SIGNER_TRUST,{grant,nonce,deadline}),r:g.r,s:g.s,ownerIndex});
  return {grant,bytes:encodeGrantV55({grant,nonce,deadline,sig}),digest:d,nonce};}
const GK=m=>'v54grant:'+K+':'+String(m).toLowerCase();
function putGrant(kv,g){kv.put(GK(g.grant.merchant),JSON.stringify({wallet:W,merchant:g.grant.merchant,name:g.grant.name,signers:g.grant.signers,single:String(g.grant.single),daily:String(g.grant.daily),expiry:Number(g.grant.expiry),grant:g.bytes,at:1}));
  kv.put('v54grant-s:'+K+':'+SIGNER.toLowerCase(),g.grant.merchant);}

test('kind 5: signer trust re-signed with the same struct; grantFor follows the live key; promoted on KeySet', async()=>{
  const g=mkGrant();const w=world({});putGrant(w.kv,g);const L=await w.KC.list();const it=L.items.find(i=>i.kind===KIND.SIGNER_TRUST);
  assert.ok(it,'offered');assert.equal(it.phoneDigest,g.digest.phoneDigest);
  await w.KC.begin({x:NEW.x,y:NEW.y,sigs:resign([it])});
  assert.equal(await w.KC.grantFor(g.grant.merchant,g.bytes),g.bytes,'before KeySet: old grant');
  w.seat=NEW;const nb=await w.KC.grantFor(g.grant.merchant,g.bytes);assert.notEqual(nb,g.bytes);
  await w.KC.settle();assert.equal(JSON.parse(w.kv.get(GK(g.grant.merchant))).grant,nb);
  const o=decodeGrantBytes(g.bytes),n=decodeGrantBytes(nb);
  for(const f of ['merchant','name','single','daily','expiry'])assert.equal(String(n.grant[f]),String(o.grant[f]));
  assert.deepEqual(n.grant.signers,o.grant.signers);assert.equal(n.nonce,o.nonce);assert.equal(n.deadline,o.deadline);
  assert.ok(P256.verify({payload:g.digest.phoneDigest,publicKey:{prefix:4,...NEW},signature:{r:n.r,s:n.s}}));});

test('kind 5 no revive: denied signer, epoch moved, Base-Account-signed (not phone) are not offered; unticked grant is removed', async()=>{
  {const g=mkGrant();const w=world({denied:new Set([SIGNER.toLowerCase()])});putGrant(w.kv,g);const L=await w.KC.list();assert.equal(L.items.length,0);assert.equal(L.skipped[0].reason,'signer_denied');}
  {const g=mkGrant();const w=world({epoch:2n});putGrant(w.kv,g);assert.equal((await w.KC.list()).skipped[0].reason,'old_signature_invalid');}
  {const g=mkGrant({ownerIndex:0});const w=world({});putGrant(w.kv,g);assert.equal((await w.KC.list()).skipped[0].reason,'not_phone_signed');}
  {const g=mkGrant({expiry:BigInt(NOW+30)});const w=world({});putGrant(w.kv,g);assert.equal((await w.KC.list()).skipped[0].reason,'expired');}
  {const g=mkGrant();const w=world({});putGrant(w.kv,g);const it=(await w.KC.list()).items[0];await w.KC.begin({x:NEW.x,y:NEW.y,dropped:[it.id]});w.seat=NEW;await w.KC.settle();
   assert.ok(!w.kv.get(GK(g.grant.merchant)),'grant removed');assert.ok(!w.kv.get('v54grant-s:'+K+':'+SIGNER.toLowerCase()),'signer index removed');}});

// ---- Claude #159 (B): the OLD phone is gone; a brand-new phone is enrolled (setKey) first, then re-signs with its own new-key session ----
async function moved(w){await w.KC.status();await w.KC.settle();   // first sight records the current key
  w.seat=NEW;w.active=NEW;}                                         // KeySet landed + /phone/enroll/confirm moved the phone record
test('B: after KeySet the server holds phone-signed payments and offers the old trusts (checked under the OLD key) to the new phone', async()=>{
  const b=mkBlob(),g=mkGrant();const w=world({entries:[entryOf(b)]});putGrant(w.kv,g);await moved(w);
  const h=await w.KC.hold({needsPhoneSig:true,idempotencyKey:'b-1'});assert.equal(h?.state,'retry_later');assert.equal(h.reason,'key_change_in_progress');
  assert.equal(w.KC.state().status,'awaiting_resign');assert.equal(w.KC.state().deadline,w.t.ms+KEY_CHANGE_TTL_MS);
  const L=await w.KC.list();assert.equal(L.items.length,2,'kind 6 + kind 5 offered');
  await assert.rejects(w.KC.begin({x:OTHER.x,y:OTHER.y}),e=>e.code==='key_change_busy');
  // restart while held
  const KC2=w.mk();assert.equal((await KC2.hold({needsPhoneSig:true,idempotencyKey:'b-1'}))?.state,'retry_later');
  await assert.rejects(KC2.resign({sigs:resign(L.items,OTHER_SK)}),e=>e.code==='resign_refused'&&e.refused.every(r=>r.reason==='bad_signature'));
  const r=await KC2.resign({sigs:resign(L.items)});assert.equal(r.kept,2);assert.equal(KC2.status().status,'done');
  assert.equal(await KC2.hold({needsPhoneSig:true,idempotencyKey:'b-1'}),null,'released');
  const n6=decodeInlineBlob(w.kv.get(INL).blob),n5=decodeGrantBytes(JSON.parse(w.kv.get(GK(g.grant.merchant))).grant);
  assert.ok(P256.verify({payload:b.digest.phoneDigest,publicKey:{prefix:4,...NEW},signature:{r:n6.r,s:n6.s}}));
  assert.ok(P256.verify({payload:g.digest.phoneDigest,publicKey:{prefix:4,...NEW},signature:{r:n5.r,s:n5.s}}));
  assert.equal(n6.trust.expiry,b.trust.expiry);assert.equal(n5.grant.expiry,g.grant.expiry);});

test('B: nothing to carry (cancelled trust / Face ID off) -> no hold at all', async()=>{
  {const b=mkBlob();const w=world({entries:[entryOf(b)],epoch:1n});await moved(w);assert.equal(await w.KC.hold({needsPhoneSig:true}),null);assert.equal(w.KC.state(),null);}
  {const b=mkBlob();const w=world({entries:[entryOf(b)]});await w.KC.settle();w.seat={x:0n,y:0n};w.active={x:0n,y:0n};assert.equal(await w.KC.hold({needsPhoneSig:true}),null);}});

test('B: hard 10 minutes, then payments are not held; the new phone can still re-confirm later; resign needs the new key live', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});await w.KC.settle();w.active=NEW;   // phone record moved but seat not yet (should not happen; guard)
  await w.KC.settle();const L=await w.KC.list();
  await assert.rejects(w.KC.resign({sigs:resign(L.items)}),e=>e.code==='key_not_live');
  w.seat=NEW;w.t.ms+=KEY_CHANGE_TTL_MS;
  assert.equal(await w.KC.hold({needsPhoneSig:true}),null,'not held after 10 minutes');const st=w.KC.status();assert.equal(st.status,'resign_late');assert.match(st.message.zh,/重新确认信任/);
  const r=await w.KC.resign({sigs:resign(L.items)});assert.equal(r.status,'done');});

test('Claude #163: screen 07 "not finished" is only the old-phone begin timeout, never plan B (any clock, restart, cancel)', async()=>{
  const NO=/换钥匙没完成|did not finish/;
  const b=mkBlob();const w=world({entries:[entryOf(b)]});await w.KC.settle();w.active=NEW;w.seat=NEW;await w.KC.settle();
  assert.equal(w.KC.status().status,'awaiting_resign');
  for(const dt of [KEY_CHANGE_TTL_MS-1,1,KEY_CHANGE_TTL_MS,24*3600e3]){w.t.ms+=dt;
    for(const KC of [w.KC,w.mk()]){await KC.hold({needsPhoneSig:true});const st=KC.status();
      assert.notEqual(st.status,'not_completed');assert.ok(['awaiting_resign','resign_late'].includes(st.status),st.status);
      assert.doesNotMatch(JSON.stringify(st),NO);}}
  assert.equal(w.KC.status().status,'resign_late');
  const c=w.KC.cancel();assert.equal(c.status,'resign_late');assert.doesNotMatch(JSON.stringify(c),NO);
  // and the begin path still does show it on its own timeout
  const b2=mkBlob();const v=world({entries:[entryOf(b2)]});const L=await v.KC.list();await v.KC.begin({x:NEW.x,y:NEW.y,sigs:resign(L.items)});
  v.t.ms+=KEY_CHANGE_TTL_MS;await v.KC.hold({needsPhoneSig:true});assert.equal(v.KC.status().status,'not_completed');assert.match(v.KC.status().message.zh,NO);});

test('Claude #164: hold and list only when the new key is exactly the next KeySet epoch (old + 1); epoch unreadable -> retried, never held blind', async()=>{
  // not adjacent: Face ID cleared / another change in between (OLD epoch 1 -> OTHER epoch 3)
  {const b=mkBlob();const w=world({entries:[entryOf(b)]});await w.KC.settle();w.active=OTHER;w.seat=OTHER;await w.KC.settle();
   assert.notEqual(w.KC.state()?.status,'awaiting_resign');assert.equal(await w.KC.hold({needsPhoneSig:true}),null,'never held');
   assert.equal((await w.KC.list()).items.length,0,'nothing offered: OTHER signed nothing');}
  // adjacent (1 -> 2): held and listed
  {const b=mkBlob();const w=world({entries:[entryOf(b)]});await w.KC.settle();w.active=NEW;w.seat=NEW;await w.KC.settle();
   assert.equal(w.KC.state().status,'awaiting_resign');assert.equal((await w.KC.list()).items.length,1);assert.equal((await w.KC.list()).oldKeyBlock,1001);}
  // adjacent by key, but epochs say 1 -> 4 (a clear + set in between): not held
  {const b=mkBlob();const w=world({entries:[entryOf(b)]});await w.KC.settle();w.ep.set(NEW.x,4);w.active=NEW;w.seat=NEW;await w.KC.settle();
   assert.notEqual(w.KC.state()?.status,'awaiting_resign');assert.equal(await w.KC.hold({needsPhoneSig:true}),null);}
  // epoch unreadable at the moment of the change: no hold now, the next sync (RPC back) decides
  {const b=mkBlob();const w=world({entries:[entryOf(b)]});await w.KC.settle();w.epochDown=true;w.active=NEW;w.seat=NEW;await w.KC.settle();
   assert.notEqual(w.KC.state()?.status,'awaiting_resign');w.epochDown=false;await w.KC.settle();assert.equal(w.KC.state().status,'awaiting_resign');}});

test('B over HTTP: resign needs this tenant\'s session', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});await moved(w);await w.KC.settle();
  const PSA=q=>q?.headers?.authorization==='tokNew';const call=(path,method,tok,body)=>w.KC.http({method,path,body,req:{headers:tok?{authorization:tok}:{}},auth:PSA});
  assert.equal((await call('/phone/keychange/resign','POST',null,{}))[0],401);assert.equal((await call('/phone/keychange/resign','POST','tokOther',{}))[0],401);
  const [s1,it]=await call('/phone/keychange/items','GET','tokNew');assert.equal(s1,200);assert.equal(it.status,'awaiting_resign');
  const [s2,o2]=await call('/phone/keychange/resign','POST','tokNew',{sigs:resign(it.items)});assert.equal(s2,200,JSON.stringify(o2));assert.equal(o2.status,'done');});

test('B (Claude #160): first deploy, no recorded key yet -> the first sync only records it, never holds', async()=>{
  const b=mkBlob();const w=world({entries:[entryOf(b)]});w.seat=NEW;w.active=NEW;
  assert.equal(await w.KC.hold({needsPhoneSig:true,idempotencyKey:'first'}),null);assert.equal(w.KC.state(),null);
  const last=w.kv.get('v55kclast:'+K);assert.ok(last&&BigInt(last.x)===BigInt(NEW.x));
  assert.equal(await w.KC.hold({needsPhoneSig:true}),null,'same key again: still nothing');});
