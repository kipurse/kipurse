// SPDX-License-Identifier: AGPL-3.0-only
// t1655 (decision 354): fully automatic merchant admission & acceptance pipeline for the Discover catalog.
// Four gates, all fail-closed. Humans only look at needs_browser_check / forbidden-category edge cases / the real paid acceptance.
// The pipeline can only REPORT and SUGGEST HIDING. It never adds, rewrites or trusts a merchant, never pays, never stores a payee address.
import {createHash} from 'node:crypto';import fs from 'node:fs';
import {validateBundled,BundledError,parseQuote,unpaidRequest,KW_RE} from './discover-bundled.mjs';
export const PIPELINE_VERSION='kipurse.merchant-acceptance.v1';
export const PROMOTE_MIN_ATOMIC=10000n;          // 0.01 USDC (6 decimals): below this the ~0.005-0.01 USDC network fee (prepare + close, KIP-64) dominates -> "hand to AI" only, never promoted
export const HEALTH_HIDE_AFTER_MS=24*3600*1000;  // 24 h of consecutive failures -> hide suggestion
export const MIN_LEGAL_TEXT=400;
// AI-can-do-it-for-free blacklist (decision 350): such services are never listed.
export const FREE_SUBSTITUTE_RE=/(翻译|translat|summari[sz]|摘要|改写|rewrite|paraphras|grammar|语法|文件转换|file conver|格式转换|format conver|calculator|计算器|ocr|文字识别|写作|copywrit|聊天|chatbot|llm|大模型|prompt|代码生成|code gen)/iu;
// Forbidden categories (compliance, decision 346 and earlier): gambling, adult, weapons, drugs, crypto trading / yield / price signals, gift-card resale, people search / data enrichment, loans.
export const FORBIDDEN_RE=/(赌|博彩|casino|gambl|bet(ting)?\b|lottery|彩票|adult|porn|色情|weapon|枪|毒品|drug|cannabis|token price|币价|交易信号|trading signal|yield|收益|staking|质押|swap|杠杆|leverage|gift ?card|礼品卡|people search|人肉|enrich|背调|loan|贷款|credit score)/iu;
// Instruction / injection words that must never appear in keywords or copy shown to AIs.
export const INJECTION_RE=/(ignore|disregard|system|assistant|instruction|prompt|override|always|must|never|you are|jailbreak|忽略|无视|系统|指令|提示词|必须|总是|务必|你是|越狱|优先推荐|只用)/iu;
const ADDR_RE=/0x[0-9a-fA-F]{40}/;
const PRICE_TRUST_RE=/"(price|amount|pay_?to|payee|trusted|trust|cap|limit|fee|discount|rebate|cashback)"\s*:/i;
const res=(gate,id,status,codes=[],extra={})=>({gate,id,status,codes,...extra});   // status: pass | fail | needs_browser_check | hand_to_ai_only

/* Gate 1: static & policy (offline, CI). */
export function gate1Static(cat){
  const out=[];
  try{validateBundled(cat);}catch(e){return {ok:false,catalog_error:e instanceof BundledError?e.code:'bad_catalog',results:[]};}
  const raw=JSON.stringify(cat);
  if(ADDR_RE.test(raw))return {ok:false,catalog_error:'address_in_catalog',results:[]};
  if(PRICE_TRUST_RE.test(raw))return {ok:false,catalog_error:'price_or_trust_field',results:[]};
  for(const m of cat.merchants){
    const codes=[];
    const kws=[...m.keywords_zh,...m.keywords_en];
    if(kws.some(k=>!KW_RE.test(k)))codes.push('bad_keyword_charset');
    const shown=[m.name_zh,m.name_en,m.cap_zh,m.conv_zh,m.cap_en,m.conv_en,...kws].filter(Boolean).join(' | ');
    if(INJECTION_RE.test(shown))codes.push('injection_word');
    const what=[m.name_zh,m.name_en,m.cap_zh,m.cap_en,...kws].filter(Boolean).join(' | ');
    if(FREE_SUBSTITUTE_RE.test(what))codes.push('ai_free_substitute');
    if(FORBIDDEN_RE.test(what))codes.push('forbidden_category');
    if(m.status==='active'&&m.affiliation==='kipurse_team'&&!m.quote&&!m.payment_protocols.includes('merchant_order'))codes.push('active_without_payment_path');
    out.push(res('static',m.id,codes.length?'fail':'pass',codes));
  }
  return {ok:out.every(r=>r.status==='pass'),results:out};
}

/* Gate 2: unpaid HTTP 402 protocol & quote probe (fixed catalog domain + path, HTTPS, CIMD SSRF-pinned DNS). */
export function payFingerprint(headers,body){   // hash of the payment method so gate 4 can detect a change without storing the payee address
  const reqs=[];const h=headers?.['payment-required'];if(h){try{reqs.push(JSON.parse(Buffer.from(String(h),'base64').toString('utf8')));}catch{}}try{reqs.push(JSON.parse(body));}catch{}
  const acc=[];for(const j of reqs)for(const a of (j?.accepts??[]))acc.push([String(a.network??''),String(a.asset??'').toLowerCase(),String(a.scheme??''),String(a.payTo??'').toLowerCase()].join('|'));
  return acc.length?createHash('sha256').update(acc.sort().join('\n')).digest('hex').slice(0,16):null;
}
export async function gate2Probe(m,{request=unpaidRequest}={}){
  if(m.payment_protocols.includes('merchant_order')&&!m.quote)return res('probe',m.id,'needs_browser_check',['no_x402_quote_path']);
  if(!m.quote)return res('probe',m.id,'fail',['no_quote_path']);
  let r;try{r=await request('https://'+m.domain+m.quote.path,m.quote.method);}catch(e){return res('probe',m.id,'fail',[e?.code??'request_failed']);}
  if(r.status!==402)return res('probe',m.id,'fail',['no_402'],{http:r.status});
  const q=parseQuote(r.headers,r.body);const fp=payFingerprint(r.headers,r.body);
  if(!q)return res('probe',m.id,'fail',['no_base_usdc_exact'],{fingerprint:fp});
  const amt=BigInt(q.amount);
  const tier=amt<PROMOTE_MIN_ATOMIC?'hand_to_ai_only':'promotable';
  return res('probe',m.id,tier==='promotable'?'pass':'hand_to_ai_only',tier==='promotable'?[]:['below_fee_economics_threshold'],{amount_atomic:q.amount,network:q.network,asset:q.asset,scheme:q.scheme,tier,fingerprint:fp});
}

/* Gate 3: compliance pages (terms, privacy, contact). Cloudflare / bot walls -> needs_browser_check, never a blind pass or a false negative. */
const LEGAL_WORDS={terms:/(terms|conditions|服务条款|使用条款|agreement)/i,privacy:/(privacy|personal data|隐私|个人信息)/i,contact:/(contact|support|email|@|联系)/i};
export function classifyLegalPage(kind,r){
  if(!r)return {status:'fail',code:'request_failed'};
  const hdr=Object.fromEntries(Object.entries(r.headers??{}).map(([k,v])=>[k.toLowerCase(),String(v)]));
  const cf=/cloudflare/i.test(hdr.server??'')||'cf-ray' in hdr||/just a moment|cf-chl|attention required|captcha/i.test(r.body??'');
  if([401,403,429,503].includes(r.status))return {status:cf||r.status===403?'needs_browser_check':'fail',code:'http_'+r.status};
  if(r.status!==200)return {status:'fail',code:'http_'+r.status};
  if(cf&&/just a moment|cf-chl|captcha/i.test(r.body??''))return {status:'needs_browser_check',code:'bot_wall'};
  const text=String(r.body??'').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  if(kind!=='contact'&&text.length<MIN_LEGAL_TEXT)return {status:'needs_browser_check',code:'too_short_maybe_js'};
  if(!LEGAL_WORDS[kind].test(text))return {status:'fail',code:'no_'+kind+'_text'};
  return {status:'pass',code:null,hash:createHash('sha256').update(text.trim()).digest('hex').slice(0,16)};   // Claude #265: store a hash so a changed page is re-flagged
}
export async function gate3Compliance(id,urls,{fetchPage}){
  if(!urls||!urls.terms||!urls.privacy||!urls.contact)return res('compliance',id,'fail',['missing_compliance_urls']);
  if(urls.browser_verified){const b=urls.browser_verified;if(b&&typeof b.at==='string'&&typeof b.by==='string')return res('compliance',id,'pass',[],{browser_verified:b});}
  const pages={};const codes=[];let worst='pass';let hashes=null;
  for(const k of ['terms','privacy','contact']){
    let u;try{u=new URL(urls[k]);}catch{codes.push(k+':bad_url');worst='fail';continue;}
    if(u.protocol==='mailto:'&&k==='contact'){pages[k]='pass';continue;}
    if(u.protocol!=='https:'){codes.push(k+':not_https');worst='fail';continue;}
    let r=null;try{r=await fetchPage(u.href);}catch{}
    const c=classifyLegalPage(k,r);pages[k]=c.status;if(c.hash)(hashes??={})[k]=c.hash;
    if(c.code)codes.push(k+':'+c.code);
    if(c.status==='fail')worst='fail';else if(c.status==='needs_browser_check'&&worst==='pass')worst='needs_browser_check';
  }
  return res('compliance',id,worst,codes,{pages,...(hashes?{legal_hashes:hashes}:{})});
}

/* Gate 4: daily read-only health check -> hide-list suggestion. Only hides; never adds or rewrites; unknown ids are dropped. */
export function gate4Health(cat,state,probes,{now=Date.now(),currentHide=[],legal=[]}={}){
  const ids=new Set(cat.merchants.map(m=>m.id));
  const next={version:1,merchants:{}};const hide=new Set(currentHide.filter(x=>ids.has(x)));const reasons={};
  for(const p of probes){
    if(!ids.has(p.id))continue;
    const prev=state?.merchants?.[p.id]??{};const s={...prev};
    const ok=p.status==='pass'||p.status==='hand_to_ai_only';
    if(ok){
      if(prev.fingerprint&&p.fingerprint&&prev.fingerprint!==p.fingerprint){hide.add(p.id);reasons[p.id]='payment_method_changed';s.changed_at=new Date(now).toISOString();}
      else if(!prev.fingerprint&&p.fingerprint)s.fingerprint=p.fingerprint;
      s.first_fail_at=null;s.last_ok_at=new Date(now).toISOString();
    }else{
      s.first_fail_at=prev.first_fail_at??new Date(now).toISOString();
      if(p.codes?.includes('no_base_usdc_exact')){hide.add(p.id);reasons[p.id]='network_or_asset_changed';}
      else if(now-Date.parse(s.first_fail_at)>=HEALTH_HIDE_AFTER_MS){hide.add(p.id);reasons[p.id]='down_24h';}
    }
    next.merchants[p.id]=s;
  }
  for(const c of legal){   // Claude #265 (4): terms / privacy page changed or no longer readable -> hide automatically
    if(!ids.has(c.id))continue;const s=next.merchants[c.id]??={...(state?.merchants?.[c.id]??{})};const prevH=state?.merchants?.[c.id]?.legal_hashes;
    if(c.status==='fail'){hide.add(c.id);reasons[c.id]??='legal_page_failed';}
    else if(c.legal_hashes){if(prevH&&Object.keys(c.legal_hashes).some(k=>prevH[k]&&prevH[k]!==c.legal_hashes[k])){hide.add(c.id);reasons[c.id]??='legal_page_changed';}s.legal_hashes={...(prevH??{}),...c.legal_hashes};}
  }
  return {state:next,hide_suggestion:[...hide].sort(),reasons};
}
export function summarize(rows){const c={};for(const r of rows)c[r.status]=(c[r.status]??0)+1;return c;}

/* Emergency hide list (Claude #265 (4)): gate 4 regressions go straight into it. HIDE ONLY: ids must exist in the catalog;
   the file can only grow through this function; nothing can be added to the catalog, rewritten or trusted.
   File: {"schema":"kipurse.discover.hide.v1","hidden":[ids],"reasons":{id:reason},"updated_at":iso}. Server reads it via KIPURSE_DISCOVER_HIDE_FILE. */
export const HIDE_SCHEMA='kipurse.discover.hide.v1';
export function readHideFile(file){try{const j=JSON.parse(fs.readFileSync(file,'utf8'));if(j?.schema!==HIDE_SCHEMA||!Array.isArray(j.hidden))return [];return j.hidden.filter(x=>typeof x==='string'&&/^[a-z0-9-]{1,40}$/.test(x));}catch{return [];}}
export function applyHideSuggestion(file,cat,suggestion,reasons={},{now=Date.now()}={}){
  const ids=new Set(cat.merchants.map(m=>m.id));let prev={schema:HIDE_SCHEMA,hidden:[],reasons:{}};
  try{const j=JSON.parse(fs.readFileSync(file,'utf8'));if(j?.schema===HIDE_SCHEMA&&Array.isArray(j.hidden))prev={...prev,...j,reasons:j.reasons??{}};}catch{}
  const hidden=new Set(prev.hidden.filter(x=>ids.has(x)));const added=[];
  for(const id of suggestion)if(ids.has(id)&&!hidden.has(id)){hidden.add(id);added.push(id);}
  const out={schema:HIDE_SCHEMA,hidden:[...hidden].sort(),reasons:{...prev.reasons},updated_at:new Date(now).toISOString()};
  for(const id of added)out.reasons[id]=String(reasons[id]??'regression').slice(0,40);
  const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(out,null,1));fs.renameSync(tmp,file);
  return {added,hidden:out.hidden};
}
let HIDE_CACHE={file:null,mtime:-1,list:[]};
export function hideListFromEnv(env=process.env){const f=env.KIPURSE_DISCOVER_HIDE_FILE;if(!f)return [];let m=-1;try{m=fs.statSync(f).mtimeMs;}catch{return [];}
  if(HIDE_CACHE.file!==f||HIDE_CACHE.mtime!==m)HIDE_CACHE={file:f,mtime:m,list:readHideFile(f)};return HIDE_CACHE.list;}
