// SPDX-License-Identifier: AGPL-3.0-only
// FORK-ONLY (t1412, decision 193; owner: "[zh]").
// Validates the global transfer index (src/v5/indexer.mjs, KIPURSE_GLOBAL_INDEX=1) against REAL Base mainnet history on a private
// anvil fork: for every tenant in KP_REAL_TENANTS (a local JSON file [{wallet,vault,owner,fromBlock}], public chain addresses only,
// never committed), the indexed ledger must show exactly the rows of the legacy per-wallet scan. Also measures getLogs calls and
// injects faults (RPC range limit, one address the RPC always refuses, a wallet joining later). Read-only: no transaction is sent.
// Run: FORK_RPC=http://127.0.0.1:8599 KP_REAL_TENANTS=/path/tenants.json node --test test/fork/t1412-index-real.e2e.mjs
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import {join} from 'node:path';
import {createPublicClient,http,getAddress} from 'viem';import {base} from 'viem/chains';
import {createTransferIndex} from '../../src/v5/indexer.mjs';import {createLedger} from '../../src/v5/ledger.mjs';
const RPC=process.env.FORK_RPC,FILE=process.env.KP_REAL_TENANTS;const TOKEN='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const skip=!RPC||!FILE||!fs.existsSync(FILE);
const tmp=()=>fs.mkdtempSync(join(os.tmpdir(),'kp-t1412-'));
/** a viem client that counts getLogs and can inject faults */
function client({maxRange=Infinity,refuse=null}={}){const pub=createPublicClient({chain:base,transport:http(RPC,{timeout:60000,retryCount:2})});const calls={getLogs:0};
  return {calls,pub:new Proxy(pub,{get(t,k){if(k!=='getLogs')return typeof t[k]==='function'?t[k].bind(t):t[k];
    return async a=>{calls.getLogs++;if(Number(a.toBlock-a.fromBlock)+1>maxRange)throw Object.assign(Error('range too large'),{code:-32005});
      const v=Object.values(a.args??{})[0];if(refuse&&(Array.isArray(v)?v:[v]).some(x=>String(x).toLowerCase()===refuse))throw Object.assign(Error('query returned more than 10000 results'),{code:-32005});
      return t.getLogs(a);};}})};}
const view=l=>l.view({wallet:'0',vault:'0'}).rows.map(r=>[r.tx,r.account,r.kind,r.delta]);
const tenants=skip?[]:JSON.parse(fs.readFileSync(FILE,'utf8')).map(t=>({wallet:getAddress(t.wallet),vault:t.vault?getAddress(t.vault):null,owner:t.owner?getAddress(t.owner):null,fromBlock:Number(t.fromBlock)}));
const mk=(pub,t,extra={})=>createLedger({pub,token:TOKEN,wallet:t.wallet,vault:t.vault,owner:t.owner,paymasters:[],names:{},fromBlock:t.fromBlock,file:null,minIntervalMs:0,...extra});
const report={tenants:tenants.length,rows:0,legacyCalls:0,indexCalls:0,steadyLegacy:0,steadyIndex:0,faults:{}};

test('t1412 real history: indexed ledger == legacy per-wallet scan for every tenant; getLogs counted (backfill costs the same; the saving is per refresh, shared by all wallets)',{skip,timeout:3*3600e3},async()=>{
  const leg=client(),idx=client();const index=createTransferIndex({pub:idx.pub,token:TOKEN,file:join(tmp(),'idx.sqlite'),chunk:100,minIntervalMs:0,backfillBudgetMs:3600e3});
  const pairs=[];
  for(const t of tenants){const a=mk(leg.pub,t),b=mk(idx.pub,t,{index});await a.refresh();await b.refresh();
    assert.deepEqual(view(b),view(a),'same rows for tenant #'+pairs.length);report.rows+=view(a).length;pairs.push([a,b]);}
  report.legacyCalls=leg.calls.getLogs;report.indexCalls=idx.calls.getLogs;
  const l0=leg.calls.getLogs,i0=idx.calls.getLogs;for(const [a,b] of pairs){await a.refresh();await b.refresh();assert.deepEqual(view(b),view(a));}
  report.steadyLegacy=leg.calls.getLogs-l0;report.steadyIndex=idx.calls.getLogs-i0;index.close();
  if(process.env.OUT)fs.writeFileSync(process.env.OUT,JSON.stringify(report,null,1));console.log('T1412_COUNTS '+JSON.stringify(report));});

test('t1412 faults on real history: RPC range limit, one refused address, a late joiner',{skip,timeout:3*3600e3},async()=>{
  // (a) range limit 500 blocks: the span halves, rows still identical
  {const leg=client(),idx=client({maxRange:500});const index=createTransferIndex({pub:idx.pub,token:TOKEN,file:join(tmp(),'i.sqlite'),chunk:100,maxSpan:2000,minIntervalMs:0,backfillBudgetMs:3600e3});
    const t=tenants[0];const a=mk(leg.pub,t),b=mk(idx.pub,t,{index});await a.refresh();await b.refresh();assert.deepEqual(view(b),view(a));report.faults.rangeLimit='same rows';index.close();}
  // (b) one tenant's wallet address always refused: the others still match the legacy scan
  if(tenants.length>1){const bad=tenants[1].wallet.toLowerCase();const leg=client(),idx=client({refuse:bad});const logs=[];
    const index=createTransferIndex({pub:idx.pub,token:TOKEN,file:join(tmp(),'i2.sqlite'),chunk:100,minIntervalMs:0,backfillBudgetMs:3600e3,log:e=>logs.push(e)});
    for(const t of tenants)index.track([t.wallet,t.vault,t.owner].filter(Boolean),t.fromBlock);await index.refresh({force:true}).catch(()=>{});
    let ok=0;for(const [k,t] of tenants.entries()){if(k===1)continue;const a=mk(leg.pub,t),b=mk(idx.pub,t,{index});await a.refresh();await b.refresh();assert.deepEqual(view(b),view(a),'healthy tenant #'+k);ok++;}
    {const t=tenants[1];const b=mk(idx.pub,t,{index});await assert.rejects(b.refresh(),e=>e.code==='index_address_failed','the refused wallet reports it cannot be read');}
    assert.ok(logs.includes('index_address_skipped'));report.faults.refusedAddress=`skipped and logged; ${ok} other tenants identical; the refused wallet reports index_address_failed`;index.close();}
  // (c) late joiner: index runs for all but the last tenant, then the last one is added with its own fromBlock and backfills
  {const leg=client(),idx=client();const index=createTransferIndex({pub:idx.pub,token:TOKEN,file:join(tmp(),'i3.sqlite'),chunk:100,minIntervalMs:0,backfillBudgetMs:3600e3});
    for(const t of tenants.slice(0,-1))index.track([t.wallet,t.vault,t.owner].filter(Boolean),t.fromBlock);await index.refresh({force:true});
    const t=tenants.at(-1);const a=mk(leg.pub,t),b=mk(idx.pub,t,{index});await a.refresh();await b.refresh();assert.deepEqual(view(b),view(a),'late joiner');report.faults.lateJoiner='same rows';index.close();}
  if(process.env.OUT)fs.writeFileSync(process.env.OUT,JSON.stringify(report,null,1));
  console.log('T1412_REPORT '+JSON.stringify(report));});
