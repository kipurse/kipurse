// SPDX-License-Identifier: AGPL-3.0-only
// t1407 (decision 192): "your state changed, refresh" silent pushes, so the app can poll slowly (30 s) and still show changes at once.
// After a successful write for a wallet (AI payment, approval, limits, pause ...) the wallet's phones get ONE silent push
// (push.sync: apns-push-type background, kp.kind = 'sync', no amount / name / address), at most one per wallet every minGapMs.
// A change inside the gap is not lost: one trailing push goes out when the gap ends. If push.sync does not exist (push module
// without silent-push support) or push is off, nothing is sent and the app's slow polling is the fallback.
// Holds no secrets; keeps only lowercase wallet -> last send time in memory (pruned).
const lc=w=>String(w).toLowerCase();
export function createSyncNotifier({push,tokensFor,minGapMs=30000,now=()=>Date.now(),setTimer=(f,ms)=>{const h=setTimeout(f,ms);h.unref?.();return h;},clearTimer=h=>clearTimeout(h),log=()=>{},maxTracked=10000}={}){
  const last=new Map(),trailing=new Map();
  const supported=()=>!!(push&&push.enabled!==false&&typeof push.sync==='function');
  function fire(w){last.set(w,now());try{Promise.resolve(push.sync(tokensFor(w))).catch(()=>{});}catch{}}
  function prune(){if(last.size<=maxTracked)return;const cut=now()-10*minGapMs;for(const [w,t] of last)if(t<cut&&!trailing.has(w))last.delete(w);}
  /** Call after a successful write for `wallet`. Returns what happened (for tests / logs). */
  function changed(wallet){if(!wallet||!supported())return {sent:false,reason:'unsupported'};const w=lc(wallet),t=now(),l=last.get(w);
    if(l===undefined||t-l>=minGapMs){fire(w);prune();return {sent:true};}
    if(!trailing.has(w))trailing.set(w,setTimer(()=>{trailing.delete(w);fire(w);},l+minGapMs-t));
    return {sent:false,reason:'coalesced'};}
  /** Erase / shutdown: forget a wallet (or everything) and cancel pending trailing pushes. */
  function forget(wallet){const ws=wallet?[lc(wallet)]:[...new Set([...last.keys(),...trailing.keys()])];
    for(const w of ws){const h=trailing.get(w);if(h)clearTimer(h);trailing.delete(w);last.delete(w);}return {ok:true};}
  return {changed,forget,supported,_state:()=>({tracked:last.size,trailing:trailing.size})};}

/** Which router writes count as "the wallet's state may have changed". Reads (GET/HEAD/OPTIONS), failures and a few housekeeping
 *  routes (the phone registering its own push token, OAuth token exchange, discovery) do not. */
export function isStateWrite(method,path,status,changed){
  if(changed===false)return false;   // t1408c (review MEDIUM): the tenant says nothing changed (session challenge, read-only agent call, redirect)
  if(!/^(POST|PUT|PATCH|DELETE)$/.test(String(method)))return false;
  if(!(status>=200&&status<400))return false;
  return !/^\/(phone\/push\/register|oauth\/(token|revoke|register)|\.well-known\/)/.test(String(path));}
