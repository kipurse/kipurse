// SPDX-License-Identifier: AGPL-3.0-only
// RPC provider list with fallback + a small read cache. Config: an array, or a comma-separated string (KIPURSE_RPC_URLS).
import {http,fallback,RpcRequestError} from 'viem';
export function rpcUrls(v){return (Array.isArray(v)?v:String(v??'').split(',')).map(s=>String(s).trim()).filter(Boolean);}
export function rpcTransport(v,{timeout=60000,retryCount=3,breakerMs=Number(process.env.KIPURSE_RPC_BREAKER_MS??600000),now=()=>Date.now()}={}){const u=rpcUrls(v);if(!u.length)throw Error('no RPC URL configured');
  return u.length===1?counted(http(u[0],{timeout,retryCount}),'primary',null):fallback(u.map((x,i)=>counted(http(x,{timeout,retryCount:1}),i?'fallback':'primary',i?{url:x,breakerMs,now}:null)),{rank:false,retryCount});}
/* t1585 decision 293 (KIP-52): (1) RPC read counter for /metrics: per endpoint ROLE (primary | fallback, never a URL) and result ok | error | skipped.
   (2) Breaker on FALLBACK endpoints only: one that answered rate_limited is skipped for breakerMs (default 10 min; prod: mainnet.base.org's
   per-IP quota was exhausted, so every fallback attempt was a wasted call that also hid the first error). The primary is never skipped. */
const RPC_COUNTS=new Map();const BREAKER=new Map();let PRIMARY_ERR={code:null,at:0};   // module-wide: shared by every client built from the same URL
const bump=(ep,r)=>{const k=`ep="${ep}",result="${r}"`;RPC_COUNTS.set(k,(RPC_COUNTS.get(k)??0)+1);};
export function rpcMetricsText(){return [...RPC_COUNTS.entries()].map(([k,v])=>`kipurse_rpc_requests_total{${k}} ${v}`);}
export function rpcBreakerOpen(url,now=Date.now()){return (BREAKER.get(url)??0)>now;}
/** Claude #187 (non-blocking): the primary endpoint's own errCode if it failed within the last withinMs (a fallback/breaker error hides it). Approximate: process-wide, the most recent primary failure. */
export function rpcRecentPrimaryErrCode(withinMs=10000,now=Date.now()){return PRIMARY_ERR.code&&now-PRIMARY_ERR.at<=withinMs?PRIMARY_ERR.code:null;}
export function _rpcResetForTests(){RPC_COUNTS.clear();BREAKER.clear();PRIMARY_ERR={code:null,at:0};}
function counted(t,ep,brk){return opts=>{const inner=t(opts);return {...inner,request:async args=>{
    if(brk&&(BREAKER.get(brk.url)??0)>brk.now()){bump(ep,'skipped');throw new RpcRequestError({body:{method:args?.method},error:{code:-32090,message:'endpoint skipped: rate limited recently'},url:'breaker'});/* a viem RPC error like the endpoint's own -32011: not retried, maps to rate_limited */}
    try{const r=await inner.request(args);bump(ep,'ok');return r;}
    catch(e){bump(ep,'error');if(ep==='primary')PRIMARY_ERR={code:rpcErrCode(e),at:Date.now()};if(brk&&brk.breakerMs>0&&rpcErrCode(e)==='rate_limited')BREAKER.set(brk.url,brk.now()+brk.breakerMs);throw e;}}};};}
/** TTL cache for chain reads that are safe to be a few seconds stale (balances for display, block time). Never for signing decisions. */
export function createReadCache({ttlMs=5000,max=10000,now=()=>Date.now()}={}){const m=new Map();
  return async(key,fn)=>{const h=m.get(key);if(h&&h.exp>now())return h.v;const v=await fn();if(m.size>=max)m.delete(m.keys().next().value);m.set(key,{v,exp:now()+ttlMs});return v;};}
/** t1584 decision 290 (3)e: a log-safe ENUM for an RPC failure (walks the cause chain); never a message, URL or address:
 *  rate_limited (HTTP 429, JSON-RPC -32005 / -32011 / -32090) | bad_params (-32602, e.g. a range past a lagging node's head) | rpc_error (other JSON-RPC code)
 *  | timeout | http_error (other HTTP status) | other. Must stay within obs.mjs ERR_CODES. */
export function rpcErrCode(e){let c=e,code=null,status=null,to=false;for(let i=0;c&&i<10;i++,c=c.cause){
    if(c.name==='TimeoutError'||c.name==='AbortError')to=true;if(code==null&&Number.isInteger(c.code))code=c.code;if(status==null&&Number.isInteger(c.status))status=c.status;}
  if(status===429||[-32005,-32011,-32090].includes(code))return 'rate_limited';if(code===-32602)return 'bad_params';if(code!=null)return 'rpc_error';
  if(to)return 'timeout';if(status!=null)return 'http_error';return 'other';}
