// SPDX-License-Identifier: AGPL-3.0-only
// t1661 (decision 357): App live quote route GET /discover/quote/<id>; new daily-life merchants (Zinc, GiftPulse top-up) in the bundled catalog.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {createBundledDiscover,createQuoteCache,handleQuoteHttp,loadBundled} from '../src/v5/discover-bundled.mjs';
import {createAgentRouter} from '../src/v5/router.mjs';
import {gate1Static} from '../src/v5/merchant-acceptance.mjs';
const USDC='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const pr=a=>Buffer.from(JSON.stringify({x402Version:2,accepts:a})).toString('base64');
const ok402={status:402,headers:{'payment-required':pr([{scheme:'exact',network:'eip155:8453',asset:USDC,amount:'1500000',payTo:'0x'+'2'.repeat(40)}])},body:'{}'};
function call(route,method,path){return new Promise(resolve=>{const res={code:0,h:{},body:'',writeHead(c,h){this.code=c;this.h=h??{};},end(b){this.body=b??'';resolve(this);}};
  route({method,url:path,headers:{},socket:{remoteAddress:'203.0.113.9'}},res);});}
const mkRouter=quotes=>createAgentRouter({reg:{count:()=>0,get:()=>null},index:{},kv:{incr:()=>1},obs:{log(){},metrics:()=>''},tenants:{size:()=>0,get:async()=>null},env:{},rl:{ip:{hit:()=>false},tenant:{hit:()=>false}},quotes});
test('catalog: Zinc + GiftPulse top-up are coming_soon life_business, gate 1 passes, no gift card wording, contact disclosed',()=>{
  const {cat}=loadBundled();const z=cat.merchants.find(m=>m.id==='zinc'),g=cat.merchants.find(m=>m.id==='giftpulse-topup');
  for(const m of [z,g]){assert.equal(m.status,'coming_soon');assert.equal(m.group,'life_business');assert.ok(m.data_sent.includes('contact'));assert.deepEqual(m.payment_protocols,['x402']);}
  assert.equal(z.domain,'api.zinc.com');assert.equal(g.domain,'giftpulse.theaslangroupllc.com');assert.equal(z.quote,undefined);assert.equal(g.quote,undefined);   // order-priced: the empty-body 402 is not the real price, so no live quote (App shows 'priced per order')
  const raw=fs.readFileSync(new URL('../src/v5/discover/catalog.bundled.v1.json',import.meta.url),'utf8');assert.doesNotMatch(raw,/gift ?card|礼品卡|giftcard/i);
  assert.equal(gate1Static(cat).ok,true);
  const comp=JSON.parse(fs.readFileSync(new URL('../src/v5/discover/compliance.v1.json',import.meta.url),'utf8'));for(const id of ['zinc','giftpulse-topup'])for(const k of ['terms','privacy','contact'])assert.ok(comp.merchants[id][k]);});
test('find_service: daily words reach the new merchants',()=>{const d=createBundledDiscover();
  assert.equal(d.find('帮我充话费').results[0]?.id,'giftpulse-topup');assert.equal(d.find('在亚马逊上买个东西寄到家').results[0]?.id,'zinc');assert.equal(d.find('top up my airtime').results[0]?.id,'giftpulse-topup');});
test('quote cache: hidden merchant never quoted; one in-flight fetch per id; failures negatively cached 60 s',async()=>{
  let H=[];let t=1000;let n=0;let resp=ok402;const d=createBundledDiscover({hideList:()=>H});
  const qc=createQuoteCache(d,{now:()=>t,request:async()=>{n++;await new Promise(r=>setTimeout(r,5));return resp;}});
  assert.equal((await qc.quote('zinc')).code,'no_quote');const [a,b]=await Promise.all([qc.quote('exa'),qc.quote('exa')]);assert.equal(n,1);assert.equal(a.amount,'1500000');assert.equal(b.amount,'1500000');assert.ok(!('payTo' in a));
  H=['newstex'];assert.equal((await qc.quote('newstex')).code,'no_quote');assert.equal(n,1);
  resp={status:500,headers:{},body:''};const f1=await qc.quote('massive');assert.equal(f1.code,'no_402');assert.equal(n,2);await qc.quote('massive');assert.equal(n,2);t+=61000;await qc.quote('massive');assert.equal(n,3);
  for(const bad of ['../x','ZINC','a'.repeat(41),'',null])assert.equal((await qc.quote(bad)).code,'no_quote');});
test('route GET /discover/quote/<id>: amount + readAt only, no payTo; 404 unknown/hidden; 405 POST; 400 query; 502 merchant failure; 503 not wired',async()=>{
  let resp=ok402;const seen=[];const d=createBundledDiscover({hideList:()=>['emboss-fax']});const qc=createQuoteCache(d,{request:async(u,m)=>{seen.push([u,m]);return resp;}});const route=mkRouter(qc);
  const r1=await call(route,'GET','/discover/quote/exa');assert.equal(r1.code,200);const b=JSON.parse(r1.body);assert.equal(b.amount,'1500000');assert.ok(b.readAt);assert.doesNotMatch(r1.body,/0x[0-9a-fA-F]{40}|payTo/);
  assert.deepEqual(seen[0],['https://api.exa.ai/search','POST']);assert.equal((await call(route,'GET','/discover/quote/zinc')).code,404);
  assert.equal((await call(route,'GET','/discover/quote/not-in-catalog')).code,404);assert.equal((await call(route,'GET','/discover/quote/emboss-fax')).code,404);
  assert.equal((await call(route,'POST','/discover/quote/exa')).code,405);
  assert.equal((await call(route,'GET','/discover/quote/exa?url=https://evil.example/x')).code,400);
  assert.equal((await call(route,'GET','/discover/quote/https:%2F%2Fevil.example')).code,404);
  resp={status:200,headers:{},body:'{}'};assert.equal((await call(route,'GET','/discover/quote/massive')).code,502);
  assert.equal(seen.every(([u])=>/^https:\/\/[a-z0-9.-]+\//.test(u)&&d.catalog.merchants.some(m=>u==='https://'+m.domain+m.quote?.path)),true);
  assert.equal((await call(mkRouter(null),'GET','/discover/quote/exa')).code,503);});
test('route sits behind the per-IP limiter',async()=>{const qc=createQuoteCache(createBundledDiscover(),{request:async()=>ok402});
  const route=createAgentRouter({reg:{count:()=>0,get:()=>null},index:{},kv:{incr:()=>1},obs:{log(){},metrics:()=>''},tenants:{size:()=>0,get:async()=>null},env:{},rl:{ip:{hit:()=>true},tenant:{hit:()=>false}},quotes:qc});
  assert.equal((await call(route,'GET','/discover/quote/exa')).code,429);});
test('server wiring: launch passes the bundled quote cache to the router',()=>{const s=fs.readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');assert.match(s,/quotes:QUOTES/);assert.match(s,/createQuoteCache\(B\.createBundledDiscover\(\{hideList/);});
