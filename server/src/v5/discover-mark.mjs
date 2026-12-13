// SPDX-License-Identifier: AGPL-3.0-only
// t1654 (decision 353, SPEC v5.3 #6): the Discover "recommended" marker on the owner's new-payee approval card.
// DISPLAY ONLY: it never changes limits, trust, Face ID, the signed card text or any digest (it is not part of the items).
// recommended = the request's https host is a bundled-catalog merchant that is ACTIVE (Kipurse paid and accepted it) and not hidden.
// Everything else (no host, unknown host, coming_soon, hidden, any error) = "not listed" - fail closed, never "recommended".
export const DISCOVER_LABELS=Object.freeze({
  recommended:Object.freeze({zh:'✓ 启付推荐（已验收）',en:'✓ Kipurse recommended (verified)'}),
  unlisted:Object.freeze({zh:'未收录：启付没有验收过这个商家',en:'Not listed: Kipurse has not verified this merchant'})});
export function discoverMark(recommended){const r=recommended===true;return {discover_recommended:r,label:r?DISCOVER_LABELS.recommended:DISCOVER_LABELS.unlisted};}
const HOST_RE=/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** the https host of a URL / origin / bare host string, or null */
export function hostOf(v){if(typeof v!=='string'||!v)return null;let h=null;
  try{if(v.includes('://')){const u=new URL(v);if(u.protocol!=='https:')return null;h=u.hostname;}else h=v;}catch{return null;}
  h=String(h).trim().toLowerCase().replace(/\.$/,'');return HOST_RE.test(h)?h:null;}
/** host of the AI request behind an owner ask (the exact spec the server re-executes) */
export function askHost(spec){const a=spec?.args??{};
  for(const v of [a.url,a.request?.url,a.resource?.url,a.payment?.resource?.url,a.origin,a.order?.origin,a.order?.host]){const h=hostOf(v);if(h)return h;}return null;}
/** marker factory: recommendedFor(host) from the bundled catalog, askGet(id) -> owner ask record (or null) */
export function createDiscoverMarker({recommendedFor,askGet=()=>null}){
  return function markProposal({id,items}){
    if(!Array.isArray(items)||items.length!==1||items[0]?.kind!=='one_off')return null;   // only new-payee / one-off cards
    let host=null;try{const i=items[0];if(i.oneOff?.ask){const a=askGet(id);host=askHost(a?.spec);}else host=hostOf(i.oneOff?.host)??hostOf(i.hosts?.[0]);}catch{host=null;}
    let rec=false;if(host){try{rec=recommendedFor(host)===true;}catch{rec=false;}}
    return {...discoverMark(rec),host:rec?host:null};};}

