// SPDX-License-Identifier: AGPL-3.0-only
// t1655 (Claude #254 / #264): an eSIM LPA activation code never reaches server logs, MCP results, or receipt fields.
import test from 'node:test';import assert from 'node:assert/strict';
import {redactEsimText,redactEsimValue,ESIM_REDACTED} from '../src/v5/esim-guard.mjs';
import {redactLogText,redactLogValue} from '../src/v5/onramp.mjs';
import {createV5Mcp} from '../src/v5/mcp.mjs';
const LPA='LPA:1$smdp.example-carrier.test$K2-ABCDE-12345';
const ENC='LPA%3A1%24smdp.example-carrier.test%24K2-ABCDE-12345';
test('text redaction: plain, URL-encoded, lower-case',()=>{
  for(const s of [LPA,ENC,LPA.toLowerCase(),'scan '+LPA+' now']){const o=redactEsimText(s);assert.ok(!o.includes('K2-ABCDE')&&!o.toLowerCase().includes('k2-abcde'),s);assert.ok(o.includes(ESIM_REDACTED));}
});
test('server logs: redactLogText / redactLogValue drop the activation code',()=>{
  assert.ok(!redactLogText('order ok '+LPA).includes('K2-ABCDE'));
  const v=redactLogValue({merchant:'bitrefill',body:{esim:{lpa:LPA,note:'install '+LPA}}});assert.ok(!JSON.stringify(v).includes('K2-ABCDE'));
});
test('receipt fields: secret-named keys and embedded codes are redacted, order id kept',()=>{
  const receipt={order_id:'inv_123',status:'delivered',activation_code:'K2-ABCDE-12345',matching_id:'K2-ABCDE-12345',qr_code:'data:image/png;base64,AAAA',items:[{lpa_string:LPA,desc:'eSIM '+LPA}]};
  const r=redactEsimValue(receipt);const s=JSON.stringify(r);
  assert.ok(!s.includes('K2-ABCDE')&&!s.includes('base64,AAAA'));assert.equal(r.order_id,'inv_123');assert.equal(r.activation_code,ESIM_REDACTED);
});
test('MCP: a tool result carrying an LPA code reaches the AI redacted',async()=>{
  const engine={status:async()=>({ok:true,last_purchase:{order_id:'inv_9',activation_code:'K2-ABCDE-12345',body:'Your eSIM: '+LPA}})};
  const {server}=createV5Mcp(engine,{agentId:'a1'});const t=server._registeredTools['kipurse_wallet_status'];const fn=t.handler??t.callback;
  const out=await fn({},{});const text=out.content.map(c=>c.text).join('');
  assert.ok(text.includes('inv_9'));assert.ok(!text.includes('K2-ABCDE'),text);assert.ok(text.includes(ESIM_REDACTED));
});
