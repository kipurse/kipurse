// SPDX-License-Identifier: AGPL-3.0-only
// t1585 decision 293 (KIP-52, prod ledger_scan_failed after t1584): a wallet far behind the head must backfill in bounded steps that are saved,
// never burst getLogs until the node throttles; a rate-limited FALLBACK endpoint is skipped for a while; /metrics counts chain reads.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
import {createPublicClient} from 'viem';
import {createLedger} from '../src/v5/ledger.mjs';import {rpcTransport,rpcErrCode,rpcMetricsText,rpcBreakerOpen,_rpcResetForTests} from '../src/v5/rpc.mjs';import {createObs} from '../src/v5/obs.mjs';
const W='0x'+'1'.repeat(40),V='0x'+'2'.repeat(40),TOK='0x'+'4'.repeat(40),FROM='0x'+'3'.repeat(40);
const tmp=n=>path.join(fs.mkdtempSync(path.join(os.tmpdir(),'t1585-')),n);
function pubWith({head=100n,fail=()=>false,logs=[]}={}){const st={head,calls:0,ranges:[]};
  return {st,logs,getBlockNumber:async()=>st.head,getBlock:async({blockNumber})=>({timestamp:1000n+blockNumber}),
    getLogs:async({args,fromBlock,toBlock})=>{st.calls++;st.ranges.push([Number(fromBlock),Number(toBlock)]);
      if(fail(fromBlock,toBlock,st))throw Object.assign(Error('limit'),{cause:{code:-32011}});
      const A=[...(args?.from??[]),...(args?.to??[])].map(a=>a.toLowerCase());
      return logs.filter(l=>l.blockNumber>=fromBlock&&l.blockNumber<=toBlock&&(args?.to?A.includes(l.args.to.toLowerCase()):A.includes(l.args.from.toLowerCase())));}};}
const dep=(b,h)=>({transactionHash:'0x'+h.repeat(64),logIndex:0,blockNumber:BigInt(b),args:{from:FROM,to:W,value:5_000_000n}});
const mk=(pub,file,o={})=>createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:o.fromBlock??0,file,now:o.now??(()=>Date.now()),...o});

test('a) far-behind wallet: one refresh scans at most 25 windows (2 getLogs each), does not fail, and reports how far it got',async()=>{
  const pub=pubWith({head:14_800_000n,logs:[dep(5,'a'),dep(14_799_990,'b')]});const L=mk(pub,tmp('l.json'),{fromBlock:0});
  await L.refresh({force:true});
  assert.ok(pub.st.calls<=50,'bounded: '+pub.st.calls+' getLogs (was ~2,900 for this backlog in one go)');
  assert.ok(L.scannedTo()>0&&L.scannedTo()<14_800_000,'partial progress, honestly reported');assert.equal(L.view({wallet:'0',vault:'0'}).scannedTo,L.scannedTo());
  assert.equal(L.transfers().length,1,'rows found so far are kept');});
test('a) windows grow up to 10,000 blocks and never beyond',async()=>{
  const pub=pubWith({head:1_000_000n});const L=mk(pub,tmp('l.json'));await L.refresh({force:true});
  const spans=pub.st.ranges.map(([a,b])=>b-a+1);assert.equal(Math.max(...spans),10_000);assert.equal(spans[0],2_000,'starts at 2,000 as before');});
test('a) every window is saved: a restart resumes where the last scan stopped (not from fromBlock)',async()=>{
  const f=tmp('l.json');const pub=pubWith({head:2_000_000n});const L=mk(pub,f);await L.refresh({force:true});const got=L.scannedTo();
  const pub2=pubWith({head:2_000_000n});const L2=mk(pub2,f);assert.equal(L2.scannedTo(),got,'loaded from disk');
  await L2.refresh({force:true});assert.equal(pub2.st.ranges[0][0],got+1,'continues at the first unscanned block');});
test('a) a failure mid-backfill keeps the windows already saved; the next refresh continues from there',async()=>{
  const f=tmp('l.json');let n=0;const pub=pubWith({head:2_000_000n,fail:()=>++n>10});const L=mk(pub,f,{minIntervalMs:0});
  await assert.rejects(L.refresh({force:true}));const saved=JSON.parse(fs.readFileSync(f,'utf8')).next;assert.ok(saved>1,'progress saved before the failure');
  n=-1e9;await L.refresh({force:true});assert.ok(L.scannedTo()>=saved);});
test('a) repeated refreshes reach the head; a wallet at the head costs one window (2 getLogs) like before',async()=>{
  const pub=pubWith({head:600_000n,logs:[dep(599_999,'c')]});const L=mk(pub,tmp('l.json'),{minIntervalMs:0});
  for(let i=0;i<5&&L.scannedTo()<600_000;i++)await L.refresh({force:true});assert.equal(L.scannedTo(),600_000);assert.equal(L.transfers().length,1);
  pub.st.calls=0;pub.st.head=600_003n;await L.refresh({force:true});assert.equal(pub.st.calls,2);assert.equal(L.scannedTo(),600_003);});

// ---- b) breaker on fallback endpoints + c) /metrics counter (real viem fallback against two local JSON-RPC servers)
function rpcServer(answer){const hits={n:0};const srv=http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d);q.on('end',()=>{hits.n++;const j=JSON.parse(b);
    const a=answer(j,hits);r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({jsonrpc:'2.0',id:j.id,...a}));});});
  return new Promise(ok=>srv.listen(0,'127.0.0.1',()=>ok({url:`http://127.0.0.1:${srv.address().port}/`,hits,close:()=>srv.close()})));}
test('b) a rate-limited fallback is skipped for 10 min (then tried again); the primary is never skipped; c) counts by role only',async()=>{
  _rpcResetForTests();let t=1e9;let primaryOk=false;
  const P=await rpcServer(()=>primaryOk?{result:'0x10'}:{error:{code:-32602,message:'block range beyond head'}});
  const F=await rpcServer(()=>({error:{code:-32011,message:'request limit reached'}}));
  try{const pub=createPublicClient({transport:rpcTransport([P.url,F.url],{now:()=>t,retryCount:0})});const call=()=>pub.request({method:'eth_blockNumber'});
    const e1=await call().catch(e=>e);assert.equal(rpcErrCode(e1),'rate_limited');assert.equal(F.hits.n,1);assert.ok(rpcBreakerOpen(F.url,t+1));
    const e2=await call().catch(e=>e);assert.equal(rpcErrCode(e2),'rate_limited','skipped fallback still reads as rate_limited');assert.equal(F.hits.n,1,'fallback skipped while open');assert.equal(P.hits.n,2,'primary still tried');
    t+=600_001;await call().catch(()=>{});assert.equal(F.hits.n,2,'tried again after 10 min');
    primaryOk=true;assert.equal(await call(),'0x10');
    const m=rpcMetricsText().join('\n');
    assert.match(m,/kipurse_rpc_requests_total\{ep="primary",result="error"\} 3/);assert.match(m,/kipurse_rpc_requests_total\{ep="primary",result="ok"\} 1/);
    assert.match(m,/kipurse_rpc_requests_total\{ep="fallback",result="error"\} 2/);assert.match(m,/kipurse_rpc_requests_total\{ep="fallback",result="skipped"\} 1/);
    assert.doesNotMatch(m,/http|127\.0\.0\.1|0x[0-9a-f]{8,}/);
    const O=createObs({out:()=>{}});assert.match(O.metrics(),/kipurse_rpc_requests_total\{ep="fallback",result="skipped"\} 1/,'/metrics shows it');
  }finally{P.close();F.close();_rpcResetForTests();}});
test('b) a primary that is rate limited is NOT put behind the breaker',async()=>{
  _rpcResetForTests();const P=await rpcServer(()=>({error:{code:-32011,message:'limit'}}));const F=await rpcServer(()=>({result:'0x1'}));
  try{const pub=createPublicClient({transport:rpcTransport([P.url,F.url],{retryCount:0})});
    for(let i=0;i<3;i++)assert.equal(await pub.request({method:'eth_blockNumber'}),'0x1');assert.equal(P.hits.n,3,'primary asked every time');assert.equal(rpcBreakerOpen(P.url),false);
  }finally{P.close();F.close();_rpcResetForTests();}});
test('b) single-URL transport: counted, never skipped',async()=>{
  _rpcResetForTests();const P=await rpcServer(()=>({error:{code:-32011,message:'limit'}}));
  try{const pub=createPublicClient({transport:rpcTransport(P.url,{retryCount:0})});for(let i=0;i<2;i++)await pub.request({method:'eth_blockNumber'}).catch(()=>{});
    assert.equal(P.hits.n,2);assert.match(rpcMetricsText().join('\n'),/ep="primary",result="error"\} 2/);}finally{P.close();_rpcResetForTests();}});

// ---- Claude #187 (decision 132): partial history is never presented as complete
test('decision 132: ledger complete() is false while older records are still loading or after a failure, true once the head is reached',async()=>{
  let fail=false;const pub=pubWith({head:1_000_000n,fail:()=>fail});const L=mk(pub,tmp('l.json'),{minIntervalMs:0});
  assert.equal(L.complete(),false,'unknown before the first scan');
  await L.refresh({force:true});assert.ok(L.scannedTo()<1_000_000);assert.equal(L.complete(),false,'budget stop: still loading');
  for(let i=0;i<10&&L.scannedTo()<1_000_000;i++)await L.refresh({force:true});assert.equal(L.complete(),true);
  pub.st.head=1_000_100n;fail=true;await assert.rejects(L.refresh({force:true}));assert.equal(L.complete(),false,'failed scan');
  fail=false;await L.refresh({force:true});assert.equal(L.complete(),true);L.forget();assert.equal(L.complete(),false);});
test('decision 132: the launcher sends ledgerComplete with the rows (readState), and ledger_scan_failed may carry the primary firstErrCode (enum)',()=>{
  const s=fs.readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');
  assert.match(s,/ledgerComplete:\(\(\)=>\{try\{return LED\.complete\(\);\}catch\{return null;\}\}\)\(\)[^,]*,(ledgerHistoryFloor:\(\(\)=>\{try\{return LED\.historyFloor\(\);\}catch\{return null;\}\}\)\(\)[^,]*,)?ledger:\(\(\)=>/);/* t1586: ledgerHistoryFloor may sit between */
  assert.match(s,/OBS\.log\('ledger_scan_failed',\{errCode:rpcErrCode\(e\),\.\.\.\(f\?\{firstErrCode:f\}:\{\}\)\}\)/);});
test('firstErrCode: the primary\'s own code is remembered briefly; obs forces it into the enum',async()=>{
  _rpcResetForTests();const {rpcRecentPrimaryErrCode}=await import('../src/v5/rpc.mjs');
  const P=await rpcServer(()=>({error:{code:-32602,message:'beyond head'}}));const F=await rpcServer(()=>({error:{code:-32011,message:'limit'}}));
  try{const pub=createPublicClient({transport:rpcTransport([P.url,F.url],{retryCount:0})});const e=await pub.request({method:'eth_blockNumber'}).catch(e=>e);
    assert.equal(rpcErrCode(e),'rate_limited','final hop');assert.equal(rpcRecentPrimaryErrCode(),'bad_params','first hop kept');
    assert.equal(rpcRecentPrimaryErrCode(10000,Date.now()+20000),null,'forgotten after 10 s');
    const out=[];const O=createObs({out:x=>out.push(x)});O.log('ledger_scan_failed',{errCode:'rate_limited',firstErrCode:'bad_params'});O.log('ledger_scan_failed',{errCode:'rate_limited',firstErrCode:'https://x '+W});
    assert.equal(JSON.parse(out[0]).firstErrCode,'bad_params');assert.equal(JSON.parse(out[1]).firstErrCode,'other');for(const l of out)assert.doesNotMatch(l,/https?:|0x[0-9a-fA-F]{8,}/);
  }finally{P.close();F.close();_rpcResetForTests();}});
