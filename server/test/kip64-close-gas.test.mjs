// SPDX-License-Identifier: AGPL-3.0-only
// KIP-64 (decision 359, Claude #279): x402 close userOp billed like prepare; per-payment gas lines; estimate shape.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {DatabaseSync as Database} from 'node:sqlite';
import {GasBook} from '../src/v5/gas.mjs';
const A='0x00110000000000000000000000000000000000aa';
test('KIP-64 GasBook: close charge is kind pay -> pending top-up includes it; tag + chargesFor give two lines, prepare first',()=>{
  const g=new GasBook(new Database(':memory:'));
  g.recordCharge({account:A,txHash:'0xP',charged:3443n,kind:'pay'});g.recordCharge({account:A,txHash:'0xC',charged:1397n,kind:'pay'});
  assert.equal(g.pendingTopUp(A,'pay'),4840n);
  assert.equal(g.tagCharge('0xC','k1','close'),1);assert.equal(g.tagCharge('0xP','k1','prepare'),1);
  assert.equal(g.tagCharge('0xP','k2','prepare'),0,'never re-tags a charge to another payment');
  assert.deepEqual(g.chargesFor('k1'),[{role:'prepare',txHash:'0xP',charged:'3443',kind:'pay'},{role:'close',txHash:'0xC',charged:'1397',kind:'pay'}]);
  assert.deepEqual(g.chargesFor('nope'),[]);
  assert.equal(g.markToppedUp(A,4840n,'0xT'),4840n);assert.equal(g.pendingTopUp(A,'pay'),0n);});
test('KIP-64 GasBook: an old op_charges table (no ref/role columns) is migrated in place',()=>{
  const db=new Database(':memory:');new GasBook(db);db.exec('ALTER TABLE op_charges DROP COLUMN ref');db.exec('ALTER TABLE op_charges DROP COLUMN role');
  const g=new GasBook(db);g.recordCharge({account:A,txHash:'0xX',charged:5n});assert.equal(g.tagCharge('0xX','k','close'),1);});
test('KIP-64 engine: markSettled is a payment userOp; prepare + close are tagged; quote carries networkFeeEstimate; records carry gasCharges',()=>{
  const s=fs.readFileSync(new URL('../src/v5/engine.mjs',import.meta.url),'utf8');
  assert.match(s,/const PAY_FNS=new Set\(\[[^\]]*'markSettled'/);
  assert.match(s,/gas\.tagCharge\(tx\.hash,key,'prepare'\)/);assert.match(s,/gas\.tagCharge\(x\.txHash,r\.purchaseKey,'close'\)/);
  assert.match(s,/networkFeeEstimate:nfEst/);assert.match(s,/gasCharges:g,gasChargedTotal/);});
test('KIP-64 wording: no old 0.005-0.006 range left in server sources',()=>{
  // c373: docs/MERCHANT_ACCEPTANCE.md is not part of every tree (the open-source export ships server sources only): checked when present.
  for(const f of ['../src/v5/merchant-acceptance.mjs','../docs/MERCHANT_ACCEPTANCE.md'].filter((f,i)=>i===0||fs.existsSync(new URL(f,import.meta.url))))assert.doesNotMatch(fs.readFileSync(new URL(f,import.meta.url),'utf8'),/0\.005[–-]0\.006/);});
test('KIP-64 behaviour (Claude #280): a retried/re-reported close userOp is charged once; next networkFee = previous prepare + close exactly (fork numbers, no markup)',()=>{
  const g=new GasBook(new Database(':memory:'));
  g.recordCharge({account:A,userOpHash:'0xU1',txHash:'0xP1',charged:3456n,kind:'pay'});
  g.recordCharge({account:A,userOpHash:'0xU2',txHash:'0xC1',charged:1412n,kind:'pay'});
  g.recordCharge({account:A,userOpHash:'0xu2',txHash:'0xC1',charged:1412n,kind:'pay'});
  assert.equal(g.pendingTopUp(A,'pay'),4868n,'v5.5s fork: 0.01 tier networkFee 4868 = 3456 + 1412');
  assert.equal(g.tagCharge('0xC1','k1','close'),1,'one row only');
  assert.equal(g.markToppedUp(A,4868n,'0xT'),4868n);assert.equal(g.pendingTopUp(A,'pay'),0n);
  g.recordCharge({account:A,userOpHash:'0xU3',txHash:'0xB',charged:1402n,kind:'pay'});assert.equal(g.tagCharge('0xB','batch:0xB','close'),1);
  assert.deepEqual(g.chargesFor('batch:0xB'),[{role:'close',txHash:'0xB',charged:'1402',kind:'pay'}]);});
test('KIP-64 engine: the batched close path tags its charge too',()=>{
  const s=fs.readFileSync(new URL('../src/v5/engine.mjs',import.meta.url),'utf8');assert.ok(s.includes("gas.tagCharge(tx.hash,part.length===1?part[0].key:'batch:'+tx.hash,'close')"));});
test('KIP-64 (Claude #282): batched-close fees are listed on their own for the wallet status, newest first, not split per payment',()=>{
  const g=new GasBook(new Database(':memory:'));
  g.recordCharge({account:A,userOpHash:'0xB1',txHash:'0xBA',charged:1402n,kind:'pay',now:1});g.tagCharge('0xBA','batch:0xBA','close');
  g.recordCharge({account:A,userOpHash:'0xB2',txHash:'0xBB',charged:1390n,kind:'pay',now:2});g.tagCharge('0xBB','k9','close');
  assert.deepEqual(g.batchCloses(A),[{txHash:'0xBA',charged:'1402',at:1}]);assert.deepEqual(g.batchCloses('0x00110000000000000000000000000000000000bb'),[]);
  const s=fs.readFileSync(new URL('../src/v5/engine.mjs',import.meta.url),'utf8');assert.ok(s.includes('batchCloseGas:(()=>{try{return gas.batchCloses(p.account);}catch{return [];}})()'));});
