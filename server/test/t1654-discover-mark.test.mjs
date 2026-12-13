// SPDX-License-Identifier: AGPL-3.0-only
// t1654 (decision 353): display-only Discover marker on the owner's new-payee approval card. Never changes items / digest / limits / Face ID.
import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {engineFor} from './helpers/v5-fixture.mjs';
import {discoverMark,hostOf,askHost,createDiscoverMarker,DISCOVER_LABELS} from '../src/v5/discover-mark.mjs';
import {createBundledDiscover,loadBundled} from '../src/v5/discover-bundled.mjs';
const one=(o)=>[{kind:'one_off',oneOff:o,payees:[]}];
test('labels: exactly the two owner-approved texts, fail closed to "not listed"',()=>{
  assert.deepEqual(discoverMark(true).label,{zh:'✓ 启付推荐（已验收）',en:'✓ Kipurse recommended (verified)'});
  assert.deepEqual(discoverMark(false).label,{zh:'未收录：启付没有验收过这个商家',en:'Not listed: Kipurse has not verified this merchant'});
  for(const v of [undefined,null,1,'true',{}])assert.equal(discoverMark(v).discover_recommended,false);
  assert.ok(Object.isFrozen(DISCOVER_LABELS)&&Object.isFrozen(DISCOVER_LABELS.recommended));});
test('hostOf: https host only; http, IPs, junk -> null',()=>{
  assert.equal(hostOf('https://API.Example.com/x?y=1'),'api.example.com');assert.equal(hostOf('api.example.com'),'api.example.com');
  for(const v of ['http://api.example.com/x','https://127.0.0.1/x','localhost','','javascript:alert(1)',null,42,'a b.com'])assert.equal(hostOf(v),null);
  assert.equal(askHost({kind:'payAny',args:{url:'https://svc.example/r/1'}}),'svc.example');assert.equal(askHost({kind:'pay',args:{order:{origin:'https://shop.example'}}}),'shop.example');assert.equal(askHost(null),null);});
test('marker: active host -> recommended; anything else -> not listed; non one-off cards -> no marker',()=>{
  const act=new Set(['good.example']);const mk=createDiscoverMarker({recommendedFor:h=>act.has(h),askGet:id=>id==='a1'?{spec:{kind:'payAny',args:{url:'https://good.example/r'}}}:id==='a2'?{spec:{kind:'payAny',args:{url:'https://evil.example/r'}}}:null});
  assert.equal(mk({id:'p',items:one({host:'good.example'})}).discover_recommended,true);
  assert.equal(mk({id:'p',items:one({host:'good.example'})}).host,'good.example');
  assert.equal(mk({id:'p',items:one({host:'evil.example'})}).discover_recommended,false);
  assert.equal(mk({id:'p',items:one({host:'evil.example'})}).host,null);
  assert.equal(mk({id:'p',items:one({payee:'0x'+'1'.repeat(40)})}).discover_recommended,false);
  assert.equal(mk({id:'a1',items:one({ask:true,payee:'0x'+'1'.repeat(40)})}).discover_recommended,true);
  assert.equal(mk({id:'a2',items:one({ask:true,payee:'0x'+'1'.repeat(40)})}).discover_recommended,false);
  assert.equal(mk({id:'zz',items:one({ask:true})}).discover_recommended,false);
  assert.equal(mk({id:'p',items:[{kind:'agent_limits'}]}),null);assert.equal(mk({id:'p',items:[...one({host:'good.example'}),...one({host:'good.example'})]}),null);
  const boom=createDiscoverMarker({recommendedFor:()=>{throw Error('x');}});assert.equal(boom({id:'p',items:one({host:'good.example'})}).discover_recommended,false);});
test('real bundled catalog today: every merchant is coming_soon -> never "recommended"; hidden never recommended',()=>{
  const {cat}=loadBundled();const bd=createBundledDiscover();for(const m of cat.merchants)assert.equal(bd.recommendedFor('https://'+m.domain+'/x'),false);
  const c2=JSON.parse(JSON.stringify(cat));c2.merchants[0].status='active';const t=JSON.stringify(c2);
  const on=createBundledDiscover({catalogText:t});assert.equal(on.recommendedFor(c2.merchants[0].domain),true);
  const hid=createBundledDiscover({catalogText:t,hideList:()=>[c2.merchants[0].id]});assert.equal(hid.recommendedFor(c2.merchants[0].domain),false);});
test('engine: approval card carries the marker as a SEPARATE field; items / digest / approval unchanged; limits untouched',()=>{
  const run=(rec)=>{const e=engineFor({ownerRulesDir:mkdtempSync(join(tmpdir(),'dm-')),bundledDiscover:{recommendedFor:h=>rec&&h==='svc.example'}});const M=e.engine.mandates;
    const p=M.propose({items:[{purpose:'dev',single:'1',oneOff:{payee:null,host:'svc.example'}}],by:'agent:x'});return {M,p};};
  const a=run(true),b=run(false);
  assert.equal(a.p.discover.discover_recommended,true);assert.equal(a.p.discover.label.zh,'✓ 启付推荐（已验收）');
  assert.equal(b.p.discover.discover_recommended,false);assert.equal(b.p.discover.label.zh,'未收录：启付没有验收过这个商家');
  for(const {p} of [a,b]){assert.doesNotMatch(JSON.stringify(p.items),/discover/);assert.doesNotMatch(String(p.signText??''),/启付推荐|未收录|recommended/i);}
  assert.deepEqual(a.p.items.map(i=>({...i,payeeNames:null})),b.p.items.map(i=>({...i,payeeNames:null})));
  let seen=null;assert.equal(a.M.approve(a.p.id,d=>{seen=d;return false;}).error,'not_owner');assert.equal(seen,a.p.digest);   // recommended does NOT skip the owner signature
  const noMark=engineFor({ownerRulesDir:mkdtempSync(join(tmpdir(),'dm-'))}).engine.mandates.propose({items:[{purpose:'dev',single:'1',oneOff:{payee:null,host:'svc.example'}}],by:'agent:x'});
  assert.equal(noMark.discover.discover_recommended,false);});

