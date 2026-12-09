// SPDX-License-Identifier: AGPL-3.0-only
// t1405 (decision 190 item 3): global USDC transfer index. A fake chain with many wallets; the indexed ledger must show exactly
// what the legacy per-wallet scan shows, with far fewer getLogs calls; late wallets backfill; RPC range limits halve the span;
// erase drops only rows nobody else needs.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import {join} from 'node:path';
import {getAddress} from 'viem';import {createTransferIndex} from '../src/v5/indexer.mjs';import {createLedger} from '../src/v5/ledger.mjs';
const TOKEN='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const addr=n=>getAddress('0x'+n.toString(16).padStart(40,'0'));
const tmp=()=>fs.mkdtempSync(join(os.tmpdir(),'kp-t1405-'));
function fakeChain({head,transfers,maxRange=Infinity}){const calls={getLogs:0,getBlock:0};
  return {calls,pub:{
    async getBlockNumber(){return BigInt(head());},
    async getBlock({blockNumber}){calls.getBlock++;return {timestamp:1000n+blockNumber};},
    async getLogs({address,args,fromBlock,toBlock}){calls.getLogs++;assert.equal(getAddress(address),getAddress(TOKEN));
      if(Number(toBlock-fromBlock)+1>maxRange)throw Error('range too large');
      const [side,val]=Object.entries(args)[0];const set=new Set((Array.isArray(val)?val:[val]).map(a=>a.toLowerCase()));
      return transfers().filter(x=>x.block>=Number(fromBlock)&&x.block<=Number(toBlock)&&set.has(x[side].toLowerCase()))
        .map(x=>({transactionHash:x.tx,logIndex:x.li,blockNumber:BigInt(x.block),args:{from:x.from,to:x.to,value:x.value}}));}}};}
// N wallets, each with a vault and an owner; deposits and payments spread over blocks 1..H
function world(N,H){const X=[];let k=0;const W=[];
  for(let i=0;i<N;i++){const w=addr(0x1000+i),v=addr(0x2000+i),o=addr(0x3000+i);W.push({w,v,o});
    const b=1+(i*7)%H;X.push({tx:'0xd'+(k++).toString(16),li:0,block:b,from:o,to:w,value:10_000_000n});
    const b2=Math.min(H,b+3);X.push({tx:'0xe'+(k).toString(16),li:0,block:b2,from:w,to:addr(0x9000),value:1_000_000n});
    X.push({tx:'0xe'+(k++).toString(16),li:1,block:b2,from:v,to:addr(0x8000),value:10_000n});}
  return {X,W};}
const view=l=>l.view({wallet:'0',vault:'0'}).rows.map(r=>[r.tx,r.account,r.kind,r.delta]);

test('indexed ledger == legacy per-wallet ledger; after new blocks the index costs 2 calls in total, legacy 2 per wallet',async()=>{
  let H=500;const {X,W}=world(30,500);const d=tmp();
  const legacyChain=fakeChain({head:()=>H,transfers:()=>X});const idxChain=fakeChain({head:()=>H,transfers:()=>X});
  const index=createTransferIndex({pub:idxChain.pub,token:TOKEN,file:join(d,'idx.sqlite'),chunk:100,minIntervalMs:0});
  const L=[];
  for(const {w,v,o} of W){
    const a=createLedger({pub:legacyChain.pub,token:TOKEN,wallet:w,vault:v,owner:o,paymasters:[],names:{},fromBlock:0,file:join(d,w+'.json'),minIntervalMs:0});
    const b=createLedger({pub:idxChain.pub,token:TOKEN,wallet:w,vault:v,owner:o,paymasters:[],names:{},fromBlock:0,file:null,minIntervalMs:0,index});
    await a.refresh();await b.refresh();L.push([a,b]);
    assert.deepEqual(view(b),view(a),'same rows for '+w);
    assert.ok(view(b).length>=2);}
  // new blocks with new activity for some wallets
  H=520;X.push({tx:'0xf1',li:0,block:510,from:W[5].o,to:W[5].w,value:2n},{tx:'0xf2',li:0,block:515,from:W[17].w,to:addr(0x9000),value:1n});
  const l0=legacyChain.calls.getLogs,i0=idxChain.calls.getLogs;
  for(const [a,b] of L){await a.refresh();await b.refresh();assert.deepEqual(view(b),view(a));}
  assert.equal(legacyChain.calls.getLogs-l0,2*W.length,'legacy: 2 calls per wallet');
  assert.equal(idxChain.calls.getLogs-i0,2,'index: one shared range, 90 addresses in one chunk, 2 calls');
  // refresh everyone again at the same head: the index has nothing new to scan, the legacy path still asks the chain per wallet
  const before=idxChain.calls.getLogs;
  for(const {w,v,o} of W){const b=createLedger({pub:idxChain.pub,token:TOKEN,wallet:w,vault:v,owner:o,paymasters:[],names:{},fromBlock:0,file:null,minIntervalMs:0,index});await b.refresh();}
  assert.equal(idxChain.calls.getLogs-before,0,'no extra getLogs once everyone is at the head');
  index.close();});

test('steady state: new blocks cost 2 calls per chunk for ALL wallets together',async()=>{
  let H=100;const {X,W}=world(250,100);const d=tmp();const c=fakeChain({head:()=>H,transfers:()=>X});
  const index=createTransferIndex({pub:c.pub,token:TOKEN,file:join(d,'idx.sqlite'),chunk:100,minIntervalMs:0});
  for(const {w,v,o} of W)index.track([w,v,o],0);await index.refresh({force:true});
  H=110;X.push({tx:'0xnew',li:0,block:105,from:W[249].o,to:W[249].w,value:5n});
  const before=c.calls.getLogs;await index.refresh({force:true});
  assert.equal(c.calls.getLogs-before,2*Math.ceil(750/100),'one range, 8 chunks x 2 sides');
  assert.ok(index.transfersFor([W[249].w],0).some(x=>x.tx==='0xnew'));index.close();});

test('a wallet added later backfills from its own fromBlock, then joins the shared frontier',async()=>{
  const H=300,{X,W}=world(5,H);const d=tmp();const c=fakeChain({head:()=>H,transfers:()=>X});
  const index=createTransferIndex({pub:c.pub,token:TOKEN,file:join(d,'idx.sqlite'),minIntervalMs:60_000});
  index.track([W[0].w,W[0].v],0);await index.refresh({force:true});
  const late=createLedger({pub:c.pub,token:TOKEN,wallet:W[3].w,vault:W[3].v,owner:W[3].o,paymasters:[],names:{},fromBlock:0,file:null,minIntervalMs:0,index});
  await late.refresh();/* throttle is 60 s, but a newly tracked wallet forces the backfill */
  assert.ok(view(late).length>=2,'late wallet sees its history at once');
  assert.equal(index.scannedTo([W[0].w,W[3].w,W[3].o]),H);index.close();});

test('RPC range limit: the span halves and the scan still completes',async()=>{
  const H=1000,{X,W}=world(4,H);const d=tmp();const c=fakeChain({head:()=>H,transfers:()=>X,maxRange:120});
  const index=createTransferIndex({pub:c.pub,token:TOKEN,file:join(d,'idx.sqlite'),minIntervalMs:0});
  for(const {w,v,o} of W)index.track([w,v,o],0);await index.refresh({force:true});
  assert.equal(index.scannedTo(W.flatMap(x=>[x.w,x.v,x.o])),H);
  assert.equal(index.transfersFor(W.map(x=>x.w),0).length,W.length*2);index.close();});

test('restart: rows come from the index file before any scan; erase drops only rows no other wallet needs',async()=>{
  const H=200;const d=tmp();const A=addr(0xa1),B=addr(0xb1),OA=addr(0xa2);
  const X=[{tx:'0x1',li:0,block:10,from:OA,to:A,value:7n},{tx:'0x2',li:0,block:20,from:A,to:B,value:3n}];
  const c=fakeChain({head:()=>H,transfers:()=>X});const f=join(d,'idx.sqlite');
  let index=createTransferIndex({pub:c.pub,token:TOKEN,file:f,minIntervalMs:0});index.track([A,OA],0);index.track([B],0);await index.refresh({force:true});index.close();
  index=createTransferIndex({pub:c.pub,token:TOKEN,file:f,minIntervalMs:0});const calls=c.calls.getLogs;
  const l=createLedger({pub:c.pub,token:TOKEN,wallet:A,vault:addr(0xa3),owner:OA,paymasters:[],names:{},fromBlock:0,file:null,minIntervalMs:60_000,index});
  assert.equal(view(l).length,2,'history visible straight after restart');assert.equal(c.calls.getLogs,calls,'no chain call needed');
  l.forget();/* erase A */
  assert.equal(index.transfersFor([A,OA],0).filter(x=>x.tx==='0x1').length,0,'A-only row deleted');
  assert.equal(index.transfersFor([B],0).length,1,'A->B row kept because B is still tracked');
  assert.equal(index.scannedTo([A]),-1,'A no longer tracked');index.close();});
test('t1408c (review MEDIUM): one address the RPC always refuses is skipped (logged); every other wallet still syncs',async()=>{
  const H=200;const {X,W}=world(5,200);const d=tmp();const bad=W[2].w.toLowerCase();const logs=[];
  const base=fakeChain({head:()=>H,transfers:()=>X});const pub={...base.pub,async getLogs(a){const v=Object.values(a.args)[0];if((Array.isArray(v)?v:[v]).some(x=>x.toLowerCase()===bad))throw Error('too many results');return base.pub.getLogs(a);}};
  const index=createTransferIndex({pub,token:TOKEN,file:join(d,'idx.sqlite'),chunk:100,minIntervalMs:0,log:(e)=>logs.push(e)});
  index.track(W.flatMap(x=>[x.w,x.v,x.o]),0);await index.refresh({force:true});
  assert.equal(index.scannedTo([W[0].w,W[0].v,W[0].o]),H,'healthy wallet reached the head');assert.equal(index.scannedTo([W[4].w]),H);
  assert.ok(index.scannedTo([W[2].w])<H,'the refused address stays behind');assert.ok(logs.includes('index_address_skipped'));index.close();});
test('t1408c: the shared frontier moves first, so a long backfill does not hold back new rows for other wallets',async()=>{
  let H=100;const X=[];const A=addr(0x1111),B=addr(0x2222);const d=tmp();
  const ch=fakeChain({head:()=>H,transfers:()=>X});let t=0;
  const index=createTransferIndex({pub:ch.pub,token:TOKEN,file:join(d,'idx.sqlite'),chunk:100,maxSpan:10,minIntervalMs:0,backfillBudgetMs:0,now:()=>t});
  index.track([A],90);await index.refresh({force:true});assert.equal(index.scannedTo([A]),100);
  index.track([B],0);/* B needs a 100-block backfill at 10 blocks per call */H=110;X.push({tx:'0xnew',li:0,block:105,from:addr(0x9),to:A,value:1n});
  await index.refresh({force:true});
  assert.equal(index.scannedTo([A]),110,'A got the new block although B is still backfilling');assert.equal(index.transfersFor([A],0).length,1);
  assert.ok(index.scannedTo([B])<110,'B continues in later syncs');index.close();});
test('t1412 (real-history finding): at a quiet head, only the refused address is pending -> the index does not fail; healthy wallets refresh, the bad wallet says it could not be read',async()=>{
  const H=200;const {X,W}=world(3,200);const d=tmp();const bad=W[1].w.toLowerCase();
  const base=fakeChain({head:()=>H,transfers:()=>X});const pub={...base.pub,async getLogs(a){const v=Object.values(a.args)[0];if((Array.isArray(v)?v:[v]).some(x=>x.toLowerCase()===bad))throw Error('too many results');return base.pub.getLogs(a);}};
  const index=createTransferIndex({pub,token:TOKEN,file:join(d,'idx.sqlite'),chunk:100,minIntervalMs:0});
  for(const {w,v,o} of W)index.track([w,v,o],0);await index.refresh({force:true});
  await index.refresh({force:true});/* same head: nothing advances, only the bad address is pending -> must not throw */
  const legacy=fakeChain({head:()=>H,transfers:()=>X});
  const ok=createLedger({pub,token:TOKEN,wallet:W[0].w,vault:W[0].v,owner:W[0].o,paymasters:[],names:{},fromBlock:0,file:null,minIntervalMs:0,index});await ok.refresh();
  const ref=createLedger({pub:legacy.pub,token:TOKEN,wallet:W[0].w,vault:W[0].v,owner:W[0].o,paymasters:[],names:{},fromBlock:0,file:join(d,'a.json'),minIntervalMs:0});await ref.refresh();
  assert.deepEqual(view(ok),view(ref),'healthy wallet unaffected');
  const badL=createLedger({pub,token:TOKEN,wallet:W[1].w,vault:W[1].v,owner:W[1].o,paymasters:[],names:{},fromBlock:0,file:null,minIntervalMs:0,index});
  await assert.rejects(badL.refresh(),e=>e.code==='index_address_failed','the wallet with the refused address reports it');index.close();});
