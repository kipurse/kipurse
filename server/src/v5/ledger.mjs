// SPDX-License-Identifier: AGPL-3.0-only
// BALANCE LEDGER (read-only): every USDC balance change of the agent wallet and its fee vault, straight from on-chain Transfer logs.
// One row per (tx, account) with signed delta, short Chinese reason and the resulting balance. Opening balance = current - sum(deltas),
// so no archive reads are needed. Scans incrementally and caches to a JSON file; never sends anything.
import fs from 'node:fs';import {parseAbiItem,getAddress} from 'viem';
import {RETIRED_FEE_TO} from './operator-constants.mjs';
import {rpcErrCode,rpcRecentPrimaryErrCode} from './rpc.mjs';   // t1586 decision 297: history-floor probe   // t1346: past fees to the retired fee addresses stay classified as fees (read only)
const T=parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
const lc=a=>String(a).toLowerCase();const usd=a=>{const n=BigInt(a),s=n<0n?'-':'',m=n<0n?-n:n,w=m/1000000n,f=(m%1000000n).toString().padStart(6,'0').replace(/0+$/,'');return s+(f?`${w}.${f}`:`${w}`);};
/** transfers: [{tx,block,t,li,from,to,value(bigint)}] -> rows (oldest first) for wallet + vault. names: {lowercase addr: 'label'}. */
export function classify(transfers,{wallet,vault,paymasters=[],names={},owner=null,ownerPaymasters=[],feeTo=null}){const W=lc(wallet),V=lc(vault),PM=new Set(paymasters.map(lc)),O=owner?lc(owner):null,OPM=new Set(ownerPaymasters.map(lc)),FEE=feeTo?new Set([lc(feeTo),...RETIRED_FEE_TO]):null/* t1346: history still shows fees paid to the retired addresses as fees */;const by=new Map();
  for(const x of [...transfers].sort((a,b)=>a.block-b.block||a.li-b.li)){if(!by.has(x.tx))by.set(x.tx,[]);by.get(x.tx).push(x);}
  const rows=[];const nm=a=>names[lc(a)]??(lc(a).slice(0,6)+'…'+lc(a).slice(-4));
  for(const [tx,xs] of by){const t=xs[0].t,block=xs[0].block;const d=acc=>xs.reduce((s,x)=>s+(lc(x.to)===acc?x.value:0n)-(lc(x.from)===acc?x.value:0n),0n);
    const wd=d(W),vd=d(V);const payee=xs.filter(x=>lc(x.from)===V&&!PM.has(lc(x.to))&&lc(x.to)!==W);const paid=payee.reduce((s,x)=>s+x.value,0n);
    const pmNet=xs.reduce((s,x)=>s+(lc(x.from)===V&&PM.has(lc(x.to))?x.value:0n)-(lc(x.to)===V&&PM.has(lc(x.from))?x.value:0n),0n);
    if(wd!==0n){let kind,zh;
      if(wd>0n){kind='deposit';const src=xs.find(x=>lc(x.to)===W);zh=`充值（来自 ${nm(src.from)}）`;}
      else if(paid>0n){kind='payment';const over=-wd-paid;zh=`AI 付款 ${usd(paid)} 给 ${nm(payee[0].to)}`+(over>0n?`（含手续费 ${usd(over)}）`:'');}
      else{/* t1129: split the wallet's own USDC network fee (official fee address) from the amount that really left to someone. */
        const outs=xs.filter(x=>lc(x.from)===W&&lc(x.to)!==W&&lc(x.to)!==V);const fee=FEE?outs.filter(x=>FEE.has(lc(x.to))).reduce((s,x)=>s+x.value,0n):0n;const main=outs.filter(x=>!FEE||!FEE.has(lc(x.to)));const sent=main.reduce((s,x)=>s+x.value,0n);
        if(fee>0n&&sent===0n){kind='walletfee';zh=`手续费 ${usd(fee)}（钱包操作，用 USDC 付）`;rows.push({tx,block,t,account:'wallet',kind,delta:wd.toString(),zh,detail:{fee:fee.toString()}});}
        else{const dst=main[0]??xs.find(x=>lc(x.from)===W);kind='withdraw';zh=`转出到 ${nm(dst.to)}`+(fee>0n?` ${usd(sent)}，手续费 ${usd(fee)}`:'');rows.push({tx,block,t,account:'wallet',kind,delta:wd.toString(),zh,detail:fee>0n?{sent:sent.toString(),fee:fee.toString()}:undefined});}}
      if(kind!=='walletfee'&&kind!=='withdraw')rows.push({tx,block,t,account:'wallet',kind,delta:wd.toString(),zh,detail:paid>0n?{paid:paid.toString(),overhead:(-wd-paid).toString()}:undefined});}
    if(O){const fee=xs.filter(x=>lc(x.from)===O&&OPM.has(lc(x.to))).reduce((a,x)=>a+x.value,0n);if(fee>0n)rows.push({tx,block,t,account:'owner',kind:'ownerfee',delta:(-fee).toString(),zh:'确认手续费 · 你的 Base Account'});}
    if(vd!==0n){let kind,zh;
      if(paid>0n&&wd<0n){kind='settle';zh=`备用金：收回本笔费用 ${usd(-wd-paid+0n)}，付手续费 ${usd(pmNet)}`;}
      else if(pmNet!==0n&&xs.every(x=>[lc(x.from),lc(x.to)].some(a=>a===V||PM.has(a)))){kind='gas';zh='备用金：付手续费（钱包操作）';}
      else if(vd>0n){kind='topup';zh='备用金充值';}else{kind='vault-out';zh='备用金转出';}
      rows.push({tx,block,t,account:'vault',kind,delta:vd.toString(),zh});}}
  return rows;}
/** Adds `balance` after each row, walking back from the current balances. */
export function withBalances(rows,current){const bal={wallet:BigInt(current.wallet),vault:BigInt(current.vault)};const out=rows.map(r=>({...r}));
  for(let i=out.length-1;i>=0;i--){const r=out[i];if(!(r.account in bal)){r.balance=null;continue;}r.balance=bal[r.account].toString();bal[r.account]-=BigInt(r.delta);}
  return {rows:out,opening:{wallet:bal.wallet.toString(),vault:bal.vault.toString()}};}
/** Incremental scanner. pub: viem public client. Adapts the log range to what the RPC allows. */
/** t1586 decision 297: process-wide servable-history floor of the node chain (a public node keeps only a rolling ~310 days of eth_getLogs). Re-tested daily. */
const FLOOR={block:0,at:0};
export function _ledgerFloorReset(){FLOOR.block=0;FLOOR.at=0;}
const FAIL_BACKOFF_MS=30000;   // t1584 decision 290 (3)b: cap of the back-off after a failed scan
export function createLedger({pub,token,wallet,vault,paymasters,names,owner=null,ownerPaymasters=[],feeTo=null/* t1138 (decision 70): was dropped, so t1129 fee rows never reached the app */,fromBlock,file,minIntervalMs=30000,now=()=>Date.now(),index=null,maxWindows=25,maxSpan=10000n/* t1585 decision 293: per-scan window budget + window cap */,farBlocks=1_296_000/* t1586 decision 297: 30 days of Base blocks: only a start this far behind head can be 'below the node's history' */,floorTtlMs=86_400_000,floorMarginBlocks=86_400/* the node's own history edge moves ~43,200 blocks a day: start 2 days above the found floor so a floor cached for 24 h is still inside the window for the next wallet */,floorState=FLOOR,onHistoryFloor=()=>{},isUnservable=e=>rpcErrCode(e)==='bad_params'||rpcRecentPrimaryErrCode(3000)==='bad_params'/* t1405 (decision 190): shared createTransferIndex; null = legacy per-wallet scan */}){
  let cache={next:Number(fromBlock),transfers:[]};try{const j=JSON.parse(fs.readFileSync(file,'utf8'));if(j.wallet===lc(wallet)&&j.from===Number(fromBlock)&&(j.owner??null)===(owner?lc(owner):null))cache=j;}catch{}
  cache.transfers=(cache.transfers??[]).map(x=>({...x,value:BigInt(x.value)}));let last=0,busy=null,span=2000n;let complete=false;/* t1585 Claude #187 (decision 132): true only after a scan that reached the head it started from */const tcache=new Map();
  const save=()=>{try{fs.writeFileSync(file+'.tmp',JSON.stringify({...cache,wallet:lc(wallet),owner:owner?lc(owner):null,from:Number(fromBlock),transfers:cache.transfers.map(x=>({...x,value:x.value.toString()}))}));fs.renameSync(file+'.tmp',file);}catch{}};
  const IA=[wallet,vault,owner].filter(Boolean);
  if(index){cache={next:index.scannedTo(IA)+1,transfers:index.transfersFor(IA,fromBlock)};}/* t1405: rows show right after a restart, before any scan */
  async function scanIndexed(force=false){const fresh=index.track(IA,fromBlock)>0||index.scannedTo(IA)<Number(fromBlock);await index.refresh({force:fresh||force});
    if(force)await index.refresh({force:true});   // decision 275: a scan already running may have started before the new block; run once more
    cache={next:index.scannedTo(IA)+1,transfers:index.transfersFor(IA,fromBlock)};
    complete=false;if(index.failed?.(IA))throw Object.assign(Error('index: this wallet could not be read'),{code:'index_address_failed'});complete=true;/* t1412: rows so far are kept; the wallet reports "can't read right now" like the legacy scan */}
  async function servable(b){try{await pub.getLogs({address:token,event:T,args:{from:[getAddress(wallet)]},fromBlock:BigInt(b),toBlock:BigInt(b+99)});return true;}
    catch(e){if(isUnservable(e))return false;throw Object.assign(Error('floor probe inconclusive'),{inconclusive:true});}}
  /** The earliest block this node chain serves getLogs for, found by bisection (one probe = one 100-block getLogs). null = not sure. Never above head-farBlocks. */
  async function resolveFloor(head){const top=head-farBlocks;
    if(floorState.block&&now()-floorState.at<floorTtlMs&&floorState.block<=top)return floorState.block;
    let lo=cache.next,hi=top;if(hi<=lo||!await servable(hi))return null;
    while(hi-lo>20000){const mid=Math.floor((lo+hi)/2);if(await servable(mid))hi=mid;else lo=mid;}
    const f=Math.min(hi+floorMarginBlocks,top);floorState.block=f;floorState.at=now();return f;}
  async function scan(force=false){if(index)return scanIndexed(force);const head=Number(await pub.getBlockNumber());const A=[getAddress(wallet),getAddress(vault),...(owner?[getAddress(owner)]:[])];
    /* t1585 decision 293 (KIP-52): a wallet far behind the head (a long-dormant production wallet: ~14.8M blocks) used to burst thousands of getLogs per refresh until the
       node throttled, then fail the whole scan and never save (progress only in memory, lost on restart). Now at most maxWindows windows per scan
       (the next refresh continues; not a failure) and every window is saved. A wallet at the head needs one window, so nothing changes for it. */
    let windows=0,floorTried=false;
    while(cache.next<=head){if(windows>=maxWindows)break;windows++;const to=Math.min(head,cache.next+Number(span)-1);let logs=[];
      try{for(const side of ['from','to'])logs.push(...await pub.getLogs({address:token,event:T,args:{[side]:A},fromBlock:BigInt(cache.next),toBlock:BigInt(to)}));}
      catch(e){
        /* t1586 decision 297 (KIP-52 follow-up, Claude #190): a window that starts far behind head can be refused because it is OLDER than the node's rolling
           getLogs history (a dormant production wallet: -32602 from the main node for every window, then the quota-exhausted fallback). Once per scan: find the
           servable floor and start there; the rows older than it are not read by the server (ledgerComplete stays false, historyFloor says where).
           A -32602 close to head (a lagging node), a rate limit or a timeout never moves the start (the probe must be sure). */
        if(!floorTried&&head-cache.next>farBlocks){floorTried=true;let f=null;try{f=await resolveFloor(head);}catch{f=null;}
          if(f&&f>cache.next){cache.next=f;cache.historyFloor=f;save();try{onHistoryFloor(f);}catch{}continue;}}
        if(span>50n&&to-cache.next+1>50){span/=2n;continue;}throw e;}/* t1584 decision 290 (3)b: a range already <= 50 blocks (at the head) is not retried smaller: the next refresh retries it */
      const seen=new Set(cache.transfers.map(x=>x.tx+':'+x.li));
      for(const l of logs){const k=l.transactionHash+':'+l.logIndex;if(seen.has(k))continue;seen.add(k);const bn=Number(l.blockNumber);
        if(!tcache.has(bn))tcache.set(bn,Number((await pub.getBlock({blockNumber:l.blockNumber})).timestamp));
        cache.transfers.push({tx:l.transactionHash,block:bn,t:tcache.get(bn),li:l.logIndex,from:l.args.from,to:l.args.to,value:l.args.value});}
      cache.next=to+1;save();if(span<BigInt(maxSpan))span=span*2n>BigInt(maxSpan)?BigInt(maxSpan):span*2n;/* t1129: grow back after a temporary RPC limit, so the ledger catches up */}
    complete=cache.next>head&&!cache.historyFloor;save();}
  // decision 275 (owner t1567: a completed purchase shows in records right after chain confirmation): refresh({force:true}) skips the
  // 30 s throttle; if a scan is running it waits for it and scans once more (that scan may have started before the new block).
  async function refresh({force=false}={}){if(!force&&now()-last<minIntervalMs)return;if(busy){if(!force)return busy;try{await busy;}catch{}if(busy)return busy;}
    busy=scan(force).then(()=>{last=now();},e=>{complete=false;last=now()-Math.max(0,minIntervalMs-FAIL_BACKOFF_MS);throw e;}/* t1584 decision 290 (3)b: a failed scan waits min(throttle, 30 s) before a plain refresh retries (no rescan on every read); force still scans at once (decision 275) */).finally(()=>{busy=null;});return busy;}
  /** Rows newest first, with balances; current = {wallet,vault} atomic balances right now. */
  function view(current,{limit=200}={}){const {rows,opening}=withBalances(classify(cache.transfers,{wallet,vault,paymasters,names,owner,ownerPaymasters,feeTo}),current);return {rows:rows.reverse().slice(0,limit),opening,fromBlock:Number(fromBlock),scannedTo:cache.next-1,historyFloor:cache.historyFloor??null};}
  // delete-everything: drop the local cache (it only mirrors public on-chain transfers and is rebuilt from the chain on demand).
  function forget(){cache={next:Number(fromBlock),transfers:[]};complete=false;if(index){try{index.forget(IA);}catch{}}if(file){try{fs.rmSync(file,{force:true});fs.rmSync(file+'.tmp',{force:true});}catch{}}}
  return {refresh,view,forget,transfers:()=>cache.transfers.map(x=>({...x})),scannedTo:()=>cache.next-1,complete:()=>complete,historyFloor:()=>cache.historyFloor??null};}   // decision 266: read-only copy for the moved-wallet lineage
