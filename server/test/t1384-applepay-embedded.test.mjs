// SPDX-License-Identifier: AGPL-3.0-only
// t1384 (decision 175): every top-up starts in the Kipurse app and lands directly in the user's Kipurse wallet; nothing may stay in a Coinbase account.
// Apple Pay [zh] = Coinbase Headless Onramp EMBEDDED order (guest checkout): Kipurse sends no email / phone; Coinbase sends the USDC to destinationAddress.
import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
import {createApplePay} from '../src/v5/onramp.mjs';import {createMemoryKV} from '../src/v5/store.mjs';
const W='0x1111111111111111111111111111111111111111',O='0x2222222222222222222222222222222222222222';
const keyFile=()=>{const d=mkdtempSync(join(tmpdir(),'ae-'));const f=join(d,'k.json');writeFileSync(f,JSON.stringify({id:'kid',privateKey:'FAKE'}));return f;};
const env=m=>({KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile(),KIPURSE_ONRAMP_HEADLESS:m});
const fake=routes=>{const calls=[];return {calls,fetchFn:async(u,i)=>{const p=new URL(u).pathname;calls.push({p,m:i.method,body:i.body?JSON.parse(i.body):null});const r=routes(p);return {status:r[0],json:async()=>r[1]};}};};
const ok=(dest=W)=>[201,{order:{orderId:'o1',status:'ONRAMP_ORDER_STATUS_PENDING_VERIFICATION',destinationAddress:dest,purchaseAmount:'4.9'},paymentLink:{url:'https://pay.coinbase.com/v2/api-onramp/embedded?x=1'}}];
test('embedded order: no email / phone / verification fields, destination is this wallet, USDC on Base, Apple Pay',async()=>{
  const f=fake(()=>ok());const a=createApplePay({env:env('live'),fetchFn:f.fetchFn,jwt:async()=>'J',kv:createMemoryKV()});
  const [st,o]=await a.orderEmbedded(W,{amount:20,clientIp:'1.2.3.4'});assert.equal(st,200);assert.equal(o.ok,true);assert.match(o.ref,/^kp-[0-9a-f]{24}$/);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].p,'/platform/v2/onramp/orders');const b=f.calls[0].body;
  assert.equal(b.destinationAddress,W);assert.equal(b.destinationNetwork,'base');assert.equal(b.purchaseCurrency,'USDC');assert.equal(b.paymentMethod,'GUEST_CHECKOUT_APPLE_PAY');assert.equal(b.paymentAmount,'20.00');
  for(const k of ['email','phoneNumber','phoneNumberVerifiedAt','smsVerificationId','emailVerificationId','agreementAcceptedAt'])assert.ok(!(k in b),'must not send '+k);
  assert.ok(!JSON.stringify(o).includes('FAKE'));});
test('embedded order: off by default, bad amount, bad wallet, never a pay link for another address or a non-Coinbase link',async()=>{
  const off=createApplePay({env:{KIPURSE_ONRAMP_ENABLED:'1',KIPURSE_ONRAMP_KEY_FILE:keyFile()},fetchFn:async()=>{throw new Error('must not call')},jwt:async()=>'J',kv:createMemoryKV()});
  assert.equal((await off.orderEmbedded(W,{amount:20}))[1].error,'applepay_not_enabled');
  let r=ok();const a=createApplePay({env:env('live'),fetchFn:fake(()=>r).fetchFn,jwt:async()=>'J',kv:createMemoryKV()});
  assert.equal((await a.orderEmbedded(W,{amount:4}))[1].error,'bad_amount');assert.equal((await a.orderEmbedded('nope',{amount:20}))[1].error,'no_wallet');
  r=ok(O);assert.equal((await a.orderEmbedded(W,{amount:20}))[1].error,'wrong_destination');
  r=[201,{order:{orderId:'o',destinationAddress:W},paymentLink:{url:'https://evil.example/x'}}];assert.equal((await a.orderEmbedded(W,{amount:20}))[1].error,'bad_payment_link');
  r=[403,{errorType:'guest_permission_denied',errorMessage:'embedded mode not enabled'}];const [st,e]=await a.orderEmbedded(W,{amount:20});assert.equal(st,400);assert.equal(e.error,'coinbase_guest_permission_denied');});
test('launcher: /phone/onramp/applepay/embedded needs a phone session and the Coinbase Verified gate, passes only the session wallet',()=>{
  const s=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../mainnet/mainnet-owner-launch.mjs'),'utf8');
  assert.match(s,/if\(p==='\/embedded'\)\{const g=await PGATE\(R\.owner/);
  assert.match(s,/p==='\/embedded'\)\{ONRLIM\?\?=\(await import\(G\+'src\/v5\/onramp\.mjs'\)\)\.sessionLimiter\(\);if\(!ONRLIM\(w\)\)return j\(429,\{ok:false,error:'rate_limited',noMoneyMoved:true/);
  assert.match(s,/p==='\/embedded'\)\{ONRLIM\?\?=.*const \[st,o\]=await APAY\.orderEmbedded\(w,\{amount:b\?\.amount,clientIp:ip\}\)/);
  assert.match(s,/const w=R\.wallet;/);});   // t1528: no email-sandbox wallet

test('t1388: old guest-checkout routes stay closed: 503 "no money moved"; t1475 live hosted session is reachable when not off',()=>{
  const s=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../mainnet/mainnet-owner-launch.mjs'),'utf8');
  const l=s.split('\n').find(x=>x.includes("p===''||p==='/info'||p==='/verify/start'||p==='/verify/submit'||p==='/order'"));assert.ok(l,'t1397: /info is closed too');assert.ok(!/APAY\.info\(/.test(s),'no route returns masked phone / email');
  assert.match(l,/return j\(503,\{ok:false,error:'applepay_unavailable',noMoneyMoved:true/);
  assert.ok(!/APAY\.(verifyStart|verifySubmit|order)\(/.test(s),'old guest-checkout handlers are not reachable');
  assert.match(s,/hostedMode\(ENV\)==='off'/,'t1475: off hosted is 503; live reaches session()');
  assert.match(s,/ONRAMP\.session\(w,/,'t1475: hosted session is reachable when not off');
  const d=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../src/v5/deposit.mjs'),'utf8');assert.ok(!/onramp\.session\(/.test(d)&&!/buy=1/.test(d.replace(/\/\/.*$/mg,'')),'deposit page has no hosted buy');
  const o=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../src/v5/onramp.mjs'),'utf8');assert.ok(!/defaultPaymentMethod|applePay===true/.test(o),'t1368 hosted Apple Pay parameter is gone');
  for(const re of [/verifyStart|verifySubmit/,/maskPhone|maskEmail/,/onrampv:/,/maybeInCoinbaseAccount/,/E164|OTP=/])assert.ok(!re.test(o.replace(/\/\/.*$/mg,'')),'t1397 guest-checkout dead code gone: '+re);
  assert.match(o,/async session\(/,'t1421 sandbox hosted session');assert.match(o,/export function buyUrl/);});
