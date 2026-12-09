// SPDX-License-Identifier: AGPL-3.0-only
// decision 275 (owner t1567): a completed purchase shows in records right after chain confirmation: ledger.refresh({force:true}) skips the 30 s throttle.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createLedger} from '../src/v5/ledger.mjs';
const W='0x'+'1'.repeat(40),V='0x'+'2'.repeat(40),FROM='0x'+'3'.repeat(40),TOK='0x'+'4'.repeat(40);
function fakePub(){let head=100n;const logs=[];let scans=0;
  return {logs,bump(){head+=1n;},get scans(){return scans;},
    getBlockNumber:async()=>{scans++;return head;},
    getLogs:async({args,fromBlock,toBlock})=>logs.filter(l=>l.blockNumber>=fromBlock&&l.blockNumber<=toBlock&&((args.to&&args.to.map(a=>a.toLowerCase()).includes(l.args.to.toLowerCase()))||(args.from&&args.from.map(a=>a.toLowerCase()).includes(l.args.from.toLowerCase())))),
    getBlock:async({blockNumber})=>({timestamp:1000n+blockNumber})};}
test('force refresh bypasses the 30 s throttle; plain refresh does not',async()=>{
  const pub=fakePub();let t=0;const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'led-')),'l.json');
  const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:90,file,now:()=>t});
  await L.refresh();assert.equal(L.transfers().length,0);
  pub.bump();pub.logs.push({transactionHash:'0x'+'a'.repeat(64),logIndex:0,blockNumber:101n,args:{from:FROM,to:W,value:19_400_000n}});
  t+=1000;await L.refresh();assert.equal(L.transfers().length,0,'throttled (30 s) plain refresh does not scan');
  const t0=Date.now();await L.refresh({force:true});const ms=Date.now()-t0;
  assert.equal(L.transfers().length,1,'forced refresh scans the new block');
  const row=L.view({wallet:'19400000',vault:'0'}).rows[0];assert.equal(row.kind,'deposit');assert.equal(row.delta,'19400000');
  assert.ok(ms<500,'forced scan is fast: '+ms+' ms');});
test('force while a scan is running waits for it and scans once more',async()=>{
  const pub=fakePub();let t=0;const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'led-')),'l.json');
  const L=createLedger({pub,token:TOK,wallet:W,vault:V,paymasters:[],names:{},fromBlock:90,file,now:()=>t});
  const p1=L.refresh();pub.bump();pub.logs.push({transactionHash:'0x'+'b'.repeat(64),logIndex:0,blockNumber:101n,args:{from:FROM,to:W,value:5n}});
  await L.refresh({force:true});await p1;assert.equal(L.transfers().length,1);});
