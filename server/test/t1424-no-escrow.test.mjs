// SPDX-License-Identifier: AGPL-3.0-only
// t1424 (decision 202): unused escrow contract/module removed. Leftover escrowFor is refused; nothing is paid. No escrow module remains.
import test from 'node:test';import assert from 'node:assert/strict';import {existsSync} from 'node:fs';import {fileURLToPath} from 'node:url';import {dirname,join} from 'node:path';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';
import {getAddress} from 'viem';
import {engineFor} from './helpers/v5-fixture.mjs';import {createBuy} from '../src/v5/buy.mjs';

const here=dirname(fileURLToPath(import.meta.url));
test('escrow module and contract are gone',()=>{
  assert.equal(existsSync(join(here,'../src/v5/escrow.mjs')),false);
  assert.equal(existsSync(join(here,'escrow.test.mjs')),false);
  assert.equal(existsSync(join(here,'fork/escrow-sepolia.e2e.mjs')),false);
});
test('escrowFor is refused and nothing is paid, even if a client still sends it',async()=>{
  const e=engineFor({ownerRulesDir:mkdtempSync(join(tmpdir(),'noes-'))},{bal:1000000000n},{openSingle:'500000000',openDaily:'900000000',single:'500000000',daily:'900000000',term:'900000000'});
  const buy=createBuy(e.engine,{sleep:async()=>{},waitMs:0});
  const to=getAddress('0x00110000000000000000000000000000000000aa');
  const r=await buy.buy({to,amount:'1',merchant:'x',item:'i',escrowFor:to,idempotencyKey:'idem-t1424-1'},'g');
  assert.equal(r.state,'rejected');assert.equal(r.reason,'escrow_removed');assert.equal(r.nothingPaid,true);
});
