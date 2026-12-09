// SPDX-License-Identifier: AGPL-3.0-only
// t1433 / decision 207: a sandbox review instance must be incapable of moving real funds.
// Deny-by-default: only /healthz, /metrics and the sandbox Onramp routes stay open (the reviewer email sign-in was removed, t1528).
// Message format is "[zh]" so withLang can pick one language (see i18n.mjs).

export const SANDBOX_NO_MAINNET={
  ok:false,
  error:'sandbox_no_mainnet',
  noMoneyMoved:true,
  message:'这是评审用的沙盒服务器，不能开通主网钱包，也不能动真实资金。 / This is the sandbox review server. It cannot open a mainnet wallet or move real funds.'
};

/** True on the isolated reviewer instance. Prod must never match (public base is pay.kipurse.com). */
export function sandboxNoMainnet(env=process.env){
  if(env.KIPURSE_SANDBOX_NO_MAINNET==='1')return true;
  if(env.KIPURSE_EMAIL_SIGNIN==='sandbox')return true;
  return /^https:\/\/sandbox\.kipurse\.com\/?$/i.test(String(env.KIPURSE_PUBLIC_BASE??''));
}

export function corePath(pathname){
  const p=String(pathname??'');
  const m=/^\/t\/0x[0-9a-fA-F]{40}(\/.*)?$/.exec(p);
  return m?(m[1]||'/'):p;
}

/** Reviewer-only paths that may stay open on a locked sandbox instance. */
export function isSandboxReviewPath(pathname){
  const p=corePath(pathname);
  if(p==='/healthz'||p==='/metrics')return true;
  return /^\/phone\/onramp\/(applepay\/(embedded|status)|session|status)$/.test(p);
}

/** null if the request may proceed; otherwise [status, body]. */
export function refuseIfSandboxNoMainnet(pathname,env=process.env){
  if(!sandboxNoMainnet(env))return null;
  if(isSandboxReviewPath(pathname))return null;
  return [403,SANDBOX_NO_MAINNET];
}
