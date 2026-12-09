// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createApplePay,coinbaseOnrampClientError,coinbaseOnrampLogError,redactCoinbaseErrorMessage,redactLogText,redactLogValue,maskLogAddress} from '../src/v5/onramp.mjs';
import {createMemoryKV} from '../src/v5/store.mjs';
import {localizeJSON} from '../src/v5/i18n.mjs';

const W='0x1111111111111111111111111111111111111111';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'ap-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const env=()=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:'sandbox'});
function fake(routes){return async(u,i)=>{const r=routes(new URL(u).pathname,i);return {status:r[0],json:async()=>r[1]};};}

test('cb client error maps Coinbase types to 中 / En and never echoes raw errorMessage',()=>{
  const raw='phone number is not a valid number; contact support@coinbase.com';
  const e=coinbaseOnrampClientError(400,{errorType:'invalid_request',errorMessage:raw});
  assert.equal(e.ok,false);
  assert.equal(e.error,'coinbase_invalid_request');
  assert.equal(e.noMoneyMoved,true);
  assert.equal(e.message,'充值请求无效，钱没有动。 / That top-up request was not valid. No money moved.');
  assert.equal(e.message.includes(raw),false);
  assert.equal(localizeJSON('zh',e).message,'充值请求无效，钱没有动。');
  assert.equal(localizeJSON('en',e).message,'That top-up request was not valid. No money moved.');
  const g=coinbaseOnrampClientError(403,{errorType:'guest_permission_denied',errorMessage:'embedded mode not enabled'});
  assert.equal(g.error,'coinbase_guest_permission_denied');
  assert.equal(g.message.includes('embedded mode'),false);
  assert.equal(localizeJSON('zh',g).message,'这项充值暂未开通，钱没有动。');
  const u=coinbaseOnrampClientError(502,{errorType:'mystery_type',errorMessage:'Internal stack trace /srv/secret'});
  assert.equal(u.message,'充值暂时不可用，钱没有动。 / Top-up is not available right now. No money moved.');
  assert.equal(u.message.includes('stack'),false);
});

test('logs keep a redacted raw message and never include PEM or emails',()=>{
  const pem=['-----BEGIN','PRIVATE'+' '+'KEY-----'].join(' ')+'\nMIISECRET\n'+['-----END','PRIVATE'+' '+'KEY-----'].join(' ')+'\n';   // t1568: placeholder built at runtime (still a PEM-shaped string for the redaction test)
  const log=coinbaseOnrampLogError(400,{errorType:'invalid_request',errorMessage:`user foo@example.com token bearer ${'A'.repeat(40)}.${'B'.repeat(20)}.${'C'.repeat(20)} ${pem}`});
  assert.equal(log.status,400);
  assert.equal(log.errorType,'invalid_request');
  assert.equal(log.errorMessage.includes('foo@example.com'),false);
  assert.equal(log.errorMessage.includes('BEGIN PRIVATE'),false);
  assert.match(log.errorMessage,/\[redacted\]/);
  assert.equal(redactCoinbaseErrorMessage('Call +1 (415) 555-0100 please').includes('555-0100'),false);
});

test('orderEmbedded failure returns mapped message, not Coinbase English',async()=>{
  const logs=[];
  const a=createApplePay({env:env(),jwt:async()=>'J',kv:createMemoryKV(),log:(n,o)=>logs.push({n,o}),
    fetchFn:fake(()=>[400,{errorType:'guest_permission_denied',errorMessage:'embedded mode not enabled for user@coinbase.com'}])});
  const [st,e]=await a.orderEmbedded(W,{amount:20});
  assert.equal(st,400);
  assert.equal(e.error,'coinbase_guest_permission_denied');
  assert.equal(e.message.includes('embedded mode'),false);
  assert.equal(e.message.includes('user@coinbase.com'),false);
  assert.equal(e.noMoneyMoved,true);
  const failLog=logs.find(x=>x.n==='onramp_applepay_order');
  assert.ok(failLog);
  assert.equal(failLog.o.errorType,'guest_permission_denied');
  assert.equal(String(failLog.o.errorMessage).includes('user@coinbase.com'),false);
  assert.equal(String(JSON.stringify(e)).includes('user@coinbase.com'),false);
});

const ADDR='0xabcdef0123456789abcdef0123456789abcdef01';
const MASK='0xabcd…ef01';

test('t1406: 0x wallet addresses are masked in onramp log text',()=>{
  assert.equal(maskLogAddress(ADDR),MASK);
  const msg=`destination ${ADDR} rejected for user@coinbase.com`;
  const out=redactCoinbaseErrorMessage(msg);
  assert.equal(out.includes(ADDR),false);
  assert.equal(out.includes(MASK),true);
  assert.equal(out.includes('user@coinbase.com'),false);
  const log=coinbaseOnrampLogError(400,{errorType:'invalid_request',errorMessage:`wallet ${ADDR} is not allowed`});
  assert.equal(JSON.stringify(log).includes(ADDR),false);
  assert.equal(log.errorMessage.includes(MASK),true);
  const walked=redactLogValue({wallet:ADDR,nested:{to:ADDR,note:`pay ${ADDR}`},ok:true,n:1});
  const s=JSON.stringify(walked);
  assert.equal(s.includes(ADDR),false);
  assert.equal(walked.wallet,MASK);
  assert.equal(walked.nested.to,MASK);
  assert.equal(walked.ok,true);
  assert.equal(walked.n,1);
});

test('orderEmbedded failure logs mask 0x addresses from Coinbase errorMessage',async()=>{
  const logs=[];
  const a=createApplePay({env:env(),jwt:async()=>'J',kv:createMemoryKV(),log:(n,o)=>logs.push({n,o}),
    fetchFn:fake(()=>[400,{errorType:'invalid_request',errorMessage:`destinationAddress ${ADDR} is invalid`}])});
  const [st,e]=await a.orderEmbedded(W,{amount:20});
  assert.equal(st,400);
  assert.equal(JSON.stringify(e).includes(ADDR),false);
  const failLog=logs.find(x=>x.n==='onramp_applepay_order');
  assert.ok(failLog);
  const dumped=JSON.stringify(failLog);
  assert.equal(dumped.includes(ADDR),false,'full address must not appear in the log payload');
  assert.equal(String(failLog.o.errorMessage).includes(MASK),true);
});
