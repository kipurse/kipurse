import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createOnramp,onrampStatus,classify,mask} from '../src/v5/onramp.mjs';import {createMemoryKV} from '../src/v5/store.mjs';
const W='0x1111111111111111111111111111111111111111',O='0x2222222222222222222222222222222222222222';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'or-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const on=()=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile()});
test('key file but flag off -> not configured',()=>{assert.equal(onrampStatus({KIPURSE_ONRAMP_KEY_FILE:keyFile()}).enabled,false);});
test('classify: every branch',()=>{
  assert.deepEqual(classify({wallet:W,txs:[{status:'ONRAMP_TRANSACTION_STATUS_SUCCESS',wallet_address:W,tx_hash:'0xabc',purchase_amount:{value:'4.88'}}]}),{state:'arrived',amount:'4.88',txHash:'0xabc',verified:'coinbase_send'});
  assert.equal(classify({wallet:W,txs:[{status:'ONRAMP_TRANSACTION_STATUS_SUCCESS',wallet_address:W}]}).state,'arriving','success without tx hash is not arrived');
  assert.equal(classify({wallet:W,txs:[{status:'ONRAMP_TRANSACTION_STATUS_IN_PROGRESS',wallet_address:W}]}).state,'arriving');
  assert.equal(classify({wallet:W,txs:[{status:'ONRAMP_TRANSACTION_STATUS_FAILED',wallet_address:W}]}).state,'failed');
  assert.deepEqual(classify({wallet:W,txs:[{status:'ONRAMP_TRANSACTION_STATUS_SUCCESS',wallet_address:O,tx_hash:'0x1'}]}).state,'wrong_destination');
  assert.deepEqual(classify({wallet:W,balBefore:'15000000',balNow:'19880000'}),{state:'arrived',amount:'4.88',verified:'wallet_balance'});
  assert.deepEqual(classify({wallet:W,balBefore:'15000000',balNow:'15000000',ageMs:60e3}),{state:'not_found',ageSec:60});
  assert.ok(!('maybeInCoinbaseAccount' in classify({wallet:W,balBefore:'1',balNow:'1',ageMs:11*60e3})),'t1397: no maybe-in-Coinbase hint');
  assert.equal(mask(W),'0x1111…1111');});
test('status endpoint (old refs, 7-day records): unknown/bad ref refused; own ref polled by partnerUserRef',async()=>{const kv=createMemoryKV();let t=1000;const paths=[];let resp={transactions:[]};let bal=15000000n;
  const o=createOnramp({env:on(),kv,now:()=>t,balanceOf:async()=>bal,jwt:async()=>'J',fetchFn:async(u)=>{paths.push(u);return {ok:true,json:async()=>resp};}});
  const s={ref:'kp-'+'a'.repeat(24)};kv.put('onramp:'+W.toLowerCase()+':'+s.ref,{created:t,balBefore:'15000000'},7*86400e3);/* t1397: a ref left by an old (<=112) hosted session */assert.equal((await o.check(W,'nope'))[0],400);assert.equal((await o.check(W,'kp-'+'0'.repeat(24)))[0],404);assert.equal((await o.check(O,s.ref))[0],404,'other wallet cannot read');
  t+=30e3;let [st,j]=await o.check(W,s.ref);assert.equal(st,200);assert.equal(j.state,'not_found');assert.match(paths.at(-1),new RegExp('/onramp/v1/buy/user/'+s.ref+'/transactions'));
  resp={transactions:[{status:'ONRAMP_TRANSACTION_STATUS_IN_PROGRESS',wallet_address:W}]};assert.equal((await o.check(W,s.ref))[1].state,'arriving');
  resp={transactions:[{status:'ONRAMP_TRANSACTION_STATUS_SUCCESS',wallet_address:W,tx_hash:'0xfeed',purchase_amount:{value:'4.88'}}]};j=(await o.check(W,s.ref))[1];assert.equal(j.state,'arrived');assert.equal(j.txHash,'0xfeed');
  resp={transactions:[]};bal=19880000n;assert.equal((await o.check(W,s.ref))[1].verified,'wallet_balance');
  resp={transactions:[]};bal=15000000n;t+=20*60e3;j=(await o.check(W,s.ref))[1];assert.equal(j.state,'not_found');assert.ok(!('maybeInCoinbaseAccount' in j));});

test('t1397: the hosted session code is gone (nothing can open a Coinbase buy page that could leave coins in a Coinbase account)',()=>{const o=createOnramp({env:{}});assert.equal(o.session,undefined);assert.deepEqual(Object.keys(o).sort(),['check','status']);});
