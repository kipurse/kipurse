// SPDX-License-Identifier: AGPL-3.0-only
// MCP authorization (spec 2025-06-18): OAuth 2.1 + PKCE(S256), RFC 9728 protected-resource metadata, RFC 8414 AS metadata,
// RFC 7591 dynamic client registration, RFC 7009 revocation. Public clients only (no secrets). Owner consent is required:
// in the browser (owner cookie + CSRF) or in the iOS app (Face ID) via kipurse://oauth?req=<id>.
// Tokens/codes are stored only as SHA-256 hashes and never logged.
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';import {ipHash} from '../src/v5/store.mjs';import {validateCimdClientId,fetchCimdDocument,parseCimdDocument,cimdTtlSeconds} from './cimd.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const b64url=b=>Buffer.from(b).toString('base64url');
const rnd=(n=32)=>randomBytes(n).toString('base64url');
export const ACCESS_TTL=3600,REFRESH_TTL=30*86400,CODE_TTL=600,REQ_TTL=600;

/** https anywhere, or http only on loopback; no fragments, no userinfo. */
/** Exact custom-scheme callbacks of agents we list (Grok Bot registers this one next to its https + loopback callbacks). */
export const CUSTOM_REDIRECTS=new Set(['cursor://anysphere.cursor-mcp/oauth/callback']);
/** Grok Bot's DCR callbacks identify it even when its client_name is generic. */
/** Gemini app custom connected apps (also used by Tasks in Gemini, formerly Gemini Spark; renamed 2026-11-17) register Google's OAuth redirector as their callback. */
export const isGeminiSparkRegistration=uris=>Array.isArray(uris)&&uris.some(u=>{try{const x=new URL(u);return x.protocol==='https:'&&/^oauth-redirect(-sandbox|-test)?\.googleusercontent\.com$/.test(x.hostname);}catch{return false;}});
export const isGrokBotRegistration=uris=>Array.isArray(uris)&&uris.some(u=>u==='https://www.cursor.com/agents/mcp/oauth/callback'||CUSTOM_REDIRECTS.has(u));
/** Exact match, except loopback http callbacks match on any port (RFC 8252 §7.3; Claude Code / Codex use ephemeral ports). */
export function redirectMatches(registered,actual){if(registered===actual)return true;try{const a=new URL(registered),b=new URL(actual);
  const lo=h=>['127.0.0.1','localhost','[::1]'].includes(h);return a.protocol==='http:'&&b.protocol==='http:'&&lo(a.hostname)&&a.hostname===b.hostname&&a.pathname===b.pathname&&a.search===b.search;}catch{return false;}}
export function validRedirect(u){if(CUSTOM_REDIRECTS.has(u))return true;try{const x=new URL(u);if(x.hash||x.username||x.password)return false;
  if(x.protocol==='https:')return true;if(x.protocol==='http:')return ['127.0.0.1','localhost','[::1]'].includes(x.hostname);
  return false;}catch{return false;}}
export function pkceOk(verifier,challenge){if(!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier||''))return false;
  const a=Buffer.from(b64url(createHash('sha256').update(verifier).digest())),b=Buffer.from(String(challenge));return a.length===b.length&&timingSafeEqual(a,b);}
/** Client name -> gallery agent type. */
/** Pick an OAuth agent id without touching any other row. Siri never uses the phone-signer id `siri`. A different client on the same id is refused; nothing is deleted. */
export function reserveOAuthAgent(agents,{name,kind,clientId,knownIds=new Set()}){
  let id=knownIds.has(kind)||['grok-bot','claude-code','codex','gemini-cli','gemini-spark'].includes(kind)?kind:'oauth-'+kind;
  if(name==='Siri'||id==='siri')id='oauth-siri';
  const cur=agents[id];
  if(cur&&cur.clientId!==clientId)return {ok:false,error:'agent_id_in_use',id};
  if(!cur)agents[id]={id,name,kind,clientId,created:new Date().toISOString()};
  return {ok:true,id};
}
/** t1153: a new Siri connection replaces an older Siri record (same as every other agent): the old client's tokens/codes are
 *  revoked first, then the row is rewritten. Never touches the phone 'siri' row or any other agent. */
export function replaceSiriAgent(agents,{kind,clientId,knownIds=new Set(),revoke=()=>{}}){
  const cur=agents['oauth-siri'];let replaced=null;
  if(cur&&cur.clientId!==clientId){revoke('oauth-siri');replaced={clientId:cur.clientId,created:cur.created??null};delete agents['oauth-siri'];}
  const r=reserveOAuthAgent(agents,{name:'Siri',kind,clientId,knownIds});return replaced&&r.ok?{...r,replaced}:r;}
/** t1265: a DCR client_name is shown to the owner (consent page, app, push text, signed connect text): no control / bidi / format characters,
 *  no quotes or angle brackets, at most 60 characters; empty -> 'AI agent'. */
export function cleanClientName(v){const s=String(v??'').normalize('NFC').replace(/[\t\n\r\v\f]+/g,' ').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g,'')
  .replace(/["'`<>\\]/g,'').replace(/\s+/g,' ').trim().slice(0,60).trim();return s||'AI agent';}
export function mapClient(name){const n=String(name||'').toLowerCase();
  const rules=[['grok bot','grok-bot'],['grok-bot','grok-bot'],['muse','muse'],['chatgpt','chatgpt'],['openai','chatgpt'],['claude code','claude-code'],['claude','claude-desktop'],['anthropic','claude-desktop'],['grok','grok'],['xai','grok'],['cursor','cursor'],['antigravity','antigravity'],['gemini spark','gemini-spark'],['google gemini','gemini-spark'],['gemini cli','gemini-cli'],['gemini','gemini-cli'],['codex','codex'],
    /* t1613: more AI apps by name; 'zed' / 'vs code' only as whole words (not 'authorized', 'sized') */
    ['perplexity','perplexity'],['copilot','copilot'],[/\bvs ?code\b/,'copilot'],['windsurf','windsurf'],['codeium','windsurf'],[/\bzed\b/,'zed']];
  for(const [k,v] of rules)if(typeof k==='string'?n.includes(k):k.test(n))return v;return 'custom';}

/** network 'test' (kit, Sepolia) or 'main' (Base mainnet). On main there is no app/browser owner session on the public host, so the owner
 *  approves by signing ownerMessage() with HIS Base Account (passkey / Face ID); verifyOwner checks it on chain (ERC-1271/6492). */
/** What the enrolled phone key (Secure Enclave P-256, Face ID) signs to approve / reject ONE connection request. Domain-separated text,
 *  SHA-256 (never an EIP-712 / wallet hash). Bound to wallet, request id, client id, agent name, exact redirect, expiry and the action.
 *  The app recomputes it from the fields it shows. */
export const connectText=({wallet,req,clientId,name,redirect,exp,action})=>`Kipurse approve connection v1\nwallet:${String(wallet).toLowerCase()}\nreq:${req}\nclient:${clientId}\nname:${name}\nredirect:${redirect}\nexp:${Math.floor(exp)}\naction:${action}`;
export const connectDigest=f=>'0x'+createHash('sha256').update(connectText(f)).digest('hex');
/** First connect, when no confirmed AI policy exists. The phone key signs this exact text. v1 is not accepted in its place.
 *  Amounts are atomic USDC integers. A server that only knows v1 cannot verify this signature, so it creates nothing. */
export const firstConnectText=({wallet,clientId,agent,request,redirect,single,daily,total,action,nonce,exp})=>`Kipurse approve first connection v1\nwallet:${String(wallet).toLowerCase()}\nclient:${clientId}\nagent:${agent}\nrequest:${request}\nredirect:${redirect}\nsingle:${single}\ndaily:${daily}\ntotal:${total}\naction:${action}\nnonce:${nonce}\nexp:${Math.floor(exp)}`;
export const firstConnectDigest=f=>'0x'+createHash('sha256').update(firstConnectText(f)).digest('hex');
const atomicDec=v=>{const b=BigInt(v);const whole=b/1000000n,frac=b%1000000n;if(frac===0n)return whole.toString();return `${whole}.${frac.toString().padStart(6,'0').replace(/0+$/,'')}`;};
const atomic3=b=>{const ok=v=>/^[1-9]\d*$/.test(String(v??''));if(!ok(b?.single)||!ok(b?.daily)||!ok(b?.total))return null;const s=BigInt(b.single),d=BigInt(b.daily),t=BigInt(b.total);if(s>d||d>t)return null;return {single:s.toString(),daily:d.toString(),total:t.toString()};};
/** phoneApprover (mainnet): {active:()=>{approver,x,y,fingerprint}|null, onChain:async a=>bool (still an owner of the wallet), verify:(a,digestHex,r,s)=>bool} */
export function createOAuth({S,save,base,createAgentKey,isAgentLive,caps,spendAuthorization=null,commitSpend=null,everydayView=null,approveExtras=null,onConnected=null,ownerSession,network='test',verifyOwner=null,wallet=null,ownerAddress=null,consentScript=null,phoneApprover=null,log=null,onForget=null,maxClients=Number(process.env.KIPURSE_OAUTH_MAX_CLIENTS??200),clientIdleMs=30*86400e3,maxPending=200,maxFirstPending=5,ownerAuth=null,maxClientsPerIp=Number(process.env.KIPURSE_OAUTH_CLIENTS_PER_IP??20),maxPendingPerIp=Number(process.env.KIPURSE_OAUTH_PENDING_PER_IP??10),cimdFetch=null,cimdEnabled=process.env.KIPURSE_CIMD!=='0'}){
  S.oauth??={clients:{},pending:{},codes:{},tokens:{}};let O=S.oauth;
  const RES=()=>base()+'/mcp';
  const hits=new Map(),authHits=new Map(),firstHits=new Map();/* t1275: firstHits = /oauth/first per IP key */// ip -> [count, windowStart]
  // t1265: the maps are pruned (stale windows dropped) so a flood of addresses cannot grow them without bound
  function bump(m,ip,max){const n=Date.now();if(m.size>5000)for(const [k,v] of m)if(n-v[1]>60000)m.delete(k);const h=m.get(ip)??[0,n];if(n-h[1]>60000){h[0]=0;h[1]=n;}h[0]++;m.set(ip,h);return h[0]>max;}
  function limited(ip,max=40){return bump(hits,ip,max);}
  /* t1265: every removed token / code / request / client is reported (onForget) so its global index entry (idx:oauth:*) goes with it. */
  const drop=(t,k)=>{if(!(k in O[t]))return;delete O[t][k];try{onForget?.(k);}catch{}};
  /** t1265: a registered client is forgotten after clientIdleMs (30 days) with no token, code or request of its own. */
  const liveClients=()=>{const live=new Set();for(const t of ['pending','codes','tokens'])for(const v of Object.values(O[t]))if(v?.client_id)live.add(v.client_id);return live;};
  function gcClients(){const n=Date.now(),live=liveClients();
    let ch=false;for(const [id,c] of Object.entries(O.clients))if(!live.has(id)&&n-Number(c.used??c.created??0)>clientIdleMs){drop('clients',id);ch=true;}return ch;}
  function gc(){const n=Date.now()/1000;let ch=false;for(const t of ['pending','codes','tokens','usedRefresh'])for(const [k,v] of Object.entries(O[t]??{}))if(v.exp<n){drop(t,k);ch=true;}if(gcClients())ch=true;return ch;}

  const prm=()=>({resource:RES(),authorization_servers:[base()],bearer_methods_supported:['header'],scopes_supported:['wallet'],resource_name:'Kipurse AI 钱包'});
  const asm=()=>({issuer:base(),authorization_endpoint:base()+'/oauth/authorize',token_endpoint:base()+'/oauth/token',registration_endpoint:base()+'/oauth/register',
    revocation_endpoint:base()+'/oauth/revoke',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],
    code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:['wallet'],
    authorization_response_iss_parameter_supported:true,...(cimdEnabled?{client_id_metadata_document_supported:true}:{})});   // t1600 (decision 328): RFC 9207 - every authorization response (code, error, deny) already carries iss=issuer; ChatGPT then uses its official fixed callback
  const MAIN=network==='main';
  function ownerMessage(reqId){const p=O.pending[reqId];if(!p)return null;const c=O.clients[p.client_id];let h='';try{h=new URL(p.redirect_uri).host;}catch{}
    return `Kipurse: allow "${c?.name??'AI'}" to connect to my Kipurse wallet ${wallet??''} on Base (chain 8453).\nIt may only use the permissions I already set; new payees still need my signature.\nReturns to: ${h}\nRequest: ${reqId}\nExpires: ${new Date(p.exp*1000).toISOString()}`;}
  const declineMessage=reqId=>{const m=ownerMessage(reqId);return m&&('Kipurse: DECLINE this connection request.\n'+m);};   // t1275
  const denyLink=p=>{const u=new URL(p.redirect_uri);if(p.state!=null)u.searchParams.set('state',p.state);u.searchParams.set('iss',base());u.searchParams.set('error','access_denied');return u.toString();};   // t1275: no state change
  const challenge=()=>`Bearer resource_metadata="${base()}/.well-known/oauth-protected-resource", scope="wallet"`;

  /* t1278 S7: what an unauthenticated caller created is tagged with a salted hash of its IP (never the IP), so one source can neither fill
     the wallet's client cap nor its open-request cap. A client counts as "in use" only through a code or token: an open request never makes
     it unevictable (a flood of requests could otherwise pin every slot). Evicting a client drops its open requests. */
  const ipKey=ip=>ip==null||ip===''?null:ipHash(String(ip));
  const usedClients=()=>{const live=new Set();for(const t of ['codes','tokens'])for(const v of Object.values(O[t]))if(v?.client_id)live.add(v.client_id);return live;};
  const dropClient=id=>{for(const [k,x] of Object.entries(O.pending))if(x.client_id===id&&x.status==='pending')drop('pending',k);drop('clients',id);};
  const byAge=(x,y)=>Number(x[1].created??0)-Number(y[1].created??0);
  /** the evictable client to drop: oldest of the source with the most of them (a flooder pays first); older than 10 min preferred */
  /* t1279 R4 (decision 139): a client with an OPEN consent request (the owner may be on the approval screen right now) is evicted only after every
     client without one, and the plain "oldest > 10 min" shortcut never takes it: within the heaviest source, idle clients go first */
  const withOpen=()=>{const s=new Set();for(const x of Object.values(O.pending))if(x?.status==='pending'&&x.client_id)s.add(x.client_id);return s;};
  function evictClient(only){const busy=usedClients(),open=withOpen(),n=Date.now();const cand=Object.entries(O.clients).filter(([id,c])=>!busy.has(id)&&!c.used&&(only===undefined||c.ipk===only));if(!cand.length)return false;
    const old=cand.filter(([id,c])=>!open.has(id)&&n-Number(c.created??0)>600e3).sort(byAge)[0];if(old&&only===undefined){dropClient(old[0]);return true;}
    const cnt=new Map();for(const [,c] of cand)cnt.set(c.ipk??null,(cnt.get(c.ipk??null)??0)+1);let top=null,tn=-1;for(const [k,v] of cnt)if(v>tn){top=k;tn=v;}
    const src=cand.filter(([,c])=>(c.ipk??null)===top);const pick=(src.filter(([id])=>!open.has(id)).sort(byAge)[0])??src.sort(byAge)[0];dropClient(pick[0]);return true;}
  /* t1265 cap, shared by register and (t1275) /oauth/first; t1278 S7: per-IP cap first, then the wallet cap; false = every slot holds a used client */
  function clientRoom(ipk){if(ipk&&Object.values(O.clients).filter(c=>c.ipk===ipk).length>=maxClientsPerIp&&!evictClient(ipk))return false;
    while(Object.keys(O.clients).length>=maxClients)if(!evictClient())return false;return true;}
  /** t1278 S7: room for one more open request: per-IP cap, then the wallet cap; the oldest open request (of the heaviest source) is dropped, never refused */
  function pendingRoom(ipk){const open=()=>Object.entries(O.pending).filter(([,x])=>x.status==='pending');
    if(ipk){const mine=open().filter(([,x])=>x.ipk===ipk).sort((a,b)=>a[1].exp-b[1].exp);for(const [k] of mine.slice(0,Math.max(0,mine.length-maxPendingPerIp+1)))drop('pending',k);}
    for(let all=open();all.length>=maxPending;all=open()){const cnt=new Map();for(const [,x] of all)cnt.set(x.ipk??null,(cnt.get(x.ipk??null)??0)+1);let top=null,tn=-1;for(const [k,v] of cnt)if(v>tn){top=k;tn=v;}
      const k=all.filter(([,x])=>(x.ipk??null)===top).sort((a,b)=>a[1].exp-b[1].exp)[0][0];drop('pending',k);}}
  function register(body,ipk=null){const uris=body.redirect_uris;
    if(!Array.isArray(uris)||!uris.length||uris.length>10||!uris.every(validRedirect))return [400,{error:'invalid_redirect_uri',error_description:'redirect_uris must be https or loopback http, no fragments'}];
    /* t1265: at most maxClients registrations per wallet. At the cap the oldest client that has never been used (no token, code or request)
       and is older than 10 minutes makes room; only when every slot is in use is the registration refused (so a burst cannot lock DCR). */
    if(gc())save();if(!clientRoom(ipk))return [429,{error:'too_many_clients',error_description:'too many registered clients for this wallet; try again later'}];
    let name=cleanClientName(body.client_name);if(isGrokBotRegistration(uris)&&!/grok bot/i.test(name))name='Grok Bot';else if(isGeminiSparkRegistration(uris))name='Google Gemini';/* t1600: Google renamed Gemini Spark to Tasks in Gemini; card id stays gemini-spark (mapClient 'google gemini') */else if(uris.some(x=>{try{const h=new URL(x).hostname;return h==='muse.ai'||h.endsWith('.muse.ai');}catch{return false;}})&&!/muse/i.test(name))name='Muse';const id='kpc_'+rnd(16);
    O.clients[id]={name,redirect_uris:uris,created:Date.now(),...(ipk?{ipk}:{})};save();
    return [201,{client_id:id,client_id_issued_at:Math.floor(Date.now()/1000),client_name:name,redirect_uris:uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']}];}

  /** Validate an authorize request. Returns {err} (render, never redirect) or {req}. */
  const ERR_EN={'客户端信息无法验证（client_id 元数据）':'This AI app’s client information could not be verified.','客户端 client_id 无效':'This AI app’s client ID is not valid.','too_many':'Too many connection requests are open. Try again in a few minutes.','未知的客户端（client_id）':'This AI app isn’t registered with your wallet (unknown client).','回调地址不匹配（redirect_uri 必须和注册时完全一致）':'The AI app sent a return address that doesn’t match its registration.'};const errEn=e=>ERR_EN[e]??'The connection request was not valid.';
  /* t1613: Client ID Metadata Documents. An https client_id is resolved (fetched + validated, SSRF-safe, see kit/cimd.mjs) into the SAME
     O.clients record shape DCR uses (plus cimd:true / cimdExp), so authorize, tokens, refresh, revoke, stop-AI and reconnect behave identically.
     The record is only trusted while cimdExp is in the future; after that the document is fetched again (fail closed). */
  const CIMD_ERR='客户端信息无法验证（client_id 元数据）',CIMD_BAD='客户端 client_id 无效';
  const cimdFailUntil=new Map(),cimdInflight=new Map();let cimdActive=0;const CIMD_MAX_ACTIVE=4;
  const cimdLive=c=>!!c&&c.cimd===true&&cimdEnabled&&Number(c.cimdExp)>Date.now();
  async function resolveCimd(clientId,ipk=null){
    if(!cimdEnabled)return {err:'未知的客户端（client_id）'};
    const v=validateCimdClientId(clientId);if(!v.ok){try{log?.('cimd_refused',{reason:v.reason});}catch{}return {err:CIMD_BAD};}
    const cur=O.clients[clientId];if(cimdLive(cur))return {ok:true};
    if(cur&&!cur.cimd)return {err:CIMD_BAD};
    if((cimdFailUntil.get(clientId)??0)>Date.now())return {err:CIMD_ERR};
    if(cimdInflight.has(clientId))return cimdInflight.get(clientId);
    if(cimdActive>=CIMD_MAX_ACTIVE)return {err:CIMD_ERR};
    const run=(async()=>{cimdActive++;try{
      const fetcher=cimdFetch??(u=>fetchCimdDocument(u));const r=await fetcher(v.url.href);
      if(!r||r.status!==200||typeof r.body!=='string'||r.body.length>16384)throw Error('cimd_bad_response');
      const pd=parseCimdDocument(clientId,r.body,{validRedirect,cleanName:cleanClientName,host:v.host});if(!pd.ok)throw Error('cimd_'+pd.reason);
      const now=Date.now(),exp=now+cimdTtlSeconds(r.cacheControl)*1000;
      const c0=O.clients[clientId];
      if(!c0){if(gc())save();if(!clientRoom(ipk))return {err:'too_many'};}   // same wallet / per-IP caps as DCR
      O.clients[clientId]={...(c0??{}),name:pd.name,redirect_uris:pd.redirect_uris,created:c0?.created??now,cimd:true,cimdExp:exp,...(!c0&&ipk?{ipk}:{})};save();
      try{log?.('cimd_resolved',{});}catch{}return {ok:true};
    }catch(e){if(cimdFailUntil.size>500)cimdFailUntil.clear();cimdFailUntil.set(clientId,Date.now()+60000);try{log?.('cimd_failed',{reason:String(e?.message??e).replace(/[^a-z0-9_]/gi,'').slice(0,40)});}catch{}return {err:CIMD_ERR};
    }finally{cimdActive--;cimdInflight.delete(clientId);}})();
    cimdInflight.set(clientId,run);return run;}
  function startAuthorize(q,ipk=null){const c=O.clients[q.get('client_id')||''];if(!c||(c.cimd&&!cimdLive(c)))return {err:'未知的客户端（client_id）'};
    const ru=q.get('redirect_uri')||(c.redirect_uris.length===1?c.redirect_uris[0]:'');if(!c.redirect_uris.some(r=>redirectMatches(r,ru)))return {err:'回调地址不匹配（redirect_uri 必须和注册时完全一致）'};
    const back=(e)=>{const u=new URL(ru);u.searchParams.set('error',e);if(q.get('state'))u.searchParams.set('state',q.get('state'));u.searchParams.set('iss',base());return {redirect:u.toString()};};
    if(q.get('response_type')!=='code')return back('unsupported_response_type');
    if(q.get('code_challenge_method')!=='S256'||!/^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge')||''))return back('invalid_request');
    const r=q.get('resource');if(r&&r.replace(/\/$/,'')!==RES())return back('invalid_target');
    gc();   // t1265: bounded open requests; t1278 S7: the oldest open request makes room (pendingRoom below), never a refusal
    // same request reopened after the owner approved (in-app browser didn't follow the redirect): hand back the unused code link
    for(const [pid,x] of Object.entries(O.pending))if(x.status==='approved'&&x.redirect&&x.codeHash&&O.codes[x.codeHash]&&x.client_id===q.get('client_id')&&x.redirect_uri===ru&&x.challenge===q.get('code_challenge')&&x.state===(q.get('state')??null))return {done:x.redirect,req:pid,client:c};
    for(const x of Object.values(O.pending))if(MAIN&&x.status==='approved'&&x.codeHash&&!O.codes[x.codeHash]&&x.codeExp>=Date.now()/1000&&x.client_id===q.get('client_id')&&x.redirect_uri===ru&&x.challenge===q.get('code_challenge')&&x.state===(q.get('state')??null))return {used:true,client:c};
    pendingRoom(ipk);const id=rnd(18);O.pending[id]={client_id:q.get('client_id'),redirect_uri:ru,challenge:q.get('code_challenge'),state:q.get('state')??null,exp:Date.now()/1000+REQ_TTL,status:'pending',...(ipk?{ipk}:{})};save();
    return {req:id,client:c};}

  /** Owner decision (browser with CSRF, or app after Face ID). Returns the redirect URL for the agent. */
  function decide(reqId,approve){const p=O.pending[reqId];if(!p||p.exp<Date.now()/1000||p.status!=='pending')throw Error('请求已过期或已处理，请回到 AI 重新连接');
    const c=O.clients[p.client_id];const u=new URL(p.redirect_uri);if(p.state!=null)u.searchParams.set('state',p.state);u.searchParams.set('iss',base());
    if(!approve){p.status='denied';u.searchParams.set('error','access_denied');p.redirect=u.toString();save();return p.redirect;}
    assertSpend(p); // t1073: Face ID / Base Account approval does not grant spend unless the shown AI limits are still the confirmed ones
    const agentId=createAgentKey(c.name,mapClient(c.name),p.client_id);const code=rnd(32);
    O.codes[sha(code)]={client_id:p.client_id,redirect_uri:p.redirect_uri,challenge:p.challenge,agentId,exp:Date.now()/1000+CODE_TTL};
    u.searchParams.set('code',code);p.codeHash=sha(code);p.codeExp=Date.now()/1000+CODE_TTL;p.status='approved';p.redirect=u.toString();save();return p.redirect;}

  /* t1610 (b) decision 334: every token carries its connection family (fam); a refresh rotation keeps it, a new code grant starts a new one. */
  function issue(client_id,agentId,fam=rnd(12)){const at=rnd(32),rt=rnd(32),n=Date.now()/1000;if(O.clients[client_id])O.clients[client_id].used=Date.now();
    O.tokens[sha(at)]={type:'access',client_id,agentId,fam,exp:n+ACCESS_TTL};O.tokens[sha(rt)]={type:'refresh',client_id,agentId,fam,exp:n+REFRESH_TTL,at:sha(at)};save();/* t1280 (decision 140): the refresh token remembers its access token, so rotating ends the old one */
    return {access_token:at,token_type:'Bearer',expires_in:ACCESS_TTL,refresh_token:rt,scope:'wallet'};}

  function token(b){const bad=(e,d)=>[400,{error:e,error_description:d}];gc();
    if(b.grant_type==='authorization_code'){const k=sha(String(b.code||''));const c=O.codes[k];drop('codes',k);save();// single use, even on failure
      if(!c||c.exp<Date.now()/1000)return bad('invalid_grant','code expired or used');
      if(b.client_id!==c.client_id||b.redirect_uri!==c.redirect_uri)return bad('invalid_grant','client_id / redirect_uri mismatch');
      if(!pkceOk(b.code_verifier,c.challenge))return bad('invalid_grant','PKCE verification failed');
      if(!isAgentLive(c.agentId))return bad('invalid_grant','agent key revoked');
      return [200,issue(c.client_id,c.agentId)];}
    if(b.grant_type==='refresh_token'){const k=sha(String(b.refresh_token||''));const t=O.tokens[k];const used=(O.usedRefresh??={})[k];
      /* t1610 (b) decision 334 (RFC 9700 §4.14.2): an already-rotated refresh token came back = it may be stolen -> end EVERY token of that connection; the AI must reconnect */
      if(!t&&used){let n=0;for(const [kk,x] of Object.entries(O.tokens))if(used.fam?x.fam===used.fam:(x.client_id===used.client_id&&x.agentId===used.agentId)){drop('tokens',kk);n++;}delete O.usedRefresh[k];save();try{log?.('oauth_refresh_reuse',{revoked:n});}catch{}
        return bad('invalid_grant','refresh token was already used: every token of this connection has been ended; reconnect');}
      if(!t||t.type!=='refresh'||t.exp<Date.now()/1000||t.client_id!==b.client_id||!isAgentLive(t.agentId))return bad('invalid_grant','refresh token invalid');
      drop('tokens',k);if(t.at&&O.tokens[t.at]?.type==='access')drop('tokens',t.at);O.usedRefresh[k]={client_id:t.client_id,agentId:t.agentId,fam:t.fam??null,exp:t.exp};return [200,issue(t.client_id,t.agentId,t.fam??undefined)];}// rotation (t1280: the previous access token ends too)
    return bad('unsupported_grant_type','use authorization_code or refresh_token');}

  function revoke(b){drop('tokens',sha(String(b.token||'')));save();return [200,{}];}
  /** Access token -> agentId (live) or null. */
  /** t1161: why a bearer was refused at /mcp (for an honest log line / the app): never returns the token or its hash. */
  function accessStatus(tok){const t=O.tokens[sha(String(tok||''))];if(!t)return {reason:'unknown_or_expired'};
    if(t.type!=='access')return {reason:'refresh_token_used_as_access',agentId:t.agentId??null};
    if(!isAgentLive(t.agentId))return {reason:'agent_revoked',agentId:t.agentId??null};
    if(t.exp<Date.now()/1000)return {reason:'access_expired',agentId:t.agentId??null};
    return {reason:'ok',agentId:t.agentId??null};}
  function agentForAccess(tok){const t=O.tokens[sha(tok)];return t&&t.type==='access'&&t.exp>=Date.now()/1000&&isAgentLive(t.agentId)?t.agentId:null;}
  function revokeAgent(agentId){for(const [k,t] of Object.entries(O.tokens))if(t.agentId===agentId)drop('tokens',k);for(const [k,c] of Object.entries(O.codes))if(c.agentId===agentId)drop('codes',k);save();}
  function pendingList(){gc();return Object.entries(O.pending).filter(([,p])=>p.status==='pending').map(([id,p])=>({id,client:O.clients[p.client_id]?.name??'AI',kind:mapClient(O.clients[p.client_id]?.name),exp:Math.floor(p.exp),host:(()=>{try{return new URL(p.redirect_uri).host;}catch{return '';}})()}));}

  // ---- t1073 spend authorization (independent of the page and of any client-sent amounts) ----
  const canon=s=>{const t=String(s??'').trim();if(!/^\d+(\.\d{1,6})?$/.test(t))return null;const [a,b='']=t.split('.');const whole=a.replace(/^0+(?=\d)/,'')||'0';const frac=b.replace(/0+$/,'');if(whole==='0'&&!frac)return null;return frac?`${whole}.${frac}`:whole;};
  const cmpDec=(x,y)=>{const [ax,fx='']=x.split('.'),[ay,fy='']=y.split('.');const n=Math.max(fx.length,fy.length);const bx=BigInt(ax+fx.padEnd(n,'0')),by=BigInt(ay+fy.padEnd(n,'0'));return bx<by?-1:bx>by?1:0;};
  function currentSpend(){if(typeof spendAuthorization!=='function')return MAIN?{mode:'enforced',authorized:false}:{mode:'legacy'};
    try{const v=spendAuthorization();if(!v||v.authorized!==true)return {mode:'enforced',authorized:false};
      const per=canon(v.perPayment),day=canon(v.perDay),term=canon(v.termTotal);if(!per||!day||!term||cmpDec(per,day)>0||cmpDec(day,term)>0)return {mode:'enforced',authorized:false};
      return {mode:'enforced',authorized:true,perPayment:per,perDay:day,termTotal:term,at:v.at??null};}catch{return {mode:'enforced',authorized:false};}}
  const sameSpend=(a,b)=>!!a&&!!b&&a.perPayment===b.perPayment&&a.perDay===b.perDay&&(a.termTotal??null)===(b.termTotal??null)&&(a.at??null)===(b.at??null);
  function bindSpend(p){const s=currentSpend();if(s.mode!=='enforced')return s;p.aiLimits=s.authorized?{perPayment:s.perPayment,perDay:s.perDay,termTotal:s.termTotal,at:s.at??null}:null;save();return s;}
  function assertSpend(p){const s=currentSpend();if(s.mode!=='enforced')return;
    if(s.authorized&&sameSpend(p.aiLimits,s))return;
    const stale=!!s.authorized;const e=Error(stale?'额度已经变了，这次页面上的数字不能用。请重新打开连接页再确认。/ The limits changed, so the amounts on this page cannot be used. Open the connection again.':'AI 花钱上限还没有确认，不能授权花钱。请先在启付里设置，再重新打开这个连接。/ AI spending limits are not confirmed, so this does not authorize spending. Set them in Kipurse, then open this connection again.');e.code=stale?'ai_limits_stale':'ai_limits_unconfirmed';throw e;}
  const spendError=e=>e&&(e.code==='ai_limits_unconfirmed'||e.code==='ai_limits_stale');

  // ---- consent page ----
  const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function page(title,inner,nonce,script=''){const zh=/[\u3400-\u9fff]/.test(String(title));return `<!doctype html><html lang=${zh?'zh':'en'}><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>:root{--a:#5B4CF0;--ahi:#7C6CFF;--cyan:#00E0FF;--t:#fff;--s:rgba(255,255,255,.73);color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0;min-height:100%;color:var(--t);font:17px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
body{background-color:#05040C;background-image:radial-gradient(ellipse at 15% 5%,rgba(91,44,255,.33),transparent 60%),radial-gradient(ellipse at 95% 20%,rgba(0,224,255,.16),transparent 50%),radial-gradient(ellipse at 50% 100%,rgba(255,45,149,.16),transparent 70%)}
.w{max-width:460px;margin:0 auto;padding:max(28px,env(safe-area-inset-top)) 20px max(40px,env(safe-area-inset-bottom))}
.mk{width:56px;height:56px;border-radius:16px;background:linear-gradient(#7C6CFF,#5B4CF0);color:#fff;display:grid;place-items:center;font:700 30px ui-rounded,-apple-system}
.t{font-size:28px;font-weight:700;letter-spacing:-.02em;margin:16px 0 4px}.s{color:var(--s);margin:0 0 20px}
.c{background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,.03));border-radius:24px;padding:16px 18px;margin:12px 0;box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 0 0 1px rgba(167,139,250,.55),0 8px 24px rgba(91,44,255,.28)}
.row{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.12)}.row:last-child{border:0}
.n{font:600 17px ui-rounded,-apple-system;font-variant-numeric:tabular-nums}ul{margin:6px 0;padding-left:20px}li{margin:4px 0}
.warn{background:rgba(248,113,113,.12);color:#F87171;border-radius:16px;padding:12px 14px;font-weight:600}
.test{background:#FFD666;color:#3D2A00;text-align:center;font-size:13px;font-weight:600;padding:6px}
button,.btn{display:block;width:100%;border:0;border-radius:16px;min-height:54px;padding:15px 12px;font:600 17px/1.2 -apple-system;margin-top:10px;text-align:center;text-decoration:none;cursor:pointer}
.p{background:linear-gradient(#7C6CFF,#5B4CF0);color:#fff;box-shadow:inset 0 1px 0 rgba(255,255,255,.45),0 6px 14px rgba(91,76,240,.45)}
.g{background:rgba(91,76,240,.12);color:#A79BFF}.muted{color:var(--s);font-size:15px}
@media(max-width:360px){.t{font-size:24px}.w{padding-left:16px;padding-right:16px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}</style>
${MAIN?`<div class=test style="background:#c00;color:#fff">${zh?'Base 主网':'Base Mainnet'}</div>`:`<div class=test>${zh?'测试模式 · Base Sepolia · 测试币，不是真钱':'Test mode · Base Sepolia · test money, not real'}</div>`}<div class=w>${inner}</div>${script?`<script nonce="${nonce}">${script}</script>`:''}</html>`;}
  const phoneOn=()=>!!(MAIN&&phoneApprover&&phoneApprover.active());
  /** t1512 M3 (decision 223): approving this client would take over an AI identity that another client holds now (same fixed id, e.g. a client that
   *  merely NAMES itself "Claude Code"): the old one's grants move and its tokens are revoked. Shown to the owner on the consent page and sent
   *  to the app as `replaces` (not part of any signed text) so the owner sees "this replaces X, connected on <date>" before approving. */
  function replacesFor(clientId,name){try{const kind=mapClient(name);const id=(name==='Siri'||kind==='siri')?'oauth-siri':['grok-bot','claude-code','codex','gemini-cli','gemini-spark'].includes(kind)?kind:'oauth-'+kind;
    const cur=S.oauthAgents?.[id]??S.oauthAgents?.[kind];if(!cur||!cur.clientId||cur.clientId===clientId)return null;
    return {name:String(cur.name??name),since:cur.created??null};/* t1512 r2: no client id (the app does not need it) */}catch{return null;}}
  function phoneFields(id,action){const p=O.pending[id];const c=O.clients[p.client_id];return {wallet,req:id,clientId:p.client_id,name:c?.name??'AI',redirect:p.redirect_uri,exp:p.exp,action};}
  function firstFields(id,action){const p=O.pending[id];const f=phoneFields(id,action);const q=p.proposal;return {wallet,clientId:f.clientId,agent:f.name,request:id,redirect:f.redirect,single:q.single,daily:q.daily,total:q.total,action,nonce:q.nonce,exp:f.exp};}
  const limitsMatch=(live,q)=>!!live?.authorized&&live.perPayment===atomicDec(q.single)&&live.perDay===atomicDec(q.daily)&&live.termTotal===atomicDec(q.total);
  function phonePrepare(body){gc();const id=String(body?.req||'');const p=O.pending[id];if(!p||p.status!=='pending'||p.exp<Date.now()/1000)return [400,{error:'expired',error_description:'请求已过期或已处理，请回到 AI 重新连接'}];
    const a=phoneApprover?.active();if(!a)return [409,{error:'no_phone_signer'}];const live=currentSpend();
    let host='';try{host=new URL(p.redirect_uri).host;}catch{}
    if(live.mode==='enforced'&&live.authorized!==true){const q=atomic3(body);if(!q)return [409,{error:'limits_required',error_description:'AI 花钱上限还没有确认。连接批准要带上你选的每笔、每天和总额。'}];
      p.proposal={...q,nonce:rnd(18)};p.phase='signing';p.phaseAt=Date.now();save();const shown=firstFields(id,'approve');
      return [200,{replaces:replacesFor(shown.clientId,shown.agent),mode:'first',req:id,clientId:shown.clientId,name:shown.agent,kind:mapClient(shown.agent),redirect:shown.redirect,returnsTo:host,origin:p.origin??'computer',exp:Math.floor(shown.exp),wallet,single:q.single,daily:q.daily,total:q.total,nonce:shown.nonce,fingerprint:a.fingerprint,digest:firstConnectDigest(shown),rejectDigest:firstConnectDigest({...shown,action:'reject'}),access:'request-only'}];}
    delete p.proposal;p.phase='signing';p.phaseAt=Date.now();save();const f=phoneFields(id,'approve');
    return [200,{replaces:replacesFor(f.clientId,f.name),mode:'reuse',req:id,clientId:f.clientId,name:f.name,kind:mapClient(f.name),redirect:f.redirect,returnsTo:host,origin:p.origin??'computer',exp:Math.floor(f.exp),wallet,fingerprint:a.fingerprint,digest:connectDigest(f),rejectDigest:connectDigest({...f,action:'reject'}),access:'request-only'}];}
  function beginFirst(body,ipk=null){gc();const names={siri:'Siri',muse:'Muse','grok-bot':'Grok Bot',grok:'Grok Bot',claude:'Claude'};const agent=names[String(body?.agent||'').toLowerCase()]||null;if(!agent)return [400,{error:'unknown_agent'}];
    const live=currentSpend();if(live.mode==='enforced'&&live.authorized===true)return [409,{error:'already_confirmed'}];
    const q=atomic3(body);if(!q)return [400,{error:'limits_required'}];
    const a=phoneApprover?.active();if(!a)return [409,{error:'no_phone_signer'}];
    /* t1275: unauthenticated, so the same caps as the normal path: open requests (maxPending) and clients (maxClients); and at most
       maxFirstPending open first-connect requests per wallet - the oldest one (and its unused client) makes room, so a flood cannot lock the owner out */
    /* t1278 S7: per-IP and wallet caps make room by dropping the oldest open request (pendingRoom), never by refusing */
    const fp=Object.entries(O.pending).filter(([,x])=>x.status==='pending'&&x.challenge==='first').sort((x,y)=>x[1].exp-y[1].exp);
    for(const [k,x] of fp.slice(0,Math.max(0,fp.length-maxFirstPending+1))){drop('pending',k);if(O.clients[x.client_id]&&!O.clients[x.client_id].used&&!liveClients().has(x.client_id))drop('clients',x.client_id);}
    if(!clientRoom(ipk))return [429,{error:'too_many_clients',error_description:'too many registered clients for this wallet; try again later'}];pendingRoom(ipk);
    const id=rnd(18),clientId='kpc_'+rnd(16),redirect='https://kipurse.com/connect/'+encodeURIComponent(agent);
    O.clients[clientId]={name:agent,redirect_uris:[redirect],created:Date.now(),...(ipk?{ipk}:{})};
    O.pending[id]={client_id:clientId,redirect_uri:redirect,challenge:'first',state:null,exp:Date.now()/1000+REQ_TTL,status:'pending',origin:'phone',proposal:{...q,nonce:rnd(18)},...(ipk?{ipk}:{})};save();
    const shown=firstFields(id,'approve');let host='';try{host=new URL(redirect).host;}catch{}
    return [200,{replaces:replacesFor(clientId,agent),mode:'first',req:id,clientId,name:agent,kind:mapClient(agent),redirect,returnsTo:host,origin:'phone',exp:Math.floor(shown.exp),wallet,single:q.single,daily:q.daily,total:q.total,nonce:shown.nonce,fingerprint:a.fingerprint,digest:firstConnectDigest(shown),rejectDigest:firstConnectDigest({...shown,action:'reject'}),access:'request-only'}];}
  async function phoneDecide(b){const id=String(b.req||''),approve=b.approve===true;gc();const p=O.pending[id];
    if(!p||p.status!=='pending'||p.exp<Date.now()/1000)return [400,{error:'expired',error_description:'请求已过期或已处理，请回到 AI 重新连接'}];// replay of a used signature lands here
    const a=phoneApprover?.active();if(!a)return [409,{error:'no_phone_signer',error_description:'这台手机不是确认人'}];
    let liveChain=false;try{liveChain=await phoneApprover.onChain(a);}catch{liveChain=false;}
    if(!liveChain)return [403,{error:'phone_revoked',error_description:'手机确认人已不在钱包里（已撤销）'}];
    const live=currentSpend();
    const d=p.proposal?firstConnectDigest(firstFields(id,approve?'approve':'reject')):connectDigest(phoneFields(id,approve?'approve':'reject'));let ok=false;try{ok=!!phoneApprover.verify(a,d,String(b.r??''),String(b.s??''));}catch{ok=false;}
    if(!ok)return [403,{error:'bad_signature',error_description:'确认不是这台已登记手机的'}];
    if(O.pending[id]?.status!=='pending')return [400,{error:'expired',error_description:'请求已处理'}];
    if(!approve){let redirect;try{redirect=decide(id,false);}catch(e){if(spendError(e))return [403,{error:e.code,error_description:e.message}];throw e;}
      O.pending[id].by='phone:'+a.fingerprint;save();return [200,{status:'denied',redirect}];}
    let undo=null;
    if(p.proposal){if(live.mode==='enforced'&&live.authorized===true&&!limitsMatch(live,p.proposal))return [403,{error:'ai_limits_stale',error_description:'额度已经变了，这次确认里的数字不能用。没有保存，也没有连接。'}];
      if(live.mode==='enforced'&&live.authorized===true)p.aiLimits={perPayment:live.perPayment,perDay:live.perDay,termTotal:live.termTotal,at:live.at??null};
      else{let wrote;try{wrote=commitSpend?.({single:p.proposal.single,daily:p.proposal.daily,total:p.proposal.total});}catch{wrote={ok:false,error:'commit_failed'};}
        if(!wrote?.ok)return [403,{error:wrote?.error||'commit_unavailable',error_description:'额度没有写入，连接也没有创建。'}];
        undo=wrote.undo||null;p.aiLimits=wrote.limits||null;}}
    let redirect;try{redirect=decide(id,true);}catch(e){if(undo)try{undo();}catch{}if(p)p.aiLimits=p.proposal?null:p.aiLimits;if(spendError(e))return [403,{error:e.code,error_description:e.message}];
      try{log?.('oauth_connect_failed',{route:'/oauth/phone-decide',reason:String(e?.code||'error').slice(0,40)});}catch{}
      return [409,{error:'connect_failed',error_description:'这次没有连接成功：没有保存额度，也没有扣钱。请回到 AI 重新连接。/ This connection did not go through. No limits were saved and nothing was charged. Please connect again from your AI.'}];}
    O.pending[id].by='phone:'+a.fingerprint;save();try{onConnected?.(O.clients[p.client_id]?.name??'');}catch{}
    let everyday=null;try{everyday=everydayView?.()??null;}catch{everyday=null;}// t1157: the saved AI limits (same shape as state.everyday) so the app can update at once
    let extra=null;try{extra=approveExtras?.(O.clients[p.client_id]?.name??'')??null;}catch{extra=null;}// t1158: Siri gets its own revocable credential (only on this signed phone reply)
    return [200,{status:'approved',redirect,...(everyday?{everyday}:{}),...(extra&&typeof extra==='object'?extra:{})}];}
  function consentHtml(reqId,client,{owner,csrf,nonce,en}){const p=O.pending[reqId];const spend=bindSpend(p);const kind=mapClient(client.name);const X=(zh,e)=>en?e:zh;
    const what=`<div class=c><b>${X('它能做什么','What it can do')}</b><ul><li>${X('查看余额和付款记录','See your balance and payments')}</li><li>${X('在你设的上限内自动付款','Pay on its own, within your limits')}</li><li>${X('提议信任新的收款方、申请提现到你的钱包——都要你批准','Suggest new shops or withdrawals — you approve each one')}</li></ul><div class=muted>${X('它不能改上限，不能把钱转到别处。随时可以在 Kipurse App 里断开。','It can’t change your limits or send money anywhere else. Disconnect anytime in the Kipurse app.')}</div></div>`;
    const money=v=>en?'$'+esc(v):esc(v)+' USDC';
    const limTitle=X('AI 花钱上限','AI spending limits');
    const limExplain=X('所有 AI 共用，每笔、每天、总共最多花多少；免费修改','Shared by every AI: the most per payment, per day, and in total. Free to change.');
    let lim;if(spend.mode==='legacy'){let cp=null;try{cp=typeof caps==='function'?caps():null;}catch{cp=null;}
      lim=cp?`<div class=c><b>${limTitle}</b><div class=muted>${limExplain}</div>${[[X('每笔','Per payment'),cp.perPayment],[X('每天','Per day'),cp.perDay],[X('总共','In total'),cp.termTotal]].map(([k,v])=>`<div class=row><span>${k}</span><span class=n>${v!=null&&v!==''?money(v):''}</span></div>`).join('')}</div>`:'';}
    else{const vals=spend.authorized?[spend.perPayment,spend.perDay,spend.termTotal??'']:['','',''];
      const blank=spend.authorized?'':`<p class=muted>${X('还没有确认。请在启付现有的 AI 花钱上限页填写这三项。钱包安全上限不是你选的额度。确认前不能批准。','Not confirmed yet. Enter these three amounts on the existing AI spending limits page in Kipurse. The wallet safety limit is not a limit you chose. This cannot be approved before that.')}</p>`;
      lim=`<div class=c><b>${limTitle}</b><div class=muted>${limExplain}</div>${[[X('每笔','Per payment'),vals[0]],[X('每天','Per day'),vals[1]],[X('总共','In total'),vals[2]]].map(([k,v])=>`<div class=row><span>${k}</span><span class=n>${v?money(v):''}</span></div>`).join('')}${blank}</div>`;}
    const openApp=`<a class="btn p" id=fid href="kipurse://approve-connect?id=${reqId}">${spend.authorized?X('在 Kipurse 里用 Face ID 批准','Approve with Face ID in Kipurse'):X('在启付里设置 AI 花钱上限','Set AI spending limits in Kipurse')}</a>`;
    const head=`<div class=mk>K</div><div class=t>${esc(client.name)} ${X('想连接你的 Kipurse 钱包','wants to connect to your Kipurse wallet')}</div><p class=s>${X('类型','Type')}: ${esc(kind)} · ${X('回调','Returns to')}: ${esc(new URL(p.redirect_uri).host)}</p>${(()=>{const r=replacesFor(p.client_id,client.name);if(!r)return '';const d=r.since?String(r.since).slice(0,10):'';return `<p class=s style="color:#c81e1e;font-weight:600">${X(`注意：批准后会替换你已经连接的「${esc(r.name)}」${d?`（${esc(d)} 连接）`:''}，原来那个会被断开，它的授权转给这个新的连接。如果你没有重新安装或重新连接这个 AI，请拒绝。`,`Note: approving replaces your connected “${esc(r.name)}”${d?` (connected ${esc(d)})`:''}. The old one is disconnected and its grants move to this new connection. If you did not reinstall or reconnect this AI, decline.`)}</p>`;})()}`;
    const warn=`<div class=warn>${X('⚠️ 这个钱包完全由 AI 控制，请只放少量资金。','Your AI can spend this money on its own — keep only a small amount here.')}</div>`;
    if(!owner&&MAIN&&verifyOwner&&phoneOn()){const data=JSON.stringify({req:reqId,client:client.name,owner:ownerAddress,message:ownerMessage(reqId),en}).replace(/</g,'\\u003c');
      const T=JSON.stringify({signing:X('授权中…请在 Kipurse 里用 Face ID 批准','Approving… confirm with Face ID in Kipurse'),done:X('授权完成，正在返回 ','Approved — returning to ')+client.name+'…',back:X('返回 ','Return to ')+client.name,
        denied:X('已拒绝','Declined'),expired:X('已过期，请回到 AI 重新连接','Expired — go back to your AI and connect again')}).replace(/</g,'\\u003c');
      const pst=spend.authorized?X('打开 Kipurse App，用已登记的这台 iPhone 批准。批准后这里会自动返回。','Opens the Kipurse app on your enrolled iPhone. This page continues by itself.'):X('打开启付后，在现有的 AI 花钱上限页填写三项。这一页不会批准。','Open Kipurse and enter the three amounts on the existing AI spending limits page. This page will not approve.');
      const alt=spend.authorized?`<button class=g id=ok>${X('或用 Base Account 批准','Or approve with Base Account')}</button>`:'';
      return page(X('批准连接','Approve connection'),`${head}${what}${lim}${warn}${openApp}
<p class=muted id=pst>${pst}</p><div id=back></div>
${alt}<button class=g id=no>${X('拒绝','Decline')}</button><p class=muted id=st></p>
<script type="application/json" id=kp-data>${data}</script><script nonce="${nonce}" src="/oauth/consent.js"></script>`,nonce,
`(()=>{const T=${T},st=document.getElementById('pst'),bk=document.getElementById('back');let fin=false;const go=r=>{if(fin)return;fin=true;st.textContent=T.done;st.style.color='#0E9F6E';st.style.fontWeight='600';
for(const i of ['fid','ok','no'])document.getElementById(i)?.remove();const a=document.createElement('a');a.className='btn p';a.href=r;a.textContent=T.back;bk.replaceChildren(a);setTimeout(()=>{location.href=r;},600);};
const tick=async()=>{if(fin)return;try{const j=await(await fetch('/oauth/status?req=${reqId}',{cache:'no-store'})).json();if(j.redirect)go(j.redirect);else if(j.status==='denied'){st.textContent=T.denied;fin=true;}
else if(j.status==='expired'||j.status==='used'){st.textContent=T.expired;fin=true;}else if(j.phase==='signing'){st.textContent=T.signing;st.style.fontWeight='600';}}catch{}};setInterval(tick,1500);tick();document.addEventListener('visibilitychange',()=>{if(!document.hidden)tick();});addEventListener('pageshow',tick);addEventListener('focus',tick);})();`);}
    if(!owner&&MAIN&&verifyOwner){const data=JSON.stringify({req:reqId,client:client.name,owner:ownerAddress,message:ownerMessage(reqId),en}).replace(/</g,'\\u003c');
      const primary=spend.authorized?`<button class=p id=ok>${X('用我的 Base Account 批准（Face ID）','Approve with my Base Account (Face ID)')}</button>`:openApp;
      const note=spend.authorized?X('只有钱包主人的 Base Account 确认才能批准。确认不花钱，不发交易。','Only the wallet owner’s Base Account signature can approve. Signing is free and sends no transaction.'):X('还没有确认的 AI 花钱上限。打开启付填写三项后再回到这一页。确认不花钱，不发交易。','AI spending limits are not confirmed. Open Kipurse, enter the three amounts, then come back. Signing spends nothing and sends no transaction.');
      return page(X('批准连接','Approve connection'),`${head}${what}${lim}${warn}${primary}<button class=g id=no>${X('拒绝','Decline')}</button>
<p class=muted id=st>${note}</p><div id=back></div><script type="application/json" id=kp-data>${data}</script><script nonce="${nonce}" src="/oauth/consent.js"></script>`,nonce);}
    if(owner)return page(X('批准连接','Approve connection'),`${head}${what}${lim}${warn}<form method=post action="/oauth/decision"><input type=hidden name=req value="${reqId}"><input type=hidden name=csrf value="${csrf}">
<button class=p name=d value=approve>${X('批准连接','Approve')}</button><button class=g name=d value=deny>${X('拒绝','Decline')}</button></form>`,nonce);
    return page(X('批准连接','Approve connection'),`${head}${what}${lim}${warn}<a class="btn p" href="kipurse://oauth?req=${reqId}">${X('在 iPhone 上用 Kipurse App 批准（Face ID）','Approve in the Kipurse app (Face ID)')}</a>
<p class=muted>${X('或者在已登录 Kipurse 的电脑浏览器里打开本页。批准后这里会自动继续。','We also sent a notification to your iPhone. This page continues by itself once you approve.')}</p><p class=muted id=st>${X('等待你批准…','Waiting for your approval…')}</p>`,nonce,
`setInterval(async()=>{try{const r=await fetch('/oauth/status?req=${reqId}');const j=await r.json();if(j.redirect)location.href=j.redirect;else if(j.status==='expired')document.getElementById('st').textContent=${JSON.stringify(en?'Expired — go back to your AI and connect again':'已过期，请回到 AI 重新连接')};}catch{}},2000);`);}

  /** HTTP router. Returns true if handled. */
  async function handle(req,res,u,{readBody,ip}){const p=u.pathname;
    const json=(code,b,h={})=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*',...h});res.end(JSON.stringify(b));};
    if(req.method==='OPTIONS'&&(p.startsWith('/.well-known/')||p.startsWith('/oauth/')||p==='/mcp'||p==='/sse'||p==='/messages'||p.startsWith('/mcp/'))){res.writeHead(204,{'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'authorization,content-type,mcp-protocol-version,mcp-session-id,x-api-key,kipurse-api-key,accept','access-control-expose-headers':'WWW-Authenticate, Mcp-Session-Id','access-control-max-age':'600'});res.end();return true;}
    if(p==='/.well-known/oauth-protected-resource'||p==='/.well-known/oauth-protected-resource/mcp'){json(200,prm());return true;}
    if(p==='/.well-known/oauth-authorization-server'||p==='/.well-known/oauth-authorization-server/mcp'||p==='/.well-known/openid-configuration'){json(200,asm());return true;}
    if(!p.startsWith('/oauth/'))return false;
    if(limited(ip)){json(429,{error:'slow_down'},{'retry-after':'60'});return true;}
    if(p==='/oauth/register'&&req.method==='POST'){const [c,b]=register(await readBody(req),ipKey(ip));json(c,b);return true;}
    if(p==='/oauth/token'&&req.method==='POST'){const body={...(await readBody(req))};// client_secret_basic clients (e.g. Gemini): client_id in the Basic header; there is no secret to check (public clients)
      const ba=/^Basic\s+(.+)$/i.exec(String(req.headers.authorization??''));if(ba&&!body.client_id){try{body.client_id=decodeURIComponent(Buffer.from(ba[1],'base64').toString().split(':')[0]);}catch{}}
      const [c,b]=token(body);json(c,b);return true;}
    if(p==='/oauth/revoke'&&req.method==='POST'){const [c,b]=revoke(await readBody(req));json(c,b);return true;}
    if(MAIN&&p==='/oauth/consent.js'&&req.method==='GET'&&consentScript){res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(consentScript());return true;}
    if(MAIN&&verifyOwner&&p==='/oauth/owner-decide'&&req.method==='POST'){const b=await readBody(req);const id=String(b.req||'');const pd=O.pending[id];
      if(!pd||pd.status!=='pending'||pd.exp<Date.now()/1000){json(400,{error:'expired',error_description:'请求已过期或已处理，请回到 AI 重新连接'});return true;}
      /* t1275: a deny changes state only with owner proof - the phone session (ownerAuth) or a Base Account signature over declineMessage. Without
         it the browser still gets the access_denied return link (the consent page's Decline keeps working) but the request stays open until it expires,
         so whoever holds a request id can no longer cancel the owner's connection. */
      if(b.approve!==true){let own=false;try{own=!!ownerAuth?.(req);}catch{own=false;}
        if(!own&&b.signature){try{own=!!await verifyOwner(declineMessage(id),String(b.signature));}catch{own=false;}if(!own){json(403,{error:'not_owner',error_description:'确认不是钱包主人的 Base Account'});return true;}}
        if(own){json(200,{redirect:decide(id,false)});return true;}
        json(200,{redirect:denyLink(pd),soft:true});return true;}
      let ok=false;try{ok=await verifyOwner(ownerMessage(id),String(b.signature||''));}catch{ok=false;}
      if(!ok){json(403,{error:'not_owner',error_description:'确认不是钱包主人的 Base Account'});return true;}
      try{json(200,{redirect:decide(id,true)});}catch(e){if(spendError(e)){json(403,{error:e.code,error_description:e.message});return true;}throw e;}return true;}
    if(MAIN&&phoneApprover&&p==='/oauth/first'&&req.method==='POST'){if(bump(firstHits,ip,Number(process.env.KIPURSE_OAUTH_FIRST_PER_MIN??10))){json(429,{error:'slow_down'},{'retry-after':'60'});return true;}   // t1275
const [c,b]=beginFirst(await readBody(req),ipKey(ip));json(c,b);return true;}
    if(MAIN&&phoneApprover&&p==='/oauth/phone-prepare'&&req.method==='POST'){const [c,b]=phonePrepare(await readBody(req));json(c,b);return true;}
    if(MAIN&&phoneApprover&&p==='/oauth/phone-decide'&&req.method==='POST'){const [c,b]=await phoneDecide(await readBody(req));json(c,b);return true;}
    if(p==='/oauth/status'){const r=O.pending[u.searchParams.get('req')||''];
      json(200,!r||r.exp<Date.now()/1000?{status:'expired'}:MAIN&&r.status==='approved'&&r.codeHash&&!O.codes[r.codeHash]?{status:r.codeExp<Date.now()/1000?'expired':'used',redirect:null}:{status:r.status,redirect:r.redirect??null,...(r.status==='pending'&&r.phase?{phase:r.phase}:{})});
      if(r?.redirect&&!MAIN)drop('pending',u.searchParams.get('req'));return true;}
    const nonce=rnd(12);const html=(code,body)=>{res.writeHead(code,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','referrer-policy':'no-referrer',
      'content-security-policy':`default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'${MAIN?" https:; frame-src https://keys.coinbase.com":''}; form-action 'self' https: http://127.0.0.1:* http://localhost:*; frame-ancestors 'none'`});res.end(body);};
    if(p==='/oauth/authorize'&&req.method==='GET'){if(bump(authHits,ip,Number(process.env.KIPURSE_OAUTH_AUTHORIZE_PER_MIN??10))){json(429,{error:'slow_down'},{'retry-after':'60'});return true;}   // t1265: each GET can open a request
      const cidq=u.searchParams.get('client_id')||'';const cr=/^https:\/\//i.test(cidq)?await resolveCimd(cidq,ipKey(ip)):null;   // t1613 CIMD
      const r=cr?.err?{err:cr.err}:startAuthorize(u.searchParams,ipKey(ip));
      if(r.err){const en=(()=>{const q=new URL(req.url,'http://x').searchParams.get('lang');return q==='zh'||q==='en'?q==='en':!/^\s*zh/i.test(String(req.headers['accept-language']??''));})();const tt=en?'Can’t connect':'无法连接';html(400,page(tt,`<div class=mk>K</div><div class=t>${tt}</div><p class=s>${esc(en?errEn(r.err):r.err)}</p><p class=muted>${en?'Go back to your AI app and start the connection again.':'请回到 AI 应用重新连接。'}</p>`,nonce));return true;}
      if(r.redirect){res.writeHead(302,{location:r.redirect});res.end();return true;}
      if(r.used){const en=(()=>{const q=new URL(req.url,'http://x').searchParams.get('lang');return q==='zh'||q==='en'?q==='en':!/^\s*zh/i.test(String(req.headers['accept-language']??''));})();html(200,page(en?'Already connected':'已经连接',`<div class=mk>K</div><div class=t>${en?'Already connected':'这个连接已经完成'}</div><p class=s>${en?'Go back to '+esc(r.client.name)+'. To connect again, start over in your AI.':'请回到 '+esc(r.client.name)+'。如需重新连接，请在 AI 里重新开始。'}</p>`,nonce));return true;}
      if(r.done){const en=(()=>{const q=new URL(req.url,'http://x').searchParams.get('lang');return q==='zh'||q==='en'?q==='en':!/^\s*zh/i.test(String(req.headers['accept-language']??''));})();html(200,page(en?'Approved':'已批准',`<div class=mk>K</div><div class=t>${en?'Approved':'已批准'}</div><p class=s>${en?'Tap the button to finish connecting.':'点下面的按钮回到 AI 完成连接。'}</p><a class="btn p" id=back href="${esc(r.done)}">${en?'Return to '+esc(r.client.name)+' to finish':'返回 '+esc(r.client.name)+' 完成连接'}</a>`,nonce));return true;}
      if(O.pending[r.req]){O.pending[r.req].origin=/iPhone|iPad|iPod|Android/i.test(String(req.headers['user-agent']??''))?'phone':'computer';save();}
      const own=ownerSession(req);const en=(()=>{const q=new URL(req.url,'http://x').searchParams.get('lang');return q==='zh'||q==='en'?q==='en':!/^\s*zh/i.test(String(req.headers['accept-language']??''));})();html(200,consentHtml(r.req,r.client,{owner:!!own,csrf:own?.csrf,nonce,en}));return true;}
    if(p==='/oauth/decision'&&req.method==='POST'){const b=await readBody(req);const own=ownerSession(req);
      const en=(()=>{const q=new URL(req.url,'http://x').searchParams.get('lang');return q==='zh'||q==='en'?q==='en':!/^\s*zh/i.test(String(req.headers['accept-language']??''));})();if(!own||!b.csrf||b.csrf!==own.csrf){html(403,page(en?'Sign-in needed':'需要登录',en?`<div class=t>The wallet owner must sign in</div><p class=s>Use a browser signed in to Kipurse, or approve in the Kipurse app.</p>`:`<div class=t>需要主人登录</div><p class=s>请在已登录 Kipurse 的浏览器里操作，或用 Kipurse App 批准。</p>`,nonce));return true;}
      try{const to=decide(String(b.req||''),b.d==='approve');res.writeHead(303,{location:to});res.end();}catch(e){if(spendError(e)){html(403,page(en?'Not confirmed':'还不能批准',`<div class=t>${esc(e.message)}</div>`,nonce));return true;}html(400,page(en?'Expired':'已过期',`<div class=t>${esc(en?'The request has expired or was already handled. Go back to your AI and connect again.':e.message)}</div>`,nonce));}return true;}
    json(404,{error:'not_found'});return true;}

  // account deletion: drop every client registration, pending request, code and token
  function revokeAll(){for(const t of ['clients','pending','codes','tokens'])for(const k of Object.keys(O[t]))drop(t,k);save();}
  function rebind(o){O=o;}
  const clientCount=()=>Object.keys(O.clients).length;
  return {resolveCimd,phonePrepare,phoneDecide,ownerMessage,revokeAll,rebind,clientCount,gc,handle,challenge,agentForAccess,accessStatus,revokeAgent,decide,pendingList,mapClient,prm,asm};
}
