// SPDX-License-Identifier: AGPL-3.0-only
// t1613 (decision 338): OAuth Client ID Metadata Documents (CIMD) + more AI client names. Offline and deterministic: the document fetcher is injected,
// and the real fetcher (kit/cimd.mjs) is exercised with a fake transport + fake DNS, so no network is touched.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {createHash} from 'node:crypto';import {EventEmitter} from 'node:events';import {Readable} from 'node:stream';
import {createOAuth,mapClient,reserveOAuthAgent,validRedirect,cleanClientName} from '../kit/oauth.mjs';
import {validateCimdClientId,isPublicIp,fetchCimdDocument,parseCimdDocument,cimdTtlSeconds,safeLookup} from '../kit/cimd.mjs';
process.env.KIPURSE_OAUTH_AUTHORIZE_PER_MIN='1000';   // the per-IP authorize limiter has its own test below
const B='https://pay.example/t/0x1000000000000000000000000000000000000001';
const CID='https://agent.example.com/oauth/client.json',CB='https://agent.example.com/cb';
const doc=(o={})=>JSON.stringify({client_id:CID,client_name:'Acme Agent',redirect_uris:[CB],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],...o});
function mk(o={}){const S={};const live=new Set(['oauth-acme']);const calls=[];const docs=o.docs??{[CID]:{status:200,body:doc(),cacheControl:'max-age=600'}};
  const cimdFetch=o.fetch??(async u=>{calls.push(u);const d=docs[u];if(!d)throw Error('cimd_status_404');if(d instanceof Error)throw d;return d;});
  const O=createOAuth({S,save:()=>{},base:()=>B,createAgentKey:()=>'oauth-acme',isAgentLive:id=>live.has(id),caps:()=>null,ownerSession:()=>false,cimdFetch,...(o.oa??{})});return {S,O,calls,live,docs};}
const call=async(O,method,path,body,ip='1.1.1.9')=>{let code,out,h={};const res={writeHead(c,hh){code=c;h=hh||{};},setHeader(){},end(b){try{out=b?JSON.parse(b):null;}catch{out=String(b);}}};
  await O.handle({method,headers:{}},res,new URL('https://pay.example'+path),{readBody:async()=>body??{},ip});return {code,out,h};};
const pk=()=>{const v='v'.repeat(50);return {v,c:createHash('sha256').update(v).digest('base64url')};};
const authQ=(cid,{c,cb=CB,...x})=>'/oauth/authorize?'+new URLSearchParams({client_id:cid,redirect_uri:cb,response_type:'code',code_challenge:c,code_challenge_method:'S256',state:'s1',...x}).toString();

test('discovery: client_id_metadata_document_supported true (DCR still advertised); off switch removes it',async()=>{
  const {O}=mk();const a=(await call(O,'GET','/.well-known/oauth-authorization-server')).out;
  assert.equal(a.client_id_metadata_document_supported,true);assert.ok(a.registration_endpoint);assert.deepEqual(a.token_endpoint_auth_methods_supported,['none']);assert.equal(a.authorization_response_iss_parameter_supported,true);
  const off=(await call(mk({oa:{cimdEnabled:false}}).O,'GET','/.well-known/oauth-authorization-server')).out;assert.equal(off.client_id_metadata_document_supported,undefined);});

test('client_id URL validation: strict shape',()=>{
  for(const s of [CID,'https://example.com/client.json','https://a.b.example.org/x/y?z=1','https://mcp.example.io/.well-known/client'])assert.ok(validateCimdClientId(s).ok,s);
  const bad={'http://agent.example.com/c.json':'not_https','https://agent.example.com':'not_canonical','https://agent.example.com/':'no_path','https://agent.example.com/c.json#f':'fragment','https://u:p@agent.example.com/c.json':'userinfo',
    'https://agent.example.com/a/../c.json':'not_canonical','https://agent.example.com/a/./c.json':'not_canonical','https://agent.example.com/a/%2e%2e/c.json':'not_canonical','https://agent.example.com:443/c.json':'not_canonical','https://agent.example.com:8443/c.json':'port',
    'https://AGENT.example.com/c.json':'not_canonical','https://127.0.0.1/c.json':'ip_literal','https://[::1]/c.json':'ip_literal','https://[::ffff:127.0.0.1]/c.json':'not_canonical','https://169.254.169.254/latest/meta-data':'ip_literal','https://10.0.0.1/c.json':'ip_literal','https://2130706433/c.json':'not_canonical','https://0x7f.1/c.json':'not_canonical',
    'https://localhost/c.json':'internal_host','https://foo.localhost/c.json':'internal_host','https://printer.local/c.json':'internal_host','https://svc.internal/c.json':'internal_host','https://intranet/c.json':'internal_host','https://agent.example.com./c.json':'internal_host',
    'https://agent.example.com/c.json\n':'bad_chars','https://agent.example.com/ c.json':'bad_chars','ftp://agent.example.com/c.json':'not_https','javascript:alert(1)':'not_https','':'bad_chars'};
  for(const [s,why] of Object.entries(bad)){const r=validateCimdClientId(s);assert.equal(r.ok,false,s);assert.equal(r.reason,why,s);}
  assert.equal(validateCimdClientId('https://a.example.com/'+'x'.repeat(2100)).ok,false);assert.equal(validateCimdClientId(null).ok,false);});

test('IP classification: private / loopback / link-local / CGNAT / ULA / multicast / mapped / reserved are all refused; public ones pass',()=>{
  for(const ip of ['127.0.0.1','127.255.255.254','10.0.0.1','172.16.0.1','172.31.255.255','192.168.1.1','169.254.169.254','100.64.0.1','100.127.255.255','0.0.0.0','0.1.2.3','224.0.0.1','240.0.0.1','255.255.255.255','198.18.0.1','192.0.2.1','::1','::','fc00::1','fd00:ec2::254','fe80::1','ff02::1','::ffff:127.0.0.1','::ffff:7f00:1','::ffff:a9fe:a9fe','::ffff:10.0.0.1','::127.0.0.1','64:ff9b::7f00:1','2002:7f00:1::','2001:db8::1','2001::1','not-an-ip','','1.2.3'])assert.equal(isPublicIp(ip),false,ip);
  for(const ip of ['8.8.8.8','1.1.1.1','93.184.216.34','172.15.255.255','172.32.0.1','100.63.255.255','100.128.0.1','2606:4700:4700::1111','2001:4860:4860::8888','::ffff:8.8.8.8'])assert.equal(isPublicIp(ip),true,ip);});

/* ---- the real fetcher against a fake transport + fake DNS ---- */
function fakeTransport({status=200,headers={'content-type':'application/json'},chunks=[Buffer.from('{}')],never=false,remote=null,seen={}}={}){
  return (url,opts,cb)=>{seen.url=String(url);seen.opts=opts;const req=new EventEmitter();req.destroyed=false;req.destroy=()=>{req.destroyed=true;};
    req.end=()=>{const host=new URL(url).hostname;opts.lookup(host,{},(err,addr)=>{if(err){req.emit('error',err);return;}seen.addr=addr;
      const sock=new EventEmitter();sock.remoteAddress=remote??addr;req.emit('socket',sock);sock.emit('connect');if(req.destroyed)return;
      if(never)return;const res=Readable.from(chunks);res.statusCode=status;res.headers=headers;cb(res);});};return req;};}
const dnsTo=(...addrs)=>(h,o,cb)=>cb(null,addrs.map(a=>({address:a,family:a.includes(':')?6:4})));
const U='https://agent.example.com/oauth/client.json';
const fails=async(p,re)=>{await assert.rejects(p,e=>re.test(e.message+' '+(e.code||'')));};
test('fetcher: ok path connects only to the vetted public IP, sends no cookies, never follows redirects',async()=>{const seen={};
  const r=await fetchCimdDocument(U,{lookupImpl:dnsTo('93.184.216.34'),requestImpl:fakeTransport({chunks:[Buffer.from('{"a":1}')],seen})});
  assert.equal(r.body,'{"a":1}');assert.equal(seen.addr,'93.184.216.34');assert.equal(seen.opts.method,'GET');assert.equal(seen.opts.agent,false);assert.ok(!('cookie' in seen.opts.headers)&&!('authorization' in seen.opts.headers));
  const r2=await fetchCimdDocument(U,{lookupImpl:dnsTo('93.184.216.34'),requestImpl:fakeTransport({headers:{'content-type':'application/client-metadata+json; charset=utf-8','cache-control':'max-age=60'}})});assert.equal(r2.cacheControl,'max-age=60');});
test('fetcher SSRF: DNS answers in private / loopback / metadata / mapped ranges (or any mix with one) are refused before connecting',async()=>{
  for(const set of [['127.0.0.1'],['169.254.169.254'],['10.0.0.1'],['192.168.1.1'],['172.16.0.9'],['100.64.0.5'],['0.0.0.0'],['::1'],['::ffff:127.0.0.1'],['fd00::1'],['fe80::1'],['93.184.216.34','10.0.0.1'],['2606:4700::1111','127.0.0.1']]){
    const seen={};await fails(fetchCimdDocument(U,{lookupImpl:dnsTo(...set),requestImpl:fakeTransport({seen})}),/cimd_private_address|CIMD_PRIVATE/);assert.equal(seen.addr,undefined,'never connected: '+set);}
  await fails(fetchCimdDocument(U,{lookupImpl:(h,o,cb)=>cb(null,[]),requestImpl:fakeTransport()}),/cimd_no_address/);
  await fails(fetchCimdDocument(U,{lookupImpl:(h,o,cb)=>cb(Error('ENOTFOUND')),requestImpl:fakeTransport()}),/ENOTFOUND/);});
test('fetcher SSRF: DNS rebinding - if the connected peer is private the request is destroyed even though lookup said public',async()=>{
  await fails(fetchCimdDocument(U,{lookupImpl:dnsTo('93.184.216.34'),requestImpl:fakeTransport({remote:'127.0.0.1'})}),/cimd_private_address/);});
test('safeLookup returns the array form when asked (Node autoSelectFamily) and a single address otherwise',()=>{
  safeLookup('x.example.com',{all:true},(e,l)=>{assert.ok(!e);assert.deepEqual(l,[{address:'8.8.8.8',family:4}]);},dnsTo('8.8.8.8'));
  safeLookup('x.example.com',{},(e,a,f)=>{assert.ok(!e);assert.equal(a,'8.8.8.8');assert.equal(f,4);},dnsTo('8.8.8.8'));});
test('fetcher: redirects, non-200, wrong content type, oversize (streamed and declared), timeout are all refused',async()=>{
  const L=dnsTo('93.184.216.34');
  for(const st of [301,302,307,308])await fails(fetchCimdDocument(U,{lookupImpl:L,requestImpl:fakeTransport({status:st,headers:{location:'http://127.0.0.1/'}})}),/cimd_redirect/);
  await fails(fetchCimdDocument(U,{lookupImpl:L,requestImpl:fakeTransport({status:404})}),/cimd_status_404/);
  await fails(fetchCimdDocument(U,{lookupImpl:L,requestImpl:fakeTransport({headers:{'content-type':'text/html'}})}),/cimd_content_type/);
  await fails(fetchCimdDocument(U,{lookupImpl:L,requestImpl:fakeTransport({headers:{'content-type':'application/json'},chunks:[Buffer.alloc(9000,97),Buffer.alloc(9000,97)]})}),/cimd_too_large/);
  await fails(fetchCimdDocument(U,{lookupImpl:L,requestImpl:fakeTransport({headers:{'content-type':'application/json','content-length':'99999'}})}),/cimd_too_large/);
  await fails(fetchCimdDocument(U,{lookupImpl:L,timeoutMs:40,requestImpl:fakeTransport({never:true})}),/cimd_timeout/);});

test('document validation: exact client_id, public clients only, redirect policy, no secrets',()=>{
  const P=(d,id=CID)=>parseCimdDocument(id,typeof d==='string'?d:JSON.stringify(d),{validRedirect,cleanName:cleanClientName,host:'agent.example.com'});
  const base={client_id:CID,client_name:'Acme',redirect_uris:[CB]};
  const ok=P(base);assert.ok(ok.ok);assert.equal(ok.name,'Acme');assert.deepEqual(ok.redirect_uris,[CB]);
  assert.equal(P({...base,client_name:undefined}).name,'agent.example.com','missing name -> host');assert.equal(P({...base,client_name:'<b>"X"</b>\u202e'}).name,'bX/b','markup characters and bidi controls stripped');
  const no=(d,why)=>{const r=P(d);assert.equal(r.ok,false,JSON.stringify(d));assert.equal(r.reason,why,JSON.stringify(d));};
  no('{not json','bad_json');no('[]','not_object');no('null','not_object');no({...base,client_id:CID+'x'},'client_id_mismatch');no({...base,client_id:undefined},'client_id_mismatch');no({...base,client_id:'https://agent.example.com/OAuth/client.json'},'client_id_mismatch');
  no({...base,token_endpoint_auth_method:'client_secret_post'},'confidential_client');no({...base,token_endpoint_auth_method:'client_secret_basic'},'confidential_client');no({...base,token_endpoint_auth_method:'private_key_jwt'},'confidential_client');
  no({...base,client_secret:'x'},'secret_in_document');no({...base,client_secret_expires_at:0},'secret_in_document');
  no({...base,redirect_uris:undefined},'bad_redirect_uris');no({...base,redirect_uris:[]},'bad_redirect_uris');no({...base,redirect_uris:'https://agent.example.com/cb'},'bad_redirect_uris');no({...base,redirect_uris:['http://evil.example.com/cb']},'bad_redirect_uris');
  no({...base,redirect_uris:['javascript:alert(1)']},'bad_redirect_uris');no({...base,redirect_uris:['https://agent.example.com/cb#f']},'bad_redirect_uris');no({...base,redirect_uris:[CB,5]},'bad_redirect_uris');no({...base,redirect_uris:Array(11).fill(CB)},'bad_redirect_uris');no({...base,redirect_uris:['myapp://cb']},'bad_redirect_uris');
  no({...base,grant_types:['implicit']},'bad_grant_types');no({...base,grant_types:'authorization_code'},'bad_grant_types');no({...base,response_types:['token']},'bad_response_types');
  assert.ok(P({...base,redirect_uris:['http://127.0.0.1:3000/cb','http://localhost:9/cb']}).ok,'loopback http allowed (RFC 8252)');
  assert.equal(cimdTtlSeconds('max-age=60'),300);assert.equal(cimdTtlSeconds('max-age=1200'),1200);assert.equal(cimdTtlSeconds('public, max-age=999999'),3600);assert.equal(cimdTtlSeconds('no-store'),300);assert.equal(cimdTtlSeconds(''),600);});

test('full flow: authorize -> owner consent -> token -> refresh (rotating) -> replay kills family -> revoke -> stop -> reconnect',async()=>{
  const {S,O,calls,live}=mk();const {v,c}=pk();
  const a=await call(O,'GET',authQ(CID,{c}));assert.equal(a.code,200,String(a.out).slice(0,200));assert.match(String(a.out),/Acme Agent/);
  assert.equal(calls.length,1);const rec=S.oauth.clients[CID];assert.ok(rec&&rec.cimd===true&&rec.name==='Acme Agent'&&rec.redirect_uris[0]===CB&&rec.cimdExp>Date.now()+299e3&&rec.cimdExp<=Date.now()+601e3);
  const pend=O.pendingList();assert.equal(pend.length,1);assert.equal(pend[0].client,'Acme Agent');assert.equal(pend[0].kind,'custom');
  const loc=O.decide(pend[0].id,true);const u=new URL(loc);assert.equal(u.origin+u.pathname,CB);assert.equal(u.searchParams.get('state'),'s1');assert.equal(u.searchParams.get('iss'),B);const code=u.searchParams.get('code');assert.ok(code);
  assert.equal((await call(O,'POST','/oauth/token',{grant_type:'authorization_code',code,client_id:CID,redirect_uri:CB,code_verifier:'x'.repeat(50)})).code,400,'wrong PKCE verifier');
  // the failed attempt burned the code (single use); run again with the right verifier
  const a2=await call(O,'GET',authQ(CID,{c}));assert.equal(a2.code,200);assert.equal(calls.length,1,'second authorize inside the TTL uses the cache: no second fetch');
  const loc2=O.decide(O.pendingList()[0].id,true);const code2=new URL(loc2).searchParams.get('code');
  assert.equal((await call(O,'POST','/oauth/token',{grant_type:'authorization_code',code:code2,client_id:'https://other.example.com/c',redirect_uri:CB,code_verifier:v})).code,400,'client_id mismatch');
  const a3=await call(O,'GET',authQ(CID,{c}));const code3=new URL(O.decide(O.pendingList()[0].id,true)).searchParams.get('code');
  const t=await call(O,'POST','/oauth/token',{grant_type:'authorization_code',code:code3,client_id:CID,redirect_uri:CB,code_verifier:v});assert.equal(t.code,200,JSON.stringify(t.out));assert.ok(t.out.access_token&&t.out.refresh_token);
  assert.equal(O.agentForAccess(t.out.access_token),'oauth-acme');
  const r1=await call(O,'POST','/oauth/token',{grant_type:'refresh_token',refresh_token:t.out.refresh_token,client_id:CID});assert.equal(r1.code,200);assert.notEqual(r1.out.refresh_token,t.out.refresh_token);
  const rr=await call(O,'POST','/oauth/token',{grant_type:'refresh_token',refresh_token:t.out.refresh_token,client_id:CID});assert.equal(rr.code,400,'replayed refresh token refused');
  assert.equal(O.agentForAccess(r1.out.access_token),null,'replay of a rotated refresh token revokes the whole family (new access + new refresh)');
  assert.equal((await call(O,'POST','/oauth/token',{grant_type:'refresh_token',refresh_token:r1.out.refresh_token,client_id:CID})).code,400);
  await call(O,'GET',authQ(CID,{c}));const t2=await call(O,'POST','/oauth/token',{grant_type:'authorization_code',code:new URL(O.decide(O.pendingList()[0].id,true)).searchParams.get('code'),client_id:CID,redirect_uri:CB,code_verifier:v});assert.equal(t2.code,200,'reconnect after the family kill');
  await call(O,'POST','/oauth/revoke',{token:t2.out.access_token});assert.equal(O.agentForAccess(t2.out.access_token),null,'revoke');
  const r2=await call(O,'POST','/oauth/token',{grant_type:'refresh_token',refresh_token:t2.out.refresh_token,client_id:CID});assert.equal(r2.code,200);assert.equal(O.agentForAccess(r2.out.access_token),'oauth-acme');
  O.revokeAgent('oauth-acme');assert.equal(O.agentForAccess(r2.out.access_token),null,'stop = tokens gone');assert.equal((await call(O,'POST','/oauth/token',{grant_type:'refresh_token',refresh_token:r2.out.refresh_token,client_id:CID})).code,400);
  assert.equal(calls.length,1,'the whole flow cost exactly one fetch');
  const a4=await call(O,'GET',authQ(CID,{c}));assert.equal(a4.code,200,'reconnect after stop works');assert.ok(S.oauth.clients[CID]);});

test('TTL: expired record is re-fetched; a changed document replaces redirect_uris; failure after expiry fails closed (no stale trust)',async()=>{
  const {S,O,calls,docs}=mk();const {c}=pk();await call(O,'GET',authQ(CID,{c}));assert.equal(calls.length,1);
  S.oauth.clients[CID].cimdExp=Date.now()-1;docs[CID]={status:200,body:doc({redirect_uris:['https://agent.example.com/cb2']}),cacheControl:'no-store'};
  const r=await call(O,'GET',authQ(CID,{c,cb:'https://agent.example.com/cb2'}));assert.equal(r.code,200);assert.equal(calls.length,2);assert.deepEqual(S.oauth.clients[CID].redirect_uris,['https://agent.example.com/cb2']);
  const old=await call(O,'GET',authQ(CID,{c,cb:CB}));assert.equal(old.code,400,'old callback no longer accepted');
  S.oauth.clients[CID].cimdExp=Date.now()-1;docs[CID]=new Error('cimd_timeout');const f=await call(O,'GET',authQ(CID,{c,cb:'https://agent.example.com/cb2'}));assert.equal(f.code,400);
  const n=calls.length;await call(O,'GET',authQ(CID,{c,cb:'https://agent.example.com/cb2'}));assert.equal(calls.length,n,'failure cached 60 s: no hammering of the client host');});

test('authorize refusals: bad documents / URLs render an error page, open no request, register no client, and never redirect',async()=>{
  const {S,O,calls}=mk({docs:{
    'https://evil.example.com/mismatch.json':{status:200,body:doc()},   // doc.client_id is CID, not this URL
    'https://evil.example.com/secret.json':{status:200,body:JSON.stringify({client_id:'https://evil.example.com/secret.json',redirect_uris:[CB],token_endpoint_auth_method:'client_secret_post'})},
    'https://evil.example.com/httpcb.json':{status:200,body:JSON.stringify({client_id:'https://evil.example.com/httpcb.json',redirect_uris:['http://evil.example.com/cb']})},
    'https://evil.example.com/json.json':{status:200,body:'<html>'},
    'https://evil.example.com/big.json':{status:200,body:'x'.repeat(20000)},
    'https://evil.example.com/ok.json':{status:200,body:JSON.stringify({client_id:'https://evil.example.com/ok.json',redirect_uris:['https://evil.example.com/cb']})}}});const {c}=pk();
  for(const cid of ['https://evil.example.com/mismatch.json','https://evil.example.com/secret.json','https://evil.example.com/httpcb.json','https://evil.example.com/json.json','https://evil.example.com/big.json','https://evil.example.com/404.json']){
    const r=await call(O,'GET',authQ(cid,{c,cb:'https://evil.example.com/cb'}));assert.equal(r.code,400,cid);assert.ok(!r.h.location,'no redirect: '+cid);assert.match(String(r.out),/Can’t connect|无法连接/);}
  assert.equal(O.pendingList().length,0);assert.equal(Object.keys(S.oauth.clients).length,0);
  // client_id URLs that must never reach the fetcher
  const n=calls.length;for(const cid of ['https://127.0.0.1/c.json','https://[::1]/c.json','https://169.254.169.254/latest/meta-data/','https://10.0.0.1/c.json','https://192.168.1.1/c.json','https://localhost/c.json','https://example.com/','https://example.com','https://u:p@example.com/c.json','https://example.com/c.json#x','https://example.com/a/../c.json','HTTPS://example.com/c.json','https://example.com:444/c.json']){
    const r=await call(O,'GET',authQ(cid,{c,cb:'https://example.com/cb'}));assert.equal(r.code,400,cid);assert.ok(!r.h.location);}
  assert.equal(calls.length,n,'invalid URLs are refused before any fetch');
  // plain http client_id is not a CIMD: unknown client, no fetch
  assert.equal((await call(O,'GET',authQ('http://agent.example.com/c.json',{c}))).code,400);assert.equal(calls.length,n);
  // a valid document, but the authorize request names a different redirect_uri
  const bad=await call(O,'GET',authQ('https://evil.example.com/ok.json',{c,cb:'https://attacker.example.net/cb'}));assert.equal(bad.code,400);assert.ok(!bad.h.location);assert.equal(O.pendingList().length,0);
  const good=await call(O,'GET',authQ('https://evil.example.com/ok.json',{c,cb:'https://evil.example.com/cb'}));assert.equal(good.code,200);});

test('DNS to a private address through the REAL fetcher path inside createOAuth: refused, nothing stored',async()=>{
  // no cimdFetch injected -> the default fetcher; DNS is the real resolver, so use a name that can never resolve publicly (.invalid is also refused by shape)
  const S={};const O=createOAuth({S,save:()=>{},base:()=>B,createAgentKey:()=>'x',isAgentLive:()=>true,caps:()=>null,ownerSession:()=>false});const {c}=pk();
  const r=await call(O,'GET',authQ('https://nxdomain-t1613.invalid/c.json',{c,cb:'https://nxdomain-t1613.invalid/cb'}));assert.equal(r.code,400);assert.equal(Object.keys(S.oauth.clients).length,0);});

test('caps and bounds: wallet client cap holds for CIMD clients too; concurrent authorizes for one URL share one fetch; ip rate limit still applies',async()=>{
  const docs={};for(let i=0;i<5;i++){const id=`https://c${i}.example.com/m.json`;docs[id]={status:200,body:JSON.stringify({client_id:id,redirect_uris:[`https://c${i}.example.com/cb`]})};}
  const {S,O,calls}=mk({docs,oa:{maxClients:3}});const {c}=pk();
  for(let i=0;i<5;i++){const r=await call(O,'GET',authQ(`https://c${i}.example.com/m.json`,{c,cb:`https://c${i}.example.com/cb`}),null,'2.2.2.'+i);assert.equal(r.code,200,String(i));}
  assert.ok(Object.keys(S.oauth.clients).length<=3,'bounded');
  let n=0;let release;const gate=new Promise(r=>release=r);const m2=mk({docs,fetch:async u=>{n++;await gate;return docs[u];}});
  const ps=[0,1,2].map(i=>call(m2.O,'GET',authQ('https://c0.example.com/m.json',{c,cb:'https://c0.example.com/cb'}),null,'3.3.3.'+i));await new Promise(r=>setTimeout(r,20));release();const rs=await Promise.all(ps);assert.equal(n,1,'single flight');assert.ok(rs.every(r=>r.code===200));
  process.env.KIPURSE_OAUTH_AUTHORIZE_PER_MIN='10';let last;for(let i=0;i<12;i++)last=await call(O,'GET',authQ('https://c0.example.com/m.json',{c,cb:'https://c0.example.com/cb'}),null,'7.7.7.7');assert.equal(last.code,429);process.env.KIPURSE_OAUTH_AUTHORIZE_PER_MIN='1000';});

test('DCR is unchanged: register still works, ids stay kpc_*, and a DCR client cannot be confused with a CIMD one',async()=>{
  const {S,O}=mk();const r=await call(O,'POST','/oauth/register',{client_name:'Cursor',redirect_uris:['cursor://anysphere.cursor-mcp/oauth/callback']});assert.equal(r.code,201);assert.match(r.out.client_id,/^kpc_/);assert.equal(r.out.token_endpoint_auth_method,'none');
  const {c}=pk();assert.equal((await call(O,'GET',authQ(r.out.client_id,{c,cb:'cursor://anysphere.cursor-mcp/oauth/callback'}))).code,200);
  // a stored CIMD record whose switch was later turned off is not trusted
  const m=mk({oa:{cimdEnabled:false}});m.S.oauth.clients[CID]={name:'Acme',redirect_uris:[CB],created:Date.now(),cimd:true,cimdExp:Date.now()+1e6};assert.equal((await call(m.O,'GET',authQ(CID,{c}))).code,400);});

test('agent ids: CIMD clients reserve their agent row like DCR clients; a different client_id cannot take it over',()=>{
  const agents={};const r1=reserveOAuthAgent(agents,{name:'Acme Agent',kind:mapClient('Acme Agent'),clientId:CID});assert.deepEqual(r1,{ok:true,id:'oauth-custom'});
  const r2=reserveOAuthAgent(agents,{name:'Acme Agent',kind:'custom',clientId:'https://evil.example.com/c.json'});assert.equal(r2.ok,false);assert.equal(r2.error,'agent_id_in_use');
  for(const k of ['perplexity','copilot','windsurf','zed']){const a={};const r=reserveOAuthAgent(a,{name:k,kind:k,clientId:'x'});assert.deepEqual(r,{ok:true,id:'oauth-'+k});assert.equal(a['oauth-'+k].kind,k);}});

test('mapClient: new AI apps by name (whole-word for zed / vs code) and all existing mappings unchanged',()=>{
  const t={'Perplexity':'perplexity','Perplexity Comet':'perplexity','GitHub Copilot':'copilot','Microsoft Copilot':'copilot','Visual Studio Code':'custom','VS Code':'copilot','vscode':'copilot','Visual Studio Code (vs code)':'copilot','Windsurf':'windsurf','Windsurf Editor':'windsurf','Codeium':'windsurf','Zed':'zed','zed editor':'zed','Zed Industries':'zed',
    'Prized agent':'custom','Authorized app':'custom','Sized':'custom','Zedd':'custom','Acme Agent':'custom','':'custom',
    'Grok Bot':'grok-bot','Muse':'muse','ChatGPT':'chatgpt','OpenAI':'chatgpt','Claude Code':'claude-code','Claude':'claude-desktop','Anthropic':'claude-desktop','Grok':'grok','xAI':'grok','Cursor':'cursor','Antigravity':'antigravity','Gemini Spark':'gemini-spark','Google Gemini':'gemini-spark','Gemini CLI':'gemini-cli','Gemini':'gemini-cli','Codex':'codex'};
  for(const [n,k] of Object.entries(t))assert.equal(mapClient(n),k,n);assert.equal(mapClient(null),'custom');assert.equal(mapClient(undefined),'custom');});

test('wiring pins: launcher never claims an https client_id in the global index; DCR path untouched',()=>{
  const l=fs.readFileSync(new URL('../mainnet/mainnet-owner-launch.mjs',import.meta.url),'utf8');assert.match(l,/if\(!k\.startsWith\('https:\/\/'\)\)ix\('oauth',k,0,true\)/);
  const o=fs.readFileSync(new URL('../kit/oauth.mjs',import.meta.url),'utf8');assert.match(o,/if\(p==='\/oauth\/register'&&req\.method==='POST'\)\{const \[c,b\]=register\(await readBody\(req\),ipKey\(ip\)\);json\(c,b\);return true;\}/);});

test('real fetcher (no injection): a name that resolves to loopback is refused by the real DNS path; nothing is connected',async()=>{
  await fails(fetchCimdDocument('https://localhost/x'),/cimd_private_address|CIMD_PRIVATE/);});

test('Claude #230: a client-metadata outage never disconnects an already-connected AI (only NEW authorize fails closed); the client record is not needed for refresh / MCP / revoke',async()=>{
  const {S,O,docs}=mk();const {v,c}=pk();await call(O,'GET',authQ(CID,{c}));
  const t=await call(O,'POST','/oauth/token',{grant_type:'authorization_code',code:new URL(O.decide(O.pendingList()[0].id,true)).searchParams.get('code'),client_id:CID,redirect_uri:CB,code_verifier:v});assert.equal(t.code,200);
  S.oauth.clients[CID].cimdExp=Date.now()-1;docs[CID]=new Error('cimd_timeout');   // document expired in cache and the host is down
  assert.equal(O.agentForAccess(t.out.access_token),'oauth-acme','MCP calls keep working');
  const r=await call(O,'POST','/oauth/token',{grant_type:'refresh_token',refresh_token:t.out.refresh_token,client_id:CID});assert.equal(r.code,200,'refresh keeps working');assert.equal(O.agentForAccess(r.out.access_token),'oauth-acme');
  assert.equal((await call(O,'GET',authQ(CID,{c}))).code,400,'only a brand-new authorize is refused while the document cannot be verified');
  await call(O,'POST','/oauth/revoke',{token:r.out.access_token});assert.equal(O.agentForAccess(r.out.access_token),null,'revoke does not need the document either');});
