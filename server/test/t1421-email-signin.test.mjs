// SPDX-License-Identifier: AGPL-3.0-only
// t1421 (decision 201): sandbox email sign-in for Coinbase reviewers (not a general Kipurse account system).
import test from 'node:test';import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createEmailSignin,normalizeEmail,emailHash,sandboxWallet,EMAIL_OK,SANDBOX_OTP} from '../src/v5/email-signin.mjs';
import {writeFileSync,mkdtempSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {dirname,join} from 'node:path';import {fileURLToPath} from 'node:url';
import {createMemoryKV} from '../src/v5/store.mjs';

const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'em-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const env=(headless='sandbox')=>({KIPURSE_EMAIL_SIGNIN:'sandbox',KIPURSE_EMAIL_SIGNIN_PEPPER:'test-pepper',KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:headless});

test('only @sandbox.test is accepted; hash and wallet are deterministic and do not embed the email',()=>{
  assert.equal(normalizeEmail('  Rev@Sandbox.TEST  '),'rev@sandbox.test');
  assert.ok(EMAIL_OK.test('reviewer@sandbox.test'));
  assert.ok(!EMAIL_OK.test('reviewer@coinbase.com'));
  assert.ok(!EMAIL_OK.test('not-an-email'));
  const h=emailHash('rev@sandbox.test','test-pepper');
  assert.equal(h,emailHash('REV@sandbox.test','test-pepper'));
  assert.ok(!h.includes('rev'));
  const w=sandboxWallet(h);
  assert.match(w,/^0x[0-9a-f]{40}$/);
  assert.equal(w,sandboxWallet(h));
});

test('off by default: no token, no wallet',async()=>{
  const e=createEmailSignin({env:{}});
  assert.equal((await e.start('a@sandbox.test','1.1.1.1'))[0],503);
  assert.equal((await e.start('a@sandbox.test','1.1.1.1'))[1].error,'email_signin_unavailable');
  assert.equal(e.check({headers:{authorization:'Bearer kpe_'+ 'a'.repeat(43)}}),null);
});

test('sandbox: start + 000000 issues kpe_ token for the sandbox wallet; wrong code / other email fail; token is not a kps_ phone session',async()=>{
  const e=createEmailSignin({env:env()});
  const [s,j]=await e.start('Reviewer@sandbox.test','203.0.113.9');
  assert.equal(s,200);assert.equal(j.ok,true);assert.equal(j.sandbox,true);assert.ok(j.challengeId);assert.ok(!JSON.stringify(j).includes('test-pepper'));
  assert.equal((await e.verify('reviewer@sandbox.test','999999',j.challengeId))[0],401);
  const [v0]=await e.verify('other@sandbox.test',SANDBOX_OTP,j.challengeId);assert.equal(v0,400);
  const [v,out]=await e.verify('reviewer@sandbox.test',SANDBOX_OTP,j.challengeId);
  assert.equal(v,200);assert.equal(out.ok,true);assert.match(out.token,/^kpe_[A-Za-z0-9_-]{43}$/);assert.ok(!out.token.startsWith('kps_'));
  assert.equal(out.wallet,sandboxWallet(emailHash('reviewer@sandbox.test','test-pepper')));
  assert.equal(out.asset,'USDC');assert.equal(out.network,'base');
  const sess=e.check({headers:{authorization:'Bearer '+out.token}});
  assert.equal(sess.emailSandbox,true);assert.equal(sess.wallet,out.wallet);
  assert.equal(e.check({headers:{authorization:'Bearer kps_'+out.token.slice(4)}}),null);
  assert.equal((await e.verify('reviewer@sandbox.test',SANDBOX_OTP,j.challengeId))[0],400); // challenge consumed
});

test('HTTP handle: /signin/email/start and /verify; never echoes the email in the body',async()=>{
  const e=createEmailSignin({env:env()});
  const srv=createServer(async(req,res)=>{const u=new URL(req.url,'http://127.0.0.1');await e.handle(req,res,u,{readBody:async r=>{const b=await new Promise(ok=>{const a=[];r.on('data',x=>a.push(x));r.on('end',()=>ok(Buffer.concat(a)));});return JSON.parse(b.length?b.toString():'{}');}});});
  await new Promise(r=>srv.listen(0,r));
  const port=srv.address().port;
  const post=async(p,b)=>{const r=await fetch('http://127.0.0.1:'+port+p,{method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':'203.0.113.9'},body:JSON.stringify(b)});return [r.status,await r.json()];};
  const [st,j]=await post('/signin/email/start',{email:'qa@sandbox.test'});
  assert.equal(st,200);assert.ok(!JSON.stringify(j).toLowerCase().includes('qa@sandbox'));
  const [vt,v]=await post('/signin/email/verify',{email:'qa@sandbox.test',code:'000000',challengeId:j.challengeId});
  assert.equal(vt,200);assert.match(v.token,/^kpe_/);assert.ok(!JSON.stringify(v).toLowerCase().includes('qa@sandbox'));
  srv.close();
});

test('signin.mjs delegates /signin/email/*; launch never uses R.wallet for an email session',()=>{
  const signin=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../src/v5/signin.mjs'),'utf8');
  assert.match(signin,/getSharedEmailSignin/);
  assert.match(signin,/p\.startsWith\('\/signin\/email'\)/);
  const s=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../mainnet/mainnet-owner-launch.mjs'),'utf8');
  assert.match(s,/EMAILSIGN\?\?=\(await import\(G\+'src\/v5\/email-signin\.mjs'\)\)\.getSharedEmailSignin/);
  assert.match(s,/const es=EMAILSIGN\.check\(req\)/);
  assert.match(s,/const w=es\?es\.wallet:R\.wallet/);
  assert.match(s,/if\(!es\)\{const g=await PGATE\(R\.owner/);
});

test('email sign-in refuses to start when Apple Pay / onramp is live, even if EMAIL_SIGNIN=sandbox',async()=>{
  const e=createEmailSignin({env:env('live')});
  const [st,j]=await e.start('a@sandbox.test','1.1.1.1');
  assert.equal(st,503);assert.equal(j.error,'email_signin_unavailable');
  assert.equal(e.on(),false);assert.equal(e.capabilities().emailSignin,false);
});

test('GET /signin/email/status is on only when email and onramp are both sandbox; no secrets',async()=>{
  const e=createEmailSignin({env:env('sandbox')});
  const srv=createServer(async(req,res)=>{const u=new URL(req.url,'http://127.0.0.1');await e.handle(req,res,u);});
  await new Promise(r=>srv.listen(0,r));
  const port=srv.address().port;
  const r=await fetch('http://127.0.0.1:'+port+'/signin/email/status');
  const j=await r.json();
  assert.equal(r.status,200);assert.equal(j.emailSignin,true);assert.equal(j.sandboxOnramp,true);assert.ok(!JSON.stringify(j).toLowerCase().includes('pepper'));
  srv.close();
  const off=createEmailSignin({env:env('live')});
  assert.equal(off.capabilities().emailSignin,false);
});

test('turning the switch off invalidates in-memory kpe_ tokens; a new instance can restore from KV only while the switch stays on',async()=>{
  const kv=createMemoryKV();
  const flags={...env('sandbox')};
  const e=createEmailSignin({env:flags,kv});
  const [s,j]=await e.start('qa@sandbox.test','203.0.113.9');
  const [v,out]=await e.verify('qa@sandbox.test',SANDBOX_OTP,j.challengeId);
  assert.equal(v,200);assert.ok(e.check({headers:{authorization:'Bearer '+out.token}}));
  flags.KIPURSE_EMAIL_SIGNIN='off';
  assert.equal(e.check({headers:{authorization:'Bearer '+out.token}}),null);
  flags.KIPURSE_EMAIL_SIGNIN='sandbox';
  const e2=createEmailSignin({env:flags,kv});
  const sess=e2.check({headers:{authorization:'Bearer '+out.token}});
  assert.equal(sess.emailSandbox,true);assert.equal(sess.wallet,out.wallet);
  flags.KIPURSE_ONRAMP_HEADLESS='live';
  assert.equal(e2.check({headers:{authorization:'Bearer '+out.token}}),null);
});
