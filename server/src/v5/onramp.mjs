// COINBASE ONRAMP (buy USDC with Apple Pay / debit card) into the owner's OWN Kipurse wallet on Base.
// Off unless KIPURSE_ONRAMP_ENABLED=1 AND the key file KIPURSE_ONRAMP_KEY_FILE exists (CDP Secret API key JSON: {id|name, privateKey}).
// The key is read only to sign a request JWT; never logged, returned or kept.
// Destination is ALWAYS the wallet the phone session belongs to; the client cannot pass an address. Only USDC on base.
// HONESTY (owner 2026-10-27 t565): a purchase is only "arrived" after it is verified (Coinbase send tx to THIS wallet, or the wallet's USDC balance went up).
// t1397 (decision 183): only the Apple Pay EMBEDDED order is live (USDC straight to this wallet). The hosted session, guest-checkout OTP / order and the info route are gone.
import {readFileSync,existsSync} from 'node:fs';import {randomBytes} from 'node:crypto';
export const ONRAMP_HOST='api.developer.coinbase.com';
const ADDR=/^0x[0-9a-fA-F]{40}$/,REF=/^kp-[0-9a-f]{24}$/;const lc=s=>String(s??'').toLowerCase();
export const mask=a=>ADDR.test(String(a??''))?a.slice(0,6)+'…'+a.slice(-4):'?';
export function onrampStatus(env=process.env){const f=env.KIPURSE_ONRAMP_KEY_FILE;const on=env.KIPURSE_ONRAMP_ENABLED==='1';
  return {enabled:on&&!!f&&existsSync(f),flag:on,keyFile:!!f&&existsSync(f)};}
const val=x=>typeof x==='object'&&x?String(x.value??''):String(x??'');
/** Map Coinbase's transaction list + our balance check to one honest state. Pure; exported for tests. */
export function classify({wallet,txs=[],balBefore,balNow,ageMs=0}){
  const t=txs[0];const W=lc(wallet);
  if(t){const st=String(t.status??'');const to=lc(t.wallet_address??t.to_address);const amt=val(t.purchase_amount)||null;
    if(to&&to!==W)return {state:'wrong_destination',amount:amt,to:mask(t.wallet_address??t.to_address)};
    if(st.endsWith('FAILED'))return {state:'failed',amount:amt};
    if(st.endsWith('SUCCESS')&&t.tx_hash)return {state:'arrived',amount:amt,txHash:String(t.tx_hash),verified:'coinbase_send'};
    return {state:'arriving',amount:amt};}
  if(balBefore!=null&&balNow!=null&&BigInt(balNow)>BigInt(balBefore))return {state:'arrived',amount:(Number(BigInt(balNow)-BigInt(balBefore))/1e6).toString(),verified:'wallet_balance'};
  // No Onramp record yet (still checking out, or nothing sent). t1397: no 'maybe in a Coinbase account' hint - nothing may stay in Coinbase (decision 175).
  return {state:'not_found',ageSec:Math.round(ageMs/1000)};}
export function createOnramp({env=process.env,fetchFn=globalThis.fetch,jwt,kv,balanceOf,log=()=>{},now=()=>Date.now()}={}){
  const sign=jwt??(async(o)=>(await import('@coinbase/cdp-sdk/auth')).generateJwt(o));
  const key=()=>{const j=JSON.parse(readFileSync(env.KIPURSE_ONRAMP_KEY_FILE,'utf8'));const k={apiKeyId:String(j.id??j.name??''),apiKeySecret:String(j.privateKey??'')};if(!k.apiKeyId||!k.apiKeySecret)throw new Error('key');return k;};
  const cb=async(method,path,body)=>{let k=key();let token;try{token=await sign({...k,requestMethod:method,requestHost:ONRAMP_HOST,requestPath:path.split('?')[0],expiresIn:120});}finally{k=null;}
    const r=await fetchFn('https://'+ONRAMP_HOST+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return [r,await r.json().catch(()=>({}))];};
  const K=(w,ref)=>`onramp:${lc(w)}:${ref}`;const bal=async w=>{try{return balanceOf?String(await balanceOf(w)):null;}catch{return null;}};
  return {status:()=>onrampStatus(env),
    async check(wallet,ref){
      if(!REF.test(String(ref??'')))return [400,{ok:false,error:'bad_ref'}];const rec=kv?.get(K(wallet,ref));if(!rec)return [404,{ok:false,error:'unknown_ref'}];
      if(!onrampStatus(env).enabled)return [200,{ok:true,ref,...classify({wallet,balBefore:rec.balBefore,balNow:await bal(wallet),ageMs:now()-rec.created})}];
      let txs=[];try{const [r,j]=await cb('GET',`/onramp/v1/buy/user/${ref}/transactions?page_size=5`);if(r.ok)txs=Array.isArray(j?.transactions)?j.transactions:[];}catch{}
      const out=classify({wallet,txs,balBefore:rec.balBefore,balNow:await bal(wallet),ageMs:now()-rec.created});
      log('onramp_status',{ref,/* t1406 (decision 191 item 4): no wallet in logs */state:out.state});return [200,{ok:true,ref,...out}];}};}

// ---------------------------------------------------------------------------------------------------------------------------
// APPLE PAY DIRECT (Headless Onramp, v2 Onramp Order API). PRIMARY path (owner 2026-10-27 t566): guest checkout, no Coinbase
// sign-in, Coinbase buys AND sends straight to destinationAddress = this wallet; never lands in a Coinbase account.
// KIPURSE_ONRAMP_HEADLESS = off (default) | sandbox (partnerUserRef "sandbox-…", fake Apple Pay sheet, never charged) | live.
// t1397 (decision 183): the guest-checkout OTP flow (Kipurse collecting phone + email) was removed; only the embedded order below remains.
export const CDP_HOST='api.cdp.coinbase.com';
export function orderState(o){const st=String(o?.status??'');const amt=o?.purchaseAmount!=null?String(o.purchaseAmount):null;
  if(o?.destinationAddress&&o.__wallet&&lc(o.destinationAddress)!==lc(o.__wallet))return {state:'wrong_destination',amount:amt};
  if(st.endsWith('COMPLETED'))return o?.txHash?{state:'arrived',amount:amt,txHash:String(o.txHash),verified:'coinbase_send'}:{state:'arriving',amount:amt};
  if(st.endsWith('FAILED'))return {state:'failed',amount:amt};
  if(st.endsWith('PROCESSING'))return {state:'arriving',amount:amt};
  return {state:'awaiting_payment',amount:amt};}
export function createApplePay({env=process.env,fetchFn=globalThis.fetch,jwt,kv,log=()=>{},now=()=>Date.now()}={}){
  const sign=jwt??(async(o)=>(await import('@coinbase/cdp-sdk/auth')).generateJwt(o));
  const mode=()=>{const m=env.KIPURSE_ONRAMP_HEADLESS;return onrampStatus(env).enabled&&(m==='live'||m==='sandbox')?m:'off';};
  const call=async(method,path,body)=>{const j=JSON.parse(readFileSync(env.KIPURSE_ONRAMP_KEY_FILE,'utf8'));let k={apiKeyId:String(j.id??j.name??''),apiKeySecret:String(j.privateKey??'')};let t;
    try{t=await sign({...k,requestMethod:method,requestHost:CDP_HOST,requestPath:path,expiresIn:120});}finally{k=null;}
    const r=await fetchFn('https://'+CDP_HOST+path,{method,headers:{authorization:'Bearer '+t,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return [r.status,await r.json().catch(()=>({}))];};
  const OK=(w,ref)=>`onrampo:${lc(w)}:${ref}`;
  const cbErr=(st,j)=>({ok:false,error:'coinbase_'+String(j?.errorType??st),message:String(j?.errorMessage??'').slice(0,200)});
  /** used by orderEmbedded(): place the Coinbase order; never accept a destination other than this wallet. */
  const place=async(wallet,ref,body,m)=>{
      const [st,j]=await call('POST','/platform/v2/onramp/orders',body);const o=j?.order??{};
      log('onramp_applepay_order',{ref,/* t1406 (decision 191 item 4): no wallet in logs */status:st,mode:m,orderStatus:o.status??null});
      if(st>=300||!o.orderId||!j?.paymentLink?.url)return [st>=500?502:400,cbErr(st,j)];
      if(lc(o.destinationAddress)!==lc(wallet))return [502,{ok:false,error:'wrong_destination'}];   // never show a pay button for another address
      let url;try{const u=new URL(j.paymentLink.url);if(u.protocol!=='https:'||!/(^|\.)coinbase\.com$/.test(u.hostname))throw 0;if(m==='sandbox')u.searchParams.set('useApplePaySandbox','true');url=u.toString();}catch{return [502,{ok:false,error:'bad_payment_link'}];}
      kv?.put(OK(wallet,ref),{orderId:String(o.orderId),created:now()},7*86400e3);
      return [200,{ok:true,ref,url,sandbox:m==='sandbox',amount:o.purchaseAmount??null,paymentTotal:o.paymentTotal??null,fees:o.fees??null,destination:mask(wallet)}];
  };
  return {mode,
    /** t1384 (decision 175): EMBEDDED order. Kipurse sends NO email / phone: Coinbase collects and verifies them on its own page inside the webview
     *  (needs Coinbase to enable embedded orders for the app). Guest checkout => there is no Coinbase account to hold coins: Coinbase buys and
     *  sends straight to destinationAddress = this wallet (Base, USDC); a failed send refunds the card. Any failure => "not available, no money moved". */
    async orderEmbedded(wallet,{amount,clientIp}={}){const m=mode();if(m==='off')return [200,{ok:false,error:'applepay_not_enabled'}];
      if(!ADDR.test(String(wallet??'')))return [400,{ok:false,error:'no_wallet'}];
      const a=Number(amount);if(!Number.isFinite(a)||a<5||a>500)return [400,{ok:false,error:'bad_amount',min:5,max:500}];
      const ref=(m==='sandbox'?'sandbox-':'')+'kp-'+randomBytes(12).toString('hex');
      const body={partnerUserRef:ref,destinationAddress:wallet,destinationNetwork:'base',purchaseCurrency:'USDC',paymentCurrency:'USD',paymentAmount:a.toFixed(2),paymentMethod:'GUEST_CHECKOUT_APPLE_PAY',
        ...(clientIp&&/^[0-9a-fA-F:.]{3,45}$/.test(clientIp)?{clientIp}:{})};
      return place(wallet,ref,body,m);},
    async status(wallet,ref){if(!/^(sandbox-)?kp-[0-9a-f]{24}$/.test(String(ref??'')))return [400,{ok:false,error:'bad_ref'}];const rec=kv?.get(OK(wallet,ref));if(!rec)return [404,{ok:false,error:'unknown_ref'}];
      if(mode()==='off')return [200,{ok:true,ref,state:'unknown'}];
      const [st,j]=await call('GET',`/platform/v2/onramp/orders/${encodeURIComponent(rec.orderId)}`);if(st>=300)return [200,{ok:true,ref,state:'unknown'}];
      const out=orderState({...(j?.order??j??{}),__wallet:wallet});log('onramp_applepay_status',{ref,/* t1406 (decision 191 item 4): no wallet in logs */state:out.state});return [200,{ok:true,ref,...out}];}};}
/** t1401 S1 (was t864): per-wallet limiter for Apple Pay embedded orders (10 / 10 min). Destination is always the tenant wallet. */
export function sessionLimiter({max=10,windowMs=10*60e3,now=()=>Date.now()}={}){const m=new Map();
  return (w)=>{const k=String(w??'').toLowerCase(),t=now(),a=(m.get(k)??[]).filter(x=>t-x<windowMs);if(a.length>=max){m.set(k,a);return false;}a.push(t);m.set(k,a);if(m.size>1000)m.clear();return true;};}
