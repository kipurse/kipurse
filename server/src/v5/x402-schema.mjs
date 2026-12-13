// SPDX-License-Identifier: Apache-2.0
// t1677 (Claude #285(3) / #289): STRICT x402 exact/EVM payment-payload schema, the same shape rule the Coinbase CDP facilitator
// enforces before any on-chain check (its request schema rejected our 32-byte signature, accepted >= 65 bytes; decision 360 [zh] 2).
// The official @x402/evm facilitator does NOT check the length, so the fork matrix must run this check on every X-PAYMENT it receives.
const HEX=/^0x(?:[0-9a-fA-F]{2})+$/,ADDR=/^0x[0-9a-fA-F]{40}$/,B32=/^0x[0-9a-fA-F]{64}$/,UINT=/^(0|[1-9][0-9]{0,77})$/;
export const MIN_SIGNATURE_BYTES=65;
/** Returns null when the decoded payment payload passes, else {path, reason} (first failure). */
export function checkX402ExactEvmPayload(p){
  if(!p||typeof p!=='object')return {path:'/',reason:'not_an_object'};
  const v=p.x402Version;if(v!==1&&v!==2)return {path:'/x402Version',reason:'must_be_1_or_2'};
  if(v===1){if(p.scheme!=='exact')return {path:'/scheme',reason:'must_be_exact'};if(typeof p.network!=='string'||!p.network)return {path:'/network',reason:'required'};}
  else{if(!p.accepted||typeof p.accepted!=='object')return {path:'/accepted',reason:'required'};if(p.accepted.scheme!=='exact')return {path:'/accepted/scheme',reason:'must_be_exact'};}
  const pl=p.payload;if(!pl||typeof pl!=='object')return {path:'/payload',reason:'required'};
  const s=pl.signature;if(typeof s!=='string'||!HEX.test(s))return {path:'/payload/signature',reason:'must_be_hex_bytes'};
  if((s.length-2)/2<MIN_SIGNATURE_BYTES)return {path:'/payload/signature',reason:'shorter_than_'+MIN_SIGNATURE_BYTES+'_bytes'};
  const a=pl.authorization;if(!a||typeof a!=='object')return {path:'/payload/authorization',reason:'required'};
  for(const k of ['from','to'])if(typeof a[k]!=='string'||!ADDR.test(a[k]))return {path:'/payload/authorization/'+k,reason:'must_be_address'};
  for(const k of ['value','validAfter','validBefore'])if(typeof a[k]!=='string'||!UINT.test(a[k]))return {path:'/payload/authorization/'+k,reason:'must_be_uint_string'};
  if(typeof a.nonce!=='string'||!B32.test(a.nonce))return {path:'/payload/authorization/nonce',reason:'must_be_bytes32'};
  return null;}
export function checkX402Header(value){let p;try{p=JSON.parse(Buffer.from(String(value),'base64').toString());}catch{return {path:'/',reason:'not_base64_json'};}return checkX402ExactEvmPayload(p);}
