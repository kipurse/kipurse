// SPDX-License-Identifier: AGPL-3.0-only
// t1490 G0 follow-ups (Claude #54 / #56 / decision 219): classify a non-402 merchant HTTP response so an AI cannot
// read a web page, a redirect, a 4xx/5xx, or a checkout/cart JSON as a completed purchase.
export const NOT_PURCHASED_STATES=Object.freeze(['no_payment_request_found','fetch_not_payable','redirect_not_followed','checkout_requires_user_payment','already_paid_order_receipt','free_content_not_a_purchase']);

const URLISH_KEY=/^(url|href|link)$/i;
const CHECKOUT_URL_KEY_SKIP=/template|pattern|schema|example|prefix|base/i;
function isStrongCheckoutUrlKey(kn){
  const compact=String(kn).toLowerCase().replace(/[_-]/g,'');
  if(CHECKOUT_URL_KEY_SKIP.test(kn)||compact==='hostedurl'||compact==='continueuri'||compact==='redirecturl')return false;
  return /^(checkouturl|continueurl|paymenturl|hostedinvoiceurl|invoiceurl|checkoutsessionurl|paymentpageurl)$/.test(compact);
}
function isJumpUrlKey(kn){
  const compact=String(kn).toLowerCase().replace(/[_-]/g,'');
  return URLISH_KEY.test(kn)||/^(hostedurl|redirecturl|checkoutpage)$/.test(compact);
}
const PAYMENT_LINK_KEY=/^(paymentlink|payurl|paylink|checkoutlink|paymenturl)$/;
const SHOPIFY_CHECKOUT_GID=/gid:\/\/shopify\/(Checkout|Cart)\b/i;
const SHOPIFY_ORDER_GID=/gid:\/\/shopify\/Order\b/i;
const PAID_STATUS_RE=/^(paid|partially_paid|partially_refunded|refunded|captured|complete|completed|completed_successfully|success|authorized|voided|no_payment_required)$/i;
const UNPAID_STATUS_RE=/^(pending|unpaid|open|draft|requires_payment|requires_action|incomplete|not_paid)$/i;

export function headerContentType(headers){
  try{return String(headers?.get?.('content-type')??headers?.['content-type']??headers?.['Content-Type']??'');}catch{return '';}
}
export function headerLocation(headers){
  try{return headers?.get?.('location')??headers?.location??headers?.Location??null;}catch{return null;}
}

/** Strip BOM, leading whitespace, HTML comments and an XML declaration so we can see the real root tag. */
function leadingMarkup(body){
  let s=String(body??'').replace(/^\uFEFF/,'').slice(0,4096);
  for(let i=0;i<30;i++){
    const n=s.replace(/^(?:\s+|\uFEFF|<!--[\s\S]*?-->|<\?xml\b[\s\S]*?\?>)/i,'');
    if(n===s)break;s=n;
  }
  return s.replace(/^\s+/,'');
}

export function looksLikeHtmlPage(contentType,body){
  const t=String(contentType??'').split(';')[0].trim().toLowerCase();
  if(t==='text/html'||t==='application/xhtml+xml'||t==='text/xhtml')return true;
  // A JSON/JSON-LD body is never an HTML page, even if a string field contains "<body>" or an HTML fragment.
  if(t==='application/json'||t==='application/ld+json'||t.endsWith('+json'))return false;
  const head=leadingMarkup(body);
  return /^(<!DOCTYPE\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/i.test(head);
}

function positiveAmount(v){
  if(v==null||v==='')return false;
  if(typeof v==='number')return Number.isFinite(v)&&v>0;
  if(typeof v==='bigint')return v>0n;
  if(typeof v==='object'&&v&&(v.amount!=null||v.value!=null||v.total!=null))return positiveAmount(v.amount??v.value??v.total);
  const s=String(v).trim();
  if(!s||/^(0+|0+\.0+|0*\.0+)$/.test(s.replace(/[^0-9.]/g,''))){
    const n=Number(s.replace(/[^0-9.]+/g,''));
    return Number.isFinite(n)&&n>0;
  }
  const n=Number(s.replace(/[^0-9.]+/g,''));
  return Number.isFinite(n)&&n>0;
}

/** Only url/href/link values count, and only with a strong checkout path or host — not a blog /checkout/ mention. */
function urlLooksLikeCheckoutPage(s){
  try{
    const u=new URL(String(s));
    const path=u.pathname||'';
    if(path.startsWith('/checkouts/'))return true;
    if(/^(checkout\.stripe\.com|pay\.stripe\.com)$/i.test(u.hostname)&&(/^\/c\/pay\//.test(path)||path.startsWith('/checkout')))return true;
    if(/^(commerce\.coinbase\.com|pay\.coinbase\.com|hosted\.coinbase\.com)$/i.test(u.hostname))return true;
    if(/\/cart\/c\//.test(path))return true;
    return false;
  }catch{return false;}
}

function walkCheckoutSignals(v,acc,depth=0,seen=new Set()){
  if(v==null||depth>16)return acc;
  if(typeof v==='string'){
    if(SHOPIFY_CHECKOUT_GID.test(v))acc.checkoutGid=true;
    if(SHOPIFY_ORDER_GID.test(v))acc.orderGid=true;
    const t=v.trim();
    if((t.startsWith('{')||t.startsWith('['))&&t.length>1&&t.length<=200000&&depth<16){
      try{walkCheckoutSignals(JSON.parse(t),acc,depth+1,seen);}catch{}
    }
    return acc;
  }
  if(typeof v!=='object')return acc;
  if(seen.has(v))return acc;seen.add(v);
  if(Array.isArray(v)){for(const x of v)walkCheckoutSignals(x,acc,depth+1,seen);return acc;}
  const typ=String(v.object??v.type??v.kind??'');
  if(/checkout\.session/i.test(typ)||/^invoice$/i.test(typ))acc.stripeCheckout=true;
  if(/^(checkout|cart)$/i.test(typ))acc.checkoutType=true;
  if(/^order$/i.test(typ))acc.orderType=true;
  const fin=v.financial_status??v.financialStatus??v.payment_status??v.paymentStatus??(v.paid===true?'paid':v.paid===false?'unpaid':undefined)??(typ&&v.status);
  if(fin!=null&&fin!=='')acc.financialStatuses.push(String(fin));
  const thisPaid=PAID_STATUS_RE.test(String(v.payment_status??v.paymentStatus??v.status??(v.paid===true?'paid':'')));
  const paidEnvelope=thisPaid&&(/checkout\.session/i.test(typ)||/^invoice$/i.test(typ)||/^order$/i.test(typ));
  if(v.ucp&&typeof v.ucp==='object'&&(v.ucp.capabilities?.['dev.ucp.shopping.checkout']||v.ucp.capabilities?.['dev.ucp.shopping.cart']))acc.ucp=true;
  if(v.payment_handlers||v.paymentHandlers)acc.handlers=true;
  if(v.payment&&typeof v.payment==='object'&&(v.payment.instruments||v.payment.selected_instrument_id||v.payment.selectedInstrumentId))acc.handlers=true;
  if(/checkout\.session/i.test(typ)&&!thisPaid&&v.url)acc.checkoutUrl=true;
  for(const [k,val] of Object.entries(v)){
    const kn=String(k);
    if(!paidEnvelope&&isStrongCheckoutUrlKey(kn)&&val!=null&&val!=='')acc.checkoutUrl=true;
    if(!paidEnvelope&&PAYMENT_LINK_KEY.test(kn.toLowerCase().replace(/[_-]/g,''))&&val!=null&&val!=='')acc.checkoutUrl=true;
    if(!paidEnvelope&&isJumpUrlKey(kn)&&typeof val==='string'&&urlLooksLikeCheckoutPage(val))acc.checkoutUrl=true;
    if(/^(amount_due|amountdue|amountDue|presentment_total|presentmenttotal)$/i.test(kn.replace(/[_-]/g,''))&&positiveAmount(val))acc.amountDue=true;
    const knorm=kn.toLowerCase().replace(/[_-]/g,'');
    if(/^(lineitems|lines)$/.test(knorm)&&val!=null)acc.hasLines=true;
    if(/^(total|price|amount|subtotal|totalprice|currenttotalprice)$/.test(knorm)&&val!=null&&val!=='')acc.hasTotal=true;
    if(/^(checkout|cart)$/i.test(kn)&&val&&typeof val==='object')acc.checkoutType=true;
    if(/^order$/i.test(kn)&&val&&typeof val==='object')acc.orderType=true;
    walkCheckoutSignals(val,acc,depth+1,seen);
  }
  return acc;
}

function signalsOf(v){
  return walkCheckoutSignals(v,{checkoutUrl:false,checkoutGid:false,orderGid:false,handlers:false,ucp:false,amountDue:false,stripeCheckout:false,checkoutType:false,orderType:false,hasLines:false,hasTotal:false,financialStatuses:[]});
}
function hasOpenCheckoutSignals(a){
  if(a.checkoutUrl||a.checkoutGid||a.handlers||a.ucp||a.amountDue||a.checkoutType)return true;
  if(a.financialStatuses.some(s=>UNPAID_STATUS_RE.test(s)))return true;
  return false;
}
function isPaidReceiptSignals(a){
  if(hasOpenCheckoutSignals(a))return false;
  const paid=a.financialStatuses.some(s=>PAID_STATUS_RE.test(s));
  const unpaid=a.financialStatuses.some(s=>UNPAID_STATUS_RE.test(s));
  if(unpaid&&!paid)return false;
  return paid&&(a.orderGid||a.orderType||a.stripeCheckout);
}
function isCheckoutSignals(a){
  if(isPaidReceiptSignals(a))return false;
  if(hasOpenCheckoutSignals(a)||a.checkoutUrl||a.checkoutGid||a.handlers||a.ucp||a.amountDue||a.checkoutType)return true;
  if(a.stripeCheckout)return true;
  if(a.orderGid||(a.orderType&&(a.hasLines||a.hasTotal)))return true;
  return false;
}

export function looksLikeCheckoutPayload(v){
  try{return isCheckoutSignals(signalsOf(v));}catch{return false;}
}
export function looksLikePaidOrderReceipt(v){
  try{return isPaidReceiptSignals(signalsOf(v));}catch{return false;}
}

export function looksLikeCheckoutBody(body,contentType){
  const t=String(contentType??'').split(';')[0].trim().toLowerCase();
  const s=String(body??'').replace(/^\uFEFF/,'').trim();
  if(!s)return false;
  const maybeJson=t==='application/json'||t==='application/ld+json'||t.endsWith('+json')||t===''||t==='text/plain'||s.startsWith('{')||s.startsWith('[');
  if(!maybeJson)return false;
  if(!(s.startsWith('{')||s.startsWith('[')))return false;
  try{return looksLikeCheckoutPayload(JSON.parse(s));}catch{return false;}
}
function looksLikePaidOrderReceiptBody(body,contentType){
  const t=String(contentType??'').split(';')[0].trim().toLowerCase();
  const s=String(body??'').replace(/^\uFEFF/,'').trim();
  if(!s||!(s.startsWith('{')||s.startsWith('[')))return false;
  const maybeJson=t==='application/json'||t==='application/ld+json'||t.endsWith('+json')||t===''||t==='text/plain'||s.startsWith('{')||s.startsWith('[');
  if(!maybeJson)return false;
  try{return looksLikePaidOrderReceipt(JSON.parse(s));}catch{return false;}
}

export function isRedirectRefusedError(e){
  const msg=String(e?.message??e??'');
  return /redirect refused/i.test(msg)||(e instanceof TypeError&&/redirect/i.test(msg)&&!/redirected?\s+too/i.test(msg));
}

export function isNetworkFetchError(e){
  if(!e||isRedirectRefusedError(e))return false;
  const code=String(e.code??e.cause?.code??'');
  const msg=String(e.message??e??'');
  const name=String(e.name??'');
  if(/^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|CERT_|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|ABORT_ERR|UND_ERR|ETIME|ERR_SOCKET)/i.test(code))return true;
  if(name==='TimeoutError'||name==='AbortError')return true;
  if(e instanceof TypeError&&/fetch failed|network|ECONN|ENOTFOUND|ETIMEDOUT|certificate|SSL|TLS|aborted|timeout|socket/i.test(msg))return true;
  if(/fetch failed|getaddrinfo|certificate|SSL|TLS handshake|aborted|the operation was aborted|timeout/i.test(msg))return true;
  return false;
}

/** After a reservation was prepared, the merchant follow-up request failed. Do not pay again. */
export function paymentAttemptUnconfirmed({purchaseKey,reason,status}={}){
  const zh='付款可能已经发出或已预留，但没有从商家拿到确认。不要再付一次；请用同一个幂等键查看结果。';
  const en='A payment may already have been sent or reserved, but the merchant did not confirm it. Do not pay again; check the result with the same idempotency key.';
  return {state:'payment_not_accepted',reason:reason??'merchant_unreachable_after_prepare',status:status??null,purchaseKey:purchaseKey??null,nothingPaid:false,purchased:'unknown',decision:'wait',retryable:true,next_step:'do_not_pay_again_check_status_same_idempotencyKey',say_to_user:zh+' / '+en};
}

const SAY={
  no_payment_request_found:{
    zh:'没有买到任何东西，也没有扣款：这个页面没有可付的付款请求。请打开你拿到的页面链接，先确认是你要买的店，再自己在页面里付款。',
    en:'Nothing was purchased and nothing was charged: this page has no payable payment request. Open the page link you were given, check that it is the shop you meant, then pay on the page yourself.'
  },
  checkout_requires_user_payment:{
    zh:'没有买到任何东西，也没有扣款：这是需要你自己在页面里完成的结账，启付现在不能代付。请打开你拿到的页面链接，先确认是你要买的店，再自己付款。',
    en:'Nothing was purchased and nothing was charged: this is a checkout the user must finish on the page; Kipurse cannot pay it for them. Open the page link you were given, check that it is the shop you meant, then pay on the page yourself.'
  },
  redirect_not_followed:{
    zh:'没有买到任何东西，也没有扣款：这个地址会跳转到另一页，启付不会跟随跳转。请打开你拿到的页面链接，先确认是你要买的店，再自己付款。',
    en:'Nothing was purchased and nothing was charged: this address redirects to another page, and Kipurse does not follow redirects. Open the page link you were given, check that it is the shop you meant, then pay on the page yourself.'
  },
  already_paid_order_receipt:{
    zh:'这份内容自称是已付款的订单回执，不能证明你已经买到了，启付也没有付款。请打开你拿到的页面链接，先确认是你要买的店，再核对；不要把它当成启付已经买成。',
    en:'This content claims to be a paid order receipt; that does not prove you bought anything, and Kipurse did not pay. Open the page link you were given, check that it is the shop you meant, then read it. Do not treat this as a completed Kipurse purchase.'
  },
  free_content_not_a_purchase:{
    zh:'没有买到任何东西，也没有扣款：拿到的是一份不用付款的内容，不是这次要买的商品。请打开你拿到的页面链接，先确认是你要买的店，再自己付款。',
    en:'Nothing was purchased and nothing was charged: what came back is free content, not the purchase you asked for. Open the page link you were given, check that it is the shop you meant, then pay on the page yourself.'
  },
  fetch_not_payable:{
    zh:(st)=>st?('没有买到任何东西，也没有扣款：打开这个地址得到了 HTTP '+st+'，没有完成购买。'):'没有买到任何东西，也没有扣款：打不开这个地址（网络错误），没有完成购买。',
    en:(st)=>st?('Nothing was purchased and nothing was charged: this address returned HTTP '+st+', and the purchase was not completed.'):'Nothing was purchased and nothing was charged: this address could not be opened (a network error), and the purchase was not completed.'
  }
};

export function notPurchasedResult({state,reason,status}={}){
  const st=state??'fetch_not_payable';
  const pack=SAY[st]??SAY.fetch_not_payable;
  const zh=typeof pack.zh==='function'?pack.zh(status):pack.zh;
  const en=typeof pack.en==='function'?pack.en(status):pack.en;
  const next=st==='already_paid_order_receipt'?'do_not_pay_again_check_the_receipt'
    :(st==='redirect_not_followed'||st==='checkout_requires_user_payment'||st==='no_payment_request_found'||st==='free_content_not_a_purchase'
      ?'open_page_link_user_pays_themselves':'check_url_or_open_page_link_user_pays_themselves');
  return {state:st,reason:reason??st,status:status??null,nothingPaid:true,purchased:false,decision:'refuse',next_step:next,say_to_user:zh+' / '+en};
}

/** Classify a non-402 merchant response (or a redirect throw). */
export function classifyMerchantResponse({status,contentType,body,headers}={}){
  const ct=contentType??headerContentType(headers);
  const loc=headerLocation(headers);
  const st=Number(status);
  if(Number.isFinite(st)&&st>=300&&st<400){
    if(loc)return notPurchasedResult({state:'redirect_not_followed',reason:'redirect_not_followed',status:st});
    return notPurchasedResult({state:'fetch_not_payable',reason:'http_'+st,status:st});
  }
  if(Number.isFinite(st)&&st>=500)return notPurchasedResult({state:'fetch_not_payable',reason:'http_'+st,status:st});
  if(Number.isFinite(st)&&st>=400)return notPurchasedResult({state:'fetch_not_payable',reason:'http_'+st,status:st});
  if(looksLikeHtmlPage(ct,body))return notPurchasedResult({state:'no_payment_request_found',reason:'no_payment_request_found',status:Number.isFinite(st)?st:200});
  if(looksLikePaidOrderReceiptBody(body,ct))return notPurchasedResult({state:'already_paid_order_receipt',reason:'already_paid_order_receipt',status:Number.isFinite(st)?st:200});
  if(looksLikeCheckoutBody(body,ct))return notPurchasedResult({state:'checkout_requires_user_payment',reason:'checkout_requires_user_payment',status:Number.isFinite(st)?st:200});
  if(Number.isFinite(st)&&st>=200&&st<300)return {state:'no_payment_needed',status:st,body};
  if(Number.isFinite(st))return notPurchasedResult({state:'fetch_not_payable',reason:'http_'+st,status:st});
  return notPurchasedResult({state:'fetch_not_payable',reason:'unreadable_response',status:st});
}

/**
 * Replay of a cached paidFetch answer. If an old no_payment_needed row is actually an HTML page or a checkout, reclassify it.
 * If there is not enough of the body to tell, the caller should bypass the cache and refetch (safe: nothing was paid).
 * @returns {{action:'keep'}|{action:'replace',result:object}|{action:'bypass'}}
 */
export function reclassifyCachedPaidFetch(cached){
  if(!cached||typeof cached!=='object')return {action:'bypass'};
  if(cached.state==='paid'||cached.state==='paid_by_other_agent'||cached.state==='already_paid'||cached.txHash)return {action:'keep'};
  if(cached.state==='rejected')return {action:'keep'};
  if(NOT_PURCHASED_STATES.includes(cached.state)){
    const fresh=notPurchasedResult({state:cached.state,reason:cached.reason??cached.state,status:cached.status});
    return {action:'replace',result:{...cached,...fresh}};
  }
  if(cached.state==='no_payment_needed'){
    const hasBody=cached.body!=null&&String(cached.body).length>0;
    const ct=cached.contentType??cached.content_type??'';
    if(!hasBody&&!ct)return {action:'bypass'};
    const c=classifyMerchantResponse({status:cached.status??200,contentType:ct,body:cached.body,headers:cached.headers});
    if(c.state&&c.state!=='no_payment_needed')return {action:'replace',result:c};
    return {action:'keep'};
  }
  return {action:'keep'};
}


/** Mark a delivered payment as purchased:true, or leave reserved-but-unconfirmed as purchased:"unknown". */
export function stampPurchaseFlag(out){
  if(!out||typeof out!=='object'||Array.isArray(out))return out;
  if(['paid','paid_by_other_agent','already_paid'].includes(out.state))return {...out,purchased:true,nothingPaid:false};
  if(out.state==='payment_not_accepted'||(out.nothingPaid===false&&out.purchaseKey&&out.purchased!==true&&out.purchased!==false))
    return {...out,purchased:out.purchased??'unknown'};
  return out;
}

/** HTTP status for /v1/* JSON answers. 200 = a resource or a payment answer was delivered; 422 = nothing purchased (or a policy refusal). */
export function httpStatusForEngineResult(out){
  if(!out||typeof out!=='object')return 200;
  if(out.state==='rejected')return String(out.reason??'').startsWith('idempotency')?409:422;
  if(out.state==='payment_not_accepted')return 200;
  if(out.purchased===false||NOT_PURCHASED_STATES.includes(out.state))return 422;
  return 200;
}
