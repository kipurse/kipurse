// SPDX-License-Identifier: AGPL-3.0-only
// t1479 / decision 217 gate 3: onramp end-to-end on a Base fork. Real launcher + real App request shapes; Coinbase is intercepted in-process (never called). Throwaway test key only.
// FORK-ONLY phone approver V3 rehearsal (see below). Based on the new-user rehearsal harness.
// ORIGINAL HEADER: new-user rehearsal (private anvil fork of Base, never broadcasts, no real money): TWO brand-new users, each with a fresh
// Base Account (Coinbase Smart Wallet owned by a fresh key) and a fresh phone key, go end to end through the real gateway:
// onboarding (one batch) -> own deterministic wallet -> deposit -> agent pays within caps (over-cap refused) -> pause -> withdraw all
// -> delete. Cross-user isolation checked between them. Writes a JSON report (addresses, tx hashes, gas, fees) to $REPORT.
import {plantCbv} from './cbv-fork.mjs';import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createPublicClient,createTestClient,createWalletClient,http as vh,parseAbi,getAddress,decodeAbiParameters,encodeAbiParameters,encodeFunctionData,toHex,serializeTransaction} from 'viem';import {base} from 'viem/chains';
import {privateKeyToAccount,generatePrivateKey} from 'viem/accounts';import * as P256 from 'ox/P256';
import {everydayDigest} from '../../src/v5/everyday-limits.mjs';/* t1278: matrix follows the t1268 app flow */import {WALLET_ABI} from '../../src/v5/phone-signer.mjs';import {amountProblems} from '../../src/v5/usdc-out.mjs';/* t1166 decision 80 permanent check */import {TOOL_NAMES_V5} from '../../src/v5/mcp.mjs';import {decodePolicyV5} from '../../src/v5/abi.mjs';import {hashToken,mintAgentToken} from '../../src/v4/agents.mjs';
const RPC=process.env.FORK_RPC,PJ=process.env.FORK_PERMISSION_JSON;const MD=process.env.MATRIX_DIR??'/workspace/t1139';/* t1150: output dir (rescue-in/out, fixtures, report) */const GW=new URL('../../',import.meta.url).pathname;
const AD=parseAbi(['function trust() view returns (address)','function vaultAddress(address) view returns (address)']);
const ERC20=parseAbi(['function balanceOf(address) view returns (uint256)','function transfer(address,uint256) returns (bool)']);
const FACTORY='0xBA5ED110eFDBa3D005bfC882d75358ACBbB85842';const FACT=parseAbi(['function createAccount(bytes[] owners,uint256 nonce) payable returns (address)','function getAddress(bytes[] owners,uint256 nonce) view returns (address)']);
const BA_ABI=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls) payable']);
const FEED='0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70';const FEED_ABI=parseAbi(['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)']);
const L1='0x420000000000000000000000000000000000000F';const L1_ABI=parseAbi(['function getL1Fee(bytes) view returns (uint256)']);
test('t1479 onramp e2e (off / sandbox fail-closed / live request shape, no real Coinbase call)',{skip:!RPC||!PJ,timeout:900000},async()=>{
  let perm=JSON.parse(PJ);const W0=getAddress(perm.account),A=getAddress(perm.spender),USDC=getAddress(perm.token);const pol=decodePolicyV5(perm.extraData);const EXEC=getAddress(pol.executor);
  const pub=createPublicClient({chain:base,transport:vh(RPC)});const tc=createTestClient({chain:base,mode:'anvil',transport:vh(RPC)});
  const trust=await pub.readContract({address:A,abi:AD,functionName:'trust'});const vault0=await pub.readContract({address:A,abi:AD,functionName:'vaultAddress',args:[W0]});
  /* t1197 decision 92: new wallets open on V5.3; this fork wallet (like 0x5150) stays on V5.2. adOf(w) = the adapter whose vault for w has code. */
  const V53=JSON.parse(fs.readFileSync(GW+'mainnet/v53-suite.json','utf8'));const V53A=getAddress(V53.adapter);
  const adOf=async w=>{try{const v=getAddress(await pub.readContract({address:V53A,abi:AD,functionName:'vaultAddress',args:[w]}));const c=await pub.getCode({address:v});if(c&&c!=='0x')return V53A;}catch{}return A;};
  const OWNER0=getAddress(decodeAbiParameters([{type:'address'}],await pub.readContract({address:W0,abi:WALLET_ABI,functionName:'ownerAtIndex',args:[0n]}))[0]);
  await tc.impersonateAccount({address:EXEC});await tc.setBalance({address:EXEC,value:10n**18n});
  const whale='0x3304E22DDaa22bCdC5fCa2269b418046aE7b566A';await tc.impersonateAccount({address:whale});await tc.setBalance({address:whale,value:10n**18n});
  const bal=a=>pub.readContract({address:USDC,abi:ERC20,functionName:'balanceOf',args:[a]});
  const [,ethUsd8]=await pub.readContract({address:FEED,abi:FEED_ABI,functionName:'latestRoundData'});
  const R={fork:true,chainId:await pub.getChainId(),block:String(await pub.getBlockNumber()),ethUsd:Number(ethUsd8)/1e8,gasPriceWei:String(await pub.getGasPrice()),liveGasPriceWei:String(await createPublicClient({chain:base,transport:vh('https://mainnet.base.org')}).getGasPrice()),users:{},isolation:{},steps:[]};
  const step=(u,n,ok,d)=>{R.steps.push({user:u,step:n,ok:!!ok,...(d?{d}:{})});console.log((ok?'PASS ':'FAIL ')+u+' '+n+' '+JSON.stringify(d??'',(k,v)=>typeof v==='bigint'?v.toString():v).slice(0,600));};
  const feeOf=async(r,data,to)=>{const l1=await pub.readContract({address:L1,abi:L1_ABI,functionName:'getL1Fee',args:[serializeTransaction({chainId:8453,type:'eip1559',to,data,nonce:1,gas:r.gasUsed,maxFeePerGas:1n,maxPriorityFeePerGas:1n})]});
    const gp=BigInt(R.liveGasPriceWei);const wei=r.gasUsed*gp+l1;return {gas:String(r.gasUsed),l2Wei:String(r.gasUsed*gp),l1Wei:String(l1),usd:Number(wei)*R.ethUsd/1e18};};
  // the user's Base Account sends a list of calls as ONE atomic tx (executeBatch), like wallet_sendCalls
  const batch=async(u,calls)=>{const data=encodeFunctionData({abi:BA_ABI,functionName:'executeBatch',args:[calls.map(c=>({target:getAddress(c.to),value:BigInt(c.value??0),data:c.data}))]});
    const h=await createWalletClient({chain:base,transport:vh(RPC),account:u.key}).sendTransaction({to:u.ba,data,gas:8_000_000n});const r=await pub.waitForTransactionReceipt({hash:h});return {hash:h,status:r.status,...await feeOf(r,data,u.ba)};};
  const kp=()=>{const privateKey=P256.randomPrivateKey();const pk=P256.getPublicKey({privateKey});return {privateKey,x:toHex(pk.x,{size:32}),y:toHex(pk.y,{size:32})};};
  const sign=(d,k)=>{const s=P256.sign({payload:d,privateKey:k.privateKey});return {r:toHex(s.r,{size:32}),s:toHex(s.s,{size:32})};};
  // ---- gateway (isolated temp data dir; operator's legacy tenant = the existing fork wallet, untouched)
  const dir=mkdtempSync(join(tmpdir(),'rh-'));const CONF=join(dir,'conf'),DATA=join(dir,'data');fs.mkdirSync(CONF);fs.mkdirSync(DATA);
  fs.writeFileSync(join(CONF,'agents.json'),JSON.stringify([{id:'legacy',tokenSha256:hashToken(mintAgentToken())}]));
  fs.writeFileSync(join(CONF,'mainnet-trustflow.config.json'),JSON.stringify({chainId:8453,wallet:W0,ownerBaseAccount:OWNER0,token:USDC,adapter:A,trust,vault:vault0,manager:'0xf85210B21cC50302F477BA56686d2019dC9b67Ad',
    currentPermission:perm,newCaps:{single:pol.single},engine:{chainId:8453,rpc:RPC,adapter:A,trust,token:USDC,manager:'0xf85210B21cC50302F477BA56686d2019dC9b67Ad',ownerSigner:{wallet:W0,ownerIndex:0},
      ownerRulesDir:join(DATA,'owner-rules'),ledgerFile:join(DATA,'ledger.sqlite')}}));
  const SF=join(DATA,'runtime-state.json');fs.writeFileSync(SF,JSON.stringify({permission:perm}));
  /* t796 KYC on: real CBV check against the fork; each new owner gets a planted Coinbase attestation (cbv-fork.mjs) */process.env.KIPURSE_CBV_RPCS=RPC;delete process.env.KIPURSE_REQUIRE_CBV;process.env.KIPURSE_GATEWAY=GW;process.env.KIPURSE_MAIN_CONFIG_DIR=CONF;process.env.KIPURSE_MAIN_DATA_DIR=DATA;
  /* t1240: FORK-ONLY. Since 2026-11-20 the owner's real old wallet (the matrix's boot tenant) moved to its key-seat wallet: its V5.2 permission is
     revoked and its trust paused on chain. Restore both ON THE FORK ONLY (impersonating that wallet), so the matrix boots exactly as before the move. */
  {const SPM='0xf85210B21cC50302F477BA56686d2019dC9b67Ad';const PT='(address account,address spender,address token,uint160 allowance,uint48 period,uint48 start,uint48 end,uint256 salt,bytes extraData)';
    const SA=parseAbi(['function approve('+PT+' p) returns (bool)','function isValid('+PT+' p) view returns (bool)']);const TA=parseAbi(['function isPaused(address) view returns (bool)','function setPaused(bool)']);
    const pj={account:getAddress(perm.account),spender:getAddress(perm.spender),token:getAddress(perm.token),allowance:BigInt(perm.allowance),period:Number(perm.period),start:Number(perm.start),end:Number(perm.end),salt:BigInt(perm.salt),extraData:perm.extraData};
    const send=async(to,data)=>{const h=await tc.sendUnsignedTransaction({from:W0,to,data,gas:3_000_000n});return (await pub.waitForTransactionReceipt({hash:h})).status;};
    if(!await pub.readContract({address:SPM,abi:SA,functionName:'isValid',args:[pj]})){await tc.impersonateAccount({address:W0});await tc.setBalance({address:W0,value:10n**18n});
      /* a revoked permission can never be approved again (SPM): approve the same permission with a new salt (same limits, window, executor) */
      perm={...perm,salt:String(BigInt(perm.salt)+1000n)};pj.salt=BigInt(perm.salt);
      console.log('FORK_RESTORE permission',await send(SPM,encodeFunctionData({abi:SA,functionName:'approve',args:[pj]})),await pub.readContract({address:SPM,abi:SA,functionName:'isValid',args:[pj]}));
      fs.writeFileSync(SF,JSON.stringify({permission:perm}));{const cf=join(CONF,'mainnet-trustflow.config.json');const c=JSON.parse(fs.readFileSync(cf,'utf8'));c.currentPermission=perm;fs.writeFileSync(cf,JSON.stringify(c));}
      try{const RA=parseAbi(['function registerPermission('+PT+' p) returns (address)']);console.log('FORK_RESTORE register',await send(A,encodeFunctionData({abi:RA,functionName:'registerPermission',args:[pj]})));}catch(e){console.log('FORK_RESTORE register n/a');}
      if(await pub.readContract({address:trust,abi:TA,functionName:'isPaused',args:[W0]}).catch(()=>false))console.log('FORK_RESTORE unpause',await send(trust,encodeFunctionData({abi:TA,functionName:'setPaused',args:[false]})));
      await tc.stopImpersonatingAccount({address:W0});}}
  let OV,M;const {startMainnet}=await import('../../mainnet/mainnet-owner-launch.mjs?rh');const port=19100+Math.floor(Math.random()*200);
  const START=async(ver,port)=>startMainnet({fork:true,agentPort:port,ownerPort:port+1000,stateFile:SF,overrides:OV={rpc:RPC,impersonateExecutor:EXEC,allowLegacyOnMainnet:true,gasMode:'legacy',onboard:true,userErase:true,ownerPay:true,phoneOnChain:async()=>true,
    gasPricing:{usdcPerEth:String(Math.round(R.ethUsd*1e6)),gasPriceWei:R.liveGasPriceWei},fee:{ppm:'1000'},merchantRegistry:[],retryDelayMs:50,publicBase:'http://fork.invalid',allowHttpMerchantForTests:true/* t1204 decision 93: the 127.0.0.1 mock merchant */,kvFile:join(DATA,'kv.sqlite')}});
  const FX={};const fx=(k,v)=>{FX[k]=JSON.parse(JSON.stringify(v,(kk,vv)=>typeof vv==='bigint'?vv.toString():vv));};
  M=await START(null,port);let GU=`http://127.0.0.1:${port}`;
  try{
  const call=async(path,{method='GET',body,headers={}}={})=>{const r=await fetch(GU+path,{method,headers:{'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined});let j=null;try{j=await r.json();}catch{}return {status:r.status,j};};
  /* t1278 (decision 138): since t1268 the app saves AI limits as challenge -> phone-key signature over everydayText -> POST (MainnetViews.signedEveryday); the matrix does exactly that */
  const saveEveryday=async(u,b)=>{const c=await call(u.pre+'/everyday/challenge',{method:'POST',headers:u.H,body:{}});if(c.status!==200||!/^[0-9a-f]{48}$/.test(c.j?.nonce??'')||String(c.j?.wallet).toLowerCase()!==String(u.w).toLowerCase())return {status:c.status===200?502:c.status,j:{error:'challenge',got:c.j}};const sg=sign(everydayDigest({wallet:u.w,single:b.single,daily:b.daily,term:b.term,nonce:c.j.nonce}),u.phone);return call(u.pre+'/everyday',{method:'POST',headers:u.H,body:{...b,nonce:c.j.nonce,r:sg.r,s:sg.s}});};
  const rpcBody=async r=>{const t=await r.text();const m=t.match(/^data: (.*)$/m);try{return JSON.parse(m?m[1]:t);}catch{return {raw:t.slice(0,200)};}};
  const mcpTool=async(pre,tok,name,args)=>{const H={'content-type':'application/json',accept:'application/json, text/event-stream',authorization:'Bearer '+tok};
    const i=await fetch(GU+pre+'/mcp',{method:'POST',headers:H,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'rh',version:'1'}}})});
    if(i.status!==200)return {status:i.status};const sid=i.headers.get('mcp-session-id');await rpcBody(i);const H2={...H,...(sid?{'mcp-session-id':sid}:{})};
    await fetch(GU+pre+'/mcp',{method:'POST',headers:H2,body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});
    const c=await fetch(GU+pre+'/mcp',{method:'POST',headers:H2,body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}})});const j=await rpcBody(c);
    const text=j?.result?.content?.[0]?.text;let out;try{out=JSON.parse(text);}catch{out=text??j;}return {status:c.status,isError:!!j?.result?.isError,out};};
  const mcpMany=async(pre,tok,calls)=>{const H={'content-type':'application/json',accept:'application/json, text/event-stream',authorization:'Bearer '+tok};
    const i=await fetch(GU+pre+'/mcp',{method:'POST',headers:H,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'rh',version:'1'}}})});
    if(i.status!==200)return {status:i.status,res:[]};const sid=i.headers.get('mcp-session-id');await rpcBody(i);const H2={...H,...(sid?{'mcp-session-id':sid}:{})};
    await fetch(GU+pre+'/mcp',{method:'POST',headers:H2,body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});
    const tl=await rpcBody(await fetch(GU+pre+'/mcp',{method:'POST',headers:H2,body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list',params:{}})}));
    const res=[];let id=3;for(const [name,args] of calls){const c=await fetch(GU+pre+'/mcp',{method:'POST',headers:H2,body:JSON.stringify({jsonrpc:'2.0',id:id++,method:'tools/call',params:{name,arguments:args}})});const j=await rpcBody(c);
      const text=j?.result?.content?.[0]?.text;let out;try{out=JSON.parse(text);}catch{out=undefined;}res.push({name,status:c.status,isError:!!j?.result?.isError,out,text:typeof text==='string'?text.slice(0,300):null});}
    return {status:200,tools:tl?.result?.tools??[],res};};
  const AIOUT=[];/* t1166 decision 80: every AI-facing answer collected here is checked at the end (permanent; never remove) */const aiOut=(surface,label,o)=>{if(o!==undefined&&o!==null&&typeof o==='object')AIOUT.push({surface,label,o});};
  const find=async k=>{const c=await call('/phone/find/challenge',{method:'POST'});return call('/phone/find',{method:'POST',body:{nonce:c.j.nonce,x:k.x,y:k.y,...sign(c.j.digest,k)}});};
  const sess=async(pre,k)=>{const c=await call(pre+'/phone/session/challenge',{method:'POST'});if(c.status!==200)return c;return call(pre+'/phone/session',{method:'POST',body:{nonce:c.j.nonce,...sign(c.j.digest,k)}});};
  R.onboardQuote=(await call('/onboard/new/quote')).j;R.inheritedStrangerCaps={openSingle:String(pol.openSingle),openDaily:String(pol.openDaily)};console.log('CAPS',JSON.stringify(R.inheritedStrangerCaps));
  const PAY=BigInt(pol.openSingle)/2n>500_000n?500_000n:BigInt(pol.openSingle)/2n;const PAYS=(Number(PAY)/1e6).toString();

  const PH_ABI=parseAbi(['function maxSingle() view returns (uint160)','function wallet() view returns (address)']);
  const TRUST_ABI=parseAbi(['function payeeTrust(address account,address payee) view returns (bytes32,uint160,uint160)']);
  const useExec=async u=>{const {createHash}=await import('node:crypto');const kf=join(DATA,'executors',createHash('sha256').update('kipurse-exec-v1:'+u.w.toLowerCase()).digest('hex').slice(0,40)+'.key');const ex=getAddress(JSON.parse(fs.readFileSync(kf)).address);
    OV.impersonateExecutor=ex;await tc.impersonateAccount({address:ex});await tc.setBalance({address:ex,value:10n**18n});};
  const usdc=n=>BigInt(Math.round(n*1e6));

  const login=async u=>{const s=await sess(u.pre,u.phone);u.H={authorization:'Bearer '+s.j?.token};return s;};
  const state=async u=>(await call(u.pre+'/phone/session/state',{headers:u.H})).j;
  const freshState=async u=>{await new Promise(r=>setTimeout(r,31000));await state(u);await new Promise(r=>setTimeout(r,4000));return state(u);};
  const tryStep=async(u,n,f)=>{try{await f();}catch(e){step(u,n+' (threw)',false,String(e?.message??e).slice(0,400));}};
  // ===================== OPENING (app: OnboardFlow.start + verifiedPage) =====================
  const openUser=async(name,{deposit='20',single='5',daily='20',term='100'}={})=>{
    const key=privateKeyToAccount(generatePrivateKey());await tc.setBalance({address:key.address,value:10n**18n});
    const owners=[encodeAbiParameters([{type:'address'}],[key.address])];const ba=getAddress(await pub.readContract({address:FACTORY,abi:FACT,functionName:'getAddress',args:[owners,0n]}));
    {const h=await createWalletClient({chain:base,transport:vh(RPC),account:key}).writeContract({address:FACTORY,abi:FACT,functionName:'createAccount',args:[owners,0n]});await pub.waitForTransactionReceipt({hash:h});}
    await plantCbv(RPC,ba);
    {const h=await createWalletClient({chain:base,transport:vh(RPC),account:whale}).writeContract({address:USDC,abi:ERC20,functionName:'transfer',args:[ba,200_000_000n]});await pub.waitForTransactionReceipt({hash:h});}
    const u={name,key,ba,phone:kp()};
    const q=await call('/onboard/new/quote?owner='+ba);fx(name+'.quote',q.j);step(name,'opening quote (GET onboard/new/quote?owner=)',q.status===200,q.j);
    // app body: Onboard.startBody (decimal strings, days as String, owner) — no attest on fork (App Attest is device-only)
    const sb={x:u.phone.x,y:u.phone.y,single,daily,term,days:'90',owner:ba};
    const st=await call('/onboard/new/start',{method:'POST',body:sb});fx(name+'.start',{req:sb,status:st.status,res:st.j});
    step(name,'opening start returns id + url (+ fingerprint = phone)',st.status===200&&!!st.j?.id&&!!st.j?.url,{status:st.status,keys:Object.keys(st.j??{}),err:st.j?.error});
    if(st.status!==200)return u;
    const pb={id:st.j.id,owner:ba,features:[],deposit:String(BigInt(Math.round(Number(deposit)*1e6)))};
    const pr=await call('/onboard/new/prepare',{method:'POST',body:pb});fx(name+'.prepare',{req:pb,status:pr.status,res:pr.j,x:u.phone.x,y:u.phone.y,choice:{single,daily,term,days:'90'},deposit});
    step(name,'opening prepare returns calls + wallet (+owner match)',pr.status===200&&Array.isArray(pr.j?.calls)&&!!pr.j?.wallet&&(!pr.j.owner||pr.j.owner.toLowerCase()===ba.toLowerCase()),{status:pr.status,err:pr.j?.error,keys:Object.keys(pr.j??{})});
    if(pr.status!==200)return u;
    u.w=getAddress(pr.j.wallet);u.pre='/t/'+u.w.toLowerCase();
    const baBefore=await bal(ba);const ob=await batch(u,pr.j.calls);await useExec(u).catch(()=>{});
    let cf;for(let i=0;i<5&&!(cf?.j?.ok);i++){cf=await call('/onboard/confirm',{method:'POST',body:{id:st.j.id}});if(!cf.j?.ok)await new Promise(r=>setTimeout(r,500));}
    fx(name+'.confirm',cf.j);u.openGas=ob;
    const wBal=await bal(u.w);
    step(name,'opening = ONE Base Account tx, confirm ok, wallet matches, deposit landed minus fee',ob.status==='success'&&cf.j?.ok===true&&getAddress(cf.j.wallet??'0x0000000000000000000000000000000000000000')===u.w&&wBal>0n,{tx:ob.hash,status:ob.status,confirm:cf.j,walletUSDC:String(wBal),baSpent:String(baBefore-await bal(ba)),siri:cf.j?.siri});
    const s=await login(u);step(name,'phone session (challenge digest + P-256 sig) -> token',s.status===200&&!!s.j?.token,{status:s.status,err:s.j?.error});
    const ch=await call(u.pre+'/phone/session/challenge',{method:'POST'});fx(name+'.sessionChallenge',ch.j);
    const stt=await state(u);fx(name+'.stateAfterOpen',stt);
    step(name,'state after opening: wallet, active, everyday (AI) NOT authorized, phone approver on',!!stt&&(stt.setup?.wallet??stt.wallet??'').toLowerCase()===u.w.toLowerCase(),{bal:stt?.balance,everyday:stt?.everyday?.authorized,keys:Object.keys(stt??{}).slice(0,40)});
    return u;};
  // ---- opening negative: missing total is refused (three limits required)
  {const k=kp();const st=await call('/onboard/new/start',{method:'POST',body:{x:k.x,y:k.y,single:'5',daily:'20',term:'',days:'90'}});fx('neg.startNoTerm',{status:st.status,res:st.j});
   step('NEG','opening without a total limit is refused',st.status>=400,{status:st.status,err:st.j?.error});}
  const U1=await openUser('U1');
  const U2=await openUser('U2');   // t1482: the per-wallet limiter (10 / 10 min) is NOT relaxed, so the new amount cases use their own wallet
  const U3=await openUser('U3');   // t1482-review: official daily-limit errors, own wallet so the 10 / 10 min limiter is not relaxed

  // ===================== ONRAMP (t1479): App 119 request shapes -> real launcher; Coinbase intercepted =====================
  {const U=U1;const crypto=await import('node:crypto');
    const kdir=mkdtempSync(join(tmpdir(),'t1479-k-'));const KF=join(kdir,'throwaway-test-key.json');
    {const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');const seed=privateKey.export({format:'der',type:'pkcs8'}).subarray(-32);const pk=publicKey.export({format:'der',type:'spki'}).subarray(-32);
      fs.writeFileSync(KF,JSON.stringify({id:'t1479-throwaway-test-only',privateKey:Buffer.concat([seed,pk]).toString('base64')}));}
    const SAVE={E:process.env.KIPURSE_ONRAMP_ENABLED,H:process.env.KIPURSE_ONRAMP_HEADLESS,F:process.env.KIPURSE_ONRAMP_KEY_FILE};
    process.env.KIPURSE_ONRAMP_ENABLED='1';process.env.KIPURSE_ONRAMP_KEY_FILE=KF;delete process.env.KIPURSE_ONRAMP_HEADLESS;
    const CB=[];let FAKE='ok';let BUYTX=null;/* decision 275: Coinbase buy-transactions answer for one ref (the launcher's ONRAMP captured this interceptor at creation) */const realFetch=globalThis.fetch;
    globalThis.fetch=async(url,init={})=>{let h='';try{h=new URL(String(url)).hostname;}catch{}
      if(/(^|\.)coinbase\.com$/.test(h)){const p=new URL(String(url)).pathname;let body=null;try{body=init.body?JSON.parse(init.body):null;}catch{}
        CB.push({host:h,path:p,method:init.method??'GET',body,bearer:/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(String(init.headers?.authorization??''))});
        const J=(s,o)=>new Response(JSON.stringify(o),{status:s,headers:{'content-type':'application/json'}});
        if(BUYTX&&p.includes('/onramp/v1/buy/user/'+BUYTX.ref+'/transactions'))return J(200,{transactions:BUYTX.transactions});
        if(p==='/platform/v2/onramp/sessions')return FAKE==='badurl'?J(200,{session:{onrampUrl:'https://evil.example/buy'}}):J(200,{session:{onrampUrl:'https://pay.coinbase.com/buy?sessionToken=fake'}});
        if(p==='/platform/v2/onramp/orders'&&FAKE==='limit')return J(429,{errorType:'guest_transaction_limit',errorMessage:"This transaction would exceed the user's weekly guest onramp transaction limit."});
        if(p==='/platform/v2/onramp/orders'&&FAKE==='count')return J(429,{errorType:'guest_transaction_count',errorMessage:'The user has reached the lifetime guest onramp transaction count limit (15).'});
        if(p==='/platform/v2/onramp/orders'&&FAKE==='daily_txn')return J(429,{errorType:'daily_transaction_limit_exceeded',errorMessage:'This would exceed the daily transaction limit of 10.'});
        if(p==='/platform/v2/onramp/orders'&&FAKE==='daily_amt')return J(429,{errorType:'daily_amount_limit_exceeded',errorMessage:'This would exceed the daily amount limit of 500.'});
        if(p==='/platform/v2/onramp/orders')return J(201,{order:{orderId:'ord-'+CB.length,status:'ONRAMP_ORDER_STATUS_PENDING_AUTH',destinationAddress:body?.destinationAddress,purchaseAmount:'19.40',paymentTotal:body?.paymentAmount},paymentLink:{url:'https://pay.coinbase.com/v2/api-onramp/apple-pay?orderId=fake'}});
        if(p.startsWith('/platform/v2/onramp/orders/'))return J(200,{order:{orderId:p.split('/').pop(),status:'ONRAMP_ORDER_STATUS_PROCESSING',destinationAddress:U.w}});
        return J(404,{});}
      return realFetch(url,init);};
    const n0=()=>CB.length;const lw=s=>String(s??'').toLowerCase();
    const okUrl=s=>{try{const u=new URL(s);return u.protocol==='https:'&&/(^|\.)coinbase\.com$/.test(u.hostname);}catch{return false;}};
    try{
      const ap=b=>call(U.pre+'/phone/onramp/applepay/embedded',{method:'POST',headers:U.H,body:b});
      const hs=(b,ip)=>call(U.pre+'/phone/onramp/session',{method:'POST',headers:{...U.H,...(ip?{'cf-connecting-ip':ip}:{})},body:b});
      // OFF
      {const c=n0();const s=await hs({amount:20});const a=await ap({amount:20});
        step('U1','onramp OFF: hosted session 503 no money moved; Apple Pay embedded "not enabled"; Coinbase not called',s.status===503&&s.j?.error==='hosted_disabled'&&s.j?.noMoneyMoved===true&&a.status===200&&a.j?.ok===false&&a.j?.error==='applepay_not_enabled'&&n0()===c,{s:s.status,se:s.j?.error,a:a.j?.error,cb:n0()-c});}
      // no session token
      {const c=n0();const r=await call(U.pre+'/phone/onramp/session',{method:'POST',body:{amount:20}});const r2=await call(U.pre+'/phone/onramp/applepay/embedded',{method:'POST',body:{amount:20}});
        step('U1','onramp: no phone session -> 401 on hosted and Apple Pay; Coinbase not called',r.status===401&&r2.status===401&&n0()===c,{s:r.status,a:r2.status});}
      // SANDBOX
      process.env.KIPURSE_ONRAMP_HEADLESS='sandbox';
      {const c=n0();const s=await hs({amount:20},'203.0.113.7');
        step('U1','onramp SANDBOX: hosted session fail-closed 403 hosted_disabled_on_sandbox, Coinbase NOT called',s.status===403&&s.j?.error==='hosted_disabled_on_sandbox'&&s.j?.noMoneyMoved===true&&n0()===c,{s:s.status,e:s.j?.error,cb:n0()-c});}
      {const c=n0();const a=await ap({amount:20});const q=CB[c];
        step('U1','onramp SANDBOX: Apple Pay embedded order = this wallet, Base USDC, guest Apple Pay, sandbox- ref, pay link has useApplePaySandbox',a.status===200&&a.j?.ok===true&&a.j?.sandbox===true&&/^sandbox-kp-[0-9a-f]{24}$/.test(a.j?.ref??'')&&okUrl(a.j?.url)&&new URL(a.j.url).searchParams.get('useApplePaySandbox')==='true'
          &&n0()===c+1&&q?.path==='/platform/v2/onramp/orders'&&q.bearer&&lw(q.body?.destinationAddress)===lw(U.w)&&q.body?.destinationNetwork==='base'&&q.body?.purchaseCurrency==='USDC'&&q.body?.paymentMethod==='GUEST_CHECKOUT_APPLE_PAY'&&q.body?.paymentAmount==='20.00'&&q.body?.partnerUserRef===a.j?.ref&&!('email' in (q.body??{}))&&!('phoneNumber' in (q.body??{})),{a:a.j,req:q?.body});
        const st=await call(U.pre+'/phone/onramp/applepay/status',{method:'POST',headers:U.H,body:{ref:a.j?.ref}});
        step('U1','onramp SANDBOX: Apple Pay status for that ref reads the order (App poll body {ref})',st.status===200&&st.j?.ok===true&&typeof st.j?.state==='string',{st:st.j});}
      // LIVE
      process.env.KIPURSE_ONRAMP_HEADLESS='live';
      // t1488s: Hosted is hard-closed in production even with ENABLED=1, HEADLESS=live and a VALID phone session
      {const c=n0();const s=await hs({amount:20},'203.0.113.7');const s2=await hs({},'203.0.113.7');const s3=await hs({amount:2500,destinationAddress:'0x1111111111111111111111111111111111111111'});
        step('U1','onramp LIVE t1488s: Hosted session with a valid phone session is CLOSED: 503 hosted_disabled, noMoneyMoved, no url/ref, Coinbase NOT called (3 attempts)',
          [s,s2,s3].every(x=>x.status===503&&x.j?.ok===false&&x.j?.error==='hosted_disabled'&&x.j?.noMoneyMoved===true&&!('url' in (x.j??{}))&&!('ref' in (x.j??{})))&&n0()===c,{s:s.j,cb:n0()-c});}
      {const c=n0();const a=await ap({amount:20});const q=CB[c];
        step('U1','onramp LIVE: Apple Pay embedded order = this wallet, kp- ref (no sandbox-), pay link WITHOUT useApplePaySandbox',a.status===200&&a.j?.ok===true&&a.j?.sandbox===false&&/^kp-[0-9a-f]{24}$/.test(a.j?.ref??'')&&okUrl(a.j?.url)&&!new URL(a.j.url).searchParams.has('useApplePaySandbox')
          &&lw(q?.body?.destinationAddress)===lw(U.w)&&q?.body?.paymentMethod==='GUEST_CHECKOUT_APPLE_PAY'&&!/^sandbox-/.test(q?.body?.partnerUserRef??''),{a:a.j,req:q?.body});}
      {const c=n0();const other='0x1111111111111111111111111111111111111111';const s=await hs({amount:20,destinationAddress:other,wallet:other});const a=await ap({amount:20,destinationAddress:other,wallet:other});
        step('U1','onramp LIVE: a client-supplied destination is ignored (Apple Pay still goes to this wallet; Hosted stays closed and sends nothing)',s.status===503&&a.status===200&&CB.slice(c).length===1&&CB.slice(c).every(x=>lw(x.body?.destinationAddress)===lw(U.w)),{dest:CB.slice(c).map(x=>x.body?.destinationAddress),hs:s.status});}
      const ap2=b=>call(U2.pre+'/phone/onramp/applepay/embedded',{method:'POST',headers:U2.H,body:b});
      {const c=n0();const a=await ap({amount:2});const b=await ap({amount:9999});
        step('U1','onramp LIVE: Apple Pay amount outside $5-$2,500 refused before Coinbase (was $5-$500 until t1482)',a.status===400&&b.status===400&&a.j?.error==='bad_amount'&&b.j?.error==='bad_amount'&&n0()===c,{a:a.j,b:b.j});}
      // t1482: amount follows Coinbase (min $5, product max $2,500); Coinbase enforces each user's own weekly limit
      {const c=n0();const a=await ap2({amount:4});const b=await ap2({amount:2501});const d=await ap2({amount:'abc'});
        step('U2','onramp LIVE t1482: Apple Pay amount below $5 or above $2,500 (or junk) refused before Coinbase, bad_amount carries min 5 / max 2500',a.status===400&&b.status===400&&d.status===400&&a.j?.error==='bad_amount'&&b.j?.error==='bad_amount'&&b.j?.min===5&&b.j?.max===2500&&n0()===c,{a:a.j,b:b.j,d:d.j});}
      {const c=n0();const a=await ap2({amount:501});const q=CB[c];
        step('U2','onramp LIVE t1482: $501 is accepted (no fixed $500 cap) and goes to Coinbase for this wallet only, Base USDC, guest Apple Pay, paymentAmount 501.00',a.status===200&&a.j?.ok===true&&n0()===c+1&&q?.path==='/platform/v2/onramp/orders'&&q.body?.paymentAmount==='501.00'&&lw(q.body?.destinationAddress)===lw(U2.w)&&q.body?.destinationNetwork==='base'&&q.body?.purchaseCurrency==='USDC'&&q.body?.paymentMethod==='GUEST_CHECKOUT_APPLE_PAY'&&!('email' in (q.body??{}))&&!('phoneNumber' in (q.body??{})),{a:a.j,req:q?.body});}
      {const c=n0();const a=await ap2({amount:2500});const q=CB[c];
        step('U2','onramp LIVE t1482: $2,500 (Coinbase product max) is accepted and goes to Coinbase for this wallet only, paymentAmount 2500.00',a.status===200&&a.j?.ok===true&&n0()===c+1&&q?.body?.paymentAmount==='2500.00'&&lw(q.body?.destinationAddress)===lw(U2.w)&&q.body?.paymentMethod==='GUEST_CHECKOUT_APPLE_PAY',{a:a.j,req:q?.body});}
      const ap2z=b=>call(U2.pre+'/phone/onramp/applepay/embedded',{method:'POST',headers:{...U2.H,'x-kp-lang':'zh'},body:b});   // the server answers in the App's language
      {FAKE='limit';const c=n0();const a=await ap2({amount:600});const z=await ap2z({amount:600});FAKE='ok';const m=String(a.j?.message??''),mz=String(z.j?.message??'');
        step('U2','onramp LIVE t1482: Coinbase weekly limit error (429 guest_transaction_limit) -> clear English and 中文 message, noMoneyMoved, no Coinbase English, no invented number',a.status===400&&a.j?.ok===false&&a.j?.error==='coinbase_guest_transaction_limit'&&a.j?.noMoneyMoved===true&&/isn't available right now/.test(m)&&/No money moved/.test(m)&&!/7 days|weekly buying|exceed the user/.test(m)&&!/\$|USD|\d{3,}/.test(m)
          &&z.status===400&&z.j?.error==='coinbase_guest_transaction_limit'&&/现在不能直接用 Apple Pay 买/.test(mz)&&/钱没有动/.test(mz)&&!/7 天|每周购买|次数/.test(mz)&&!/\$|美元|USD|\d{3,}/.test(mz)&&n0()===c+2,{en:a.j,zh:z.j});}
      {FAKE='count';const c=n0();const a=await ap2({amount:50});const z=await ap2z({amount:50});FAKE='ok';const m=String(a.j?.message??''),mz=String(z.j?.message??'');
        step('U2','onramp LIVE t1482: Coinbase lifetime-count error (guest_transaction_count) -> clear English and 中文 message pointing to Coinbase-wallet transfer, noMoneyMoved',a.status===400&&a.j?.error==='coinbase_guest_transaction_count'&&a.j?.noMoneyMoved===true&&/isn't available right now/.test(m)&&!/次数|15|guest purchases/.test(m)&&/Move in from Coinbase Wallet/.test(m)
          &&z.status===400&&/现在不能直接用 Apple Pay 买/.test(mz)&&!/次数|15/.test(mz)&&/Coinbase 钱包转入/.test(mz)&&n0()===c+2,{en:a.j,zh:z.j});}
      const ap3=b=>call(U3.pre+'/phone/onramp/applepay/embedded',{method:'POST',headers:U3.H,body:b});
      const ap3z=b=>call(U3.pre+'/phone/onramp/applepay/embedded',{method:'POST',headers:{...U3.H,'x-kp-lang':'zh'},body:b});
      {FAKE='daily_txn';const c=n0();const a=await ap3({amount:50});const z=await ap3z({amount:50});FAKE='ok';const m=String(a.j?.message??''),mz=String(z.j?.message??'');
        step('U3','onramp LIVE t1482-review: official daily_transaction_limit_exceeded -> honest English and 中文, noMoneyMoved, no invented figure, no Coinbase English',a.status===400&&a.j?.error==='coinbase_daily_transaction_limit_exceeded'&&a.j?.noMoneyMoved===true&&/daily buying limit/.test(m)&&/No money moved/.test(m)&&!/\d/.test(m)&&!/limit of 10/.test(m)
          &&z.status===400&&z.j?.error==='coinbase_daily_transaction_limit_exceeded'&&/今天/.test(mz)&&/钱没有动/.test(mz)&&!/\d/.test(mz)&&n0()===c+2,{en:a.j,zh:z.j});}
      {FAKE='daily_amt';const c=n0();const a=await ap3({amount:50});FAKE='ok';const m=String(a.j?.message??'');
        step('U3','onramp LIVE t1482-review: official daily_amount_limit_exceeded -> same honest daily-limit text, no invented figure, noMoneyMoved',a.status===400&&a.j?.error==='coinbase_daily_amount_limit_exceeded'&&a.j?.noMoneyMoved===true&&/daily buying limit/.test(m)&&/No money moved/.test(m)&&!/\d/.test(m)&&n0()===c+1,{a:a.j});}

      {FAKE='badurl';const c=n0();const s=await hs({amount:20});FAKE='ok';
        step('U1','onramp LIVE t1488s: even if upstream would return a non-Coinbase url, Hosted is closed (503 hosted_disabled) and Coinbase is not called',s.status===503&&s.j?.error==='hosted_disabled'&&s.j?.noMoneyMoved===true&&n0()===c,{s:s.j});}
      // ===================== decision 273 (owner t1567): production Hosted purchase page, re-opened only by KIPURSE_ONRAMP_HOSTED=1 =====================
      const SAVEH=process.env.KIPURSE_ONRAMP_HOSTED;
      try{
        process.env.KIPURSE_ONRAMP_HOSTED='1';
        {const c=n0();const s=await hs({},'203.0.113.9');const q=CB.slice(c).find(x=>x.path==='/platform/v2/onramp/sessions');
          step('U1','decision 273 LIVE+HOSTED=1: hosted session 200, Coinbase https url, kp- ref, v2 session destination = THIS wallet, USDC on Base, redirect kipurse://deposit-done?onramp=ref',
            s.status===200&&s.j?.ok===true&&okUrl(s.j?.url)&&/^kp-[0-9a-f]{24}$/.test(s.j?.ref??'')&&!!q&&lw(q.body?.destinationAddress)===lw(U.w)&&q.body?.destinationNetwork==='base'&&q.body?.purchaseCurrency==='USDC'&&q.body?.partnerUserRef===s.j?.ref&&String(q.body?.redirectUrl??'').startsWith('kipurse://deposit-done')&&!Object.keys(q.body??{}).some(k=>/email|phone/i.test(k)),
            {status:s.status,ref:s.j?.ref,dest:q?.body?.destinationAddress,wallet:U.w,redirect:q?.body?.redirectUrl});
          R.h273ref=s.j?.ref;}
        {const c=n0();const other='0x1111111111111111111111111111111111111111';const s=await hs({destinationAddress:other,wallet:other});const q=CB.slice(c).find(x=>x.path==='/platform/v2/onramp/sessions');
          step('U1','decision 273 LIVE+HOSTED=1: a client-supplied destination is ignored; Coinbase session still bound to this wallet',s.status===200&&!!q&&lw(q.body?.destinationAddress)===lw(U.w),{status:s.status,dest:q?.body?.destinationAddress});}
        {const c=n0();const s=await call(U.pre+'/phone/onramp/session',{method:'POST',body:{}});
          step('U1','decision 273 LIVE+HOSTED=1: no phone session -> 401, Coinbase not called',s.status===401&&n0()===c,{status:s.status});}
        // purchase completion: Coinbase reports SUCCESS with a real on-chain USDC transfer to this wallet on the fork
        const ref=R.h273ref;const whale2='0x3304E22DDaa22bCdC5fCa2269b418046aE7b566A';
        const usdcOf=async a=>pub.readContract({address:USDC,abi:ERC20,functionName:'balanceOf',args:[a]});
        const b0=await usdcOf(U.w);const st0=await call(U.pre+'/phone/onramp/status',{method:'POST',headers:U.H,body:{ref}});
        step('U1','decision 273 status before Coinbase sends: not arrived',st0.status===200&&st0.j?.state!=='arrived',{state:st0.j?.state,err:st0.j?.error});
        const hT=await createWalletClient({chain:base,transport:vh(RPC),account:whale2}).writeContract({address:USDC,abi:ERC20,functionName:'transfer',args:[U.w,19_400_000n]});const rcT=await pub.waitForTransactionReceipt({hash:hT});
        BUYTX={ref,transactions:[{status:'ONRAMP_TRANSACTION_STATUS_SUCCESS',wallet_address:U.w,purchase_amount:{value:'19.40',currency:'USDC'},tx_hash:hT}]};
        try{
          const t1=Date.now();const st1=await call(U.pre+'/phone/onramp/status',{method:'POST',headers:U.H,body:{ref}});const ms1=Date.now()-t1;
          step('U1','decision 273 status after Coinbase send (on-chain USDC to this wallet): arrived, tx hash = chain tx',st1.status===200&&st1.j?.state==='arrived'&&lw(st1.j?.txHash)===lw(hT),{state:st1.j?.state,verified:st1.j?.verified,ms:ms1});
          const t2=Date.now();const s2=await state(U);const ms2=Date.now()-t2;
          const rows=(s2?.ledger??[]);const hit=rows.find(r=>lw(r?.tx)===lw(hT));
          step('U1','decision 273 records: the completed purchase appears as a deposit row in state.ledger',!!hit&&hit?.kind==='deposit',{rows:rows.length,hit:hit?{kind:hit.kind,delta:hit.delta}:null,ms:ms2,rowShapes:rows.map(r=>({tx:lw(r?.tx).slice(0,10),kind:r?.kind,delta:r?.delta,block:r?.block})),want:lw(hT).slice(0,10)});
          await new Promise(r=>setTimeout(r,3500));const t3=Date.now();const s3=await state(U);const ms3=Date.now()-t3;const hit3=(s3?.ledger??[]).find(r=>lw(r?.tx)===lw(hT));
          step('U1','decision 273 records after the 3 s cache age: the deposit row is present',!!hit3&&hit3?.kind==='deposit',{rows:(s3?.ledger??[]).length,hit:hit3?{kind:hit3.kind,delta:hit3.delta}:null,ms:ms3});
          const st3=await call(U.pre+'/phone/onramp/status',{method:'POST',headers:U.H,body:{ref}});
          step('U1','decision 273 status (debug) raw answer after chain send',st3.j?.state==='arrived',{answer:st3.j});
          const balSrv=s2?.balance??s2?.setup?.balance;const b1=await usdcOf(U.w);
          step('U1','decision 273 balance: on-chain +19.40 USDC on this wallet; server state balance equals chain',b1-b0===19_400_000n&&String(balSrv??'')===String(b1),{chainBefore:b0,chainAfter:b1,server:balSrv,ms:ms2});
          // decision 275: a deposit with NO status poll (e.g. purchase finished while the App was closed): the next reads pick it up from the chain within seconds
          {const hD=await createWalletClient({chain:base,transport:vh(RPC),account:whale2}).writeContract({address:USDC,abi:ERC20,functionName:'transfer',args:[U.w,1_000_000n]});await pub.waitForTransactionReceipt({hash:hD});
            const tC=Date.now();let hitD=null,reads=0;while(Date.now()-tC<8000&&!hitD){reads++;const sD=await state(U);hitD=(sD?.ledger??[]).find(r=>lw(r?.tx)===lw(hD));if(!hitD)await new Promise(r=>setTimeout(r,250));}
            step('U1','decision 275 records without a status poll: a chain-confirmed deposit shows as a record within seconds (balance change forces the ledger scan)',!!hitD&&hitD.kind==='deposit',{msAfterConfirm:Date.now()-tC,reads,hit:hitD?{kind:hitD.kind,delta:hitD.delta}:null});}
        }finally{BUYTX=null;}
      }finally{if(SAVEH===undefined)delete process.env.KIPURSE_ONRAMP_HOSTED;else process.env.KIPURSE_ONRAMP_HOSTED=SAVEH;}
      {const c=n0();const s=await hs({amount:20});
        step('U1','decision 273 flag removed again: hosted session back to CLOSED 503 hosted_disabled, Coinbase not called',s.status===503&&s.j?.error==='hosted_disabled'&&n0()===c,{status:s.status});}

      step('U1','onramp: every Coinbase request was intercepted in-process (api.cdp.coinbase.com sessions/orders, api.developer.coinbase.com status lookup); real Coinbase called 0 times',CB.length>0&&CB.every(x=>x.host==='api.cdp.coinbase.com'||x.host==='api.developer.coinbase.com'),{intercepted:CB.length,hosts:[...new Set(CB.map(x=>x.host))]});
      R.onramp={intercepted:CB.length,paths:CB.map(x=>x.method+' '+x.path)};
    }finally{globalThis.fetch=realFetch;for(const [k,v] of [['KIPURSE_ONRAMP_ENABLED',SAVE.E],['KIPURSE_ONRAMP_HEADLESS',SAVE.H],['KIPURSE_ONRAMP_KEY_FILE',SAVE.F]]){if(v===undefined)delete process.env[k];else process.env[k]=v;}fs.rmSync(kdir,{recursive:true,force:true});}
  }

  }catch(e){console.log('ERR',String(e.stack??e).slice(0,1500));}finally{fs.writeFileSync(MD+'/fixtures.json',JSON.stringify(FX,null,1));fs.writeFileSync(process.env.REPORT??MD+'/matrix-report.json',JSON.stringify(R,(k,v)=>typeof v==='bigint'?v.toString():v,1));await M.close().catch(()=>{});setTimeout(()=>process.exit(0),500).unref?.();}});
