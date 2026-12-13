// SPDX-License-Identifier: AGPL-3.0-only
// KIP-68 (decision 365, Claude #297 / #299): reclaim gas labelled with its failed payment (ref + role=reclaim, kind stays owner -> never billed to the
// next payment), pending network fee shown read-only in wallet_status, x402 close estimate 280k. Labels / display only; charging is unchanged.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {DatabaseSync as Database} from 'node:sqlite';
import {GasBook} from '../src/v5/gas.mjs';import {createHash} from 'node:crypto';
const A='0x00110000000000000000000000000000000000aa';
const src=f=>fs.readFileSync(new URL(f,import.meta.url),'utf8');
test('KIP-68 GasBook: reclaim charge tagged ref + role=reclaim, kind stays owner; pending top-up (pay) unchanged by the label',()=>{
  const g=new GasBook(new Database(':memory:'));
  g.recordCharge({account:A,txHash:'0xP1',charged:8836n,kind:'pay'});g.tagCharge('0xP1','k1','prepare');
  g.recordCharge({account:A,txHash:'0xR1',charged:3638n,kind:'owner'});
  const payBefore=g.pendingTopUp(A,'pay'),ownBefore=g.pendingTopUp(A,'owner');
  assert.equal(g.tagReclaim('0xR1','k1'),1);assert.equal(g.tagReclaim('0xR1','k2'),0,'never re-tags');
  assert.equal(g.pendingTopUp(A,'pay'),payBefore);assert.equal(g.pendingTopUp(A,'owner'),ownBefore);assert.equal(payBefore,8836n);assert.equal(ownBefore,3638n);
  assert.deepEqual(g.chargesFor('k1'),[{role:'prepare',txHash:'0xP1',charged:'8836',kind:'pay'},{role:'reclaim',txHash:'0xR1',charged:'3638',kind:'owner'}]);
  // markToppedUp still takes pay first (the reclaim stays on the reserve)
  assert.equal(g.markToppedUp(A,8836n,'0xT'),8836n);assert.equal(g.pendingTopUp(A,'pay'),0n);assert.equal(g.pendingTopUp(A,'owner'),3638n);});
test('KIP-68 GasBook: tagCharge accepts role reclaim, anything unknown still falls back to prepare',()=>{
  const g=new GasBook(new Database(':memory:'));g.recordCharge({account:A,txHash:'0xa',charged:1n});g.recordCharge({account:A,txHash:'0xb',charged:2n});
  g.tagCharge('0xa','k','reclaim');g.tagCharge('0xb','k','evil');assert.deepEqual(g.chargesFor('k').map(x=>x.role),['prepare','reclaim']);});
test('KIP-68 GasBook: backfill tags an older untagged reclaim from purchases.settle_tx; idempotent; amounts untouched',()=>{
  const db=new Database(':memory:');db.exec("CREATE TABLE purchases(purchase_key TEXT PRIMARY KEY, settle_tx TEXT)");
  db.prepare('INSERT INTO purchases VALUES(?,?)').run('k9','reclaim 0xABCD');db.prepare('INSERT INTO purchases VALUES(?,?)').run('k8','markSettled 0xEEEE');
  const g=new GasBook(db);g.recordCharge({account:A,txHash:'0xabcd',charged:3638n,kind:'owner'});g.recordCharge({account:A,txHash:'0xeeee',charged:5n,kind:'pay'});
  assert.equal(g.backfillReclaimTags(),1);assert.equal(g.backfillReclaimTags(),0);
  assert.deepEqual(g.chargesFor('k9'),[{role:'reclaim',txHash:'0xabcd',charged:'3638',kind:'owner'}]);
  assert.equal(g.pendingTopUp(A,'owner'),3638n);assert.equal(g.pendingTopUp(A,'pay'),5n);
  assert.equal(new GasBook(new Database(':memory:')).backfillReclaimTags(),0,'no purchases table -> no-op');});
test('KIP-68 engine: reclaim is tagged, still an owner userOp (not in PAY_FNS); status carries pendingNetworkFee; close estimate default 280k',()=>{
  const s=src('../src/v5/engine.mjs');
  assert.match(s,/write\('reclaim',\[digest\][^\n]*gas\.tagReclaim\(tx\.hash,row\.purchase_key\)/);
  const pf=/const PAY_FNS=new Set\(\[([^\]]*)\]\)/.exec(s)[1];assert.doesNotMatch(pf,/reclaim/);
  assert.match(s,/x402CloseGas\?\?280000/);assert.match(s,/x402PrepareGas\?\?760000/);assert.ok(280000>267532,'never below the measured mainnet close');
  assert.match(s,/pendingNetworkFee:pendingNetworkFeeView\(vb\)/);
  // same top-up rule as networkFeeFor (pay + owner only while the reserve is low, capped)
  assert.match(s,/function pendingNetworkFeeView[^\n]*gas\.pendingTopUp\(p\.account,'pay'\),own=gas\.pendingTopUp\(p\.account,'owner'\)/);
  assert.match(s,/let t=pay\+\(own>0n&&BigInt\(vaultBalance\?\?0n\)<minBuf\?own:0n\);const cap=B\('maxNetworkFee'\);if\(t>cap\)t=cap;/);
  // networkFeeFor (what is actually charged) is byte-identical to before KIP-68
  // (sha256 of the networkFeeFor source as it was before KIP-68; any edit to the charging rule fails this test)
  const nf=/async function networkFeeFor[\s\S]*?\n  \}\n/.exec(s)[0];assert.equal(createHash('sha256').update(nf).digest('hex'),'cb621048c422321afd78a952dcf258023b6a440691a85b11f63bba54df564564');});
test('KIP-68 phone state: purchases carry gasCharges, vault carries batchCloseGas, top level carries pendingNetworkFee',()=>{
  const s=src('../mainnet/mainnet-owner-launch.mjs');
  assert.match(s,/gasCharges:r\.gasCharges,gasChargedTotal:r\.gasChargedTotal/);assert.match(s,/batchCloseGas:st\.vault\?\.batchCloseGas\?\?\[\]/);assert.match(s,/pendingNetworkFee:st\.pendingNetworkFee\?\?null/);});
