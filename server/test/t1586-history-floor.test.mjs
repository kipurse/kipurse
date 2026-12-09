// SPDX-License-Identifier: AGPL-3.0-only
// t1586 decision 297 (KIP-52 follow-up, Claude #190): a node keeps only a rolling window of getLogs history. A scan whose start is older than that
// moves its start to the servable floor (once, probed, cached 24 h), says so (historyFloor, ledgerComplete=false, history_floor event with a block
// number only) and never counts it as a failure; a -32602 near the head, a rate limit or a timeout never moves the start. Idle tenants do no chain reads.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createLedger,_ledgerFloorReset} from '../src/v5/ledger.mjs';import {createObs} from '../src/v5/obs.mjs';
const W='0x'+'1'.repeat(40),V='0x'+'2'.repeat(40),TOK='0x'+'4'.repeat(40),FROM='0x'+'3'.repeat(40);
const tmp=n=>path.join(fs.mkdtempSync(path.join(os.tmpdir(),'t1586-')),n);
const bad=()=>Object.assign(new Error('invalid params https://rpc.example/k '+W),{cause:{code:-32602}});
const lim=()=>Object.assign(new Error('limit'),{cause:{code:-32011}});
/** a node that serves getLogs only from block `floor` on; `err` is what it throws below that */
function node({head=20_000_000n,floor=5_000_000,err=bad,logs=[]}={}){const st={head,floor,calls:0,probes:0,ranges:[],err,logs};
  return {st,getBlockNumber:async()=>st.head,getBlock:async({blockNumber})=>({timestamp:1000n+blockNumber}),
    getLogs:async({fromBlock,toBlock,args})=>{st.calls++;if(toBlock-fromBlock===99n)st.probes++;st.ranges.push([Number(fromBlock),Number(toBlock)]);
      if(Number(fromBlock)<st.floor)throw st.err();
      const A=[...(args?.from??[]),...(args?.to??[])].map(a=>a.toLowerCase());
      return st.logs.filter(l=>l.blockNumber>=fromBlock&&l.blockNumber<=toBlock&&(args?.to?A.includes(l.args.to.toLowerCase()):A.includes(l.args.from.toLowerCase())));}};}
const dep=(b,h)=>({transactionHash:'0x'+h.repeat(64),logIndex:0,blockNumber:BigInt(b),args:{from:FROM,to:W,value:5_000_000n}});
const mk=(pub,file,o={})=>createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:o.fromBlock??1_000_000,file,now:o.now??(()=>Date.now()),minIntervalMs:0,floorState:{block:0,at:0},...o});

test('A) start below the node history: floor found by bisection, start moves there once, no failure, ledgerComplete stays false, historyFloor set',async()=>{
  const pub=node({head:8_000_000n,logs:[dep(5_500_000,'a'),dep(7_999_000,'b')]});const ev=[];const L=mk(pub,tmp('l.json'),{onHistoryFloor:f=>ev.push(f)});
  await L.refresh({force:true});   // must not reject
  assert.equal(ev.length,1);assert.ok(ev[0]>=5_086_400&&ev[0]<=5_106_400,'real floor + 2 day margin (+ at most one bisection step): '+ev[0]);
  assert.equal(L.historyFloor(),ev[0]);assert.equal(L.view({wallet:'0',vault:'0'}).historyFloor,ev[0]);
  assert.ok(pub.st.probes<=14,'bounded probes: '+pub.st.probes);
  for(let i=0;i<20&&L.scannedTo()<8_000_000;i++)await L.refresh({force:true});
  assert.equal(L.scannedTo(),8_000_000,'then it reaches the head');assert.equal(L.complete(),false,'but the history below the floor was not read');
  assert.equal(L.transfers().length,2,'rows from the servable part are kept');});
test('A) once: the next scans do not probe again (floor cached 24 h, shared), a second wallet reuses it without probing',async()=>{
  const pub=node();const fs1={block:0,at:0};let t=1e9;
  const L1=mk(pub,tmp('a.json'),{floorState:fs1,now:()=>t});await L1.refresh({force:true});const probes=pub.st.probes;assert.ok(probes>0);
  const L2=mk(pub,tmp('b.json'),{floorState:fs1,now:()=>t});await L2.refresh({force:true});assert.equal(pub.st.probes,probes,'no new probe for the second wallet');assert.ok(L2.historyFloor()>=5_086_400);
  t+=86_400_001;const L3=mk(pub,tmp('c.json'),{floorState:fs1,now:()=>t});await L3.refresh({force:true});assert.ok(pub.st.probes>probes,'re-tested after 24 h');});
test('A) a -32602 close to head (lagging node) does not move the start: normal failure, retried next round',async()=>{
  const pub=node({head:20_000_000n,floor:20_000_050});const L=mk(pub,tmp('l.json'),{fromBlock:19_999_900});const ev=[];
  await assert.rejects(L.refresh({force:true}));assert.equal(L.historyFloor(),null);assert.equal(pub.st.probes,0,'no probing near the head');});
test('A) a rate limit / timeout is not "below history": nothing moves, plain failure',async()=>{
  for(const err of [lim,()=>Object.assign(new Error('timeout'),{name:'TimeoutError'}),()=>new Error('boom')]){
    const pub=node({err});const L=mk(pub,tmp('l.json'));await assert.rejects(L.refresh({force:true}));assert.equal(L.historyFloor(),null,'start unchanged');assert.equal(L.scannedTo(),999_999);}});
test('A) the floor never skips recent history: not above head - 30 days; a node that serves nothing old gives no floor',async()=>{
  const pub=node({head:20_000_000n,floor:19_000_000});const L=mk(pub,tmp('l.json'));await assert.rejects(L.refresh({force:true}));assert.equal(L.historyFloor(),null,'even head-30d is not servable here: not sure -> fail as before');
  const pub2=node({head:20_000_000n,floor:18_700_000});const L2=mk(pub2,tmp('l2.json'));await L2.refresh({force:true});assert.ok(L2.historyFloor()<=20_000_000-1_296_000+20_100,'at most 30 days behind head');});
test('A) the floor survives a restart (saved in the ledger cache file); a fresh process continues from it without probing',async()=>{
  const f=tmp('l.json');const pub=node();const L=mk(pub,f);await L.refresh({force:true});const fl=L.historyFloor();assert.ok(fl);
  const pub2=node();const L2=mk(pub2,f);assert.equal(L2.historyFloor(),fl);assert.ok(L2.scannedTo()>=fl-1);await L2.refresh({force:true});assert.equal(pub2.st.probes,0);assert.equal(L2.complete(),false);});
test('A) forget() clears the floor',async()=>{const pub=node();const L=mk(pub,tmp('l.json'));await L.refresh({force:true});assert.ok(L.historyFloor());L.forget();assert.equal(L.historyFloor(),null);});
test('A) a wallet whose history is fully servable is unchanged: no probing, complete after reaching head',async()=>{
  const pub=node({floor:0,head:3_000_000n});const L=mk(pub,tmp('l.json'),{fromBlock:2_900_000});await L.refresh({force:true});assert.equal(pub.st.probes,0);assert.equal(L.historyFloor(),null);assert.equal(L.complete(),true);});
test('A) log: history_floor carries a block number only (obs forces an integer, drops anything else)',()=>{
  const out=[];const O=createObs({out:s=>out.push(s)});O.log('history_floor',{floorBlock:54_503_434});O.log('history_floor',{floorBlock:'0x'+'a'.repeat(40)});O.log('history_floor',{floorBlock:5.5});
  assert.equal(JSON.parse(out[0]).floorBlock,54_503_434);assert.equal(JSON.parse(out[1]).floorBlock,null);assert.equal(JSON.parse(out[2]).floorBlock,null);for(const l of out)assert.doesNotMatch(l,/0x[0-9a-fA-F]{8,}|https?:/);});
test('A+B) launcher wiring: history_floor event, ledgerHistoryFloor next to ledgerComplete; idle tenants only reconcile + retention, no rscRefresh',()=>{
  const s=fs.readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  assert.match(s,/onHistoryFloor:f=>\{try\{OBS\.log\('history_floor',\{floorBlock:f\}\);\}catch\{\}\}/);
  assert.match(s,/ledgerComplete:\(\(\)=>\{try\{return LED\.complete\(\);\}catch\{return null;\}\}\)\(\),ledgerHistoryFloor:\(\(\)=>\{try\{return LED\.historyFloor\(\);\}catch\{return null;\}\}\)\(\)/);
  const m=s.match(/\{let idleAt=0;const t=setInterval\(\(\)=>\{([\s\S]*?)\},Math\.max\(1000,RSC_MAX_AGE\)\);t\.unref\?\.\(\);\}/);assert.ok(m,'idle timer block');const body=m[1];
  assert.match(body,/if\(active\)rscRefresh\(\)/);const idle=body.split('else if')[1];assert.ok(idle,'idle branch');
  assert.doesNotMatch(idle,/rscRefresh|readState|LED\.|LINX|CHT|chainPart/);assert.match(idle,/engine\?\.reconcileSubmitted\?\.\(\)/);assert.match(idle,/RET\.maybe\(\)/);
  assert.match(idle,/idleAt=Date\.now\(\)/,'throttled to RSC_IDLE_MS');});

// ---- real viem fallback transport against two local JSON-RPC servers shaped like prod: main node refuses old ranges (-32602), the fallback is rate limited (-32011)
import http from 'node:http';import {createPublicClient} from 'viem';import {rpcTransport,_rpcResetForTests} from '../src/v5/rpc.mjs';
function rpcServer(answer){const hits={n:0};const srv=http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d);q.on('end',()=>{hits.n++;const j=JSON.parse(b);
    const a=answer(j);r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({jsonrpc:'2.0',id:j.id,...a}));});});
  return new Promise(ok=>srv.listen(0,'127.0.0.1',()=>ok({url:`http://127.0.0.1:${srv.address().port}/`,hits,close:()=>srv.close()})));}
test('A) prod shape (real transport): main node -32602 below its history + rate-limited fallback -> floor found, scan succeeds, no failure raised',async()=>{
  _rpcResetForTests();const HEAD=20_000_000,FLOOR=5_000_000;
  const P=await rpcServer(j=>{if(j.method==='eth_blockNumber')return {result:'0x'+HEAD.toString(16)};
    if(j.method==='eth_getLogs'){const f=parseInt(j.params[0].fromBlock,16);return f<FLOOR?{error:{code:-32602,message:'block range beyond history'}}:{result:[]};}return {result:null};});
  const F=await rpcServer(()=>({error:{code:-32011,message:'request limit reached'}}));
  try{const pub=createPublicClient({transport:rpcTransport([P.url,F.url],{retryCount:0})});const ev=[];
    const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:1_000_000,file:tmp('l.json'),minIntervalMs:0,floorState:{block:0,at:0},onHistoryFloor:f=>ev.push(f)});
    await L.refresh({force:true});assert.equal(ev.length,1);assert.ok(ev[0]>=FLOOR+86_400&&ev[0]<=FLOOR+106_400,'floor '+ev[0]);assert.equal(L.historyFloor(),ev[0]);assert.equal(L.complete(),false);
    assert.ok(F.hits.n<=2,'fallback hit at most once or twice (breaker): '+F.hits.n);
  }finally{P.close();F.close();_rpcResetForTests();}});
test('A) real transport: a plain rate limit on both nodes below history is NOT taken for "below history" (main node answers 429-style, not -32602)',async()=>{
  _rpcResetForTests();
  const P=await rpcServer(j=>j.method==='eth_blockNumber'?{result:'0x'+(20_000_000).toString(16)}:{error:{code:-32011,message:'limit'}});
  const F=await rpcServer(()=>({error:{code:-32011,message:'limit'}}));
  try{const pub=createPublicClient({transport:rpcTransport([P.url,F.url],{retryCount:0})});
    const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:1_000_000,file:tmp('l.json'),minIntervalMs:0,floorState:{block:0,at:0}});
    await assert.rejects(L.refresh({force:true}));assert.equal(L.historyFloor(),null);
  }finally{P.close();F.close();_rpcResetForTests();}});

test('A) the node history edge moves a day later: a floor cached up to 24 h ago still serves the next far-behind wallet (2 day margin), no error until the cache expires',async()=>{
  const pub=node();const fs1={block:0,at:0};let t=1e9;
  const L1=mk(pub,tmp('m1.json'),{floorState:fs1,now:()=>t});await L1.refresh({force:true});const probes=pub.st.probes;
  pub.st.floor+=43_200;t+=86_000_000;   // the node's edge moved ~1 day; the cache is 23.9 h old
  const L2=mk(pub,tmp('m2.json'),{floorState:fs1,now:()=>t});await L2.refresh({force:true});   // must not reject
  assert.equal(pub.st.probes,probes,'served from the cache, no probe');assert.ok(L2.historyFloor()>=pub.st.floor,'start is inside the node window');});
