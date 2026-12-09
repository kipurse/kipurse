// SPDX-License-Identifier: AGPL-3.0-only
// t1433 / decision 207: sandbox instance cannot move real funds (fail closed).
import test from 'node:test';import assert from 'node:assert/strict';
import {sandboxNoMainnet,isSandboxReviewPath,refuseIfSandboxNoMainnet,corePath,SANDBOX_NO_MAINNET} from '../src/v5/sandbox-lock.mjs';
import {localizeJSON} from '../src/v5/i18n.mjs';

const PROD={};
const SANDBOX_FLAG={KIPURSE_SANDBOX_NO_MAINNET:'1'};
const SANDBOX_EMAIL={KIPURSE_EMAIL_SIGNIN:'sandbox'};
const SANDBOX_BASE={KIPURSE_PUBLIC_BASE:'https://sandbox.kipurse.com'};

test('sandboxNoMainnet is off for a production-like env',()=>{
  assert.equal(sandboxNoMainnet(PROD),false);
  assert.equal(sandboxNoMainnet({KIPURSE_PUBLIC_BASE:'https://pay.kipurse.com',KIPURSE_ONRAMP_HEADLESS:'live'}),false);
  assert.equal(sandboxNoMainnet({KIPURSE_SANDBOX_NO_MAINNET:'0',KIPURSE_EMAIL_SIGNIN:'off'}),false);
});

test('sandboxNoMainnet turns on from the explicit flag, email-signin=sandbox, or sandbox public base',()=>{
  assert.equal(sandboxNoMainnet(SANDBOX_FLAG),true);
  assert.equal(sandboxNoMainnet(SANDBOX_EMAIL),true);
  assert.equal(sandboxNoMainnet(SANDBOX_BASE),true);
});

test('corePath strips the per-wallet prefix',()=>{
  assert.equal(corePath('/onboard/new/start'),'/onboard/new/start');
  assert.equal(corePath('/t/0x51500000000000000000000000000000000039B6/owner/withdraw/prepare'),'/owner/withdraw/prepare');
});

const ALLOW=['/healthz','/metrics',   // t1528: the reviewer email sign-in routes are gone (404), so they are no longer review paths: see BLOCK
  '/phone/onramp/applepay/embedded','/phone/onramp/applepay/status','/phone/onramp/session','/phone/onramp/status',
  '/t/0x51500000000000000000000000000000000039B6/phone/onramp/status'];
const BLOCK=['/signin/email','/signin/email/start','/signin/email/verify','/signin/email/status','/onboard','/onboard/new','/onboard/new/start','/onboard/new/confirm','/onboard/confirm',
  '/signin','/signin/start','/signin/message','/signin/verify','/signin.js',
  '/owner/withdraw','/owner/withdraw/prepare','/owner/withdraw/quote','/owner/pay','/owner/pay/submit',
  '/owner/limits','/owner/limits/prepare','/owner/emergency','/approve/trust','/approve/trust/prepare',
  '/everyday','/everyday/preview','/safety/withdraw/quote','/safety/stop','/safety/resume','/safety/holds',
  '/user/erase','/mcp','/v1/pay','/oauth/authorize','/oauth/token','/phone/find','/phone/enroll','/phone/session',
  '/deposit','/deploy-v53','/deploy-v54','/migrate-v54','/v55','/v55/prepare'];

test('review paths stay open on a locked sandbox; money and session-key paths fail closed',()=>{
  for(const p of ALLOW){
    assert.equal(isSandboxReviewPath(p),true,p);
    assert.equal(refuseIfSandboxNoMainnet(p,SANDBOX_FLAG),null,p);
    assert.equal(refuseIfSandboxNoMainnet(p,SANDBOX_EMAIL),null,p);
  }
  for(const p of BLOCK){
    assert.equal(isSandboxReviewPath(p),false,p);
    const r=refuseIfSandboxNoMainnet(p,SANDBOX_FLAG);
    assert.ok(r,p);
    assert.equal(r[0],403);
    assert.equal(r[1].error,'sandbox_no_mainnet');
    assert.equal(r[1].ok,false);
    assert.equal(r[1].noMoneyMoved,true);
    assert.match(r[1].message,/不能开通主网钱包/);
    assert.match(r[1].message,/cannot open a mainnet wallet/);
  }
  assert.equal(refuseIfSandboxNoMainnet('/onboard/new/start',PROD),null);
});

test('fail-closed message localizes to one language (not the generic English fallback)',()=>{
  const zh=localizeJSON('zh',SANDBOX_NO_MAINNET);
  const en=localizeJSON('en',SANDBOX_NO_MAINNET);
  assert.match(zh.message,/这是评审用的沙盒服务器/);
  assert.doesNotMatch(zh.message,/This is the sandbox/);
  assert.match(en.message,/This is the sandbox review server/);
  assert.doesNotMatch(en.message,/这是评审/);
  assert.notEqual(en.message,'Something went wrong. Please try again.');
});
