// SPDX-License-Identifier: AGPL-3.0-only
// KIP-PQA plan A (decision 285 / decision 286, handoff/claude-t1600/PQ-DESIGN-v2.md).
// When a V5.5 key-seat phone key is replaced (new phone / reinstall), the new phone re-signs every still-valid
// phone-signed authorization with the SAME struct (same nonce / deadline / expiry / caps / payees / signers), so
// nothing has to go on chain and no trust stops working. setKey (owner, Base Account) stays the only wallet call.
//
// Rules (Claude #155 / #156):
//  - NEVER EXTEND: every field of the re-signed struct is decoded from the stored blob; the phone sends only (r, s).
//  - NEVER REVIVE: the digest is rebuilt at the merchant's CURRENT trustOf epoch and the OLD signature must verify
//    under the seat's CURRENT (old) key over it - exactly what the contract would accept right now; expired, untrusted
//    (epoch moved), denied-signer entries are refused. The new signature is accepted only over that same digest.
//  - NO FAILED PAYMENT: from begin() until KeySet(newKey) is seen or the 10-minute window ends, payments that carry a
//    phone signature get retry_later (nothing sent; the Idempotency-Key row is freed, the AI retries with the same key,
//    so all five 0A#7 layers still apply). The blob used is chosen by the seat's LIVE on-chain key, so a late setKey
//    never makes a payment carry the wrong signature.
//  - State is persisted (KV) so a restart keeps holding / keeps the pending signatures.
import {decodeAbiParameters,getAddress,slice,keccak256,toHex} from 'viem';
import {KIND,INLINE_TRUST_TAG,checkInlineTrust,inlineTrustBlob,seatDigest,seatWrapper,seatBody,lowS,P256_N,encodeGrantV55,SEAT_V2_INDEX} from './seat-v2.mjs';
import {p256VerifyDigest} from './phone-signer.mjs';

export const KEY_CHANGE_TTL_MS=10*60e3;
export const KEY_CHANGE_REASON='key_change_in_progress';
/* decision 287 (t1577s7996, Claude #168): explicit hard cap. Anything past it is put in skipped with reason too_many and shown on the
   phone ("另有 N 个超出上限，没有带过来"); nothing is ever dropped silently. Reads of the stores are NOT capped (SCAN_ALL). */
export const MAX_RESIGN_ITEMS=2000;
export const RESIGN_PAGE_MAX=500;
const SCAN_ALL=1_000_000;
const CONC=25;   // parallel chain reads while listing (trustEpoch / deniedSigner), memoised per merchant / signer
export const MAX_STARTS_PER_HOUR=3;   // Claude #158 (2): no unlimited renewals
export const RETRY_AFTER_SEC=30;
const lc=a=>String(a??'').toLowerCase();
const B=v=>typeof v==='bigint'?v:BigInt(v);
const TP={type:'tuple',components:[{name:'merchant',type:'bytes32'},{name:'name',type:'string'},{name:'payees',type:'address[]'},{name:'signers',type:'address[]'},{name:'single',type:'uint160'},{name:'daily',type:'uint160'},{name:'expiry',type:'uint64'}]};
const WRAP={type:'tuple',components:[{name:'ownerIndex',type:'uint256'},{name:'signatureData',type:'bytes'}]};
const bad=(code)=>Object.assign(Error(code),{code});
const hexKey=v=>'0x'+B(v).toString(16).padStart(64,'0');

/** KPTR blob -> {trust, nonce, deadline, ownerIndex, kind, r, s}. Throws on anything that is not a seat-wrapped kind-6 KPTR. */
export function decodeInlineBlob(blob){
  const h=String(blob??'');if(!h.toLowerCase().startsWith(INLINE_TRUST_TAG))throw bad('not_kptr');
  const [t,nonce,deadline,sig]=decodeAbiParameters([TP,{type:'bytes32'},{type:'uint256'},{type:'bytes'}],slice(h,4));
  const [w]=decodeAbiParameters([WRAP],sig);
  const [kind,body,r,s]=decodeAbiParameters([{type:'uint8'},{type:'bytes'},{type:'uint256'},{type:'uint256'}],w.signatureData);
  if(Number(kind)!==KIND.INLINE_TRUST)throw bad('not_kind6');
  const trust={merchant:t.merchant,name:t.name,payees:t.payees.map(getAddress),signers:t.signers.map(getAddress),single:B(t.single),daily:B(t.daily),expiry:B(t.expiry)};
  // the seat body must be the same struct as the outer TrustParams (else the stored blob is malformed)
  if(lc(seatBody(KIND.INLINE_TRUST,{trust,nonce,deadline}))!==lc(body))throw bad('body_mismatch');
  return {trust,nonce,deadline:B(deadline),ownerIndex:B(w.ownerIndex),kind:Number(kind),r:B(r),s:B(s)};
}

/**
 * Pure: may this stored kind-6 entry be re-signed? chain = {epoch (current trustOf epoch), nowS, deniedSigner(addr)->bool}.
 * Returns {ok:false, reason} or {ok:true, item} where item.phoneDigest is what the NEW key must sign.
 */
export function evaluateInline({stored,oldKey,chain,wallet,adapter,chainId}){
  let d;try{d=decodeInlineBlob(stored?.blob);}catch(e){return {ok:false,reason:e.code??'bad_blob'};}
  if(!oldKey||B(oldKey.x)===0n)return {ok:false,reason:'no_old_key'};   // Face ID off: those trusts already ended with the key
  if(d.ownerIndex!==B(SEAT_V2_INDEX))return {ok:false,reason:'not_phone_signed'};   // signed by the Base Account: not tied to the phone key
  if(stored.payee&&!d.trust.payees.some(p=>lc(p)===lc(stored.payee)))return {ok:false,reason:'payee_mismatch'};
  const nowS=Number(chain.nowS);
  try{checkInlineTrust(d.trust,{deadline:d.deadline,nowS});}catch(e){return {ok:false,reason:String(e?.code??'inline_trust_bad').replace(/^inline_trust_/,'')}; }
  if(d.trust.expiry!==((1n<<64n)-1n)&&!(d.trust.expiry>B(nowS)+60n))return {ok:false,reason:'expired'};
  for(const s of d.trust.signers)if(chain.deniedSigner?.(s))return {ok:false,reason:'signer_denied'};
  const dg=seatDigest(KIND.INLINE_TRUST,{wallet,adapter,chainId,epoch:B(chain.epoch),trust:d.trust,nonce:d.nonce,deadline:d.deadline});
  let ok=false;try{ok=p256VerifyDigest({x:hexKey(oldKey.x),y:hexKey(oldKey.y)},dg.phoneDigest,hexKey(d.r),hexKey(d.s));}catch{ok=false;}
  if(!ok)return {ok:false,reason:B(chain.epoch)!==B(stored.epoch??0)?'epoch_moved':'old_signature_invalid'};
  return {ok:true,item:{
    id:'k6:'+lc(d.trust.payees[0])+':'+lc(d.nonce),kind:KIND.INLINE_TRUST,payee:getAddress(d.trust.payees[0]),
    name:d.trust.name,merchant:d.trust.merchant,payees:d.trust.payees,signers:d.trust.signers,
    single:d.trust.single.toString(),daily:d.trust.daily.toString(),expiry:d.trust.expiry.toString(),deadline:d.deadline.toString(),
    nonce:d.nonce,epoch:B(chain.epoch).toString(),ownerIndex:d.ownerIndex.toString(),phoneDigest:dg.phoneDigest,ownerDigest:dg.ownerDigest,oldSig:{r:hexKey(d.r),s:hexKey(d.s)}}};
}

/** Pure: the new key's (r, s) over item.phoneDigest -> the new blob (same struct, same ownerIndex). */
export function resignedBlob({item,r,s,newKey,nowS}){
  if(!item||Number(item.kind)!==KIND.INLINE_TRUST)return {ok:false,reason:'bad_item'};
  const R=B(r),S=B(s);if(R<=0n||R>=P256_N||S<=0n||S>=P256_N)return {ok:false,reason:'bad_signature'};
  let ok=false;try{ok=p256VerifyDigest({x:hexKey(newKey.x),y:hexKey(newKey.y)},item.phoneDigest,hexKey(R),hexKey(S));}catch{ok=false;}
  if(!ok)return {ok:false,reason:'bad_signature'};
  const trust={merchant:item.merchant,name:item.name,payees:item.payees.map(getAddress),signers:(item.signers??[]).map(getAddress),single:B(item.single),daily:B(item.daily),expiry:B(item.expiry)};
  const wrapper=seatWrapper({kind:KIND.INLINE_TRUST,body:seatBody(KIND.INLINE_TRUST,{trust,nonce:item.nonce,deadline:item.deadline}),r:R,s:S,ownerIndex:B(item.ownerIndex)});
  let blob;try{blob=inlineTrustBlob({trust,nonce:item.nonce,deadline:item.deadline,sig:wrapper,nowS});}catch(e){return {ok:false,reason:e?.code??'inline_trust_bad'};}
  return {ok:true,blob};
}

const STP={type:'tuple',components:[{name:'merchant',type:'bytes32'},{name:'name',type:'string'},{name:'signers',type:'address[]'},{name:'single',type:'uint160'},{name:'daily',type:'uint160'},{name:'expiry',type:'uint64'}]};
/** kind-5 signer-trust grant bytes (abi.encode(SignerTrust, nonce, deadline, sig), the v54grant store) -> {grant, nonce, deadline, ownerIndex, kind, r, s}. */
export function decodeGrantBytes(bytes){
  const [g,nonce,deadline,sig]=decodeAbiParameters([STP,{type:'bytes32'},{type:'uint256'},{type:'bytes'}],String(bytes??'0x'));
  const [w]=decodeAbiParameters([WRAP],sig);
  const [kind,body,r,s]=decodeAbiParameters([{type:'uint8'},{type:'bytes'},{type:'uint256'},{type:'uint256'}],w.signatureData);
  if(Number(kind)!==KIND.SIGNER_TRUST)throw bad('not_kind5');
  const grant={merchant:g.merchant,name:g.name,signers:g.signers.map(getAddress),single:B(g.single),daily:B(g.daily),expiry:B(g.expiry)};
  if(lc(seatBody(KIND.SIGNER_TRUST,{grant,nonce,deadline}))!==lc(body))throw bad('body_mismatch');
  return {grant,nonce,deadline:B(deadline),ownerIndex:B(w.ownerIndex),kind:Number(kind),r:B(r),s:B(s)};
}
/** Pure, kind 5: same rules as evaluateInline (current epoch, old key, not expired, no denied signer, never extended). */
export function evaluateGrant({stored,oldKey,chain,wallet,adapter,chainId}){
  let d;try{d=decodeGrantBytes(stored?.grant);}catch(e){return {ok:false,reason:e.code??'bad_grant'};}
  if(!oldKey||B(oldKey.x)===0n)return {ok:false,reason:'no_old_key'};
  if(d.ownerIndex!==B(SEAT_V2_INDEX))return {ok:false,reason:'not_phone_signed'};
  if(stored.merchant&&lc(stored.merchant)!==lc(d.grant.merchant))return {ok:false,reason:'merchant_mismatch'};
  const nowS=B(chain.nowS);
  if(!(d.grant.expiry>nowS+60n)||!(d.deadline>nowS+60n))return {ok:false,reason:'expired'};
  if(!d.grant.signers.length)return {ok:false,reason:'no_signers'};
  for(const s of d.grant.signers)if(chain.deniedSigner?.(s))return {ok:false,reason:'signer_denied'};
  const dg=seatDigest(KIND.SIGNER_TRUST,{wallet,adapter,chainId,epoch:B(chain.epoch),grant:d.grant,nonce:d.nonce,deadline:d.deadline});
  let ok=false;try{ok=p256VerifyDigest({x:hexKey(oldKey.x),y:hexKey(oldKey.y)},dg.phoneDigest,hexKey(d.r),hexKey(d.s));}catch{ok=false;}
  if(!ok)return {ok:false,reason:'old_signature_invalid'};
  return {ok:true,item:{id:'k5:'+lc(d.grant.merchant)+':'+lc(d.nonce),kind:KIND.SIGNER_TRUST,merchant:d.grant.merchant,name:d.grant.name,signers:d.grant.signers,
    single:d.grant.single.toString(),daily:d.grant.daily.toString(),expiry:d.grant.expiry.toString(),deadline:d.deadline.toString(),nonce:d.nonce,
    epoch:B(chain.epoch).toString(),ownerIndex:d.ownerIndex.toString(),phoneDigest:dg.phoneDigest,ownerDigest:dg.ownerDigest,oldSig:{r:hexKey(d.r),s:hexKey(d.s)}}};
}
/** Pure, kind 5: new (r, s) over item.phoneDigest -> new grant bytes (same struct). */
export function resignedGrant({item,r,s,newKey}){
  if(!item||Number(item.kind)!==KIND.SIGNER_TRUST)return {ok:false,reason:'bad_item'};
  const R_=B(r),S_=B(s);if(R_<=0n||R_>=P256_N||S_<=0n||S_>=P256_N)return {ok:false,reason:'bad_signature'};
  let ok=false;try{ok=p256VerifyDigest({x:hexKey(newKey.x),y:hexKey(newKey.y)},item.phoneDigest,hexKey(R_),hexKey(S_));}catch{ok=false;}
  if(!ok)return {ok:false,reason:'bad_signature'};
  const grant={merchant:item.merchant,name:item.name,signers:item.signers.map(getAddress),single:B(item.single),daily:B(item.daily),expiry:B(item.expiry)};
  const sig=seatWrapper({kind:KIND.SIGNER_TRUST,body:seatBody(KIND.SIGNER_TRUST,{grant,nonce:item.nonce,deadline:item.deadline}),r:R_,s:S_,ownerIndex:B(item.ownerIndex)});
  return {ok:true,bytes:encodeGrantV55({grant,nonce:item.nonce,deadline:item.deadline,sig})};
}

/**
 * Stateful part, one per wallet. deps:
 *  kv {get,put,del,list}; wallet; seatKey():Promise<{x,y}>; trustEpoch(merchant):Promise<bigint>;
 *  deniedSigner(addr):Promise<bool>; nowS():Promise<number>; now():ms; adapter; chainId; log.
 */
export function createKeyChange({kv,wallet,seatKey,trustEpoch,trustEpochs=null,deniedSigner=async()=>false,nowS,now=()=>Date.now(),adapter,chainId,log=()=>{},ttlMs=KEY_CHANGE_TTL_MS,activeKey=null,keySetBlock=null}){
  const W=lc(wallet);const SK='v55keychange:'+W;const INL='v55inline:'+W+':';const HELD='v55kcheld:'+W+':';const GR='v54grant:'+W+':';
  const pj=v=>{if(typeof v!=='string')return v;try{return JSON.parse(v);}catch{return null;}};   // the v54grant store keeps JSON strings
  const grantEntries=()=>(kv.list?.(GR,SCAN_ALL)??[]).map(e=>({k:e.k,v:pj(e.v)})).filter(e=>e.v&&e.v.grant);
  const state=()=>kv.get(SK)??null;
  const save=s=>{kv.put(SK,s);return s;};
  const liveEntries=()=>(kv.list?.(INL,SCAN_ALL)??[]).map(e=>({k:e.k,v:e.v})).filter(e=>e.v&&e.v.blob);
  // Claude #158 (2): a hard deadline is stored with the state and checked on every read (no timer, survives restarts)
  const timedOut=s=>!!s&&['changing','awaiting_resign'].includes(s.status)&&!(now()<Number(s.deadline??(Number(s.startedAt)+ttlMs)));
  const LAST='v55kclast:'+W;const sameKey=(a,b)=>!!a&&!!b&&B(a.x)===B(b.x)&&B(a.y)===B(b.y);
  const RESIGN=['awaiting_resign','resign_late'];
  /* Claude #163: the App checks the old key ITSELF against the chain (one agreed eth_getLogs at the block of the KeySet that set it).
     The block of each key is looked up once when the key is first seen in use (keySetBlock(x,y) -> number|null) and cached. */
  const KB=k=>'v55kckeyblk:'+W+':'+hexKey(k.x).slice(2,18)+hexKey(k.y).slice(2,18);
  /* Claude #164: keySetBlock returns {block, epoch} (the KeySet log that set the key; a bare number = block only). Cached per key. */
  async function keyLog(k,{lookup=true}={}){if(!k||B(k.x)===0n)return null;const c=kv.get(KB(k));
    if(c!=null&&Number.isFinite(Number(c?.block??c))&&(c?.epoch!=null||!lookup))return {block:Number(c?.block??c),epoch:c?.epoch==null?null:Number(c.epoch)};
    if(!lookup||typeof keySetBlock!=='function')return c!=null&&Number.isFinite(Number(c?.block??c))?{block:Number(c?.block??c),epoch:null}:null;
    let b=null;try{b=await keySetBlock({x:B(k.x),y:B(k.y)});}catch(e){b=null;log('key_block_lookup_failed',{e:String(e?.shortMessage??e?.message??e).slice(0,160)});if(process.env.KIPQA_DEBUG)console.error('KIPQA_KB',String(e?.shortMessage??e?.message??e).slice(0,300));}
    const blk=b==null?null:Number(b?.block??b),ep=b?.epoch==null?null:Number(b.epoch);
    if(blk==null||!Number.isFinite(blk)){log('key_block_not_found',{});return null;}
    kv.put(KB(k),{block:blk,epoch:ep});return {block:blk,epoch:ep};}
  async function blockOf(k,o){return (await keyLog(k,o))?.block??null;}
  const STARTS='v55kcstarts:'+W;

  /** Everything the App must re-confirm (with why some are not offered). */
  async function list(){const s=state();if(s&&RESIGN.includes(s.status)){const {s:s2,L}=await snapOf(s);return {...L,changeId:s2.changeId};}
    const k=await seatKey();const L=await listUnder(k);return {...L,oldKeyBlock:await blockOf(k)};}
  /* Claude #159 (B): after KeySet the old signatures are checked under the PREVIOUS key (recorded when the key moved), never under the new one. */
  /* decision 287: chain reads for a big list are done once per merchant / signer, CONC at a time (or one batched trustEpochs() call). */
  async function pmap(xs,f){const out=new Map();for(let i=0;i<xs.length;i+=CONC){const part=xs.slice(i,i+CONC);
    const r=await Promise.all(part.map(x=>f(x).then(v=>({ok:true,v}),e=>({ok:false,e}))));part.forEach((x,k)=>out.set(x,r[k]));}return out;}
  async function epochsFor(ms){const u=[...new Set(ms.map(lc))];const out=new Map();
    if(typeof trustEpochs==='function'&&u.length){try{const r=await trustEpochs(u);u.forEach((m,k)=>{if(r?.[k]!=null)out.set(m,{ok:true,v:B(r[k])});});}catch{}}
    const rest=u.filter(m=>!out.has(m));for(const [m,r] of await pmap(rest,m=>trustEpoch(m)))out.set(m,r);return out;}
  async function deniedFor(ss){const u=[...new Set(ss.map(lc))];return pmap(u,a=>deniedSigner(a));}
  /** Evaluate stored entries (kind 6 {v}, kind 5 {v}) under key k with fresh chain reads. */
  async function evalEntries(k,inl,grs){
    const n=await nowS();const items=[],skipped=[];
    const di=inl.map(v=>{try{return {v,d:decodeInlineBlob(v.blob)};}catch{return {v,d:null};}});
    const dg=grs.map(v=>{try{return {v,d:decodeGrantBytes(v.grant)};}catch{return {v,d:null};}});
    const ep=await epochsFor([...di.filter(x=>x.d).map(x=>x.d.trust.merchant),...dg.filter(x=>x.d).map(x=>x.d.grant.merchant)]);
    const den=await deniedFor([...di.filter(x=>x.d).flatMap(x=>x.d.trust.signers),...dg.filter(x=>x.d).flatMap(x=>x.d.grant.signers)]);
    const deniedK6=s=>den.get(lc(s))?.ok===true&&den.get(lc(s)).v===true;                 // kind 6: as before (unreadable -> not denied)
    const deniedK5=s=>{const r=den.get(lc(s));return !r||!r.ok||r.v===true;};              // kind 5: unreadable deny list -> denied (fail closed)
    for(const {v,d} of di){const e=d?ep.get(lc(d.trust.merchant)):null;
      if(!d||!e?.ok){skipped.push({payee:v.payee??null,name:v.name??null,reason:'unreadable'});continue;}
      const r=evaluateInline({stored:v,oldKey:k,chain:{epoch:e.v,nowS:n,deniedSigner:deniedK6},wallet,adapter,chainId});
      if(r.ok)items.push(r.item);else skipped.push({payee:v.payee??null,name:v.name??null,reason:r.reason});}
    for(const {v,d} of dg){const e=d?ep.get(lc(d.grant.merchant)):null;
      if(!d||!e?.ok){skipped.push({merchant:v.merchant??null,name:v.name??null,reason:'unreadable'});continue;}
      const r=evaluateGrant({stored:v,oldKey:k,chain:{epoch:e.v,nowS:n,deniedSigner:deniedK5},wallet,adapter,chainId});
      if(r.ok)items.push(r.item);else skipped.push({merchant:v.merchant??null,name:v.name??null,reason:r.reason});}
    return {items,skipped,nowS:n};}
  async function listUnder(k){
    const {items:all,skipped,nowS:n}=await evalEntries(k,liveEntries().map(e=>e.v),grantEntries().map(e=>e.v));
    all.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);   // stable order: pages never shift
    const items=all.slice(0,MAX_RESIGN_ITEMS);
    for(const it of all.slice(MAX_RESIGN_ITEMS))skipped.push({id:it.id,payee:it.payee??null,merchant:it.merchant??null,name:it.name??null,reason:'too_many'});
    return {wallet:getAddress(wallet),adapter:getAddress(adapter),chainId,oldKey:{x:hexKey(k.x),y:hexKey(k.y)},nowS:n,items,skipped,
      total:items.length,overLimit:all.length-items.length,maxItems:MAX_RESIGN_ITEMS,listId:listIdOf(items),
      pendingKind4:[]};   // kind-4 approvals are paid at once (never stored), so none wait for a re-sign
  }
  const listIdOf=items=>keccak256(toHex(items.map(i=>i.id+'|'+i.phoneDigest).join(',')));
  /* decision 287: during plan B the list is a SNAPSHOT taken at KeySet detection (per changeId), so paging and batches never shift. */
  const SNAP='v55kcsnap:'+W;
  const mkChangeId=s=>keccak256(toHex(W+':'+String(s.startedAt)+':'+String(s.newKey?.x??''))).slice(0,34);
  async function snapOf(s){
    if(!s.changeId)s=save({...s,changeId:mkChangeId(s)});
    const v=kv.get(SNAP);if(v&&v.changeId===s.changeId&&v.L)return {s,L:v.L};
    const L={...await listUnder(s.oldKey),oldKeyBlock:await blockOf(s.oldKey)};kv.put(SNAP,{changeId:s.changeId,at:now(),L});return {s,L};}
  /** One page of the list (offset/limit). Skipped reasons ride on every page as counts; the full skipped list on page 0. */
  function pageOf(L,{offset=0,limit=RESIGN_PAGE_MAX}={},extra={}){
    const o=Math.max(0,Math.floor(Number(offset)||0)),l=Math.max(1,Math.min(RESIGN_PAGE_MAX,Math.floor(Number(limit)||RESIGN_PAGE_MAX)));
    const counts={};for(const k of L.skipped??[])counts[k.reason]=(counts[k.reason]??0)+1;
    return {...L,...extra,items:L.items.slice(o,o+l),offset:o,limit:l,total:L.items.length,skipped:o===0?L.skipped:[],skippedCount:(L.skipped??[]).length,skippedByReason:counts};}

  /**
   * The App hands in the NEW key and (r, s) per kept item; dropped = ids the owner unticked.
   * Every kept item is re-evaluated NOW (never trusts the earlier list) and the signature checked under newKey.
   */
  async function begin({x,y,sigs=[],dropped=[]}){
    const cur=state();if(cur&&['changing','awaiting_resign'].includes(cur.status)&&!timedOut(cur))throw bad('key_change_busy');   // no renewal while one is open
    const starts=(kv.get(STARTS)??[]).map(Number).filter(t=>now()-t<3600e3);if(starts.length>=MAX_STARTS_PER_HOUR)throw bad('key_change_rate_limited');
    const nk={x:B(x),y:B(y)};if(nk.x===0n||nk.y===0n)throw bad('bad_key');
    const k=await seatKey();if(B(k.x)===nk.x&&B(k.y)===nk.y)throw bad('same_key');
    const L=await list();const byId=new Map(L.items.map(i=>[i.id,i]));const drop=new Set((dropped??[]).map(String));
    const pending=[],refused=[];const n=await nowS();
    for(const it of L.items){if(drop.has(it.id))continue;const g=(sigs??[]).find(z=>String(z.id)===it.id);
      if(!g){refused.push({id:it.id,reason:'missing_signature'});continue;}
      if(it.kind===KIND.SIGNER_TRUST){const rg=resignedGrant({item:it,r:g.r,s:g.s,newKey:nk});
        if(!rg.ok){refused.push({id:it.id,reason:rg.reason});continue;}
        pending.push({id:it.id,kind:it.kind,merchant:it.merchant,name:it.name,signers:it.signers,single:it.single,daily:it.daily,expiry:it.expiry,epoch:it.epoch,grant:rg.bytes});continue;}
      const rb=resignedBlob({item:it,r:g.r,s:g.s,newKey:nk,nowS:n});
      if(!rb.ok){refused.push({id:it.id,reason:rb.reason});continue;}
      pending.push({id:it.id,kind:it.kind,payee:it.payee,merchant:it.merchant,name:it.name,single:it.single,daily:it.daily,expiry:it.expiry,epoch:it.epoch,blob:rb.blob});}
    for(const z of sigs??[])if(!byId.has(String(z.id)))refused.push({id:String(z.id),reason:'not_offered'});
    if(refused.length)throw Object.assign(bad('resign_refused'),{refused});
    kv.put(STARTS,[...starts,now()]);
    const s=save({status:'changing',startedAt:now(),deadline:now()+ttlMs,oldKey:{x:hexKey(k.x),y:hexKey(k.y)},newKey:{x:hexKey(nk.x),y:hexKey(nk.y)},pending,dropped:[...drop]});
    log('key_change_begin',{kept:pending.length,dropped:drop.size});
    return {ok:true,status:s.status,kept:pending.length,dropped:drop.size,ttlSec:Math.round(ttlMs/1000)};
  }

  /** Read the seat; promote on KeySet(newKey); time out to the old key after ttl. Idempotent. */
  async function settle(){
    await sync();
    {const r=state();if(r&&r.status==='awaiting_resign'&&timedOut(r)){log('key_change_resign_late',{});save({...r,status:'resign_late',endedAt:now()});}}
    const s=state();if(!s||!['changing','not_completed'].includes(s.status))return s;   // not_completed: a late KeySet(newKey) is still promoted
    let k;try{k=await seatKey();}catch{return s;}
    if(B(k.x)===B(s.newKey.x)&&B(k.y)===B(s.newKey.y)){return promote(s);}
    if(s.status==='changing'&&timedOut(s)){log('key_change_timed_out',{});return save({...s,status:'not_completed',endedAt:now()});}
    return s;}
  function promote(s){
    {
      for(const p of s.pending){
        if(p.grant){const key=GR+lc(p.merchant);const e=pj(kv.get(key));if(e&&lc(e.merchant)===lc(p.merchant))kv.put(key,JSON.stringify({...e,grant:p.grant,rekeyedAt:now()}));continue;}
        const key=INL+lc(p.payee);const e=kv.get(key);
        if(e&&lc(e.merchant)===lc(p.merchant))kv.put(key,{...e,blob:p.blob,epoch:p.epoch,rekeyedAt:now()});}
      /* t1577c (Claude #170): what was not carried (unsigned at [zh] / final, or over the 2000 cap) is removed like a dropped trust:
         its old signature is under a key that is no longer on chain, so keeping it would only make payments fail. */
      const snapL=(()=>{try{const v=kv.get(SNAP);return v&&v.changeId===s.changeId?v.L:null;}catch{return null;}})();
      const overIds=(snapL?.skipped??[]).filter(x=>x.reason==='too_many'&&x.id).map(x=>String(x.id));
      const gone=[...(s.dropped??[]),...(s.notCarried??[]),...overIds];
      for(const id of gone){const m=/^k6:(0x[0-9a-f]{40}):/.exec(id);if(m){kv.del(INL+m[1]);continue;}
        const g=/^k5:(0x[0-9a-f]{64}):/.exec(id);if(g){const e=pj(kv.get(GR+g[1]));kv.del(GR+g[1]);for(const sg of e?.signers??[])kv.del('v54grant-s:'+W+':'+lc(sg));}}
      for(const h of kv.list?.(HELD,SCAN_ALL)??[])kv.del(h.k);
      kv.del(SNAP);log('key_change_done',{promoted:s.pending.length,notCarried:(s.notCarried??[]).length,overLimit:overIds.length});
      return save({...s,status:'done',doneAt:now(),overLimit:overIds.length});}}

  /* Claude #159 (B): the server notices the key moved (the phone record's active key changed, e.g. /phone/enroll/confirm after KeySet).
     Phone-signed payments are then held (hard 10 minutes) until the NEW phone, with its own new-key session, hands in the re-signatures. */
  /* t1577b: one sync at a time (two concurrent requests must not register the same KeySet twice). */
  let SYNCING=null;
  function sync(){if(SYNCING)return SYNCING;SYNCING=sync0().finally(()=>{SYNCING=null;});return SYNCING;}
  async function sync0(){
    if(typeof activeKey!=='function')return;let a;try{a=activeKey();}catch{return;}
    if(!a||a.x==null||a.y==null)return;const cur={x:hexKey(a.x),y:hexKey(a.y)};const last=kv.get(LAST);
    if(!last){kv.put(LAST,cur);blockOf(cur).catch(()=>null);return;}if(sameKey(last,cur)){if(kv.get(KB(cur))==null)blockOf(cur).catch(()=>null);return;}
    /* Claude #164: carry trusts ONLY from the key immediately before this one (KeySet epoch new == old + 1). A Face ID clear or another
       change in between -> those trusts already ended: record the new key, never hold. Epoch unreadable now -> try again on the next sync. */
    let ok=true;if(B(last.x)!==0n&&typeof keySetBlock==='function'){const [lo,ln]=await Promise.all([keyLog(last).catch(()=>null),keyLog(cur).catch(()=>null)]);
      if(lo?.epoch==null||ln?.epoch==null){log('key_change_epoch_unknown',{});return;}
      ok=ln.epoch===lo.epoch+1;if(!ok)log('key_change_not_adjacent',{old:lo.epoch,new:ln.epoch});}
    else blockOf(cur).catch(()=>null);
    kv.put(LAST,cur);if(ok)await onKeySet({oldKey:last,newKey:cur});}
  async function onKeySet({oldKey,newKey}){
    const s=state();if(s&&['changing','not_completed'].includes(s.status)&&sameKey(s.newKey,newKey))return s;   // pre-signed (old phone present): settle promotes
    if(s&&RESIGN.includes(s.status)&&sameKey(s.newKey,newKey))return s;   // t1577b: already waiting for this key: never a new changeId / batches / deadline
    if(!oldKey||B(oldKey.x)===0n||!newKey||B(newKey.x)===0n)return s;   // Face ID turned off / first key: nothing to carry
    let L;try{L=await listUnder(oldKey);}catch{return s;}if(!L.items.length)return s;
    log('key_change_awaiting_resign',{items:L.items.length,overLimit:L.overLimit});
    const t=now();const ns={status:'awaiting_resign',startedAt:t,deadline:t+ttlMs,oldKey:{x:hexKey(oldKey.x),y:hexKey(oldKey.y)},newKey:{x:hexKey(newKey.x),y:hexKey(newKey.y)},pending:[],dropped:[]};
    ns.changeId=mkChangeId(ns);kv.put(SNAP,{changeId:ns.changeId,at:t,L:{...L,oldKeyBlock:await blockOf(oldKey).catch(()=>null)}});
    return save(ns);}
  /** B: the NEW phone (session under the new key) re-signs after KeySet. Same rules as begin(): fields from the blob, old sig under the OLD key, same digest.
   *  decision 287: in batches. {changeId, sigs, dropped, final}. Same changeId each batch; idempotent by item id (a re-sent id replaces itself);
   *  resumable. Every signed item is re-evaluated NOW against the chain and must be the SAME item (id + digest) the snapshot listed.
   *  Nothing takes effect until every listed item is signed or dropped, or the owner taps [zh] (final:true): never half applied.
   *  No changeId (build 130 client) = one shot: every item signed or dropped in this one call, as before. */
  async function resign({changeId=null,sigs=[],dropped=[],final=false}={}){
    let s=state();
    if(s&&s.status==='done'&&changeId!=null&&String(changeId)===s.changeId)return {ok:true,status:'done',already:true,kept:(s.pending??[]).length,dropped:(s.dropped??[]).length};
    if(!s||!RESIGN.includes(s.status))throw bad('no_resign_open');
    const k=await seatKey();if(!sameKey(k,s.newKey))throw bad('key_not_live');
    const snap=await snapOf(s);s=snap.s;const L=snap.L;
    if(changeId!=null&&String(changeId)!==s.changeId)throw bad('change_mismatch');
    const legacy=changeId==null;
    const byId=new Map(L.items.map(i=>[i.id,i]));const nk={x:B(s.newKey.x),y:B(s.newKey.y)};
    const pend=new Map((s.pending??[]).map(p=>[p.id,p]));const drop=new Set(s.dropped??[]);
    const refused=[];const batch=[];const seen=new Set();
    for(const z of sigs??[]){const id=String(z?.id??'');if(seen.has(id))continue;seen.add(id);if(!byId.has(id)){refused.push({id,reason:'not_offered'});continue;}batch.push({id,z});}
    // fresh chain re-evaluation of exactly this batch
    const inl=[],grs=[];for(const {id} of batch){const it=byId.get(id);
      if(it.kind===KIND.SIGNER_TRUST){const e=pj(kv.get(GR+lc(it.merchant)));if(e?.grant)grs.push(e);}else{const e=kv.get(INL+lc(it.payee));if(e?.blob)inl.push(e);}}
    const fresh=new Map((await evalEntries(s.oldKey,inl,grs)).items.map(i=>[i.id,i]));
    const n=await nowS();const add=[];
    for(const {id,z} of batch){const it=byId.get(id),f=fresh.get(id);
      if(!f||lc(f.phoneDigest)!==lc(it.phoneDigest)){refused.push({id,reason:'changed'});continue;}
      if(f.kind===KIND.SIGNER_TRUST){const rg=resignedGrant({item:f,r:z.r,s:z.s,newKey:nk});if(!rg.ok){refused.push({id,reason:rg.reason});continue;}
        add.push({id,kind:f.kind,merchant:f.merchant,name:f.name,signers:f.signers,grant:rg.bytes});continue;}
      const rb=resignedBlob({item:f,r:z.r,s:z.s,newKey:nk,nowS:n});if(!rb.ok){refused.push({id,reason:rb.reason});continue;}
      add.push({id,kind:f.kind,payee:f.payee,merchant:f.merchant,name:f.name,epoch:f.epoch,blob:rb.blob});}
    if(refused.length)throw Object.assign(bad('resign_refused'),{refused});   // nothing from this batch is stored
    for(const p of add){pend.set(p.id,p);drop.delete(p.id);}
    for(const d of (dropped??[]).map(String))if(byId.has(d)&&!seen.has(d)){drop.add(d);pend.delete(d);}
    const missing=L.items.filter(i=>!pend.has(i.id)&&!drop.has(i.id)).map(i=>i.id);
    if(legacy&&missing.length)throw Object.assign(bad('resign_refused'),{refused:missing.map(id=>({id,reason:'missing_signature'}))});
    s=save({...s,pending:[...pend.values()],dropped:[...drop],batches:(s.batches??0)+1});
    if(missing.length&&!final){log('key_change_resign_batch',{received:pend.size+drop.size,total:L.items.length});
      return {ok:true,status:shownStatus(s),complete:false,changeId:s.changeId,received:pend.size+drop.size,kept:pend.size,dropped:drop.size,missing:missing.length,total:L.items.length};}
    const d=promote({...s,notCarried:missing});
    return {ok:true,status:d.status,complete:true,changeId:s.changeId,kept:pend.size,dropped:drop.size,notCarried:missing.length,overLimit:d.overLimit??0,total:L.items.length};}

  /** Which blob a payment to `payee` carries, by the seat's LIVE key (old entry, or the pending one once KeySet landed). */
  async function blobFor(payee,entry){
    const s=state();if(!entry?.blob||!s||!['changing','not_completed'].includes(s.status))return entry;
    const p=(s.pending??[]).find(z=>lc(z.payee)===lc(payee)&&lc(z.merchant)===lc(entry.merchant));
    let k;try{k=await seatKey();}catch{return entry;}
    if(p&&B(k.x)===B(s.newKey.x)&&B(k.y)===B(s.newKey.y))return {...entry,blob:p.blob,epoch:p.epoch};
    return entry;}

  /** kind 5: which grant bytes a signed-merchant payment carries, by the seat's LIVE key. */
  async function grantFor(merchant,bytes){
    const s=state();if(!bytes||!s||!['changing','not_completed'].includes(s.status))return bytes;
    const p=(s.pending??[]).find(z=>z.grant&&lc(z.merchant)===lc(merchant));if(!p)return bytes;
    let k;try{k=await seatKey();}catch{return bytes;}
    return B(k.x)===B(s.newKey.x)&&B(k.y)===B(s.newKey.y)?p.grant:bytes;}

  /** engine hook: hold phone-signed payments while changing (and not yet switched / not timed out). Persists the held request. */
  async function hold({needsPhoneSig,idempotencyKey=null,payee=null,amount=null,agentId=null}={}){
    if(!needsPhoneSig)return null;
    const s=await settle();if(!s||!['changing','awaiting_resign'].includes(s.status))return null;
    const left=Math.max(1,Math.ceil((Number(s.deadline??(Number(s.startedAt)+ttlMs))-now())/1000));const ra=Math.min(RETRY_AFTER_SEC,left);
    const r={state:'retry_later',reason:KEY_CHANGE_REASON,nothingPaid:true,retryAfterSec:ra,retryAfter:ra,
      detail:'The owner is moving Face ID to a new phone. Nothing was sent. Call again in about 30 seconds with the SAME idempotencyKey.',
      say_to_user:'正在换手机钥匙，几分钟后会自动继续。/ Moving to the new phone key. Payments will continue on their own in a few minutes.'};
    if(idempotencyKey){try{kv.put(HELD+String(idempotencyKey).slice(0,120),{at:now(),payee,amount:amount!=null?String(amount):null,agentId});}catch{}}
    return r;}

  const held=()=>(kv.list?.(HELD,SCAN_ALL)??[]).map(e=>({key:e.k.slice(HELD.length),...e.v}));
  function status(){const s=state();if(!s)return {status:'none'};
    const out={status:shownStatus(s),startedAt:s.startedAt,deadline:s.deadline??(Number(s.startedAt)+ttlMs),kept:(s.pending??[]).length,dropped:(s.dropped??[]).length,held:held().length};
    if(out.status==='not_completed')out.message={zh:'换钥匙没完成，已继续用原来的钥匙。',en:'The key change did not finish. The previous key is still in use.'};
    if(out.status==='resign_late')out.message={zh:'新手机还没重新确认信任。打开启付确认一次，之前的信任就会恢复。',en:'The new phone has not re-confirmed your trusts yet. Open Kipurse and confirm once to bring them back.'};
    return out;}
  /** Screen 07 (not_completed) is ONLY the old-phone begin path ('changing') running out; plan B (awaiting_resign / resign_late) can
   *  never show it, whatever the clock says (Claude #163). */
  function shownStatus(s){
    if(RESIGN.includes(s.status))return timedOut(s)||s.status==='resign_late'?'resign_late':'awaiting_resign';
    if(s.status==='changing'&&timedOut(s))return 'not_completed';
    return s.status;}
  function cancel(){const s=state();if(s&&s.status==='changing')save({...s,status:'cancelled',endedAt:now()});else if(s&&s.status==='awaiting_resign')save({...s,status:'resign_late',endedAt:now()});return status();}
  /**
   * HTTP for /phone/keychange/{items,begin,status,cancel}. auth(req) MUST be this tenant's own phone-session check (PS.check):
   * only the owner's phone may put the wallet into "changing" (Claude #158 (1): otherwise anyone could hold a wallet on retry_later).
   * Returns [status, body] or null when the path is not ours.
   */
  async function http({method,path,body,req,auth,query=null}){
    if(!String(path).startsWith('/phone/keychange/'))return null;
    if(typeof auth!=='function'||!auth(req))return [401,{error:'phone_session_required'}];
    const sub=String(path).slice('/phone/keychange/'.length);
    try{
      if(sub==='items'&&method==='GET'){await settle();const L=await list();const st=status().status;
        if(query&&(query.offset!=null||query.limit!=null))return [200,pageOf(L,query,{status:st})];   // decision 287: build 131 pages
        return [200,{...L,status:st}];}
      if(sub==='resign'&&method==='POST')return [200,await resign(body??{})];
      if(sub==='status'&&method==='GET'){await settle();return [200,status()];}
      if(sub==='begin'&&method==='POST')return [200,await begin(body??{})];
      if(sub==='cancel'&&method==='POST')return [200,cancel()];
    }catch(e){const c=String(e?.code??'key_change_failed');return [['key_change_busy','key_change_rate_limited','no_resign_open','key_not_live','change_mismatch'].includes(c)?409:400,{error:c,...(e?.refused?{refused:e.refused}:{})}];}
    return [404,{error:'not_found'}];
  }
  return {list,begin,resign,onKeySet,sync,settle,blobFor,grantFor,hold,status,cancel,held,state,http};
}

/** Does this payment carry a phone-seat signature (kind 4 / 5 / 6)? */
export function needsPhoneSig({route,ownerApproval,signedOrder,ownerAsk}){
  if(route?.inline)return true;                                         // kind 6 KPTR
  if(String(ownerApproval?.signature??'').toLowerCase().startsWith(INLINE_TRUST_TAG))return true;
  if(signedOrder?.grant)return true;                                    // kind 5 grant bytes
  if(ownerAsk===true&&ownerApproval?.signature)return true;             // kind 4 Face ID approval of an ask
  return false;
}
