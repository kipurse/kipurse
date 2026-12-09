// SPDX-License-Identifier: AGPL-3.0-only
// t1434 / decision 208: sandbox config must not keep owner/Pimlico material; user messages must localize [zh] / En.
import test from 'node:test';import assert from 'node:assert/strict';
import {sanitizeSandboxTrustflowConfig,ZERO_ADDR} from '../src/v5/sandbox-config-sanitize.mjs';
import {createEmailSignin,EMAIL_OK} from '../src/v5/email-signin.mjs';
import {SANDBOX_NO_MAINNET} from '../src/v5/sandbox-lock.mjs';
import {EMAIL_ONRAMP_UNAVAILABLE} from '../src/v5/onramp.mjs';
import {localizeJSON} from '../src/v5/i18n.mjs';
import {createMemoryKV} from '../src/v5/store.mjs';
import {writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';

const SPLIT=/^[\s\S]*[\u3400-\u9fff][\s\S]* \/ [^\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+$/;
function both(msg, zhPart, enPart){
  assert.match(msg, SPLIT, msg);
  const zh=localizeJSON('zh',{message:msg}).message;
  const en=localizeJSON('en',{message:msg}).message;
  assert.match(zh, zhPart);
  assert.doesNotMatch(zh, /This is |Enter code |Use an |Wrong code |Sandbox: |No money moved|not available|unreachable|rejected|attempts/i);
  assert.match(en, enPart);
  assert.doesNotMatch(en, /[\u3400-\u9fff]/);
  assert.notEqual(en, 'Something went wrong. Please try again.');
  return {zh,en};
}

test('sanitizeSandboxTrustflowConfig drops owner wallets, 0x5150-like addrs, and Pimlico bundler',()=>{
  const WAL='0x51500000000000000000000000000000000039B6';
  const OWN='0x424200000000000000000000000000000000A718';
  const VLT='0x1111000000000000000000000000000000002222';
  const USDC='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const raw={
    wallet:WAL, ownerBaseAccount:OWN, vault:VLT, token:USDC,
    currentPermission:{account:WAL, token:USDC, spender:'0x0000000000000000000000000000000000000001'},
    engine:{
      token:USDC, rpc:'https://mainnet.base.org',
      bundler:{label:'Pimlico public', url:'https://public.pimlico.io/api/vibes'},
      ownerSigner:{ownerIndex:0, wallet:WAL},
      sessionKeyFile:'/opt/kipurse-sandbox/shared/secrets/session-key.json'
    },
    dryRunPayee:WAL
  };
  const {config, changedPaths, dirty}=sanitizeSandboxTrustflowConfig(raw);
  assert.equal(config.wallet, ZERO_ADDR);
  assert.equal(config.ownerBaseAccount, ZERO_ADDR);
  assert.equal(config.vault, ZERO_ADDR);
  assert.equal(config.currentPermission.account, ZERO_ADDR);
  assert.equal(config.engine.ownerSigner.wallet, ZERO_ADDR);
  assert.equal(config.dryRunPayee, ZERO_ADDR);
  assert.equal(config.token, USDC); // protocol token stays
  assert.equal(config.engine.bundler, undefined);
  assert.equal(config.engine.rpc, 'https://mainnet.base.org');
  const blob=JSON.stringify(config).toLowerCase();
  assert.equal(blob.includes('7398'), false);
  assert.equal(blob.includes('pimlico'), false);
  assert.equal(blob.includes(WAL.toLowerCase()), false);
  assert.equal(blob.includes(OWN.toLowerCase()), false);
  assert.equal(blob.includes(VLT.toLowerCase()), false);
  assert.deepEqual(dirty, []);
  assert.ok(changedPaths.includes('$.wallet'));
  assert.ok(changedPaths.includes('$.engine.bundler'));
});

test('email start / bad_email / bad_code / unavailable localize and keep the 000000 hint in English',async()=>{
  const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'em-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
  const env={KIPURSE_EMAIL_SIGNIN:'sandbox',KIPURSE_EMAIL_SIGNIN_PEPPER:'test-pepper',KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:'sandbox'};
  const e=createEmailSignin({kv:createMemoryKV(),env});
  const [s,ok]=await e.start('reviewer@sandbox.test','1.1.1.1');
  assert.equal(s,200);
  const start=both(ok.message, /验证码是 000000/, /Enter code 000000/);
  assert.match(start.en, /no email is sent/i);
  const [b,bad]=await e.start('reviewer@coinbase.com','1.1.1.1');
  assert.equal(b,400);assert.equal(bad.error,'bad_email');
  both(bad.message, /@sandbox\.test/, /@sandbox\.test/);
  const [c,chall]=await e.start('qa@sandbox.test','1.1.1.1');
  const [w,wrong]=await e.verify('qa@sandbox.test','999999',chall.challengeId);
  assert.equal(w,401);assert.equal(wrong.error,'bad_code');
  both(wrong.message, /000000/, /000000/);
  const off=createEmailSignin({kv:createMemoryKV(),env:{...env,KIPURSE_EMAIL_SIGNIN:'off'}});
  const [u,un]=await off.start('a@sandbox.test','1.1.1.1');
  assert.equal(u,503);
  both(un.message, /仅在沙盒评审模式开放/, /only available in sandbox/i);
});

test('sandbox_no_mainnet and hosted-onramp messages localize both ways',()=>{
  both(SANDBOX_NO_MAINNET.message, /不能开通主网钱包/, /cannot open a mainnet wallet/);
  both(EMAIL_ONRAMP_UNAVAILABLE.message, /钱没有动/, /No money moved/);
});
