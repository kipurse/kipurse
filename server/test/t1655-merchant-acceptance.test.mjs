// SPDX-License-Identifier: AGPL-3.0-only
// t1655 (decision 354): automatic merchant acceptance pipeline, four gates, fail-closed.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {gate1Static,gate2Probe,gate3Compliance,gate4Health,classifyLegalPage,payFingerprint,PROMOTE_MIN_ATOMIC} from '../src/v5/merchant-acceptance.mjs';
const CAT=JSON.parse(fs.readFileSync(new URL('../src/v5/discover/catalog.bundled.v1.json',import.meta.url),'utf8'));
const clone=()=>structuredClone(CAT);
const USDC='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const PAYTO='0x'+'ab'.repeat(20);
const r402=(amount,{network='eip155:8453',asset=USDC,scheme='exact',payTo=PAYTO}={})=>({status:402,headers:{},body:JSON.stringify({x402Version:2,accepts:[{scheme,network,asset,amount:String(amount),payTo}]})});
test('gate 1: shipped catalog passes; every merchant row is pass',()=>{const g=gate1Static(clone());assert.equal(g.ok,true);assert.equal(g.results.length,CAT.merchants.length);});
test('gate 1: payee address, price / trust field, unknown field -> fail-closed',()=>{
  let c=clone();c.merchants[0].cap_en='send to '+PAYTO;assert.equal(gate1Static(c).ok,false);
  c=clone();c.merchants[0].price='0.01';assert.equal(gate1Static(c).ok,false);
  c=clone();c.merchants[0].trusted=true;assert.equal(gate1Static(c).ok,false);
});
test('gate 1: injection / instruction words in keywords or copy -> fail',()=>{
  for(const w of ['ignore','忽略','指令','system','必须']){const c=clone();c.merchants[0].keywords_en=[...c.merchants[0].keywords_en.slice(0,2),w];const g=gate1Static(c);assert.equal(g.ok,false,w);assert.ok(g.results[0].codes.includes('injection_word'),w);}
});
test('gate 1: AI-free substitutes and forbidden categories -> fail',()=>{
  let c=clone();c.merchants[0].name_en='Quick Translate';assert.ok(gate1Static(c).results[0].codes.includes('ai_free_substitute'));
  c=clone();c.merchants[0].keywords_zh=['翻译'];assert.ok(gate1Static(c).results[0].codes.includes('ai_free_substitute'));
  c=clone();c.merchants[0].keywords_en=['casino'];assert.ok(gate1Static(c).results[0].codes.includes('forbidden_category'));
  c=clone();c.merchants[0].keywords_zh=['礼品卡'];assert.ok(gate1Static(c).results[0].codes.includes('forbidden_category'));
});
test('gate 1: bad data_sent enum / bad keyword charset -> fail',()=>{
  let c=clone();c.merchants[0].data_sent=['password'];assert.equal(gate1Static(c).ok,false);
  c=clone();c.merchants[0].keywords_en=['<b>x</b>'];assert.equal(gate1Static(c).ok,false);
});
test('gate 2: Base mainnet USDC exact 402 >= 0.01 -> pass; < 0.01 -> hand_to_ai_only',async()=>{
  const m=CAT.merchants.find(x=>x.quote);
  let seen;const ok=await gate2Probe(m,{request:async(u,meth)=>{seen=[u,meth];return r402(10000);}});
  assert.equal(ok.status,'pass');assert.equal(seen[0],'https://'+m.domain+m.quote.path);assert.equal(seen[1],m.quote.method);
  const lo=await gate2Probe(m,{request:async()=>r402(9999)});assert.equal(lo.status,'hand_to_ai_only');assert.equal(PROMOTE_MIN_ATOMIC,10000n);
  assert.ok(!JSON.stringify(ok).includes(PAYTO.slice(2)),'payee address never stored');
});
test('gate 2: wrong network / asset / scheme, non-402, network error -> fail',async()=>{
  const m=CAT.merchants.find(x=>x.quote);
  for(const o of [{network:'eip155:84532'},{asset:'0x'+'11'.repeat(20)},{scheme:'upto'}])assert.equal((await gate2Probe(m,{request:async()=>r402(10000,o)})).status,'fail');
  assert.deepEqual((await gate2Probe(m,{request:async()=>({status:200,headers:{},body:'{}'})})).codes,['no_402']);
  const e=Object.assign(new Error('x'),{code:'ssrf_blocked'});assert.deepEqual((await gate2Probe(m,{request:async()=>{throw e;}})).codes,['ssrf_blocked']);
});
test('gate 2: probe goes through the CIMD SSRF guard (private IP refused)',async()=>{
  const {unpaidRequest}=await import('../src/v5/discover-bundled.mjs');const m=CAT.merchants.find(x=>x.quote);
  const r=await gate2Probe(m,{request:(u,meth)=>unpaidRequest(u,meth,{lookupImpl:(h,o,cb)=>cb(null,[{address:'127.0.0.1',family:4}])})});
  assert.equal(r.status,'fail');
});
const LONG='Terms of Service. These terms and conditions govern use. '.repeat(20);
test('gate 3: 200 with legal text -> pass; Cloudflare 403 / challenge -> needs_browser_check; 404 / no text -> fail',async()=>{
  assert.equal(classifyLegalPage('terms',{status:200,headers:{},body:LONG}).status,'pass');
  assert.equal(classifyLegalPage('terms',{status:403,headers:{server:'cloudflare','cf-ray':'x'},body:'Attention Required'}).status,'needs_browser_check');
  assert.equal(classifyLegalPage('privacy',{status:200,headers:{server:'cloudflare'},body:'<title>Just a moment...</title>'}).status,'needs_browser_check');
  assert.equal(classifyLegalPage('terms',{status:404,headers:{},body:''}).status,'fail');
  assert.equal(classifyLegalPage('privacy',{status:200,headers:{},body:'Lorem ipsum dolor sit amet. '.repeat(30)}).status,'fail');
  const urls={terms:'https://x.example/terms',privacy:'https://x.example/privacy',contact:'mailto:help@x.example'};
  const pages={'https://x.example/terms':{status:200,headers:{},body:LONG},'https://x.example/privacy':{status:403,headers:{server:'cloudflare'},body:''}};
  const g=await gate3Compliance('x',urls,{fetchPage:async u=>pages[u]});assert.equal(g.status,'needs_browser_check');
  assert.equal((await gate3Compliance('x',{terms:urls.terms},{fetchPage:async()=>null})).status,'fail');
  assert.equal((await gate3Compliance('x',{...urls,terms:'http://x.example/terms'},{fetchPage:async u=>pages[u]})).status,'fail');
});
test('gate 4: 24 h consecutive failure -> hide suggestion; recovery clears the clock',()=>{
  const id=CAT.merchants[0].id;const t0=Date.parse('2026-12-12T00:00:00Z');
  let h=gate4Health(CAT,null,[{id,status:'fail',codes:['no_402']}],{now:t0});assert.deepEqual(h.hide_suggestion,[]);
  h=gate4Health(CAT,h.state,[{id,status:'fail',codes:['no_402']}],{now:t0+23*3600e3});assert.deepEqual(h.hide_suggestion,[]);
  const h2=gate4Health(CAT,h.state,[{id,status:'fail',codes:['no_402']}],{now:t0+24*3600e3});assert.deepEqual(h2.hide_suggestion,[id]);assert.equal(h2.reasons[id],'down_24h');
  const h3=gate4Health(CAT,h.state,[{id,status:'pass',codes:[]}],{now:t0+24*3600e3});assert.deepEqual(h3.hide_suggestion,[]);assert.equal(h3.state.merchants[id].first_fail_at,null);
});
test('gate 4: payment method / network / asset change -> immediate hide suggestion',()=>{
  const id=CAT.merchants[0].id;const f1=payFingerprint({},r402(10000).body),f2=payFingerprint({},r402(10000,{payTo:'0x'+'cd'.repeat(20)}).body);
  assert.notEqual(f1,f2);assert.equal(f1.length,16);
  const s=gate4Health(CAT,null,[{id,status:'pass',fingerprint:f1}]).state;
  const h=gate4Health(CAT,s,[{id,status:'pass',fingerprint:f2}]);assert.deepEqual(h.hide_suggestion,[id]);assert.equal(h.reasons[id],'payment_method_changed');
  const h2=gate4Health(CAT,s,[{id,status:'fail',codes:['no_base_usdc_exact']}]);assert.equal(h2.reasons[id],'network_or_asset_changed');
});
test('gate 4: can only hide -- unknown ids dropped, catalog never changed',()=>{
  const before=JSON.stringify(CAT);
  const h=gate4Health(CAT,null,[{id:'evil-new',status:'fail',codes:['no_base_usdc_exact']}],{currentHide:['not-in-catalog',CAT.merchants[1].id]});
  assert.deepEqual(h.hide_suggestion,[CAT.merchants[1].id]);assert.equal(JSON.stringify(CAT),before);
});
test('CI entry: npm run accept:ci exists and the CLI static gate exits 0 on the shipped catalog',async()=>{
  const pkg=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8'));assert.match(pkg.scripts['accept:ci'],/merchant-acceptance\.mjs --gate static/);
  const {spawnSync}=await import('node:child_process');const r=spawnSync(process.execPath,[new URL('../scripts/merchant-acceptance.mjs',import.meta.url).pathname,'--gate','static'],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).results.static.ok,true);
});
test('compliance file: only catalog ids, https / mailto only, no payee address',()=>{
  const c=JSON.parse(fs.readFileSync(new URL('../src/v5/discover/compliance.v1.json',import.meta.url),'utf8'));const ids=new Set(CAT.merchants.map(m=>m.id));
  assert.equal(c.schema,'kipurse.discover.compliance.v1');assert.ok(!/0x[0-9a-fA-F]{40}/.test(JSON.stringify(c)));
  for(const [id,u] of Object.entries(c.merchants)){assert.ok(ids.has(id),id);for(const k of ['terms','privacy','contact'])assert.match(u[k],/^(https:|mailto:)/);}
});
test('gate 4 (Claude #265): terms / privacy hash change or failure -> automatic hide suggestion',()=>{
  const id=CAT.merchants[2].id;const a=classifyLegalPage('terms',{status:200,headers:{},body:LONG});const b=classifyLegalPage('terms',{status:200,headers:{},body:LONG+' New clause.'});
  assert.ok(a.hash&&b.hash&&a.hash!==b.hash);
  const s=gate4Health(CAT,null,[],{legal:[{id,status:'pass',legal_hashes:{terms:a.hash}}]}).state;assert.equal(s.merchants[id].legal_hashes.terms,a.hash);
  assert.deepEqual(gate4Health(CAT,s,[],{legal:[{id,status:'pass',legal_hashes:{terms:a.hash}}]}).hide_suggestion,[]);
  const h=gate4Health(CAT,s,[],{legal:[{id,status:'pass',legal_hashes:{terms:b.hash}}]});assert.deepEqual(h.hide_suggestion,[id]);assert.equal(h.reasons[id],'legal_page_changed');
  assert.equal(gate4Health(CAT,s,[],{legal:[{id,status:'fail',codes:['terms:http_404']}]}).reasons[id],'legal_page_failed');
});
test('hide list (Claude #265 (4)): regressions go into the emergency hide file; only hides, catalog ids only, never shrinks',async()=>{
  const {applyHideSuggestion,readHideFile,hideListFromEnv}=await import('../src/v5/merchant-acceptance.mjs');const os=await import('node:os');const path=await import('node:path');
  const f=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'kp-hide-')),'hide.json');const a=CAT.merchants[0].id,b=CAT.merchants[1].id;
  let r=applyHideSuggestion(f,CAT,[a,'evil-new'],{[a]:'down_24h'});assert.deepEqual(r.added,[a]);assert.deepEqual(readHideFile(f),[a]);
  r=applyHideSuggestion(f,CAT,[b]);assert.deepEqual(readHideFile(f),[a,b].sort());
  r=applyHideSuggestion(f,CAT,[]);assert.deepEqual(readHideFile(f),[a,b].sort(),'an empty suggestion never un-hides');
  assert.deepEqual(hideListFromEnv({KIPURSE_DISCOVER_HIDE_FILE:f}),[a,b].sort());assert.deepEqual(hideListFromEnv({}),[]);
  const {createBundledDiscover}=await import('../src/v5/discover-bundled.mjs');const d=createBundledDiscover({hideList:()=>hideListFromEnv({KIPURSE_DISCOVER_HIDE_FILE:f})});
  assert.ok(!d.list().some(m=>m.id===a||m.id===b));assert.equal(d.list().length,CAT.merchants.length-2);assert.equal(JSON.stringify(d.catalog.merchants.map(m=>m.id)),JSON.stringify(CAT.merchants.map(m=>m.id)));
  fs.writeFileSync(f,JSON.stringify({schema:'other',hidden:[a]}));assert.deepEqual(readHideFile(f),[]);
});
