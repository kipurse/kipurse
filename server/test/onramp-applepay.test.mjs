import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import * as OR from '../src/v5/onramp.mjs';const {createApplePay,orderState}=OR;import {createMemoryKV} from '../src/v5/store.mjs';
const W='0x1111111111111111111111111111111111111111',O='0x2222222222222222222222222222222222222222';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'ap-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const env=m=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:m});
function fake(routes){const calls=[];return {calls,fetchFn:async(u,i)=>{const p=new URL(u).pathname;calls.push({p,m:i.method,body:i.body?JSON.parse(i.body):null});const r=routes(p,i);return {status:r[0],json:async()=>r[1]};}};}
const now=()=>Date.parse('2026-10-27T15:00:00Z');
test('off by default: nothing reaches Coinbase; the guest-checkout OTP / order / info code is gone',async()=>{const f=fake(()=>[200,{}]);const a=createApplePay({env:{KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile()},fetchFn:f.fetchFn,jwt:async()=>'J',kv:createMemoryKV()});
  assert.equal(a.mode(),'off');assert.equal((await a.orderEmbedded(W,{amount:5}))[1].error,'applepay_not_enabled');assert.equal(f.calls.length,0);
  for(const k of ['info','verifyStart','verifySubmit','order'])assert.equal(a[k],undefined,k);assert.equal(OR.maskPhone,undefined);assert.equal(OR.maskEmail,undefined);});
test('sandbox: sandbox- ref, fake Apple Pay sheet param, one order call only',async()=>{const kv=createMemoryKV();
  const f=fake((p)=>p==='/platform/v2/onramp/orders'?[201,{order:{orderId:'o2',status:'ONRAMP_ORDER_STATUS_PENDING_PAYMENT',destinationAddress:W},paymentLink:{url:'https://pay.coinbase.com/v2/api-onramp/apple-pay?x=1'}}]:[500,{}]);
  const a=createApplePay({env:env('sandbox'),fetchFn:f.fetchFn,jwt:async()=>'J',kv,now});
  const [,o]=await a.orderEmbedded(W,{amount:5});assert.match(o.ref,/^sandbox-kp-/);assert.equal(new URL(o.url).searchParams.get('useApplePaySandbox'),'true');assert.equal(o.sandbox,true);
  assert.deepEqual(f.calls.map(c=>c.p),['/platform/v2/onramp/orders']);});
test('order status: every branch + only own refs',async()=>{const kv=createMemoryKV();let ord;const a=createApplePay({env:env('sandbox'),jwt:async()=>'J',kv,now,
    fetchFn:fake((p)=>p==='/platform/v2/onramp/orders'?[201,{order:{orderId:'o9',destinationAddress:W},paymentLink:{url:'https://pay.coinbase.com/x'}}]:[200,{order:ord}]).fetchFn});
  const [,o]=await a.orderEmbedded(W,{amount:5});assert.equal((await a.status(O,o.ref))[0],404);assert.equal((await a.status(W,'x'))[0],400);
  for(const [s,tx,exp] of [['ONRAMP_ORDER_STATUS_PENDING_PAYMENT',null,'awaiting_payment'],['ONRAMP_ORDER_STATUS_PROCESSING',null,'arriving'],['ONRAMP_ORDER_STATUS_COMPLETED',null,'arriving'],['ONRAMP_ORDER_STATUS_COMPLETED','0xfeed','arrived'],['ONRAMP_ORDER_STATUS_FAILED',null,'failed']]){
    ord={status:s,destinationAddress:W,purchaseAmount:'4.88',...(tx?{txHash:tx}:{})};const j=(await a.status(W,o.ref))[1];assert.equal(j.state,exp,s);if(tx)assert.equal(j.txHash,tx);}
  assert.equal(orderState({status:'ONRAMP_ORDER_STATUS_COMPLETED',txHash:'0x1',destinationAddress:O,__wallet:W}).state,'wrong_destination');});
