// SPDX-License-Identifier: AGPL-3.0-only
// t1600 (decision 328): ChatGPT (incl. dots) and Gemini app / Tasks in Gemini connect through standard MCP OAuth. Official facts (2026-12-11):
// OpenAI developers.openai.com/plugins/build/auth - RFC 9207 iss -> fixed callback https://chatgpt.com/connector_platform_oauth_redirect,
// else https://chatgpt.com/connector/oauth/{callback_id}; Google developers.google.com/connected-apps/mcp/oauth - registration_endpoint required,
// callbacks under https://oauth-redirect(-sandbox|-test).googleusercontent.com/r/ and /a/.
import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {createOAuth,validRedirect,mapClient} from '../kit/oauth.mjs';
const B='https://pay.example/t/0x1000000000000000000000000000000000000001';
const mk=()=>{const S={};return createOAuth({S,save:()=>{},base:()=>B,createAgentKey:()=>'oauth-chatgpt',isAgentLive:()=>true,caps:()=>null,ownerSession:()=>false});};
const call=async(O,method,path,body,headers={})=>{let code,out,h={};const res={writeHead(c,hh){code=c;h=hh||{};},setHeader(){},end(b){try{out=b?JSON.parse(b):null;}catch{out=String(b);}}};
  await O.handle({method,headers},res,new URL('https://pay.example'+path),{readBody:async()=>body??{},ip:'1.1.1.9'});return {code,out,h};};
const pk=()=>{const v='v'.repeat(50);return {v,c:createHash('sha256').update(v).digest('base64url')};};
test('AS metadata: RFC 9207 advertised, issuer == protected-resource authorization_servers, DCR + PKCE S256 + code (Google + OpenAI required fields)',async()=>{const O=mk();
  const a=(await call(O,'GET','/.well-known/oauth-authorization-server')).out,r=(await call(O,'GET','/.well-known/oauth-protected-resource')).out;
  assert.equal(a.authorization_response_iss_parameter_supported,true);assert.equal(a.issuer,B);assert.deepEqual(r.authorization_servers,[a.issuer]);
  assert.ok(a.registration_endpoint&&a.authorization_endpoint&&a.token_endpoint);assert.ok(a.response_types_supported.includes('code'));
  assert.deepEqual(a.code_challenge_methods_supported,['S256']);assert.ok(a.grant_types_supported.includes('refresh_token'));
  assert.equal(a.client_id_metadata_document_supported,undefined,'CIMD not claimed (not implemented)');});
test('official callbacks register via DCR; lookalikes and non-https refused; ChatGPT named and mapped',async()=>{
  for(const u of ['https://chatgpt.com/connector_platform_oauth_redirect','https://chatgpt.com/connector/oauth/abc123','https://oauth-redirect.googleusercontent.com/r/x','https://oauth-redirect-sandbox.googleusercontent.com/a/x'])assert.ok(validRedirect(u),u);
  for(const u of ['http://chatgpt.com/connector_platform_oauth_redirect','https://chatgpt.com/cb#frag','javascript:alert(1)','https://u:p@chatgpt.com/x'])assert.ok(!validRedirect(u),u);
  const O=mk();const r=await call(O,'POST','/oauth/register',{client_name:'ChatGPT',redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect']});
  assert.equal(r.code,201);assert.equal(r.out.client_name,'ChatGPT');assert.equal(mapClient(r.out.client_name),'chatgpt');});
test('RFC 9207: every authorization response that goes back to the client carries iss == issuer (errors too)',async()=>{const O=mk();
  const reg=(await call(O,'POST','/oauth/register',{client_name:'ChatGPT',redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect']})).out;const {c}=pk();
  const q=(o)=>'/oauth/authorize?'+new URLSearchParams({client_id:reg.client_id,redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',state:'s1',...o}).toString();
  for(const bad of [{response_type:'token',code_challenge:c,code_challenge_method:'S256'},{response_type:'code',code_challenge:'short',code_challenge_method:'S256'},{response_type:'code',code_challenge:c,code_challenge_method:'S256',resource:'https://other.example/mcp'}]){
    const r=await call(O,'GET',q(bad));const loc=r.h?.location??r.h?.Location;assert.equal(r.code,302,JSON.stringify(bad));const u=new URL(loc);
    assert.equal(u.searchParams.get('iss'),B);assert.ok(u.searchParams.get('error'));assert.equal(u.searchParams.get('state'),'s1');assert.equal(u.origin+u.pathname,'https://chatgpt.com/connector_platform_oauth_redirect');}});
