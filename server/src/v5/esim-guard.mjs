// SPDX-License-Identifier: AGPL-3.0-only
// t1655 (decision 354, SPEC v5.2 #10 / Claude #254 #264): an eSIM LPA activation code IS the product. It may only live in the phone Keychain.
// It must never reach server logs, MCP results shown to any AI, or receipt fields. This guard is applied to every MCP result (mcp.mjs txt) and every log line (onramp redactLogText).
export const ESIM_REDACTED='[esim-activation-redacted]';
// LPA:1$<SM-DP+ address>$<matching id>[$...]  (GSMA SGP.22 activation code), also URL-encoded and lower-case variants.
export const LPA_RE=/LPA(?::|%3A)1(?:\$|%24)[^\s"'<>\\,;]+/gi;
const SECRET_KEY_RE=/^(lpa|lpa_?string|activation_?code|activationcode|esim_?activation|matching_?id|matchingid|qr_?code|qrcode|qr_?data|smdp_?activation|confirmation_?code|install_?code)$/i;
export function redactEsimText(s){return String(s).replace(LPA_RE,ESIM_REDACTED);}
export function redactEsimValue(v,depth=0){
  if(depth>12||v==null)return v;
  if(typeof v==='string')return redactEsimText(v);
  if(typeof v!=='object')return v;
  if(Array.isArray(v))return v.map(x=>redactEsimValue(x,depth+1));
  const o={};for(const [k,x] of Object.entries(v))o[k]=SECRET_KEY_RE.test(k)&&x!=null&&x!==''?ESIM_REDACTED:redactEsimValue(x,depth+1);return o;
}
