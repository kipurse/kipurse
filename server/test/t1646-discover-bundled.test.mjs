// SPDX-License-Identifier: AGPL-3.0-only
// t1646 (decision 352): bundled Discover catalog, kipurse_find_service, hide-only list, quote cache (fixed domain, SSRF guard), payment-tool hint.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {createBundledDiscover,validateBundled,loadBundled,createQuoteCache,parseQuote,unpaidRequest,MAX_FIND,FIND_NOTE} from '../src/v5/discover-bundled.mjs';
import {INSTRUCTIONS,TOOL_NAMES_V5,createV5Mcp} from '../src/v5/mcp.mjs';
const RAW=fs.readFileSync(new URL('../src/v5/discover/catalog.bundled.v1.json',import.meta.url),'utf8');const base=()=>JSON.parse(RAW);
const USDC='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
test('bundled catalog: valid, 3 groups with >=3 each, all coming_soon, no addresses, no amounts, exampleshop is kipurse_team',()=>{
  const {cat}=loadBundled();const g={};for(const m of cat.merchants){g[m.group]=(g[m.group]??0)+1;assert.equal(m.status,'coming_soon');}
  for(const k of ['search_info','tools','life_business'])assert.ok(g[k]>=3);assert.doesNotMatch(RAW,/0x[0-9a-fA-F]{40}/);assert.doesNotMatch(RAW,/amount|price|payTo/i);
  assert.equal(cat.merchants.find(m=>m.id==='exampleshop').affiliation,'kipurse_team');});
test('validation is fail-closed',()=>{
  const bad=[c=>{c.merchants[0].note='x'},c=>{c.merchants[0].domain='0x'+'a'.repeat(40)},c=>{c.merchants[0].keywords_en=['thirteen chars']},c=>{c.merchants=c.merchants.filter(m=>m.group!=='tools').concat(c.merchants.filter(m=>m.group==='tools').slice(0,2))},
    c=>{c.merchants[0].data_sent=['location']},c=>{c.merchants[0].quote={method:'GET',path:'//evil.example/x'}},c=>{c.merchants[0].cap_zh='看这里 https://x.y'},c=>{c.merchants[0].category='card'},c=>{c.merchants[1].id=c.merchants[0].id},c=>{c.merchants[0].trusted=true}];
  for(const f of bad){const c=base();f(c);assert.throws(()=>validateBundled(c));}});
test('find_service: natural words -> max 3, structured only, matched keywords, no copy',()=>{
  const d=createBundledDiscover();
  const cases=[['出国7天要上网，帮我搞定流量','bitrefill-esim'],['把会议录音整理成文字稿','telnyx-stt'],['帮我深度调研这家公司','parallel'],['look up AAPL earnings','financialdatasets'],['帮我收验证码邮件','agentmail'],['take a screenshot of this page','mrscraper']];
  for(const [q,id] of cases){const r=d.find(q);assert.equal(r.results[0]?.id,id,q);assert.ok(r.results.length<=MAX_FIND);assert.ok(r.results[0].match.length>0);
    for(const x of r.results){for(const k of ['cap_zh','conv_zh','cap_en','conv_en','summary','payTo','quote'])assert.ok(!(k in x));assert.equal(x.payable,false);}assert.equal(r.note,FIND_NOTE);}
  assert.deepEqual(d.find('').results,[]);assert.deepEqual(d.find('今天天气怎么样').results.length<=MAX_FIND,true);});
test('relevance only: kipurse_team is never boosted (tie broken by id, same score)',()=>{
  const c=base();const bg=c.merchants.find(m=>m.id==='exampleshop');const ex=c.merchants.find(m=>m.id==='exa');bg.keywords_zh=['同词测试'];ex.keywords_zh=['同词测试'];
  const d=createBundledDiscover({catalogText:JSON.stringify(c)});const r=d.find('同词测试');const a=r.results.find(x=>x.id==='exampleshop'),b=r.results.find(x=>x.id==='exa');
  assert.equal(a.score,b.score);assert.equal(r.results[0].id,'exampleshop'<'exa'?'exampleshop':'exa');});
test('server hide list can only hide (unknown ids ignored, cannot add or rewrite)',()=>{
  let H=['exa','not-in-catalog'];const d=createBundledDiscover({hideList:()=>H});
  assert.ok(!d.list().some(m=>m.id==='exa'));assert.ok(!d.list().some(m=>m.id==='not-in-catalog'));assert.equal(d.list().length,base().merchants.length-1);
  assert.equal(d.get('exa').code,'not_found');assert.ok(!d.find('网页搜索').results.some(x=>x.id==='exa'));H=[];assert.ok(d.list().some(m=>m.id==='exa'));});
test('discover_recommended marker only for listed active domains (coming_soon -> false); display only',()=>{
  const d=createBundledDiscover();assert.equal(d.recommendedFor('https://api.exa.ai/search'),false);
  const c=base();c.merchants.find(m=>m.id==='exa').status='active';const d2=createBundledDiscover({catalogText:JSON.stringify(c)});
  assert.equal(d2.recommendedFor('https://api.exa.ai/search'),true);assert.equal(d2.recommendedFor('https://api.exa.ai.evil.example/x'),false);assert.equal(d2.recommendedFor('not a url'),false);});
test('quote cache: only fixed https catalog URL, caches amount+readAt only, TTL, non-402 / wrong network rejected',async()=>{
  const d=createBundledDiscover();const seen=[];let t=1000;
  const pr=a=>Buffer.from(JSON.stringify({x402Version:2,accepts:a})).toString('base64');
  let resp={status:402,headers:{'payment-required':pr([{scheme:'exact',network:'eip155:8453',asset:USDC,amount:'7000',payTo:'0x'+'1'.repeat(40)}])},body:'{}'};
  const qc=createQuoteCache(d,{now:()=>t,request:async(u,m)=>{seen.push([u,m]);return resp;}});
  const q1=await qc.quote('exa');assert.equal(q1.ok,true);assert.equal(q1.amount,'7000');assert.ok(!('payTo' in q1));assert.deepEqual(seen[0],['https://api.exa.ai/search','POST']);
  const q2=await qc.quote('exa');assert.equal(q2.cached,true);assert.equal(seen.length,1);t+=11*60*1000;await qc.quote('exa');assert.equal(seen.length,2);
  assert.equal((await qc.quote('exampleshop')).code,'no_quote');assert.equal((await qc.quote('nope')).code,'no_quote');
  resp={status:200,headers:{},body:'{}'};assert.equal((await qc.quote('newstex')).code,'no_402');
  resp={status:402,headers:{'payment-required':pr([{scheme:'exact',network:'eip155:1',asset:USDC,amount:'1'}])},body:'{}'};assert.equal((await qc.quote('massive')).code,'no_base_usdc_exact');
  assert.equal(parseQuote({},JSON.stringify({accepts:[{scheme:'upto',network:'eip155:8453',asset:USDC,amount:'5'}]})),null);});
test('quote fetch: https only and private / loopback DNS answers refused (CIMD SSRF guard)',async()=>{
  await assert.rejects(unpaidRequest('http://api.exa.ai/search','GET'),/not_https/);
  const lookupImpl=(h,o,cb)=>cb(null,[{address:'127.0.0.1',family:4}]);
  await assert.rejects(unpaidRequest('https://api.exa.ai/search','GET',{lookupImpl,timeoutMs:2000}));
  const lookup10=(h,o,cb)=>cb(null,[{address:'10.0.0.5',family:4}]);await assert.rejects(unpaidRequest('https://api.exa.ai/search','GET',{lookupImpl:lookup10,timeoutMs:2000}));});
test('MCP: kipurse_find_service registered; payment tools and server instructions carry the find-first hint; catalog tools kept',()=>{
  assert.ok(TOOL_NAMES_V5.includes('kipurse_find_service'));assert.ok(TOOL_NAMES_V5.includes('kipurse_catalog_merchants'));assert.ok(TOOL_NAMES_V5.includes('kipurse_catalog_merchant'));
  assert.match(INSTRUCTIONS,/kipurse_find_service/);assert.match(INSTRUCTIONS,/not trust/);
  const engine={status:async()=>({})};let srv;try{srv=createV5Mcp(engine,{agentId:'a1'}).server;}catch{srv=null;}
  if(srv){const T=srv._registeredTools??{};assert.ok(T.kipurse_find_service);for(const n of ['kipurse_paid_fetch','kipurse_buy'])assert.match(T[n].description,/kipurse_find_service/);}});
