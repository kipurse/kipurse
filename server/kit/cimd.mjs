// SPDX-License-Identifier: AGPL-3.0-only
// OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document; MCP authorization spec 2025-11-25).
// A client's client_id is an https URL; the authorization server fetches the JSON document at that URL. The URL is attacker-chosen
// input, so every step here fails closed: strict URL shape, DNS result must be public, the socket can only connect to the vetted IP
// (custom lookup + a check of the connected peer), no redirects, short timeout, small body, JSON only.
import dns from 'node:dns';import https from 'node:https';import net from 'node:net';

export const CIMD_MAX_BYTES=16384,CIMD_TIMEOUT_MS=5000,CIMD_TTL_MIN_S=300,CIMD_TTL_MAX_S=3600,CIMD_TTL_DEFAULT_S=600;

/* ---------- IP classification (allow-list for IPv6, deny-list of reserved blocks for IPv4) ---------- */
const v4=ip=>{const p=String(ip).split('.');if(p.length!==4||!p.every(x=>/^\d{1,3}$/.test(x)))return null;const n=p.map(Number);return n.every(x=>x<=255)?n:null;};
export function isPublicIPv4(ip){const a=v4(ip);if(!a)return false;const [b0,b1,b2]=a;
  if(b0===0||b0===10||b0===127)return false;                       // this-network, private, loopback
  if(b0===100&&b1>=64&&b1<=127)return false;                       // CGNAT 100.64/10
  if(b0===169&&b1===254)return false;                              // link-local (cloud metadata)
  if(b0===172&&b1>=16&&b1<=31)return false;
  if(b0===192&&b1===168)return false;
  if(b0===192&&b1===0&&(b2===0||b2===2))return false;              // IETF protocol assignments, TEST-NET-1
  if(b0===192&&b1===88&&b2===99)return false;                      // 6to4 relay anycast
  if(b0===198&&(b1===18||b1===19))return false;                    // benchmarking
  if(b0===198&&b1===51&&b2===100)return false;                     // TEST-NET-2
  if(b0===203&&b1===0&&b2===113)return false;                      // TEST-NET-3
  if(b0>=224)return false;                                         // multicast, reserved, broadcast
  return true;}
function parseV6(ip){let s=String(ip).toLowerCase();if(s.includes('%'))return null;if(!net.isIPv6(s))return null;
  let tail=null;const m=/^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);if(m){const a=v4(m[2]);if(!a)return null;tail=[(a[0]<<8)|a[1],(a[2]<<8)|a[3]];s=m[1]+'0:0';}
  const dbl=s.split('::');if(dbl.length>2)return null;const head=dbl[0]?dbl[0].split(':'):[],rest=dbl.length===2&&dbl[1]?dbl[1].split(':'):[];
  const fill=dbl.length===2?8-head.length-rest.length:0;if(fill<0||(dbl.length===1&&head.length!==8))return null;
  const h=[...head,...Array(fill).fill('0'),...rest].map(x=>parseInt(x||'0',16));if(h.length!==8||h.some(x=>!Number.isInteger(x)||x<0||x>0xffff))return null;
  if(tail){h[6]=tail[0];h[7]=tail[1];}return h;}
export function isPublicIPv6(ip){const h=parseV6(ip);if(!h)return false;
  if(h.slice(0,5).every(x=>x===0)&&h[5]===0xffff)return isPublicIPv4(`${h[6]>>8}.${h[6]&255}.${h[7]>>8}.${h[7]&255}`);   // IPv4-mapped ::ffff:a.b.c.d
  if(h.slice(0,6).every(x=>x===0))return false;                    // ::, ::1, IPv4-compatible
  if((h[0]&0xe000)!==0x2000)return false;                          // only global unicast 2000::/3 (drops fc00::/7 ULA, fe80::/10, ff00::/8, 64:ff9b::/96 NAT64, 100::/64 ...)
  if(h[0]===0x2001&&h[1]<0x200)return false;                       // 2001::/23 protocol assignments (Teredo, ORCHID, benchmarking)
  if(h[0]===0x2001&&h[1]===0xdb8)return false;                     // documentation
  if(h[0]===0x2002)return false;                                   // 6to4 (embeds an IPv4 we would have to vet)
  if(h[0]===0x3fff&&h[1]<0x1000)return false;                      // documentation 3fff::/20
  return true;}
export const isPublicIp=ip=>{const k=net.isIP(String(ip));return k===4?isPublicIPv4(ip):k===6?isPublicIPv6(ip):false;};

/* ---------- client_id URL ---------- */
const BAD_SUFFIX=['.local','.localhost','.internal','.localdomain','.home.arpa','.lan','.intranet','.corp','.private','.invalid'];
/** Strict shape: https, canonical (URL parser leaves it byte-for-byte unchanged, so no dot-segments, no default port, no uppercase host),
 *  a real path, no userinfo / fragment, a DNS name (never an IP literal / localhost / internal suffix). */
export function validateCimdClientId(s){
  if(typeof s!=='string'||s.length>2048||!/^[\x21-\x7e]+$/.test(s))return {ok:false,reason:'bad_chars'};
  if(!s.startsWith('https://'))return {ok:false,reason:'not_https'};
  let u;try{u=new URL(s);}catch{return {ok:false,reason:'unparsable'};}
  if(u.protocol!=='https:')return {ok:false,reason:'not_https'};
  if(u.href!==s)return {ok:false,reason:'not_canonical'};          // dot-segments, %2e%2e, default port, uppercase host, empty userinfo, ...
  if(u.username||u.password)return {ok:false,reason:'userinfo'};
  if(u.hash||s.includes('#'))return {ok:false,reason:'fragment'};
  if(u.port!=='')return {ok:false,reason:'port'};
  if(!u.pathname||u.pathname==='/')return {ok:false,reason:'no_path'};
  if(u.pathname.split('/').some(x=>x==='.'||x==='..'))return {ok:false,reason:'dot_segment'};
  const h=u.hostname;if(!h||h.startsWith('[')||net.isIP(h)||/^[0-9.]+$/.test(h)||/^0x/i.test(h))return {ok:false,reason:'ip_literal'};
  if(h==='localhost'||!h.includes('.')||h.endsWith('.'))return {ok:false,reason:'internal_host'};
  if(BAD_SUFFIX.some(x=>h.endsWith(x)))return {ok:false,reason:'internal_host'};
  return {ok:true,url:u,host:h};}

/* ---------- fetch ---------- */
/** dns.lookup replacement used as the socket's lookup: every returned address must be public, and the socket connects to one of those. */
export function safeLookup(hostname,opts,cb,lookupImpl=dns.lookup){
  lookupImpl(hostname,{all:true,verbatim:true},(err,addrs)=>{
    if(err)return cb(err);
    const list=Array.isArray(addrs)?addrs:[{address:addrs,family:net.isIP(addrs)}];
    if(!list.length)return cb(Object.assign(Error('cimd_no_address'),{code:'CIMD_NO_ADDRESS'}));
    if(list.some(a=>!isPublicIp(a.address)))return cb(Object.assign(Error('cimd_private_address'),{code:'CIMD_PRIVATE_ADDRESS'}));
    if(opts&&opts.all)return cb(null,list.map(a=>({address:a.address,family:a.family})));
    cb(null,list[0].address,list[0].family);});}
/** GET the document. Resolves {status,contentType,cacheControl,body} for a 200 JSON response; rejects with Error(code) otherwise. */
export function fetchCimdDocument(url,{lookupImpl=dns.lookup,requestImpl=https.request,timeoutMs=CIMD_TIMEOUT_MS,maxBytes=CIMD_MAX_BYTES}={}){
  return new Promise((resolve,reject)=>{let done=false,req=null;const fin=(f,v)=>{if(done)return;done=true;clearTimeout(timer);f(v);};
    const timer=setTimeout(()=>{try{req?.destroy();}catch{}fin(reject,Error('cimd_timeout'));},timeoutMs);
    try{req=requestImpl(url,{method:'GET',agent:false,headers:{accept:'application/json','accept-encoding':'identity','user-agent':'Kipurse-CIMD/1'},
        lookup:(h,o,cb)=>safeLookup(h,o,cb,lookupImpl)},res=>{
      const st=res.statusCode;if(st!==200){res.resume();return fin(reject,Error(st>=300&&st<400?'cimd_redirect':'cimd_status_'+st));}   // redirects are never followed
      const ct=String(res.headers['content-type']??'').split(';')[0].trim().toLowerCase();if(!(ct==='application/json'||/^application\/[a-z0-9.+-]+\+json$/.test(ct))){res.resume();return fin(reject,Error('cimd_content_type'));}
      const cl=Number(res.headers['content-length']);if(Number.isFinite(cl)&&cl>maxBytes){res.resume();return fin(reject,Error('cimd_too_large'));}
      const parts=[];let n=0;res.on('data',c=>{n+=c.length;if(n>maxBytes){try{req.destroy();}catch{}fin(reject,Error('cimd_too_large'));return;}parts.push(c);});
      res.on('end',()=>fin(resolve,{status:st,contentType:ct,cacheControl:String(res.headers['cache-control']??''),body:Buffer.concat(parts).toString('utf8')}));
      res.on('error',e=>fin(reject,e));});
      req.on('error',e=>fin(reject,e));
      /* defence in depth against DNS rebinding: whatever address the socket really connected to must be public too */
      req.on('socket',s=>{s.on('connect',()=>{const a=s.remoteAddress;if(a&&!isPublicIp(a)){try{req.destroy();}catch{}fin(reject,Error('cimd_private_address'));}});});
      req.end();}catch(e){fin(reject,e);}});}

/* ---------- document ---------- */
/** @returns {{ok:true,name:string,redirect_uris:string[]}|{ok:false,reason:string}} */
export function parseCimdDocument(clientId,text,{validRedirect,cleanName,host}){
  let d;try{d=JSON.parse(text);}catch{return {ok:false,reason:'bad_json'};}
  if(!d||typeof d!=='object'||Array.isArray(d))return {ok:false,reason:'not_object'};
  if(d.client_id!==clientId)return {ok:false,reason:'client_id_mismatch'};
  if('client_secret' in d||'client_secret_expires_at' in d)return {ok:false,reason:'secret_in_document'};
  const uris=d.redirect_uris;if(!Array.isArray(uris)||!uris.length||uris.length>10||!uris.every(u=>typeof u==='string'&&validRedirect(u)))return {ok:false,reason:'bad_redirect_uris'};
  if(d.token_endpoint_auth_method!==undefined&&d.token_endpoint_auth_method!=='none')return {ok:false,reason:'confidential_client'};   // public clients only
  if(d.grant_types!==undefined&&!(Array.isArray(d.grant_types)&&d.grant_types.includes('authorization_code')))return {ok:false,reason:'bad_grant_types'};
  if(d.response_types!==undefined&&!(Array.isArray(d.response_types)&&d.response_types.includes('code')))return {ok:false,reason:'bad_response_types'};
  return {ok:true,name:cleanName(typeof d.client_name==='string'&&d.client_name.trim()?d.client_name:host),redirect_uris:[...uris]};}
/** Cache lifetime in seconds: Cache-Control max-age clamped to [5 min, 60 min]; no-store / no-cache / missing -> the minimum / default. */
export function cimdTtlSeconds(cacheControl){const cc=String(cacheControl??'').toLowerCase();if(/\bno-(store|cache)\b/.test(cc))return CIMD_TTL_MIN_S;
  const m=/\bmax-age\s*=\s*(\d{1,9})\b/.exec(cc);if(!m)return CIMD_TTL_DEFAULT_S;return Math.min(CIMD_TTL_MAX_S,Math.max(CIMD_TTL_MIN_S,Number(m[1])));}
