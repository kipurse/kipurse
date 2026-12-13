// SPDX-License-Identifier: AGPL-3.0-only
// t1646 (decision 352, SPEC v5.2): V1.1 Discover zero-key BUNDLED catalog + open synonym table + kipurse_find_service + server quote cache.
// The catalog ships in the open-source repo (and the App bundle). The server can only HIDE entries (emergency hide list); it can never add or rewrite one.
// Ranking is by relevance only: affiliation (kipurse_team) never adds weight. MCP never returns cap/conv copy (prompt-injection rule, Claude #244/#250).
import fs from 'node:fs';import https from 'node:https';import {safeLookup} from '../../kit/cimd.mjs';
export const BUNDLED_SCHEMA='kipurse.discover.bundled.v1',SYN_SCHEMA='kipurse.discover.synonyms.v1';
export const GROUPS=Object.freeze(['search_info','tools','life_business']);
export const DATA_SENT=Object.freeze(['query','url','file','audio','text','contact']);
export const STATUSES=Object.freeze(['active','coming_soon']);export const AFFILIATIONS=Object.freeze(['none','kipurse_team']);export const PROTOCOLS=Object.freeze(['x402','merchant_order']);
export const KW_RE=/^[\p{L}\p{N} -]{1,12}$/u;export const MAX_FIND=3;
const ID_RE=/^[a-z0-9-]{1,40}$/,DOM_RE=/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,ADDR_RE=/0x[0-9a-fA-F]{40}/;
const ALLOWED=new Set(['id','name_zh','name_en','cap_zh','conv_zh','cap_en','conv_en','domain','category','group','keywords_zh','keywords_en','data_sent','affiliation','status','payment_protocols','icon','quote']);
const BAD_TEXT=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>\[\]\x60*_#]|https?:|www\./i;
export class BundledError extends Error{constructor(code,detail){super(code+(detail?': '+detail:''));this.code=code;}}
const fail=(c,d)=>{throw new BundledError(c,d);};
const text=(v,max,c)=>{if(typeof v!=='string'||!v.length||[...v].length>max||BAD_TEXT.test(v))fail(c);};
export function validateBundled(cat){
  if(!cat||cat.schema!==BUNDLED_SCHEMA||!Number.isInteger(cat.version)||cat.version<1||!Array.isArray(cat.merchants))fail('bad_catalog');
  if(ADDR_RE.test(JSON.stringify(cat)))fail('address_in_catalog');
  const ids=new Set(),per={};
  for(const m of cat.merchants){
    for(const k of Object.keys(m))if(!ALLOWED.has(k))fail('unknown_field',k);
    if(!ID_RE.test(m.id??'')||ids.has(m.id))fail('bad_id',m.id);ids.add(m.id);
    text(m.name_zh,40,'bad_name');text(m.name_en,40,'bad_name');
    for(const k of ['cap_zh','conv_zh'])if(m[k]!==undefined)text(m[k],60,'bad_copy');for(const k of ['cap_en','conv_en'])if(m[k]!==undefined)text(m[k],120,'bad_copy');
    if(!DOM_RE.test(m.domain??''))fail('bad_domain',m.id);
    if(m.category!=='spend')fail('bad_category',m.id);if(!GROUPS.includes(m.group))fail('bad_group',m.id);per[m.group]=(per[m.group]??0)+1;
    for(const k of ['keywords_zh','keywords_en']){const a=m[k];if(!Array.isArray(a)||!a.length||a.length>6||a.some(w=>typeof w!=='string'||!KW_RE.test(w)))fail('bad_keywords',m.id);}
    if(!Array.isArray(m.data_sent)||m.data_sent.length<1||m.data_sent.length>2||m.data_sent.some(x=>!DATA_SENT.includes(x)))fail('bad_data_sent',m.id);
    if(!AFFILIATIONS.includes(m.affiliation))fail('bad_affiliation',m.id);if(!STATUSES.includes(m.status))fail('bad_status',m.id);
    if(!Array.isArray(m.payment_protocols)||!m.payment_protocols.length||m.payment_protocols.some(p=>!PROTOCOLS.includes(p)))fail('bad_protocols',m.id);
    if(m.quote!==undefined){const q=m.quote;if(!q||Object.keys(q).some(k=>k!=='method'&&k!=='path')||!['GET','POST'].includes(q.method)||typeof q.path!=='string'||!q.path.startsWith('/')||q.path.startsWith('//')||q.path.length>200||/[\s@\\#]/.test(q.path))fail('bad_quote',m.id);}
  }
  for(const g of GROUPS)if((per[g]??0)<3)fail('group_too_small',g);   // decision 349: no group with fewer than 3 services
  return cat;
}
export function validateSynonyms(s){
  if(!s||s.schema!==SYN_SCHEMA||!s.map||typeof s.map!=='object')fail('bad_synonyms');
  for(const [k,v] of Object.entries(s.map)){if(!KW_RE.test(k)||!Array.isArray(v)||!v.length||v.length>6||v.some(w=>typeof w!=='string'||!KW_RE.test(w)))fail('bad_synonym',k);}
  return s;
}
const DIR=new URL('./discover/',import.meta.url);
export function loadBundled({catalogText,synonymsText}={}){
  const cat=validateBundled(JSON.parse(catalogText??fs.readFileSync(new URL('catalog.bundled.v1.json',DIR),'utf8')));
  const syn=validateSynonyms(JSON.parse(synonymsText??fs.readFileSync(new URL('synonyms.v1.json',DIR),'utf8')));
  return {cat,syn};
}
const norm=s=>String(s??'').toLowerCase().normalize('NFKC');
/* structured, copy-free view for AI (no cap/conv, no address, no amount) */
export function serviceForAI(m){return {id:m.id,name:m.name_en,name_zh:m.name_zh,domain:m.domain,group:m.group,keywords_zh:m.keywords_zh,keywords_en:m.keywords_en,data_sent:m.data_sent,payment_protocols:m.payment_protocols,status:m.status,payable:m.status==='active',affiliation:m.affiliation,...(m.affiliation==='kipurse_team'?{affiliation_note:'Kipurse team affiliated / 启付团队关联'}:{})};}
export const FIND_NOTE='A recommendation is NOT trust: pay with kipurse_buy / kipurse_paid_fetch (owner limits and Face ID for new payees unchanged). coming_soon = not payable yet. If nothing fits, use any open x402 / MCP / agent-commerce.json merchant.';
export function createBundledDiscover({catalogText,synonymsText,hideList=()=>[]}={}){
  const {cat,syn}=loadBundled({catalogText,synonymsText});
  const hiddenSet=()=>new Set((hideList()??[]).filter(x=>typeof x==='string'));   // hide only: unknown ids ignored, nothing can be added or rewritten
  const visible=()=>{const h=hiddenSet();return cat.merchants.filter(m=>!h.has(m.id));};
  function find(need,lang){
    const q=norm(need).slice(0,200);if(!q.trim())return {ok:true,results:[],note:FIND_NOTE};
    const terms=new Set();for(const [k,v] of Object.entries(syn.map))if(q.includes(norm(k)))for(const w of v)terms.add(norm(w));
    const tokens=q.split(/[\s,，。.!?？！、;；:：]+/).filter(t=>t.length>=2);
    const scored=[];
    for(const m of visible()){
      const why=new Set();let score=0;
      for(const k of [...m.keywords_zh,...m.keywords_en].map(norm)){if(q.includes(k)){score+=3;why.add(k);}else if(terms.has(k)){score+=2;why.add(k);}else if(tokens.some(t=>t.length>=3&&k.includes(t))){score+=1;why.add(k);}}
      for(const n of [m.name_zh,m.name_en,m.domain].map(norm))if(q.includes(n)){score+=3;why.add('name');}
      if(score>0)scored.push({m,score,why:[...why].slice(0,4)});   // relevance only: affiliation never changes the score
    }
    scored.sort((a,b)=>b.score-a.score||a.m.id.localeCompare(b.m.id));
    const l=lang==='zh'||lang==='en'?lang:(/[\u4e00-\u9fff]/.test(q)?'zh':'en');
    return {ok:true,lang:l,results:scored.slice(0,MAX_FIND).map(x=>({...serviceForAI(x.m),match:x.why,score:x.score})),note:FIND_NOTE};
  }
  const byDomain=d=>visible().find(m=>m.domain===norm(d));
  /* discover_recommended marker for the owner's approval card: display only, never changes limits / trust / Face ID */
  function recommendedFor(urlOrDomain){let h;try{h=String(urlOrDomain).includes('://')?new URL(urlOrDomain).hostname:String(urlOrDomain);}catch{return false;}const m=byDomain(h);return !!m&&m.status==='active';}
  return {catalog:cat,synonyms:syn,find,list:()=>visible().map(serviceForAI),get:id=>{const m=visible().find(x=>x.id===id);return m?serviceForAI(m):{ok:false,code:'not_found'};},byDomain,recommendedFor};
}
/* Server quote cache (SPEC v5.1 #7): only the fixed catalog domain + fixed path over HTTPS, DNS pinned to public IPs (CIMD SSRF guard), unpaid request only;
   caches only {amount, asset, network, scheme, readAt}: no payTo, no user data; phones never call merchants directly (user IP not exposed). */
export const QUOTE_TTL_MS=10*60*1000,QUOTE_TIMEOUT_MS=5000,QUOTE_MAX_BYTES=65536;
const USDC_BASE='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export function parseQuote(headers,body){
  const reqs=[];const h=headers?.['payment-required'];if(h){try{reqs.push(JSON.parse(Buffer.from(String(h),'base64').toString('utf8')));}catch{}}
  try{reqs.push(JSON.parse(body));}catch{}
  for(const j of reqs)for(const a of (j?.accepts??[]))if(String(a.asset??'').toLowerCase()===USDC_BASE&&(a.network==='eip155:8453'||a.network==='base')&&a.scheme==='exact'){const amt=String(a.amount??a.maxAmountRequired??'');if(/^[0-9]{1,15}$/.test(amt))return {amount:amt,asset:'USDC',network:'eip155:8453',scheme:'exact'};}
  return null;
}
export function unpaidRequest(url,method,{lookupImpl,requestImpl=https.request,timeoutMs=QUOTE_TIMEOUT_MS,maxBytes=QUOTE_MAX_BYTES}={}){
  return new Promise((resolve,reject)=>{const u=new URL(url);if(u.protocol!=='https:')return reject(new BundledError('not_https'));
    const req=requestImpl({hostname:u.hostname,path:u.pathname+u.search,method,headers:{accept:'application/json','content-type':'application/json'},timeout:timeoutMs,lookup:(h,o,cb)=>safeLookup(h,o,cb,lookupImpl)},res=>{
      let n=0;const chunks=[];res.on('data',c=>{n+=c.length;if(n>maxBytes){req.destroy();return reject(new BundledError('too_big'));}chunks.push(c);});
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));});
    req.on('timeout',()=>{req.destroy();reject(new BundledError('timeout'));});req.on('error',e=>reject(e instanceof BundledError?e:new BundledError('request_failed')));
    if(method==='POST')req.end('{}');else req.end();});
}
/* t1661 (decision 357, SPEC v5.1 #7): App live quote. Hidden merchants are never quoted (hide list honoured); one in-flight fetch per id
   (no amplification); failures are negatively cached for 60 s so a broken merchant is not hammered. Only the open catalog's fixed domain + path. */
export const QUOTE_FAIL_TTL_MS=60*1000;
export function createQuoteCache(discover,{now=()=>Date.now(),ttlMs=QUOTE_TTL_MS,failTtlMs=QUOTE_FAIL_TTL_MS,request=unpaidRequest}={}){
  const cache=new Map(),fails=new Map(),inflight=new Map();
  const visible=id=>{if(typeof discover.get!=='function')return true;const g=discover.get(id);return !!g&&g.ok!==false;};
  async function fetchQuote(m){
    const url='https://'+m.domain+m.quote.path;   // fixed domain + fixed path from the open catalog only
    try{const r=await request(url,m.quote.method);if(r.status!==402)return {ok:false,code:'no_402',status:r.status};const q=parseQuote(r.headers,r.body);if(!q)return {ok:false,code:'no_base_usdc_exact'};
      const at=now();cache.set(m.id,{q,at});return {ok:true,id:m.id,...q,readAt:new Date(at).toISOString(),cached:false};}
    catch(e){return {ok:false,code:e?.code??'request_failed'};}
  }
  return {async quote(id){
    if(typeof id!=='string'||!ID_RE.test(id))return {ok:false,code:'no_quote'};
    const m=discover.catalog.merchants.find(x=>x.id===id);if(!m||!m.quote||!visible(id))return {ok:false,code:'no_quote'};
    const hit=cache.get(id);if(hit&&now()-hit.at<ttlMs)return {ok:true,id,...hit.q,readAt:new Date(hit.at).toISOString(),cached:true};
    const f=fails.get(id);if(f&&now()-f.at<failTtlMs)return {...f.r,cached:true};
    let p=inflight.get(id);if(!p){p=fetchQuote(m).then(r=>{if(!r.ok)fails.set(id,{r,at:now()});else fails.delete(id);return r;}).finally(()=>inflight.delete(id));inflight.set(id,p);}
    return p;
  },size:()=>cache.size};
}
/* t1661: GET /discover/quote/<id> for the App. Wallet-less, read-only, no request body, no client URL: the id is the only input. */
export async function handleQuoteHttp(req,res,u,qc){
  const m=/^\/discover\/quote\/([^/]{1,64})$/.exec(u.pathname);if(!m)return false;
  const j=(c,o,h={})=>{res.writeHead(c,{'content-type':'application/json; charset=utf-8','x-content-type-options':'nosniff',...h});res.end(req.method==='HEAD'?undefined:JSON.stringify(o));};
  if(req.method!=='GET'&&req.method!=='HEAD'){j(405,{error:'method_not_allowed'},{allow:'GET, HEAD','cache-control':'no-store'});return true;}
  if(u.search){j(400,{error:'no_query_allowed'},{'cache-control':'no-store'});return true;}
  if(!qc){j(503,{error:'quote_unavailable'},{'cache-control':'no-store'});return true;}
  const r=await qc.quote(m[1]);
  if(r.ok){const {id,amount,asset,network,scheme,readAt,cached}=r;j(200,{ok:true,id,amount,asset,network,scheme,readAt,cached},{'cache-control':'public, max-age=60'});return true;}
  if(r.code==='no_quote'){j(404,{ok:false,error:'not_found'},{'cache-control':'no-store'});return true;}
  j(502,{ok:false,error:'quote_unavailable',code:r.code},{'cache-control':'no-store'});return true;}
