// SPDX-License-Identifier: AGPL-3.0-only
// t1476b / decision 217: legacy KIPURSE_ONRAMP=on must not crash the process (loadCdpKey / createCoinbaseOnramp are gone).
import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {skipLegacyOnramp} from '../src/v5/onramp.mjs';

test('skipLegacyOnramp: flag off stays silent and returns null',()=>{
  const logs=[];const r=skipLegacyOnramp({},(e,d)=>logs.push({e,d}));
  assert.equal(r,null);assert.equal(logs.length,0);
  assert.equal(skipLegacyOnramp({KIPURSE_ONRAMP:'1'}),null);
});

test('skipLegacyOnramp: flag on logs and returns null (never throws, never looks at a key file)',()=>{
  const logs=[];
  const r=skipLegacyOnramp({KIPURSE_ONRAMP:'on',KIPURSE_CDP_KEY_FILE:'/no/such/key.json'},(e,d)=>logs.push({e,d}));
  assert.equal(r,null);
  assert.equal(logs.length,1);
  assert.equal(logs[0].e,'onramp_config');
  assert.deepEqual(logs[0].d,{enabled:false,reason:'legacy_flag_ignored'});
});

test('launcher: legacy flag is skipped; missing loadCdpKey / createCoinbaseOnramp are not imported',()=>{
  const s=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../mainnet/mainnet-owner-launch.mjs'),'utf8');
  assert.match(s,/skipLegacyOnramp\(ENV/);
  assert.equal(s.includes('loadCdpKey'),false);
  assert.equal(s.includes('createCoinbaseOnramp'),false);
});
