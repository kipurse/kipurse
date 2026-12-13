// COINBASE ONRAMP (buy USDC with Apple Pay / debit card) into the owner's OWN Kipurse wallet on Base.
// Off unless KIPURSE_ONRAMP_ENABLED=1 AND the key file KIPURSE_ONRAMP_KEY_FILE exists (CDP Secret API key JSON: {id|name, privateKey}).
// The key is read only to sign a request JWT; never logged, returned or kept.
// Destination is ALWAYS the wallet the session belongs to; the client cannot pass an address. Only USDC on base.
// HONESTY (owner 2026-10-27 t565): a purchase is only "arrived" after it is verified (Coinbase send tx to THIS wallet, or the wallet's USDC balance went up).
// t1397 (decision 183): guest-checkout OTP / order and the info route stay gone. Apple Pay EMBEDDED remains (USDC straight to this wallet).
// t1488s: production Hosted is CLOSED (owner 10:12 PM CT 12-01); only Apple Pay Headless is live. Sandbox Hosted stays fail-closed (decision 212).
// t1421 re-review R1: sandbox Hosted uses Coinbase v2 /platform/v2/onramp/sessions so partnerUserRef and destination are bound server-side (single-use onrampUrl).
import {readFileSync,existsSync} from 'node:fs';import {randomBytes} from 'node:crypto';
import {redactEsimText} from './esim-guard.mjs';/* t1655 */
export const CDP_HOST='api.cdp.coinbase.com';
export const ONRAMP_HOST='api.developer.coinbase.com',ONRAMP_PATH='/onramp/v1/token',PAY_URL='https://pay.coinbase.com/buy/select-asset';
const ADDR=/^0x[0-9a-fA-F]{40}$/,REF=/^(sandbox-)?kp-[0-9a-f]{24}$/;const lc=s=>String(s??'').toLowerCase();
export const mask=a=>ADDR.test(String(a??''))?a.slice(0,6)+'…'+a.slice(-4):'?';
export function onrampStatus(env=process.env){const f=env.KIPURSE_ONRAMP_KEY_FILE;const on=env.KIPURSE_ONRAMP_ENABLED==='1';
  return {enabled:on&&!!f&&existsSync(f),flag:on,keyFile:!!f&&existsSync(f)};}
/** t1488s (owner "[zh]", supersedes t1475 / decision 217 for Hosted): hostedMode is 'sandbox' | 'off' only; production Hosted is closed (503 hosted_disabled, no Coinbase call). */
export function hostedMode(env=process.env){if(!onrampStatus(env).enabled)return 'off';const h=env.KIPURSE_ONRAMP_HEADLESS;if(h==='sandbox')return 'sandbox';
  // decision 273 (owner t1567 "[zh]"): production Hosted re-opens ONLY with the explicit flag KIPURSE_ONRAMP_HOSTED=1 (and HEADLESS=live). Unset = closed exactly as t1488s.
  return h==='live'&&String(env.KIPURSE_ONRAMP_HOSTED??'').trim()==='1'?'live':'off';}  // t1488s: Hosted is hard-closed in production; HEADLESS=live NEVER opens it (Apple Pay Headless uses applePayMode).
/** t1476b / decision 217: the old launcher flag KIPURSE_ONRAMP=on called loadCdpKey / createCoinbaseOnramp, which this module no longer exports. Never throw; log and stay off. Live onramp is KIPURSE_ONRAMP_ENABLED=1 + KIPURSE_ONRAMP_HEADLESS=live. */
export function skipLegacyOnramp(env=process.env, log=()=>{}){
  if(env.KIPURSE_ONRAMP!=='on')return null;
  log('onramp_config',{enabled:false,reason:'legacy_flag_ignored'});
  return null;}
export function applePayMode(env=process.env){const m=env.KIPURSE_ONRAMP_HEADLESS;return onrampStatus(env).enabled&&(m==='live'||m==='sandbox')?m:'off';}
/** Hosted buy URL (CDP quickstart). USDC on Base only. No preselected payment method and no send-from-Coinbase-balance experience (those could leave coins in a Coinbase account). */
export function buyUrl(token,{amount,redirectUrl,ref}={}){
  const q=new URLSearchParams({sessionToken:token,defaultNetwork:'base',defaultAsset:'USDC',fiatCurrency:'USD'});
  if(ref&&REF.test(ref))q.set('partnerUserRef',ref);
  const a=Number(amount);if(Number.isFinite(a)&&a>0&&a<=10000)q.set('presetFiatAmount',String(Math.round(a*100)/100));
  if(redirectUrl&&/^kipurse:\/\/deposit-done(\?|$)/.test(redirectUrl))q.set('redirectUrl',redirectUrl+(ref?(redirectUrl.includes('?')?'&':'?')+'onramp='+ref:''));
  return PAY_URL+'?'+q.toString();}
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
  const slog=(n,d)=>log(n,d===undefined?d:redactLogValue(d));
  const sign=jwt??(async(o)=>(await import('@coinbase/cdp-sdk/auth')).generateJwt(o));
  const key=()=>{const j=JSON.parse(readFileSync(env.KIPURSE_ONRAMP_KEY_FILE,'utf8'));const k={apiKeyId:String(j.id??j.name??''),apiKeySecret:String(j.privateKey??'')};if(!k.apiKeyId||!k.apiKeySecret)throw new Error('key');return k;};
  const cb=async(method,path,body)=>{let k=key();let token;try{token=await sign({...k,requestMethod:method,requestHost:ONRAMP_HOST,requestPath:path.split('?')[0],expiresIn:120});}finally{k=null;}
    const r=await fetchFn('https://'+ONRAMP_HOST+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return [r,await r.json().catch(()=>({}))];};
  const K=(w,ref)=>`onramp:${lc(w)}:${ref}`;const bal=async w=>{try{return balanceOf?String(await balanceOf(w)):null;}catch{return null;}};
  const hostedClosed=()=>({ok:false,error:'hosted_disabled',noMoneyMoved:true,message:'网页版充值已关闭，请在 App 里用 Apple Pay 充值。钱没有动。 / Web top-up is closed. Use Apple Pay in the app. No money moved.'});
  return {status:()=>onrampStatus(env),hostedMode:()=>hostedMode(env),
    /* t1421 re-review R1: hosted sandbox is created server-side via Coinbase v2 sessions (partnerUserRef + destination bound in the API, single-use onrampUrl).
       Do not build pay.coinbase.com with a client-editable partnerUserRef query. */
    async session(wallet,{amount,redirectUrl,clientIp}={}){
      const m=hostedMode(env);
      /* t1442 / decision 212: sandbox Hosted stays fail-closed (403, no Coinbase call). t1488s: every other mode is closed too (503 hosted_disabled). */
      if(m==='sandbox')return [403,{ok:false,error:'hosted_disabled_on_sandbox',noMoneyMoved:true,message:'评审沙盒已关闭网页充值。请用 Apple Pay 沙盒充值（不会扣真实的卡）。用 Coinbase 账户登录和主网功能会返回 403。 / Hosted Onramp is closed on this review sandbox. Use Apple Pay sandbox instead (the card is not charged). Coinbase-account sign-in and mainnet features return 403.'}];
      /* t1488s: Hosted hard-closed unless decision 273 flag KIPURSE_ONRAMP_HOSTED=1 (owner t1567). Then the pre-t1488s live session (POST /platform/v2/onramp/sessions,
         destination bound to this wallet, USDC on Base, kp- ref, real clientIp) runs again. */
      if(m!=='live')return [503,hostedClosed()];
      if(!ADDR.test(String(wallet??'')))return [400,{ok:false,error:'no_wallet'}];
      const ref='kp-'+randomBytes(12).toString('hex');
      const body={destinationAddress:wallet,destinationNetwork:'base',purchaseCurrency:'USDC',partnerUserRef:ref};
      const a=Number(amount);if(Number.isFinite(a)&&a>0&&a<=10000){body.paymentCurrency='USD';body.paymentAmount=String(Math.round(a*100)/100);}
      if(clientIp&&/^[0-9a-fA-F:.]{3,45}$/.test(clientIp))body.clientIp=clientIp;
      const redir=redirectUrl&&/^kipurse:\/\/deposit-done(\?|$)/.test(redirectUrl)?redirectUrl:'kipurse://deposit-done';
      body.redirectUrl=redir+(redir.includes('?')?'&':'?')+'onramp='+ref;
      let r,j;try{
        let k=key();let token;try{token=await sign({...k,requestMethod:'POST',requestHost:CDP_HOST,requestPath:'/platform/v2/onramp/sessions',expiresIn:120});}finally{k=null;}
        r=await fetchFn('https://'+CDP_HOST+'/platform/v2/onramp/sessions',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
        j=await r.json().catch(()=>({}));
      }catch(e){slog('onramp_session',{ok:false,error:String(e?.message)==='key'?'key':'unreachable'});return [502,{ok:false,error:'onramp_unreachable',noMoneyMoved:true}];}
      const url=typeof j?.session?.onrampUrl==='string'?j.session.onrampUrl:'';
      let okUrl=false;try{const u=new URL(url);okUrl=u.protocol==='https:'&&/(^|\.)coinbase\.com$/.test(u.hostname);}catch{}
      if(!r.ok||!okUrl){slog('onramp_session',{ok:false,status:r?.status??null});return [502,{ok:false,error:'onramp_rejected',noMoneyMoved:true}];}
      // decision 273 wrong-destination guard: if Coinbase echoes a destination for the session, it must be this wallet.
      const echoed=j?.session?.destinationAddress??j?.destinationAddress;
      if(echoed&&lc(echoed)!==lc(wallet)){slog('onramp_session',{ref,ok:false,error:'wrong_destination'});return [502,{ok:false,error:'wrong_destination',noMoneyMoved:true}];}
      kv?.put(K(wallet,ref),{created:now(),balBefore:await bal(wallet)},7*86400e3);
      slog('onramp_session',{ref,ok:true});
      return [200,{ok:true,configured:true,sandbox:false,url,ref,asset:'USDC',network:'base',expiresInSec:300}];},
    async check(wallet,ref){
      if(!REF.test(String(ref??'')))return [400,{ok:false,error:'bad_ref'}];const rec=kv?.get(K(wallet,ref));if(!rec)return [404,{ok:false,error:'unknown_ref'}];
      if(!onrampStatus(env).enabled)return [200,{ok:true,ref,...classify({wallet,balBefore:rec.balBefore,balNow:await bal(wallet),ageMs:now()-rec.created})}];
      let txs=[];try{const [r,j]=await cb('GET',`/onramp/v1/buy/user/${encodeURIComponent(ref)}/transactions?page_size=5`);if(r.ok)txs=Array.isArray(j?.transactions)?j.transactions:[];}catch{}
      const out=classify({wallet,txs,balBefore:rec.balBefore,balNow:await bal(wallet),ageMs:now()-rec.created});
      slog('onramp_status',{ref,/* t1406 (decision 191 item 4): no wallet in logs */state:out.state});return [200,{ok:true,ref,...out}];}};}

// ---------------------------------------------------------------------------------------------------------------------------
// APPLE PAY DIRECT (Headless Onramp, v2 Onramp Order API). PRIMARY path (owner 2026-10-27 t566): guest checkout, no Coinbase
// sign-in, Coinbase buys AND sends straight to destinationAddress = this wallet; never lands in a Coinbase account.
// KIPURSE_ONRAMP_HEADLESS = off (default) | sandbox (partnerUserRef "sandbox-…", fake Apple Pay sheet, never charged) | live.
// t1397 (decision 183): the guest-checkout OTP flow (Kipurse collecting phone + email) was removed; only the embedded order below remains.

export function orderState(o){const st=String(o?.status??'');const amt=o?.purchaseAmount!=null?String(o.purchaseAmount):null;
  if(o?.destinationAddress&&o.__wallet&&lc(o.destinationAddress)!==lc(o.__wallet))return {state:'wrong_destination',amount:amt};
  if(st.endsWith('COMPLETED'))return o?.txHash?{state:'arrived',amount:amt,txHash:String(o.txHash),verified:'coinbase_send'}:{state:'arriving',amount:amt};
  if(st.endsWith('FAILED'))return {state:'failed',amount:amt};
  if(st.endsWith('PROCESSING'))return {state:'arriving',amount:amt};
  return {state:'awaiting_payment',amount:amt};}
/** t1437 / decision 210: never put Coinbase's raw English errorMessage in the App-facing body. Map to [zh] / English; log a redacted copy only.
 *  t1439 / decision 211: also mask 0x wallet addresses in that log path (t1406: no wallet addresses in logs). */
export function maskLogAddress(a){
  const s=String(a??'');
  return ADDR.test(s)?s.slice(0,6)+'…'+s.slice(-4):'?';
}
export function redactLogText(s,lim=200){
  return redactEsimText(String(s??'')).slice(0,lim)   // t1655: eSIM LPA codes never reach logs
    .replace(/0x[0-9a-fA-F]{40}/g,m=>m.slice(0,6)+'…'+m.slice(-4))
    .replace(/-----BEGIN[\s\S]+?-----END[^\n]+-----/g,'[redacted]')
    .replace(/\b(bearer\s+)[A-Za-z0-9._\-+=\/]+/gi,'$1[redacted]')
    .replace(/\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g,'[redacted]')
    .replace(/\+?\d[\d\s\-()]{7,}\d/g,'[redacted]');
}
export function redactLogValue(v,depth=0){
  if(depth>6||v==null)return v;
  if(typeof v==='string')return redactLogText(v,1000);
  if(typeof v==='number'||typeof v==='boolean')return v;
  if(Array.isArray(v))return v.map(x=>redactLogValue(x,depth+1));
  if(typeof v==='object'){const o={};for(const [k,x] of Object.entries(v))o[k]=redactLogValue(x,depth+1);return o;}
  return v;
}
export function redactCoinbaseErrorMessage(s){return redactLogText(s,200);}

/** t1482 / decision 217: Apple Pay (Headless, embedded) amount range follows Coinbase, not a fixed $500.
 *  Coinbase docs (Headless Onramp > Limits Upgrade; Onramp FAQ): Guest Checkout Apple Pay minimum is about $5; weekly spend defaults to $500
 *  (rolling 7 days) and is raised dynamically per user up to $2,500; POST /v2/onramp/limits needs the user's
 *  verified phone number, which Kipurse never collects (Coinbase collects it in the embedded page), so the server cannot ask for one user's limit:
 *  it allows up to Coinbase's product maximum and Coinbase enforces each user's own limits (guest_transaction_limit / guest_transaction_count); the app answers a guest-ineligible refusal by opening the hosted purchase page (t1570, no limit wording). */
export const COINBASE_GUEST_MIN_USD=5;
export const COINBASE_GUEST_MAX_USD=2500;
export function applePayLimits(env=process.env){
  const v=Number(env.KIPURSE_ONRAMP_MAX_USD);   // optional operator override, can only lower the cap (never above Coinbase's product max)
  const max=Number.isFinite(v)&&v>=COINBASE_GUEST_MIN_USD&&v<=COINBASE_GUEST_MAX_USD?v:COINBASE_GUEST_MAX_USD;
  return {min:COINBASE_GUEST_MIN_USD,max};
}
const ONRAMP_CB_MSG={
  invalid_request:'充值请求无效，钱没有动。 / That top-up request was not valid. No money moved.',
  guest_permission_denied:'这项充值暂未开通，钱没有动。 / This top-up option is not enabled yet. No money moved.',
  unauthorized:'充值服务暂时无法验证，钱没有动。 / The top-up service could not be verified right now. No money moved.',
  unauthenticated:'充值服务暂时无法验证，钱没有动。 / The top-up service could not be verified right now. No money moved.',
  forbidden:'这项充值暂未开通，钱没有动。 / This top-up option is not enabled yet. No money moved.',
  rate_limit:'请求太频繁，钱没有动。请稍后再试。 / Too many attempts. No money moved. Please try again later.',
  rate_limited:'请求太频繁，钱没有动。请稍后再试。 / Too many attempts. No money moved. Please try again later.',
  too_many_requests:'请求太频繁，钱没有动。请稍后再试。 / Too many attempts. No money moved. Please try again later.',
  guest_transaction_limit:'现在不能直接用 Apple Pay 买，钱没有动。请用 Coinbase 账户购买，或用「从 Coinbase 钱包转入」。 / Buying directly with Apple Pay isn\'t available right now. No money moved. Buy with your Coinbase account, or use "Move in from Coinbase Wallet".',
  guest_transaction_count:'现在不能直接用 Apple Pay 买，钱没有动。请用 Coinbase 账户购买，或用「从 Coinbase 钱包转入」。 / Buying directly with Apple Pay isn\'t available right now. No money moved. Buy with your Coinbase account, or use "Move in from Coinbase Wallet".',
  daily_transaction_limit_exceeded:'你今天在 Coinbase 的购买已达上限，钱没有动。请明天再试，或用「从 Coinbase 钱包转入」。 / You reached your Coinbase daily buying limit. No money moved. Try again tomorrow, or use "Move in from Coinbase Wallet".',
  daily_amount_limit_exceeded:'你今天在 Coinbase 的购买已达上限，钱没有动。请明天再试，或用「从 Coinbase 钱包转入」。 / You reached your Coinbase daily buying limit. No money moved. Try again tomorrow, or use "Move in from Coinbase Wallet".',
  guest_daily_transaction_count:'你今天在 Coinbase 的购买已达上限，钱没有动。请明天再试，或用「从 Coinbase 钱包转入」。 / You reached your Coinbase daily buying limit. No money moved. Try again tomorrow, or use "Move in from Coinbase Wallet".',   // unofficial alias of the two official daily-limit types above; same honest text, no invented figures
};
const ONRAMP_CB_DEFAULT='充值暂时不可用，钱没有动。 / Top-up is not available right now. No money moved.';
export function coinbaseOnrampClientError(st,j){
  const typ=String(j?.errorType??'').trim();
  const error=typ?('coinbase_'+typ):('coinbase_'+String(st));
  return {ok:false,error,noMoneyMoved:true,message:ONRAMP_CB_MSG[typ]||ONRAMP_CB_DEFAULT};
}
export function coinbaseOnrampLogError(st,j){
  return {status:st,errorType:j?.errorType??null,errorMessage:redactCoinbaseErrorMessage(j?.errorMessage)};
}

export function createApplePay({env=process.env,fetchFn=globalThis.fetch,jwt,kv,log=()=>{},now=()=>Date.now()}={}){
  const slog=(n,d)=>log(n,d===undefined?d:redactLogValue(d));
  const sign=jwt??(async(o)=>(await import('@coinbase/cdp-sdk/auth')).generateJwt(o));
  const mode=()=>applePayMode(env);
  const call=async(method,path,body)=>{const j=JSON.parse(readFileSync(env.KIPURSE_ONRAMP_KEY_FILE,'utf8'));let k={apiKeyId:String(j.id??j.name??''),apiKeySecret:String(j.privateKey??'')};let t;
    try{t=await sign({...k,requestMethod:method,requestHost:CDP_HOST,requestPath:path,expiresIn:120});}finally{k=null;}
    const r=await fetchFn('https://'+CDP_HOST+path,{method,headers:{authorization:'Bearer '+t,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return [r.status,await r.json().catch(()=>({}))];};
  const OK=(w,ref)=>`onrampo:${lc(w)}:${ref}`;
  const cbErr=(st,j)=>coinbaseOnrampClientError(st,j);
  /** used by orderEmbedded(): place the Coinbase order; never accept a destination other than this wallet. */
  const place=async(wallet,ref,body,m)=>{
      const [st,j]=await call('POST','/platform/v2/onramp/orders',body);const o=j?.order??{};
      const fail=st>=300||!o.orderId||!j?.paymentLink?.url;
      slog('onramp_applepay_order',{ref,/* t1406 (decision 191 item 4): no wallet in logs */status:st,mode:m,orderStatus:o.status??null,...(fail?coinbaseOnrampLogError(st,j):{})});
      if(fail)return [st>=500?502:400,cbErr(st,j)];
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
      const L=applePayLimits(env);const a=Number(amount);if(!Number.isFinite(a)||a<L.min||a>L.max)return [400,{ok:false,error:'bad_amount',min:L.min,max:L.max}];   // t1482: follows Coinbase (min ~$5, product max $2,500); Coinbase enforces the per-user weekly limit
      const ref=(m==='sandbox'?'sandbox-':'')+'kp-'+randomBytes(12).toString('hex');
      const body={partnerUserRef:ref,destinationAddress:wallet,destinationNetwork:'base',purchaseCurrency:'USDC',paymentCurrency:'USD',paymentAmount:a.toFixed(2),paymentMethod:'GUEST_CHECKOUT_APPLE_PAY',
        ...(clientIp&&/^[0-9a-fA-F:.]{3,45}$/.test(clientIp)?{clientIp}:{})};
      return place(wallet,ref,body,m);},
    async status(wallet,ref){if(!REF.test(String(ref??'')))return [400,{ok:false,error:'bad_ref'}];const rec=kv?.get(OK(wallet,ref));if(!rec)return [404,{ok:false,error:'unknown_ref'}];
      if(mode()==='off')return [200,{ok:true,ref,state:'unknown'}];
      const [st,j]=await call('GET',`/platform/v2/onramp/orders/${encodeURIComponent(rec.orderId)}`);if(st>=300)return [200,{ok:true,ref,state:'unknown'}];
      const out=orderState({...(j?.order??j??{}),__wallet:wallet});slog('onramp_applepay_status',{ref,/* t1406 (decision 191 item 4): no wallet in logs */state:out.state});return [200,{ok:true,ref,...out}];}};}
/** t1401 S1 (was t864): per-wallet limiter for Apple Pay embedded orders (10 / 10 min). Destination is always the session wallet. */
export function sessionLimiter({max=10,windowMs=10*60e3,now=()=>Date.now()}={}){const m=new Map();
  return (w)=>{const k=String(w??'').toLowerCase(),t=now(),a=(m.get(k)??[]).filter(x=>t-x<windowMs);if(a.length>=max){m.set(k,a);return false;}a.push(t);m.set(k,a);if(m.size>1000)m.clear();return true;};}
