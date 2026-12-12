// SPDX-License-Identifier: AGPL-3.0-only
// t1597 (decision 323): old user, phone key differs from the chain seat (or the old key was invalidated by a Face ID change).
// Real sign-in code (createSignin) + the exact /phone/enroll owner-proof rule of mainnet-owner-launch.mjs (checked against its source below).
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {P256} from 'ox';import {toHex} from 'viem';
import {privateKeyToAccount,generatePrivateKey} from 'viem/accounts';import {createSignin,signinKeyDigest} from '../src/v5/signin.mjs';import {createMemoryKV,kvKey} from '../src/v5/store.mjs';
const hx=n=>toHex(n,{size:32});const key=()=>{const priv=P256.randomPrivateKey();const p=P256.getPublicKey({privateKey:priv});return {priv,x:hx(p.x),y:hx(p.y)};};
const sig=(k,d)=>{const s=P256.sign({payload:d,privateKey:k.priv});return {r:hx(s.r),s:hx(s.s)};};
const W='0x1000000000000000000000000000000000000001';
const signin=(kv,owner,seat)=>createSignin({kv,pub:{verifyMessage:async a=>(await import('viem')).verifyMessage(a),readContract:async()=>true},
  reg:{byOwner:o=>o.toLowerCase()===owner.toLowerCase()?[{wallet:W,publicPath:'/t/'+W.toLowerCase()}]:[]},phoneOf:async()=>({x:seat.x,y:seat.y,approver:'0x3000000000000000000000000000000000000003'}),base:()=>'https://pay.kipurse.com',script:()=>''});
const siwe=async(S,st,a)=>{const {message}=S.message(st.id,a.address);return S.verify(st.id,{address:a.address,message,signature:await a.signMessage({message})});};
// the route's rule, verbatim (no phone session is possible: this phone's key is not the seat)
const enrollAllowed=(KV,b,sessionOk=false)=>{const g=KV.get(kvKey('readgrant',W,'phone'));let grantOk=false;try{grantOk=!!g&&(!g.exp||g.exp>Date.now())&&BigInt(g.x)===BigInt(String(b?.x))&&BigInt(g.y)===BigInt(String(b?.y));}catch{grantOk=false;}return grantOk||sessionOk;};
test('the enroll rule used here is the one in mainnet-owner-launch.mjs',()=>{const src=readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  assert.ok(src.includes("grantOk=!!g&&(!g.exp||g.exp>Date.now())&&BigInt(g.x)===BigInt(String(b?.x))&&BigInt(g.y)===BigInt(String(b?.y))"));
  assert.ok(src.includes("if(!grantOk&&!PS.check(req)){OBS.log('phone_enroll_refused',{reason:'no_owner_proof'});return j(401,{error:'sign_in_first'"));});
test('OLD flow (build 135) = deadlock: bind sign-in without proof, the later proof never sent (key cannot sign) -> no grant -> enroll 401 every time',async()=>{
  const owner=privateKeyToAccount(generatePrivateKey());const seat=key(),phoneOld=key();const kv=createMemoryKV();
  for(let i=0;i<3;i++){const S=signin(kv,owner.address,seat);const st=S.start({x:phoneOld.x,y:phoneOld.y});assert.equal(st.proven,false);
    assert.equal((await siwe(S,st,owner)).result,'bind');/* the app's owed proof fails locally (invalidated key) -> no /signin/prove */
    assert.equal(kv.get(kvKey('readgrant',W,'phone')),undefined);assert.equal(enrollAllowed(kv,{x:phoneOld.x,y:phoneOld.y}),false,'sign_in_first again');}});
test('NEW flow (build 136): Face ID first, a key that really signs (fresh local key when the old one is invalid) proves in /signin/start -> grant at sign-in -> enroll passes',async()=>{
  const owner=privateKeyToAccount(generatePrivateKey());const seat=key(),phoneOld=key(),phoneNew=key();const kv=createMemoryKV();const S=signin(kv,owner.address,seat);
  const id='ab'.repeat(16);const st=S.start({x:phoneNew.x,y:phoneNew.y,id,...sig(phoneNew,signinKeyDigest(id))});assert.equal(st.proven,true);assert.equal(st.prove,undefined,'nothing owed');
  assert.equal((await siwe(S,st,owner)).result,'bind');
  const g=kv.get(kvKey('readgrant',W,'phone'));assert.equal(g.x,phoneNew.x);assert.equal(g.owner,owner.address);
  assert.equal(enrollAllowed(kv,{x:phoneNew.x,y:phoneNew.y}),true,'enroll passes with the proven key');
  assert.equal(enrollAllowed(kv,{x:phoneOld.x,y:phoneOld.y}),false,'another local key still refused (why enroll must post the SAME key)');
  assert.equal(enrollAllowed(kv,{x:seat.x,y:seat.y}),false);});
test('F1 kept: a phisher key without its private half, or a proof over another id, gets no grant',async()=>{
  const owner=privateKeyToAccount(generatePrivateKey());const seat=key(),victimKey=key(),evil=key();const kv=createMemoryKV();const S=signin(kv,owner.address,seat);
  const id='cd'.repeat(16);const st=S.start({x:victimKey.x,y:victimKey.y,id,...sig(evil,signinKeyDigest(id))});assert.equal(st.proven,false);await siwe(S,st,owner);
  assert.equal(kv.get(kvKey('readgrant',W,'phone')),undefined);
  const kv2=createMemoryKV();const S2=signin(kv2,owner.address,seat);const id2='ef'.repeat(16);const st2=S2.start({x:victimKey.x,y:victimKey.y,id:id2,...sig(victimKey,signinKeyDigest('01'.repeat(16)))});
  assert.equal(st2.proven,false);await siwe(S2,st2,owner);assert.equal(kv2.get(kvKey('readgrant',W,'phone')),undefined);});
test('same key as the seat = reconnect: no grant needed, and an old grant is removed (phone session path instead)',async()=>{
  const owner=privateKeyToAccount(generatePrivateKey());const seat=key();const kv=createMemoryKV();kv.put(kvKey('readgrant',W,'phone'),{x:seat.x,y:seat.y,exp:Date.now()+1e6});
  const S=signin(kv,owner.address,seat);const id='12'.repeat(16);const st=S.start({x:seat.x,y:seat.y,id,...sig(seat,signinKeyDigest(id))});
  assert.equal((await siwe(S,st,owner)).result,'reconnect');assert.equal(kv.get(kvKey('readgrant',W,'phone')),undefined);});
