// SPDX-License-Identifier: AGPL-3.0-only
// t1434 / decision 208: sandbox config must not keep owner/Pimlico material; user messages must localize [zh] / En.
import test from 'node:test';import assert from 'node:assert/strict';
import {sanitizeSandboxTrustflowConfig,ZERO_ADDR} from '../src/v5/sandbox-config-sanitize.mjs';
import {SANDBOX_NO_MAINNET} from '../src/v5/sandbox-lock.mjs';
import {localizeJSON} from '../src/v5/i18n.mjs';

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

test('sandbox_no_mainnet message localizes both ways (the email sign-in / email onramp messages went with the feature, t1528)',()=>{
  both(SANDBOX_NO_MAINNET.message, /不能开通主网钱包/, /cannot open a mainnet wallet/);
});
