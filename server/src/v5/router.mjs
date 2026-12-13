// SPDX-License-Identifier: AGPL-3.0-only
// MULTI-USER ROUTER (open core). Every public request is pinned to exactly ONE wallet before any handler runs, and a credential
// that belongs to another wallet is refused (resolveTenant). Global, wallet-less endpoints: wallet discovery (/phone/find) and new-user
// setup (/onboard/new). Operator code only passes parameters (rate limits, cache size); it cannot change these rules.
import {randomBytes} from 'node:crypto';import {handleQuoteHttp} from './discover-bundled.mjs';import {resolveTenant,sha256,followMoved} from './tenancy.mjs';import {kvKey,rlHash} from './store.mjs';import {approverHint} from './phone-signer.mjs';import {createSanctions} from './sanctions.mjs';import {refuseIfSandboxNoMainnet} from './sandbox-lock.mjs';import {handleCatalogHttp} from './discover-catalog.mjs';
export const FIND_MSG=n=>'Kipurse find wallet v1\nnonce:'+n;
const HEX=/^(0x)?[0-9a-fA-F]{1,64}$/,NONCE=/^[0-9a-f]{48}$/;
/** t796 M2: write limits per client (salted IP hash) + global caps; every counter lives in the KV with a TTL = its window. */
export const WRITE_LIMITS=[
  {name:'signin-start',re:/^\/signin\/start$/,per:6,global:300,windowMs:600e3},
  {name:'signin-step',re:/^\/signin\/(verify|message|prove)$/,per:40,global:3000,windowMs:600e3},
  {name:'session-challenge',re:/\/phone\/session\/challenge$/,per:20,global:2000,windowMs:60e3},
  // t991: /owner/withdraw/confirm is a read-only status poll (the page asks every 3 s for up to 2 min after sending); it has its own budget so a
  // withdrawal that already succeeded on chain is never reported as failed because the poll ran out of the 10-per-10-min write budget.
  {name:'owner-poll',re:/\/owner\/withdraw\/confirm$/,per:120,global:6000,windowMs:600e3,perWallet:true},
  {name:'owner-anon',re:/\/(owner\/withdraw\/(prepare|quote|plan|submitted)|phone\/revoke(\/plan|\/confirm)?|owner\/limits\/(prepare|confirm|fee|submitted))$/,per:10,global:600,windowMs:600e3,perWallet:true},
  {name:'find',re:/^\/phone\/find(\/challenge)?$/,per:20,global:2000,windowMs:60e3},
  {name:'any-write',re:/./,per:120,global:20000,windowMs:60e3}];
/** t796: IPv6 clients are bucketed by /64 (one subscriber); IPv4 by address. The global cap is the backstop against address rotation. */
export const ipBucket=ip=>{const s=String(ip).toLowerCase().replace(/^::ffff:/,'');if(!s.includes(':'))return s;const [h,t='']=s.split('::');const hg=h?h.split(':'):[],tg=t?t.split(':'):[];const g=[...hg,...Array(Math.max(0,8-hg.length-tg.length)).fill('0'),...tg];return g.slice(0,4).map(x=>x.replace(/^0+(?=.)/,'')).join(':')+'::/64';};
export const ipKey=ip=>rlHash('kp-rl',ipBucket(ip));/* t1275: salted HMAC, see store.mjs rlHash */   // t1265: also the per-IP request limiter key (raw IPs never become KV keys)
/** t1512 H1 (decision 223): a request already refused for its own IP no longer counts toward the shared (global) budget, so one IP cannot use up
 *  everyone's budget; the owner routes (perWallet) share a budget per wallet (/t/0x… prefix; none = the main wallet), so hammering one
 *  wallet's owner routes never locks another wallet's. Per-IP limits are unchanged. */
const walletOf=path=>(/^\/t\/(0x[0-9a-fA-F]{40})(?=\/)/.exec(String(path))?.[1]??'main').toLowerCase();
/* t1512 r3 (grok #63): no total backstop across wallets (one /48 could fill it and lock every real wallet); instead every made-up / unregistered
   /t/0x… prefix shares ONE 'unknown' bucket, while registered wallets and the main wallet only ever use their own. `known` = is this wallet registered. */
export function writeLimited(kv,path,ip,{known=null}={}){for(const L of WRITE_LIMITS){if(!L.re.test(path))continue;const n=kv.incr(kvKey('rl',null,'w:'+L.name+':'+ipKey(ip)),L.windowMs);if(n>L.per)return L.name;
  let b='';if(L.perWallet){const w=walletOf(path);b=':'+(w==='main'||!known||known(w)?w:'unknown');}
  const g=kv.incr(kvKey('rl',null,'w*:'+L.name+b),L.windowMs);if(g>L.global)return L.name;}return null;}
const bodyOrEmpty=async r=>{let raw;try{raw=await readRaw(r);}catch(e){if(e?.status===413)throw e;return {};}try{return JSON.parse(raw||'{}');}catch{return {};}};
/** t1275: read a body counting BYTES (a streamed body with no content-length gets the same cap); null when over max. */
export const readCapped=async(req,max=65536)=>{const bs=[];let n=0;for await(const c of req){const b=Buffer.isBuffer(c)?c:Buffer.from(String(c));n+=b.length;if(n>max)return null;bs.push(b);}return Buffer.concat(bs).toString('utf8');};
export const readRaw=async(req,max=65536)=>{if(req.__raw!==undefined)return req.__raw;let b='';for await(const c of req){b+=c;if(b.length>max)throw Object.assign(Error('too_large'),{status:413});}req.__raw=b;return b;};
/** Bounded LRU of per-wallet runtimes. load(rec) builds one; close() is called on eviction. Concurrent first loads share one promise. */
export function createTenantCache({reg,load,max=500}){const T=new Map();
  async function get(w){const k=String(w).toLowerCase();let t=T.get(k);if(t){T.delete(k);T.set(k,t);return t;}
    const rec=reg.get(w);if(!rec||rec.retired)return null;t=load(rec);/* t1265 (decision 120): a retired (moved-away) wallet is never built or served */T.set(k,t);try{t=await t;T.set(k,t);}catch(e){T.delete(k);throw e;}
    while(T.size>max){const [ok,ov]=T.entries().next().value;T.delete(ok);try{(await ov).close();}catch{}}return t;}
  return {get,size:()=>T.size,values:()=>T.values(),drop:async w=>{const k=String(w).toLowerCase(),t=T.get(k);T.delete(k);try{(await t)?.close();}catch{}}};}
/** Per-wallet pool of ready MCP servers (one per agent identity). Building the tool set is the expensive part of an MCP request.
 *  A server object is used by ONE request at a time and is bound to one wallet + one agent id, so pooling cannot mix users. */
export function createMcpPool({create,maxIdle=4}){const idle=new Map();let made=0,reused=0;
  return {acquire(agentId){const s=idle.get(agentId)?.pop();if(s){reused++;return s;}made++;return create(agentId);},
    async release(agentId,s){try{await s.close();}catch{return;}const q=idle.get(agentId)??[];if(q.length<maxIdle){q.push(s);idle.set(agentId,q);}},
    stats:()=>({made,reused,idle:[...idle.values()].reduce((a,l)=>a+l.length,0)}),clear:()=>idle.clear()};}
/** The public request handler. deps: reg, index, kv, obs, tenants (createTenantCache), legacy(), env, verifyP256, onboardNew, rl:{ip,tenant}. */
export function createAgentRouter({reg,index,kv,obs,tenants,legacy=()=>null,env={},verifyP256,onboardNew,signin,deposit=null,deployV53=null,deployV54=null,migrateV54=null,signV55=null,rl,sanctions=null,onWrite=null/* t1407 decision 192: (wallet,method,path,status) after a tenant request finishes */,moveExecPub=null,discover=null/* t1633 decision 347: V1.1 signed Discover catalog store */,quotes=null/* t1661 decision 357: bundled-catalog live quote cache */}){
  /* t1268: live + bundled sanctions list dates for the local monitor. Dates and counts only (no addresses). */
  let SAN=null;const sanctionsInfo=sanctions??(()=>{try{const i=(SAN??=createSanctions({pub:null,oracle:null})).info();return {snapshotDate:i.snapshotDate??null,count:i.count??null,liveDate:i.liveDate??null,liveFetchedAt:i.liveFetchedAt??null,liveCount:i.liveCount??null};}catch{return null;}});
  const j=(res,c,o,h={})=>{res.writeHead(c,{'content-type':'application/json','cache-control':'no-store',...h});res.end(JSON.stringify(o));};
  return async function route(req,res){let u;try{u=new URL(req.url,'http://x');}catch{return j(res,400,{error:'bad_url'});}
    // RFC 8414 / RFC 9728 path-inserted discovery for per-wallet issuers (Claude, Grok Bot, Muse...):
    // /.well-known/<kind>/t/<wallet>[/mcp] -> /t/<wallet>/.well-known/oauth-*; openid-configuration answers with the OAuth AS metadata.
    {const m=/^\/\.well-known\/(oauth-authorization-server|oauth-protected-resource|openid-configuration)(\/t\/0x[0-9a-fA-F]{40})(\/.*)?$/.exec(u.pathname);

      let kind=null,pre=null;if(m){kind=m[1];pre=m[2];}else{const n=/^(\/t\/0x[0-9a-fA-F]{40})\/\.well-known\/openid-configuration$/.exec(u.pathname);if(n){kind='openid-configuration';pre=n[1];}}
      if(kind&&req.method==='GET'){const k=kind==='openid-configuration'?'oauth-authorization-server':kind;u=new URL(pre+'/.well-known/'+k+u.search,'http://x');req.url=u.pathname+u.search;}}
    const J=(c,o,h)=>j(res,c,o,h);
    if(u.pathname==='/healthz'&&req.method==='GET'&&!req.headers['cf-connecting-ip'])return J(200,{ok:true,tenants:reg.count(),loaded:tenants.size(),sanctions:sanctionsInfo()});   // t1268: local only; the monitor (no access to the data dir) reads the live list date here
    // decision 261: local-only (no cf-connecting-ip, like /healthz), GET only: PUBLIC addresses only (predicted new v5.5s wallet + its server executor address)
    if(u.pathname==='/local/move-v55s-executor'&&req.method==='GET'&&!req.headers['cf-connecting-ip']){const v=moveExecPub?.()??null;return v?J(200,{newWallet:v.newWallet,executor:v.executor}):J(404,{error:'not_prepared'});}
    if(u.pathname==='/metrics'&&req.method==='GET'&&!req.headers['cf-connecting-ip']){res.writeHead(200,{'content-type':'text/plain; version=0.0.4'});return res.end(obs.metrics()+`kipurse_tenants ${reg.count()}\nkipurse_tenants_loaded ${tenants.size()}\n`);}
    const locked=refuseIfSandboxNoMainnet(u.pathname,env);if(locked)return J(locked[0],locked[1]);
    if(u.pathname.length>512||String(req.headers.authorization??'').length>4096)return J(414,{error:'too_long'});
    /* t1633 (decision 347): public read-only signed Discover catalog, wallet-less; only VERIFIED bytes, else 503 catalog_unavailable */
    if(u.pathname==='/discover/catalog.v1.json'&&await handleCatalogHttp(req,res,u,discover))return;
    const ip=String(req.headers['cf-connecting-ip']??req.socket?.remoteAddress??'');
    if(rl.ip.hit('ip',ipKey(ip)))return J(429,{error:'rate_limited'},{'retry-after':'30'});
    /* t1661 (decision 357): App live quote, after the per-IP limiter; only the fixed catalog domain + path, id is the only input */
    if(u.pathname.startsWith('/discover/quote/')&&await handleQuoteHttp(req,res,u,quotes))return;
    if(req.method==='POST'){const big=(deployV53&&u.pathname==='/deploy-v53/paymaster')||(deployV54&&u.pathname==='/deploy-v54/paymaster')||(migrateV54&&u.pathname==='/migrate-v54/paymaster')||(signV55&&u.pathname==='/v55/paymaster');   // t1214: V5.4 deploy (~25 KB init code) / migration (approver init code)   // t1187: the deploy op carries ~46 KB of init code
      if(!big&&Number(req.headers['content-length']??0)>65536)return J(413,{error:'too_large'});if(big&&Number(req.headers['content-length']??0)>196608)return J(413,{error:'too_large'});
      const local=!req.headers['cf-connecting-ip']&&/^(127\.|::1$|::ffff:127\.)/.test(String(req.socket?.remoteAddress??''));const lim=local?null:writeLimited(kv,u.pathname,ip,{known:w=>{try{return !!reg.get(w);}catch{return false;}}});   // local ops/tests bypass; public traffic always arrives via the tunnel with cf-connecting-ip
      if(lim){obs?.log?.('write_limited',{name:lim});return J(429,{error:'rate_limited'},{'retry-after':'60'});}}
    try{
      if(u.pathname==='/phone/find/challenge'&&req.method==='POST'){const n=randomBytes(24).toString('hex');kv.put(kvKey('find',null,n),1,120000);return J(200,{nonce:n,message:FIND_MSG(n),digest:'0x'+sha256(FIND_MSG(n))});}
      if(u.pathname==='/phone/find'&&req.method==='POST'){let b;try{b=JSON.parse(await readRaw(req)||'{}');}catch{return J(400,{error:'bad_json'});}
        const n=String(b?.nonce??'');if(!NONCE.test(n)||!['x','y','r','s'].every(k=>HEX.test(String(b[k]??''))))return J(400,{error:'bad_request'});
        if(!kv.take(kvKey('find',null,n)))return J(400,{error:'bad_nonce'});
        let ok=false;try{ok=await verifyP256({x:String(b.x),y:String(b.y)},'0x'+sha256(FIND_MSG(n)),String(b.r),String(b.s));}catch{}if(!ok)return J(401,{error:'bad_signature'});
        const w0=index.get('phone',String(b.x));const w=w0&&followMoved(w0,a=>reg.get(a));const t=w&&await tenants.get(w);const a=t?.PH.active();   // t1265: an index entry left on a retired wallet leads to the wallet it moved to
        if(!a||BigInt(a.x)!==BigInt(b.x)||BigInt(a.y)!==BigInt(b.y))return J(404,{error:'no_wallet'});return J(200,{wallet:t.wallet,owner:t.rec.owner,path:t.rec.publicPath??'',...approverHint(a)});}   // t1268: seat / approver for the app's on-chain check (WalletVerify)
      if(deposit&&(u.pathname==='/deposit'||u.pathname==='/deposit.js')){if(await deposit.handle(req,res,u))return;}
      if(deployV53&&(u.pathname==='/deploy-v53'||u.pathname==='/deploy-v53.js'||u.pathname.startsWith('/deploy-v53/'))){if(await deployV53.handle(req,res,u))return;}   // t1187 one-time V5.3 deploy page
      if(deployV54&&(u.pathname==='/deploy-v54'||u.pathname==='/deploy-v54.js'||u.pathname.startsWith('/deploy-v54/'))){if(await deployV54.handle(req,res,u))return;}   // t1214 one-time V5.4 deploy page (flag KIPURSE_DEPLOY_V54, default off)
      if(migrateV54&&(u.pathname==='/migrate-v54'||u.pathname==='/migrate-v54.js'||u.pathname.startsWith('/migrate-v54/'))){if(await migrateV54.handle(req,res,u))return;}   // t1214 owner wallet switch to V5.4 (flag KIPURSE_MIGRATE_V54, default off)
      if(signV55&&(u.pathname==='/v55'||u.pathname==='/v55.js'||u.pathname.startsWith('/v55/'))){if(await signV55.handle(req,res,u))return;}   // t1250 V5.5 deploy / move pages (flag KIPURSE_V55, default off)
      if(u.pathname==='/signin/email'||u.pathname.startsWith('/signin/email/'))return J(404,{error:'not_found'});   // t1526-r10 (Claude #105): the reviewer email sign-in is gone (t1528); answer 404 here so these requests never reach the owner tenant or its rate limit
      if(signin&&(u.pathname==='/signin'||u.pathname==='/signin.js'||u.pathname.startsWith('/signin/'))){if(await signin.handle(req,res,u,{readBody:bodyOrEmpty}))return;}
      if(onboardNew&&u.pathname.startsWith('/onboard/new')){if(await onboardNew.handle(req,res,u,{readBody:bodyOrEmpty}))return;}
      if(onboardNew&&u.pathname==='/onboard/confirm'&&req.method==='POST'){let b={};try{b=JSON.parse(await readRaw(req)||'{}');}catch{}if(onboardNew.has(String(b.id??'')))return J(200,await onboardNew.confirm(String(b.id)));}
      // OAuth token exchange / revoke (RFC 7009) carry no bearer: find the wallet by the (hashed) code / refresh token.
      let hdr=req.headers;if((u.pathname==='/oauth/token'||u.pathname==='/oauth/revoke')&&req.method==='POST'){const raw=await readRaw(req);let o={};try{o=raw.trim().startsWith('{')?JSON.parse(raw):Object.fromEntries(new URLSearchParams(raw));}catch{}
        const k=u.pathname==='/oauth/revoke'?o?.token:(o?.code??o?.refresh_token);const w=k&&index.get('oauth',sha256(String(k)));if(w&&!/^\/t\//.test(u.pathname))hdr={...req.headers,'x-kipurse-wallet':w};}
      // root /oauth/status|decision?req=… (consent page polls with a root-relative URL): the wallet that holds that pending request
      if(/^\/oauth\/(status|decision|phone-prepare|phone-decide|owner-decide)$/.test(u.pathname)&&!hdr['x-kipurse-wallet']){const q=String(u.searchParams.get('req')??u.searchParams.get('id')??'');const w=q&&index.get('oauth',q);if(w)hdr={...hdr,'x-kipurse-wallet':w};}
      if(u.pathname==='/oauth/authorize'){const rm=/\/t\/(0x[0-9a-fA-F]{40})(\/|$)/.exec(String(u.searchParams.get('resource')??''));
        if(rm){const nw=String(reg.get(rm[1])?.retired?followMoved(rm[1],a=>reg.get(a)):rm[1]).toLowerCase();u.searchParams.set('resource',String(u.searchParams.get('resource')).replace(rm[1],nw));rm[1]=nw;req.url=u.pathname+u.search;}   // t1251: retired wallet -> the one it moved to
        const w=rm?rm[1]:index.get('oauth',String(u.searchParams.get('client_id')??''));if(w)hdr={...hdr,'x-kipurse-wallet':w};}
      const r=resolveTenant({url:u,headers:hdr,reg,index,allowSingleDefault:env.KIPURSE_SINGLE_DEFAULT!=='0',defaultWallet:legacy()});
      if(r.error)return J(r.status,{error:r.error});if(rl.tenant.hit('tenant',String(r.wallet).toLowerCase()))return J(429,{error:'rate_limited'},{'retry-after':'30'});
      const t=await tenants.get(r.wallet);if(!t)return J(404,{error:'unknown_wallet'});
      // DCR done on another URL (root /oauth/register lands in the legacy wallet): copy that client registration into this wallet.
      if(/^\/oauth\/authorize$/.test(r.path)&&req.method==='GET'){const cid=String(u.searchParams.get('client_id')??'');const C=t.S?.oauth?.clients;
        /* t1265: only between wallets of the SAME owner (a client registered on one owner's wallet is never copied into a stranger's), and the
           client id's index entry stays with the wallet that registered it (reindex uses index.claim, which never takes over a taken key). */
        if(cid&&C&&!C[cid]){const ow=index.get('oauth',cid);if(ow&&String(ow).toLowerCase()!==String(r.wallet).toLowerCase()){const so=reg.get(ow)?.owner,to=reg.get(r.wallet)?.owner??t.rec?.owner;
          if(so&&to&&String(so).toLowerCase()===String(to).toLowerCase()){const src=await tenants.get(ow);const c=src?.S?.oauth?.clients?.[cid];
          if(c){C[cid]={...c,adoptedFrom:true};try{t.saveState?.();}catch{}try{t.reindex();}catch{}obs?.log?.('oauth_client_adopted',{});}}else obs?.log?.('oauth_client_adopt_refused',{reason:'other_owner'});}}}const u2=new URL(r.path+u.search,'http://x');
      if(r.via==='prefix'&&req.method==='GET'&&!/^\/(mcp|v1\/)/.test(r.path))res.setHeader('set-cookie',`kpt=${String(r.wallet).toLowerCase()}; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`);
      res.on('finish',()=>{if((/^\/(oauth|phone\/enroll|onboard|\.well-known)/.test(r.path)&&req.method==='POST')||r.path==='/oauth/authorize')try{t.reindex();}catch{}});
      /* t1408c: pass whether the wallet's data really changed (tenant changeMark before vs after), so read-only or anonymous POSTs send no silent push */
      const mark0=typeof t.changeMark==='function'?t.changeMark():undefined;
      if(onWrite)res.on('finish',()=>{try{onWrite(r.wallet,req.method,r.path,res.statusCode,mark0===undefined?undefined:t.changeMark()!==mark0);}catch{}});
      await t.handle(req,res,u2,J);
    }catch(e){obs?.log?.('route_error',{code:e?.status??500});try{if(!res.headersSent)J(e?.status??500,{error:e?.status===413?'too_large':'error'});}catch{}}};}
