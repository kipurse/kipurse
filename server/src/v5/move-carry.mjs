// SPDX-License-Identifier: AGPL-3.0-only
// KIP-49 decision 266 (owner t1558 / t1559 / t1560): after an owner-signed wallet move (V5.4 -> V5.5 -> v5.5s) the NEW wallet's tenant
// was created with only {permission, phone} and an empty agents list. Everything the owner set up on the old wallet stayed in the
// retired tenant's files: connected AIs (OAuth agents + tokens), Siri connection, AI spending limits (everyday KV), the records cache.
// The app then showed every AI "[zh]", "[zh]" and no old records.
//
// This module carries that data over WITHOUT moving or deleting anything of the old wallet:
//   - one-time, idempotent copy (flag S.movedCarry) of AI connections / Siri / text-retention into the new tenant's state, the token
//     agents file, and the everyday-limits KV row (only when the new wallet has none);
//   - read-only views of the earlier wallets (records transfers, AI purchases, trusted merchants on chain) merged at read time.
// Money paths are untouched: no permission, no idempotency / claims / mandates are copied (0A#7 five duplicate-protection layers).
import fs from 'node:fs';
import {getAddress,parseAbiItem} from 'viem';
import {kvKey} from './store.mjs';
import {classify,withBalances} from './ledger.mjs';

const lc=a=>String(a??'').toLowerCase();
const clone=o=>o===undefined?undefined:JSON.parse(JSON.stringify(o));
const emptyObj=o=>!o||typeof o!=='object'||Object.keys(o).length===0;

/** Earlier wallets of `wallet` (same owner, registry movedFrom chain + retired records that lead here), oldest first. */
export function priorRecords(reg,wallet,followMoved,movedFromChain){
  const list=(movedFromChain(reg,wallet,followMoved)??[]).filter(r=>r&&lc(r.wallet)!==lc(wallet));
  return [...list].sort((a,b)=>Number(a.fromBlock??0)-Number(b.fromBlock??0));}

const MAGIC=Buffer.from('KPE1');

/** Read a prior tenant's JSON file WITHOUT ever rewriting it. Encrypted (KPE1): opened with that wallet's own store. Plaintext:
 *  parsed directly; the encrypting store is NOT used (its readJson would migrate = rewrite the old file). null if unreadable. */
export function readTenantJson(file,store,{encryptedCapable=!!store}={}){
  try{if(!file||!fs.existsSync(file))return null;
    const buf=fs.readFileSync(file);
    if(buf.length>=4&&buf.subarray(0,4).equals(MAGIC))return encryptedCapable&&store?store.readJson(file,null):null;
    return JSON.parse(buf.toString('utf8'));}catch{return null;}}

/** One-time carry of AI connections (OAuth agents + tokens), Siri and token agents from the earlier wallets into the current tenant.
 *  Newest earlier wallet first, so a newer earlier wallet wins. Never overwrites something the current wallet already has.
 *  Does NOT set the done flag (the caller commits after the KV part). Returns counts only (never token material). */
/** Claude #145 (3) (decision 268): only STILL-VALID connections are carried.
 *  - The source is the NEWEST earlier wallet whose state file is readable. An AI the owner disconnected there (its record / tokens
 *    deleted) is therefore not taken from an older wallet, so it cannot come back.
 *  - A connection record marked revoked is skipped, and so are its tokens / refresh tokens.
 *  - An OAuth token is carried only if its agent record exists (and is not revoked) in that source and the token is not expired. */
export function carryMovedSettings({S,agents,priors,readPriorState,readPriorAgents,nowS=Date.now()/1000}){
  const out={oauthAgents:0,oauthTokens:0,tokenAgents:0,siri:false,changed:false,skippedRevoked:0,source:null};
  if(S.movedCarry?.done){out.already=true;return out;}
  let src=null,ps=null,pa=[];
  for(const p of [...priors].reverse()){   // newest earlier wallet first
    let st=null;try{st=readPriorState(p);}catch{st=null;}
    if(st&&typeof st==='object'){src=p;ps=st;try{pa=readPriorAgents(p)??[];}catch{pa=[];}break;}}
  if(!src){out.source='none_readable';return out;}
  out.source=String(src.wallet??'').slice(0,10).toLowerCase();
  const revokedIds=new Set(Object.entries(ps.revokedAgents??{}).filter(([,v])=>v).map(([k])=>k));
  const liveAgent=id=>{const a=ps.oauthAgents?.[id];return !!a&&!a.revoked&&!revokedIds.has(id);};
  if(!emptyObj(ps.oauthAgents)){S.oauthAgents??={};for(const [id,a] of Object.entries(ps.oauthAgents)){
    if(a?.revoked||revokedIds.has(id)){out.skippedRevoked++;continue;}
    if(!S.oauthAgents[id]){S.oauthAgents[id]=clone(a);out.oauthAgents++;out.changed=true;}}}
  if(!emptyObj(ps.oauth)){S.oauth??={};for(const part of ['clients','pending','codes','tokens','refresh'])S.oauth[part]??={};
    for(const part of ['clients','tokens','refresh']){const t=ps.oauth[part];if(emptyObj(t))continue;
      for(const [k,v] of Object.entries(t)){
        if(part!=='clients'){const aid=v?.agentId;if(!aid||!liveAgent(aid)){out.skippedRevoked++;continue;}
          if(v?.exp!=null&&Number(v.exp)<=nowS)continue;}
        if(S.oauth[part][k]===undefined){S.oauth[part][k]=clone(v);if(part!=='clients')out.oauthTokens++;out.changed=true;}}}}
  if(ps.siriAgent&&!ps.siriAgent.revoked&&!S.siriAgent){S.siriAgent=clone(ps.siriAgent);out.siri=true;out.changed=true;}
  if(!emptyObj(ps.agentLastSeen)){S.agentLastSeen??={};for(const [k,v] of Object.entries(ps.agentLastSeen))if(!S.agentLastSeen[k]||String(v)>String(S.agentLastSeen[k])){S.agentLastSeen[k]=v;out.changed=true;}}
  if(ps.textRetentionDays!=null&&S.textRetentionDays==null){S.textRetentionDays=ps.textRetentionDays;out.changed=true;}
  const revTok=new Set((ps.revokedAgentTokens??[]).map(h=>String(h).toLowerCase()));
  if(Array.isArray(pa)&&Array.isArray(agents))for(const a of pa)if(a&&a.id&&!a.disabled&&!(a.tokenSha256&&revTok.has(String(a.tokenSha256).toLowerCase()))&&!agents.some(x=>x.id===a.id)){agents.push(clone(a));out.tokenAgents++;out.changed=true;}
  return out;}

/** Carry the everyday (AI) limits KV row from the newest earlier wallet that has one, only if the current wallet has none. */
export function carryEveryday({KV,wallet,priors}){
  const key=w=>kvKey('everyday',null,lc(w));
  if(KV.get(key(wallet)))return {copied:false,reason:'current_has_limits'};
  for(const p of [...priors].reverse()){const v=KV.get(key(p.wallet));if(v){KV.put(key(wallet),clone(v));return {copied:true,from:lc(p.wallet).slice(0,10)};}}
  return {copied:false,reason:'no_prior_limits'};}


// ======================= records across a move ([zh] · [zh] · [zh]) =======================
const usd6=a=>{const n=BigInt(a),m=n<0n?-n:n,w=m/1000000n,f=(m%1000000n).toString().padStart(6,'0').replace(/0+$/,'');return f?`${w}.${f}`:`${w}`;};

/** Read a prior wallet's ledger cache (public on-chain transfers only) WITHOUT rewriting it. */
export function readLedgerCache(file){
  try{if(!file||!fs.existsSync(file))return null;const buf=fs.readFileSync(file);if(buf.length>=4&&buf.subarray(0,4).equals(MAGIC))return null;
    const j=JSON.parse(buf.toString('utf8'));return {next:Number(j.next??0),transfers:(j.transfers??[]).map(x=>({...x,value:BigInt(x.value)}))};}catch{return null;}}

/** One timeline for the current wallet and every earlier wallet of the same owner (oldest first in `lineage`, current last).
 *  lineage: [{wallet, vault, transfers:[{tx,block,t,li,from,to,value}]}]
 *  - a transaction that only moves USDC between the owner's own wallets / vaults (a move, a vault top-up from an own wallet) is
 *    ONE row "[zh]" (delta 0, total unchanged), never a [zh] on the other;
 *  - every other row is classified exactly as before for the wallet it happened on; rows of earlier wallets carry oldWallet:true. */
export function lineageLedger(lineage,{owner=null,paymasters=[],ownerPaymasters=[],feeTo=null,names={},extraOwn=[]}={}){
  const own=new Set(extraOwn.filter(Boolean).map(lc));for(const l of lineage){own.add(lc(l.wallet));if(l.vault)own.add(lc(l.vault));}
  const cur=lineage[lineage.length-1];
  const all=new Map();for(const l of lineage)for(const x of l.transfers??[])all.set(x.tx+':'+x.li,{...x,value:BigInt(x.value)});
  const byTx=new Map();for(const x of [...all.values()].sort((a,b)=>a.block-b.block||a.li-b.li)){if(!byTx.has(x.tx))byTx.set(x.tx,[]);byTx.get(x.tx).push(x);}
  const internal=new Set();
  // decision 266: only transfers that touch an own wallet/vault decide; the owner's own Base Account coinbase-paymaster USDC fee is in the
  // same tx (ledger lists the owner's transfers too) and must not turn the move back into "[zh]".
  if(lineage.length>1)for(const [tx,xs] of byTx){const t=xs.filter(x=>own.has(lc(x.from))||own.has(lc(x.to)));
    if(t.length&&t.every(x=>own.has(lc(x.from))&&own.has(lc(x.to))))internal.add(tx);}
  const rows=[];const seen=new Set();
  for(let i=0;i<lineage.length;i++){const l=lineage[i];const isOld=i<lineage.length-1;
    const part=classify((l.transfers??[]).filter(x=>!internal.has(x.tx)),{wallet:l.wallet,vault:l.vault??l.wallet,paymasters,names,owner,ownerPaymasters,feeTo});
    for(const r of part){const k=r.tx+'|'+r.account;if(seen.has(k))continue;seen.add(k);
      rows.push(isOld&&r.account!=='owner'?{...r,oldWallet:true,walletOf:getAddress(l.wallet)}:r);}}
  for(const tx of internal){const xs=byTx.get(tx);const k=tx+'|wallet';if(seen.has(k))continue;seen.add(k);
    // amount that arrived in the newest wallet of the lineage touched by this tx
    // moved = USDC that went from an earlier own wallet/vault into the newest own wallet/vault of this tx (the whole amount moved)
    const idx=new Map();lineage.forEach((l,i)=>{idx.set(lc(l.wallet),i);if(l.vault)idx.set(lc(l.vault),i);});
    let moved=0n;for(const x of xs){const a=idx.get(lc(x.from)),b=idx.get(lc(x.to));if(a!==undefined&&b!==undefined&&b>a)moved+=x.value;}
    rows.push({tx,block:xs[0].block,t:xs[0].t,account:'wallet',kind:'move',delta:'0',moved:moved.toString(),zh:moved>0n?`钱包搬家 ${usd6(moved)} USDC（总额不变）`:'钱包内部调整（总额不变）'});}
  rows.sort((a,b)=>a.block-b.block);
  // balances: walk back from the CURRENT totals (older wallets are empty after a move)
  return rows;}

/** Balances after each row, walking back from the CURRENT wallet + vault totals. */
export function withLineageBalances(rows,current){return withBalances(rows,{wallet:current.wallet??0,vault:current.vault??0}).rows;}

// ======================= trusted merchants on chain ([zh]) =======================
const EV_TRUSTED=parseAbiItem('event Trusted(address indexed account, bytes32 indexed merchant, string name, uint64 epoch, address[] payees, address[] signers, uint160 single, uint160 daily, uint64 expiry)');
const EV_UNTRUSTED=parseAbiItem('event Untrusted(address indexed account, bytes32 indexed merchant, uint64 epoch)');
const TRUST_VIEW=[{type:'function',name:'trustOf',stateMutability:'view',inputs:[{name:'a',type:'address'},{name:'m',type:'bytes32'}],
  outputs:[{name:'epoch',type:'uint64'},{name:'expiry',type:'uint64'},{name:'active',type:'bool'},{name:'single',type:'uint160'},{name:'daily',type:'uint160'}]}];

/** Trusted merchant DOMAINS of one or more (trust contract, wallet) pairs, from the trust contracts' own Trusted / Untrusted events,
 *  each confirmed with trustOf(wallet, merchant).active. Incremental + cached on disk (public chain data), so reads are served from
 *  memory; the chain is only read in the background. pairs: [{trust, account, fromBlock}] (current wallet first). */
const FAIL_BACKOFF_MS=30000;   // t1584 decision 290 (3)b: cap of the back-off after a failed scan
export function createChainTrustList({pub,pairs,file=null,step=10000n/* t1584 decision 290 (3)d: was 500000 (above the public RPC's getLogs range) */,minIntervalMs=60000,now=()=>Date.now()}){
  let cache={pairs:{}};try{const j=JSON.parse(fs.readFileSync(file,'utf8'));if(j&&j.pairs)cache=j;}catch{}
  const save=()=>{if(!file)return;try{fs.writeFileSync(file+'.tmp',JSON.stringify(cache));fs.renameSync(file+'.tmp',file);}catch{}};
  const key=p=>lc(p.trust)+':'+lc(p.account);
  let last=0,busy=null,lastErr=null;
  async function scanPair(p){
    const k=key(p);const c=cache.pairs[k]??={next:Number(p.fromBlock??0),events:[]};
    const head=Number(await pub.getBlockNumber());let span=step;
    while(c.next<=head){const to=Math.min(head,c.next+Number(span)-1);let logs=[];
      try{for(const e of [EV_TRUSTED,EV_UNTRUSTED])logs.push(...(await pub.getLogs({address:getAddress(p.trust),event:e,args:{account:getAddress(p.account)},fromBlock:BigInt(c.next),toBlock:BigInt(to)})).map(l=>({e:e.name,l})));}
      catch(e){if(span>1000n&&to-c.next+1>1000){span/=5n;continue;}throw e;}
      const seen=new Set(c.events.map(x=>x.tx+':'+x.li));
      for(const {e,l} of logs){const id=l.transactionHash+':'+l.logIndex;if(seen.has(id))continue;seen.add(id);
        c.events.push({e,tx:l.transactionHash,li:l.logIndex,block:Number(l.blockNumber),merchant:l.args.merchant,name:l.args.name??null,
          single:l.args.single!=null?String(l.args.single):null,daily:l.args.daily!=null?String(l.args.daily):null,expiry:l.args.expiry!=null?Number(l.args.expiry):null,
          ...(l.args.payees?{payees:l.args.payees}:{}),...(l.args.signers?{signers:l.args.signers}:{})});}   // decision 268 (t1562): payees/signers kept so a move can re-apply every trust
      c.next=to+1;if(to<head)save();/* t1584 decision 290 (3)d: progress kept per window */}
  }
  async function confirm(){
    for(const p of pairs){const c=cache.pairs[key(p)];if(!c)continue;
      const ms=[...new Set(c.events.map(x=>x.merchant))];
      for(const m of ms){try{const r=await pub.readContract({address:getAddress(p.trust),abi:TRUST_VIEW,functionName:'trustOf',args:[getAddress(p.account),m]});
        c.active??={};c.active[m]={active:!!r[2],expiry:Number(r[1]),single:String(r[3]),daily:String(r[4])};}catch{}}}
  }
  async function refresh({force=false}={}){if(!force&&now()-last<minIntervalMs)return;if(busy)return busy;
    busy=(async()=>{try{for(const p of pairs)await scanPair(p);await confirm();save();last=now();lastErr=null;}catch(e){last=now()-Math.max(0,minIntervalMs-FAIL_BACKOFF_MS);/* t1584 decision 290 (3)b: back off after a failure too, at most 30 s */lastErr=String(e?.shortMessage??e?.message??e).slice(0,80);}finally{busy=null;}})();
    return busy;}
  /** From memory only (no RPC). Newest pair (current wallet) wins for the same domain. */
  function list(){
    const out=new Map();const nowS=Math.floor(now()/1000);
    // Claude #145 (1): ONLY the current wallet's trust counts. A trust on an earlier (retired) wallet does not apply to the new wallet,
    // so it must never be listed as currently trusted.
    for(const p of pairs.slice(0,1)){const c=cache.pairs[key(p)];if(!c)continue;
      const latest=new Map();for(const x of [...c.events].sort((a,b)=>a.block-b.block||a.li-b.li))latest.set(x.merchant,x);
      for(const [m,x] of latest){if(x.e!=='Trusted')continue;const a=c.active?.[m];if(a&&!a.active)continue;
        const name=String(x.name??'').toLowerCase();if(!name)continue;
        const expiry=a?.expiry??x.expiry??0;if(expiry&&expiry<=nowS)continue;
        out.set(name,{domain:name,single:String(a?.single??x.single??'0'),daily:String(a?.daily??x.daily??'0'),expiry:Number(expiry),active:true,source:'chain'});}}
    return [...out.values()];}
  const ready=()=>pairs.every(p=>{const c=cache.pairs[key(p)];return !!c;});
  /** decision 268 (owner t1562): FULL trust records (merchant, name, payees, signers, caps, expiry) of the CURRENT pair, for carrying every
   *  trusted merchant into a new wallet on a move. Active on chain (trustOf) and not expired; records without payees/signers are reported
   *  in `incomplete` so the caller can refuse instead of silently dropping them. */
  function records(){
    const p=pairs[0];const out=[];const incomplete=[];if(!p)return {records:out,incomplete};
    const c=cache.pairs[key(p)];if(!c)return {records:out,incomplete};
    const nowS=Math.floor(now()/1000);const latest=new Map();
    for(const x of [...c.events].sort((a,b)=>a.block-b.block||a.li-b.li))latest.set(x.merchant,x);
    for(const [m,x] of latest){if(x.e!=='Trusted')continue;const a=c.active?.[m];if(a&&!a.active)continue;
      const expiry=a?.expiry??x.expiry??0;if(expiry&&expiry<=nowS)continue;
      if(!Array.isArray(x.payees)||!Array.isArray(x.signers)){incomplete.push(x.name??m);continue;}
      out.push({merchant:m,name:x.name,payees:x.payees,signers:x.signers,single:String(a?.single??x.single??'0'),daily:String(a?.daily??x.daily??'0'),expiry:Number(expiry)});}
    return {records:out,incomplete};}
  return {refresh,list,records,ready,error:()=>lastErr};}

// ======================= one shared scan of every lineage address (records across a move) =======================
/** USDC Transfer logs touching ANY address of the owner's lineage (earlier wallets + vaults + current wallet + vault), scanned once,
 *  incrementally, cached on disk in the CURRENT tenant dir (public chain data). Reads are served from memory. */
export function createLineageTransfers({pub,token,addresses,fromBlock,file=null,seed=[],seedNext=0,step=10000n/* t1584 decision 290 (3)d */,minIntervalMs=30000,now=()=>Date.now()}){
  const T=parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
  const A=[...new Set(addresses.filter(Boolean).map(a=>getAddress(a)))];
  let cache={next:Number(fromBlock),transfers:[]};
  try{const j=JSON.parse(fs.readFileSync(file,'utf8'));if(j&&Array.isArray(j.addresses)&&JSON.stringify(j.addresses.map(lc))===JSON.stringify(A.map(lc))&&j.from===Number(fromBlock))cache=j;}catch{}
  // decision 266: seed from the earlier wallets' own ledger caches (already scanned ranges) so the first background scan only reads what is missing
  if(!cache.seeded&&seedNext>cache.next){cache.next=Number(seedNext);cache.seeded=true;}
  // decision 269: always merge the seed (deduplicated). Before, a lineage file that already existed but was still incomplete
  // (written by an earlier background scan) blocked the seed, so the first read could miss the move row.
  if(seed.length){const seen=new Set(cache.transfers.map(x=>x.tx+':'+x.li));for(const x of seed){const k=x.tx+':'+x.li;if(seen.has(k))continue;seen.add(k);cache.transfers.push({...x,value:BigInt(x.value)});}}
  cache.transfers=(cache.transfers??[]).map(x=>({...x,value:BigInt(x.value)}));
  const save=()=>{if(!file)return;try{fs.writeFileSync(file+'.tmp',JSON.stringify({...cache,addresses:A,from:Number(fromBlock),transfers:cache.transfers.map(x=>({...x,value:x.value.toString()}))}));fs.renameSync(file+'.tmp',file);}catch{}};
  let last=0,busy=null,lastErr=null,reachedTo=null;
  async function scan(){
    const head=Number(await pub.getBlockNumber());let span=step;
    while(cache.next<=head){const to=Math.min(head,cache.next+Number(span)-1);let logs=[];
      try{for(const side of ['from','to'])logs.push(...await pub.getLogs({address:token,event:T,args:{[side]:A},fromBlock:BigInt(cache.next),toBlock:BigInt(to)}));}
      catch(e){if(span>1000n&&to-cache.next+1>1000){span/=5n;continue;}throw e;}
      const seen=new Set(cache.transfers.map(x=>x.tx+':'+x.li));const tc=new Map();
      for(const l of logs){const k=l.transactionHash+':'+l.logIndex;if(seen.has(k))continue;seen.add(k);const bn=Number(l.blockNumber);
        let t=l.blockTimestamp!=null?Number(l.blockTimestamp):null;
        if(t==null){if(!tc.has(bn))tc.set(bn,Number((await pub.getBlock({blockNumber:l.blockNumber})).timestamp));t=tc.get(bn);}
        cache.transfers.push({tx:l.transactionHash,block:bn,t,li:l.logIndex,from:l.args.from,to:l.args.to,value:l.args.value});}
      cache.next=to+1;if(to<head)save();/* t1584 decision 290 (3)d: progress kept per window */}
    reachedTo=head;/* t1584 decision 290 (3)c: [fromBlock, head at the start of this scan] is scanned with no gap: cache.next only moves past a window whose
       getLogs succeeded, so a failure leaves next at the first unscanned block and nothing after it is ever counted */save();}
  async function refresh({force=false}={}){if(!force&&now()-last<minIntervalMs)return;if(busy)return busy;
    busy=scan().then(()=>{last=now();lastErr=null;}).catch(e=>{last=now()-Math.max(0,minIntervalMs-FAIL_BACKOFF_MS);/* t1584 decision 290 (3)b */lastErr=String(e?.shortMessage??e?.message??e).slice(0,80);}).finally(()=>{busy=null;});
    return busy;}
  /** decision 269: true when the scan reached `head` (inclusive). */
  /* t1584 decision 290 (3)c: once a scan in this process reached the head it started from, the lineage is caught up (new blocks keep coming every 2 s,
     so comparing with a NEW head was almost never true and lineageComplete never became true). */
  const caughtUp=async()=>{if(reachedTo!=null&&cache.next-1>=reachedTo)return true;try{return cache.next-1>=Number(await pub.getBlockNumber());}catch{return false;}};
  return {refresh,transfers:()=>cache.transfers.map(x=>({...x})),scannedTo:()=>cache.next-1,error:()=>lastErr,caughtUp};}
