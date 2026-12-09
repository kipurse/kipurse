// SPDX-License-Identifier: AGPL-3.0-only
// decision 275 (Claude #149 (1)): the read-state cache (readState / RSC) is for App / AI DISPLAY only. Payments, withdrawals and limit changes
// must use the engine / live chain reads, never this cache. Source guard: fails if a new consumer of the cache appears.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
const G=new URL('../',import.meta.url);
const src=f=>fs.readFileSync(new URL(f,G),'utf8');
test('src/v5: only phone-session.mjs (GET /phone/session/state, scope read) consumes readState; no money module references the cache',()=>{
  const files=fs.readdirSync(new URL('src/v5/',G)).filter(f=>f.endsWith('.mjs'));
  const users=files.filter(f=>/\breadState\b|\bRSC\b/.test(src('src/v5/'+f)));
  assert.deepEqual(users,['phone-session.mjs']);
  const ps=src('src/v5/phone-session.mjs');
  assert.match(ps,/json\(200,\{\.\.\.await readState\(\),scope:'read'/);
  for(const f of ['owner-pay.mjs','owner-withdraw.mjs','engine.mjs','limits-public.mjs','buy.mjs','onramp.mjs'].filter(f=>files.includes(f)))
    assert.doesNotMatch(src('src/v5/'+f),/readState|read-state-cache|\bRSC\b/,f);});
test('launcher: readState is only handed to the phone session (display), the prewarm / move warm-up (result discarded) and the tenant export',()=>{
  const L=src('mainnet/mainnet-owner-launch.mjs');
  const uses=[...L.matchAll(/(?<![A-Za-z_.])readState(?![A-Za-z_])|\.readState\(\)/g)].map(m=>L.slice(Math.max(0,m.index-60),m.index+20).replace(/\s+/g,' '));
  const allowed=[/const readState=async/,/snapshot \(readState\)/,/save,readState,kv:KV\}\)/,/,cfg,readState/,/limits:t0\?\.LIM,readState/,/getTenant\(o\.wallet\);await t\.readState\(\)/,/lineage\.refresh\(\{force:true\}\);await t\.readState\(\)/];
  for(const u of uses)assert.ok(allowed.some(rx=>rx.test(u)),'unexpected readState use: '+u);
  // the money routes use the engine / live chain, not the cache
  assert.doesNotMatch(L.match(/owner\/pay[\s\S]{0,400}/)?.[0]??'',/readState|RSC\.last/);});
