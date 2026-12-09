// SPDX-License-Identifier: AGPL-3.0-only
// t1584 decision 290 (3) (Claude #177 / #178, prod 131 ledger_scan_failed): background chain reads respect throttling, never storm the public RPC,
// failures back off at most 30 s, and are logged as a scrubbed enum (obs drops `error`).
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createLedger} from '../src/v5/ledger.mjs';import {createLineageTransfers,createChainTrustList} from '../src/v5/move-carry.mjs';
import {rpcErrCode} from '../src/v5/rpc.mjs';import {createObs,ERR_CODES} from '../src/v5/obs.mjs';
const W='0x'+'1'.repeat(40),V='0x'+'2'.repeat(40),TOK='0x'+'4'.repeat(40),TR='0x'+'5'.repeat(40),FROM='0x'+'3'.repeat(40);
const tmp=n=>path.join(fs.mkdtempSync(path.join(os.tmpdir(),'t1584-')),n);
function pubWith({head=100n,fail=()=>false,logs=[]}={}){const st={head,calls:0,ranges:[]};
  return {st,logs,getBlockNumber:async()=>st.head,getBlock:async({blockNumber})=>({timestamp:1000n+blockNumber}),
    readContract:async()=>[0n,0n,false,0n,0n],
    getLogs:async({args,fromBlock,toBlock})=>{st.calls++;st.ranges.push([Number(fromBlock),Number(toBlock)]);
      if(fail(fromBlock,toBlock,st))throw Object.assign(Error('request limit reached https://rpc.example/k3y '+W),{cause:{code:-32011}});
      const A=[...(args?.from??[]),...(args?.to??[])].map(a=>a.toLowerCase());
      return logs.filter(l=>l.blockNumber>=fromBlock&&l.blockNumber<=toBlock&&(args?.to?A.includes(l.args.to.toLowerCase()):A.includes(l.args.from.toLowerCase())));}};}
const dep=(b,h)=>({transactionHash:'0x'+h.repeat(64),logIndex:0,blockNumber:BigInt(b),args:{from:FROM,to:W,value:5_000_000n}});
// ---- e) scrubbed enum only
test('e) rpcErrCode maps to the fixed enum (never a message / URL / address)',()=>{
  assert.equal(rpcErrCode(Object.assign(Error('x https://rpc.example/key123'),{cause:{code:-32011}})),'rate_limited');
  assert.equal(rpcErrCode({status:429,message:'https://a.example'}),'rate_limited');assert.equal(rpcErrCode({code:-32602}),'bad_params');
  assert.equal(rpcErrCode({code:-32603}),'rpc_error');assert.equal(rpcErrCode({name:'TimeoutError'}),'timeout');assert.equal(rpcErrCode({status:503}),'http_error');
  assert.equal(rpcErrCode(Error('boom')),'other');assert.equal(rpcErrCode(null),'other');
  for(const e of [{code:-32011},{status:429},{code:-32602},{code:1},{name:'TimeoutError'},{status:500},{},null])assert.ok(ERR_CODES.has(rpcErrCode(e)));});
test('e) obs: errCode only from the enum, free text dropped, no URL / 0x address in the line',()=>{const out=[];const O=createObs({out:s=>out.push(s)});
  O.log('ledger_scan_failed',{errCode:rpcErrCode({cause:{code:-32011}}),error:'request limit https://rpc.example/k3y '+W,code:'https://x'});
  O.log('ledger_scan_failed',{errCode:'https://rpc.example/k3y '+W});
  const a=JSON.parse(out[0]),b=JSON.parse(out[1]);assert.equal(a.errCode,'rate_limited');assert.equal(a.error,undefined);assert.equal(a.code,undefined);assert.equal(b.errCode,'other');
  for(const l of out){assert.doesNotMatch(l,/https?:|0x[0-9a-fA-F]{8,}/);}});
// ---- ledger: b) back-off <= 30 s, decision 275 force, decision 132 rows kept
test('b) ledger: a failure at the head is one getLogs (no halving storm); plain refresh backs off 30 s; force scans at once (decision 275)',async()=>{
  let t=1e6,fail=true;const pub=pubWith({fail:()=>fail});const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:95,file:tmp('l.json'),now:()=>t});
  await assert.rejects(L.refresh());assert.equal(pub.st.calls,1,'one getLogs for a 6-block range at the head');
  t+=1000;await L.refresh();assert.equal(pub.st.calls,1,'no rescan on the next read right after a failure');
  fail=false;pub.logs.push(dep(99,'a'));await L.refresh({force:true});assert.equal(L.transfers().length,1,'decision 275: force refresh after a failure scans now');});
test('b) ledger/lineage/chain-trust: back-off after a failure is capped at 30 s even with a 60 s throttle',async()=>{
  let t=1e6,fail=true;const pub=pubWith({head:30_000n,fail:()=>fail});
  const C=createChainTrustList({pub,pairs:[{trust:TR,account:W,fromBlock:1}],file:tmp('c.json'),now:()=>t});
  await C.refresh({force:true});const n=pub.st.calls;assert.ok(C.error());
  t+=29_000;await C.refresh();assert.equal(pub.st.calls,n,'still backing off at 29 s');
  t+=1_500;fail=false;await C.refresh();assert.ok(pub.st.calls>n,'retried by 30.5 s although the throttle is 60 s');assert.equal(C.error(),null);
  const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:29_990,file:tmp('l.json'),now:()=>t,minIntervalMs:120_000});
  fail=true;await assert.rejects(L.refresh({force:true}));const m=pub.st.calls;t+=31_000;fail=false;await L.refresh();assert.ok(pub.st.calls>m,'ledger retried by 31 s (cap) with a 120 s throttle');});
test('b) decision 132: a failed scan keeps the rows already read and reports how far it got (never shown as "no records")',async()=>{
  let t=1e6,fail=false;const pub=pubWith({head:200n,fail:()=>fail,logs:[dep(150,'b')]});const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:100,file:tmp('l.json'),now:()=>t});
  await L.refresh();assert.equal(L.transfers().length,1);const before=L.view({wallet:'5000000',vault:'0'}).scannedTo;
  pub.st.head=300n;fail=true;t+=60_000;await assert.rejects(L.refresh());
  const v=L.view({wallet:'5000000',vault:'0'});assert.equal(v.rows.length,1,'rows kept');assert.equal(v.scannedTo,before,'scannedTo did not move past the failed range');
  const s=fs.readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');assert.match(s,/LED\.refresh\(\)\.catch\(ledFail\)/,'launcher still logs a failed scan');});
test('b) a large range still shrinks on failure (catch-up unchanged)',async()=>{
  const pub=pubWith({head:10_000n,fail:(f,to)=>Number(to-f)+1>500});const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:1,file:tmp('l.json'),now:()=>1e6,minIntervalMs:0});
  /* t1585 decision 293: a scan is bounded to 25 window attempts (refused windows count), so the catch-up takes a few refreshes */
  for(let i=0;i<5&&L.scannedTo()<10_000;i++)await L.refresh();assert.ok(pub.st.ranges.some(([a,b])=>b-a+1<=500));assert.equal(L.view({wallet:'0',vault:'0'}).scannedTo,10_000);});
// ---- c) complete only for a gap-free [fromBlock, head at start]
test('c) lineage: complete only after a gap-free scan to the head it started from; a mid-way failure never counts the missing part',async()=>{
  let t=1e6;let failAt=30_001;const file=tmp('x.json');
  const pub=pubWith({head:50_000n,fail:(f)=>failAt!=null&&Number(f)>=failAt});
  const X=createLineageTransfers({pub,token:TOK,addresses:[W,V],fromBlock:1,file,now:()=>t});
  await X.refresh({force:true});assert.equal(X.scannedTo(),30_000);assert.equal(await X.caughtUp(),false,'failed mid-way -> not complete');
  failAt=null;t+=31_000;await X.refresh();assert.equal(X.scannedTo(),50_000);
  pub.st.head+=5n;assert.equal(await X.caughtUp(),true,'complete stays true while new blocks arrive after a gap-free scan');
  failAt=50_001;pub.st.head+=20_000n;t+=31_000;await X.refresh();assert.equal(X.scannedTo(),50_000,'the later failure did not move next past the gap');
  assert.equal(X.transfers().length,0);});
test('c) lineage: a fresh process with an incomplete file is not complete until it scans',async()=>{
  const file=tmp('x.json');let failAt=20_001;const pub=pubWith({head:40_000n,fail:(f)=>failAt!=null&&Number(f)>=failAt});
  const X=createLineageTransfers({pub,token:TOK,addresses:[W,V],fromBlock:1,file,now:()=>1e6});await X.refresh({force:true});
  const Y=createLineageTransfers({pub,token:TOK,addresses:[W,V],fromBlock:1,file,now:()=>1e6});assert.equal(await Y.caughtUp(),false);});
// ---- d) step 10000, save per window, restart resumes
test('d) lineage + chain trust: windows of at most 10000 blocks, progress saved per window, a restart resumes from disk',async()=>{
  let failAt=30_001;const file=tmp('x.json');const pub=pubWith({head:50_000n,fail:(f)=>failAt!=null&&Number(f)>=failAt,logs:[dep(12_345,'c')]});
  const X=createLineageTransfers({pub,token:TOK,addresses:[W,V],fromBlock:1,file,now:()=>1e6});await X.refresh({force:true});
  assert.ok(pub.st.ranges.every(([a,b])=>b-a+1<=10000),'no window above 10000');
  const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(saved.next,30_001,'progress on disk although the scan failed');assert.equal(saved.transfers.length,1);
  failAt=null;pub.st.ranges.length=0;const X2=createLineageTransfers({pub,token:TOK,addresses:[W,V],fromBlock:1,file,now:()=>1e6});
  assert.equal(X2.scannedTo(),30_000,'restart resumes from disk');await X2.refresh({force:true});
  assert.ok(pub.st.ranges.every(([a])=>a>=30_001),'nothing before the saved point is re-read');assert.equal(X2.scannedTo(),50_000);assert.equal(X2.transfers().length,1);
  const cf=tmp('c.json');let cfail=25_001;const pc=pubWith({head:40_000n,fail:(f)=>cfail!=null&&Number(f)>=cfail});
  const C=createChainTrustList({pub:pc,pairs:[{trust:TR,account:W,fromBlock:1}],file:cf,now:()=>1e6});await C.refresh({force:true});
  assert.ok(pc.st.ranges.every(([a,b])=>b-a+1<=10000));const cs=JSON.parse(fs.readFileSync(cf,'utf8'));assert.equal(Object.values(cs.pairs)[0].next,30_001,'chain trust: windows up to 30000 saved; the window from 30001 failed');});
// ---- a) launcher background refresh
test('a) launcher: background refresh every 3 s only for a tenant read in the last 2 min, otherwise (t1586) only reconcileSubmitted + retention every >= 60 s; errCode logged',()=>{
  const s=fs.readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  assert.match(s,/setInterval\(\(\)=>\{const active=Date\.now\(\)-RSC\.readAt<RSC_ACTIVE_MS;if\(active\)rscRefresh\(\)/);/* t1586 decision 297 B: idle tenants no longer recompute the chain part */
  assert.match(s,/RSC_IDLE_MS=Number\(process\.env\.KIPURSE_READ_STATE_IDLE_MS\?\?60000\)/);assert.match(s,/RSC_ACTIVE_MS=Number\(process\.env\.KIPURSE_READ_STATE_ACTIVE_MS\?\?120000\)/);
  assert.match(s,/const readState=async\(\)=>\{RSC\.readAt=Date\.now\(\);/);
  assert.match(s,/OBS\.log\('ledger_scan_failed',\{errCode:rpcErrCode\(e\)[,}]/);/* t1585: may add firstErrCode (enum) */
  assert.doesNotMatch(s,/setInterval\(\(\)=>\{rscRefresh\(\)\.catch/);
  // things that must happen without a reader are NOT driven by this refresh: pushes come from engine callbacks, holds re-arm / revocations / move checks have their own timers
  for(const re of [/cfg\.onHold=h=>\{PUSH\.notify/,/setInterval\(rearm,/,/setInterval\(\(\)=>\{checkMoveV55S\(\)/,/cfg\.onAnomaly=reason=>\{try\{SAFE\.pause/])assert.match(s,re);});
