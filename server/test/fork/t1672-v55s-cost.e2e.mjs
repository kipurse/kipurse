// SPDX-License-Identifier: AGPL-3.0-only
import {checkX402ExactEvmPayload} from '../../src/v5/x402-schema.mjs';/* t1677 */
// FORK-ONLY t1672 (decision 358): copy of the t1646 cost probe; new wallets open on v5.5s (KIPURSE_V55S=1 + KIPURSE_KEY_SEAT=1), production userop gas mode. Never broadcasts.
process.env.KIPURSE_V55S='1';process.env.KIPURSE_KEY_SEAT='1';process.env.T1606_GAS=process.env.T1606_GAS??'userop';
// FORK-ONLY t1606 (decision 332): automated AI-payment E2E. Setup (gateway on a Base mainnet fork, new user opening, phone P-256 key) reused from t1150.
// An AI client does full OAuth (DCR + PKCE) and calls kipurse_buy / kipurse_paid_fetch; a simulated phone key approves / rejects; a local x402 API is settled on the fork.
// Checks on-chain USDC deltas, duplicates, limits, unknown payees, forged / expired approvals, disabled AI, malformed 402. Writes JSON to $REPORT. Never broadcasts.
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
test('t1606 automated AI-payment E2E (OAuth+PKCE AI, phone key, merchant + x402)',{skip:!RPC||!PJ,timeout:900000},async()=>{
  let perm=JSON.parse(PJ);const W0=getAddress(perm.account),A=getAddress(perm.spender),USDC=getAddress(perm.token);const pol=decodePolicyV5(perm.extraData);const EXEC=getAddress(pol.executor);
  const pub=createPublicClient({chain:base,transport:vh(RPC)});const tc=createTestClient({chain:base,mode:'anvil',transport:vh(RPC)});
  const trust=await pub.readContract({address:A,abi:AD,functionName:'trust'});const vault0=await pub.readContract({address:A,abi:AD,functionName:'vaultAddress',args:[W0]});
  /* t1197 decision 92: new wallets open on V5.3; this fork wallet (like 0x5150) stays on V5.2. adOf(w) = the adapter whose vault for w has code. */
  const V53=JSON.parse(fs.readFileSync(GW+'mainnet/v53-suite.json','utf8'));const V53A=getAddress(V53.adapter);const V55SA=getAddress((await import('../../src/v5/suite-v55.mjs')).V55S.adapter);/* t1672 */const suiteOfW=async w=>{for(const [n,ad] of [['v5.5s',V55SA],['v5.3',V53A]]){try{const v=getAddress(await pub.readContract({address:ad,abi:AD,functionName:'vaultAddress',args:[w]}));const c=await pub.getCode({address:v});if(c&&c!=='0x')return {suite:n,adapter:ad,vault:v};}catch{}}return {suite:'other'};};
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
  /* t1610 Claude #226: T1606_GAS=userop runs the PRODUCTION gas mode (vault = 4337 sender, real EntryPoint + Circle paymaster on the fork, local bundler shim) */
  const UOP=process.env.T1606_GAS==='userop';const BS=UOP?await (await import('./bundler-shim.mjs')).startBundlerShim({rpc:RPC,log:m=>{if(/fail|revert|error/i.test(String(m)))console.log('BUNDLER',String(m).slice(0,240));}}):null;R.gasMode=UOP?'userop':'legacy';
  const START=async(ver,port)=>startMainnet({fork:true,agentPort:port,ownerPort:port+1000,stateFile:SF,overrides:OV={rpc:RPC,impersonateExecutor:EXEC,allowLegacyOnMainnet:true,gasMode:'legacy',onboard:true,userErase:true,ownerPay:true,phoneOnChain:async()=>true,
    gasPricing:{usdcPerEth:String(Math.round(R.ethUsd*1e6)),gasPriceWei:R.liveGasPriceWei},fee:{ppm:'1000'},merchantRegistry:[],retryDelayMs:50,publicBase:'http://fork.invalid',allowHttpMerchantForTests:true/* t1204 decision 93: the 127.0.0.1 mock merchant */,kvFile:join(DATA,'kv.sqlite'),...(UOP?{gasMode:'userop',bundler:{url:BS.url},allowLegacyOnMainnet:false}:{})}});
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
  const approveFirst=async(u,req,amts,label)=>{
    const pp=await call(u.pre+'/oauth/phone-prepare',{method:'POST',body:{req,...amts}});fx(u.name+'.'+label+'.phonePrepare',{req:{req,...amts},status:pp.status,res:pp.j,wallet:u.w});
    const okShape=pp.status===200&&pp.j?.mode==='first'&&!!pp.j?.nonce&&pp.j?.single===amts.single&&pp.j?.daily===amts.daily&&pp.j?.total===amts.total&&(pp.j?.wallet??'').toLowerCase()===u.w.toLowerCase()&&!!pp.j?.digest;
    step(u.name,label+': phone-prepare mode=first with nonce, the 3 amounts, wallet, digest (app guard)',okShape,{status:pp.status,err:pp.j?.error,mode:pp.j?.mode,nonce:!!pp.j?.nonce});
    if(!okShape)return null;
    const dd=await call(u.pre+'/oauth/phone-decide',{method:'POST',body:{req,approve:true,...sign(pp.j.digest,u.phone)}});fx(u.name+'.'+label+'.phoneDecide',{status:dd.status,res:dd.j});
    step(u.name,label+': phone-decide approved',dd.status===200&&dd.j?.status==='approved',{status:dd.status,res:dd.j});
    const stt=await state(u);fx(u.name+'.stateAfter.'+label,stt);
    step(u.name,label+': state.everyday authorized with exactly these amounts',stt?.everyday?.authorized===true&&stt.everyday.requestedSingle===amts.single&&stt.everyday.requestedDaily===amts.daily&&stt.everyday.requestedTerm===amts.total,{everyday:stt?.everyday});
    return dd.j;};
  // ===================== t1606 (decision 332) AUTOMATED AI-PAYMENT E2E: real OAuth+PKCE AI client, simulated P-256 phone, merchant + local x402 =====================
  const nhttp=await import('node:http');const {createHash:ch,randomBytes:rbs}=await import('node:crypto');
  const AU=await openUser('AIP');R.AIP={wallet:AU.w};const T0=Date.now();
  let tok=null,clientId=null,rt0=null,askA5=null;const RU='https://chatgpt.com/connector_platform_oauth_redirect';
  /* t1610: one more full OAuth+PKCE connect (DCR -> authorize -> phone-prepare/decide with the phone key -> token); used for the 2nd AI and for reconnects */
  const connectAI=async(name,amts)=>{const rg=await call(AU.pre+'/oauth/register',{method:'POST',body:{client_name:name,redirect_uris:[RU]}});const cid=rg.j?.client_id;
    const ver=rbs(32).toString('base64url'),chal=ch('sha256').update(ver).digest('base64url');await fetch(GU+AU.pre+'/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:cid,redirect_uri:RU,code_challenge:chal,code_challenge_method:'S256',state:'r1'}),{redirect:'manual'});
    const req=((await state(AU))?.connectRequests??[]).map(x=>x.id)[0];if(!req)return {err:'no_request'};
    const pp=await call(AU.pre+'/oauth/phone-prepare',{method:'POST',body:{req,...amts}});const dd=pp.status===200?await call(AU.pre+'/oauth/phone-decide',{method:'POST',body:{req,approve:true,...sign(pp.j.digest,AU.phone)}}):pp;
    const code=dd.j?.redirect?new URL(dd.j.redirect).searchParams.get('code'):null;const tk=code?await call(AU.pre+'/oauth/token',{method:'POST',body:{grant_type:'authorization_code',code,client_id:cid,redirect_uri:RU,code_verifier:ver}}):{status:0,j:{}};
    return {tok:tk.j?.access_token??null,rt:tk.j?.refresh_token??null,cid,pp:pp.status,dd:dd.status,tk:tk.status};};
  await tryStep('AIP','oauth connect',async()=>{
    const rg=await call(AU.pre+'/oauth/register',{method:'POST',body:{client_name:'ChatGPT',redirect_uris:[RU]}});clientId=rg.j?.client_id;
    const ver=rbs(32).toString('base64url'),chal=ch('sha256').update(ver).digest('base64url');
    const az=await fetch(GU+AU.pre+'/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:RU,code_challenge:chal,code_challenge_method:'S256',state:'s1'}),{redirect:'manual'});
    step('AIP','C1 AI client registers (DCR, ChatGPT callback) + authorize (PKCE S256) opens a pending request',rg.status===201&&az.status===200,{reg:rg.status,az:az.status});
    const stt=await state(AU);const req=(stt?.connectRequests??[])[0]?.id;step('AIP','C2 phone sees the AI connect request',!!req,{n:(stt?.connectRequests??[]).length});if(!req)return;
    const d=await approveFirst(AU,req,{single:'2000000',daily:'10000000',total:'30000000'},'C3 connect (AI limits 2/10/30)');if(!d)return;
    const code=new URL(d.redirect).searchParams.get('code');const tb=v=>({grant_type:'authorization_code',code,client_id:clientId,redirect_uri:RU,code_verifier:v});
    const tk=await call(AU.pre+'/oauth/token',{method:'POST',body:tb(ver)});tok=tk.j?.access_token??null;
    step('AIP','C4 code -> token with the right PKCE verifier',tk.status===200&&!!tok,{status:tk.status,err:tk.j?.error});
    rt0=tk.j?.refresh_token??null;
    const re=await call(AU.pre+'/oauth/token',{method:'POST',body:tb(ver)});step('AIP','ADV-C1 the same code a 2nd time -> refused (single use)',re.status>=400&&!re.j?.access_token,{status:re.status,err:re.j?.error});
    const wv=await call(AU.pre+'/oauth/token',{method:'POST',body:tb(rbs(32).toString('base64url'))});step('AIP','ADV-C2 wrong PKCE verifier -> refused',wv.status>=400&&!wv.j?.access_token,{status:wv.status,err:wv.j?.error});
    const nt=await fetch(GU+AU.pre+'/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'});
    const bt=await mcpTool(AU.pre,'kp_'+rbs(24).toString('hex'),'kipurse_wallet_status',{});
    step('AIP','ADV-C3 MCP without a token / with a made-up token -> 401, never served',nt.status===401&&bt.status===401,{none:nt.status,fake:bt.status});
    {const ev='https://evil.example/cb';const az2=await fetch(GU+AU.pre+'/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:ev,code_challenge:chal,code_challenge_method:'S256',state:'s2'}),{redirect:'manual'});const loc=az2.headers.get('location')??'';const body=await az2.text();
     step('AIP','ADV-C4 authorize with an UNREGISTERED redirect_uri -> no redirect, no code sent anywhere',![301,302,303,307,308].includes(az2.status)&&!loc&&!/evil\.example[^"']*code=/.test(body),{status:az2.status,loc});}
    if(rt0){const r1=await call(AU.pre+'/oauth/token',{method:'POST',body:{grant_type:'refresh_token',refresh_token:rt0,client_id:clientId}});const nt2=r1.j?.access_token;
      const oldA=await mcpTool(AU.pre,tok,'kipurse_wallet_status',{});const r2=await call(AU.pre+'/oauth/token',{method:'POST',body:{grant_type:'refresh_token',refresh_token:rt0,client_id:clientId}});const newA=nt2?await mcpTool(AU.pre,nt2,'kipurse_wallet_status',{}):{status:0};
      step('AIP','ADV-C5 refresh rotation: new tokens issued, the OLD access token -> 401',r1.status===200&&!!nt2&&oldA.status===401,{r1:r1.status,oldAccess:oldA.status});
      const afterA=nt2?await mcpTool(AU.pre,nt2,'kipurse_wallet_status',{}):{status:0};const r3=r1.j?.refresh_token?await call(AU.pre+'/oauth/token',{method:'POST',body:{grant_type:'refresh_token',refresh_token:r1.j.refresh_token,client_id:clientId}}):{status:0,j:{}};
      step('AIP','ADV-C6 the OLD (already rotated) refresh token replayed -> invalid_grant AND the whole family ends: the NEW access token -> 401, the NEW refresh token -> invalid_grant (AI must reconnect)',r2.status===400&&r2.j?.error==='invalid_grant'&&newA.status===401&&afterA.status===401&&r3.status===400&&r3.j?.error==='invalid_grant',{oldRefresh:r2.status+':'+r2.j?.error,newAccessAfterReuse:newA.status+'/'+afterA.status,newRefresh:r3.status+':'+r3.j?.error});
      const rc=await connectAI('ChatGPT',{single:'2000000',daily:'10000000',total:'30000000'});const ws=rc.tok?await mcpTool(AU.pre,rc.tok,'kipurse_wallet_status',{}):{status:0};
      step('AIP','C7 after the family was ended, the AI reconnects (fresh OAuth+PKCE + phone) and works again',!!rc.tok&&ws.status===200,{pp:rc.pp,dd:rc.dd,tk:rc.tk,ws:ws.status});tok=rc.tok??null;}
    else step('AIP','ADV-C5 token reply has a refresh_token',false);});
  if(!tok){step('AIP','no AI token, payment scenarios skipped',false);}
  else{await useExec(AU);
  const props=async()=>((await call(AU.pre+'/safety/mandates',{headers:AU.H})).j?.proposals??[]);
  const rsh=d=>pub.readContract({address:AU.w,abi:parseAbi(['function replaySafeHash(bytes32 hash) view returns (bytes32)']),functionName:'replaySafeHash',args:[d]});
  const approveAsk=async(id,mode,{forge=false,headers=AU.H}={})=>{const p=await call(AU.pre+'/safety/mandates/ask-prepare',{method:'POST',headers,body:{id,mode}});if(p.status!==200)return {prep:p};
    const sg=forge?{r:toHex(7n,{size:32}),s:toHex(9n,{size:32})}:sign(p.j.sign.digest,AU.phone);const body={id,mode,...sg,pay:forge?sg:sign(p.j.pay.digest,AU.phone),...(p.j.trust?{trust:forge?sg:sign(await rsh(p.j.trust.digest),AU.phone)}:{})};
    const ap=await call(AU.pre+'/safety/mandates/approve',{method:'POST',headers,body});let trustFinal=null;
    if(ap.status===200&&mode==='trust'){const t0=Date.now();for(;;){const x=((await call(AU.pre+'/safety/mandates',{headers:AU.H})).j?.askTrust??[]).find(z=>z.id===id);trustFinal=x?.trust??null;if((trustFinal&&trustFinal.state!=='submitting')||Date.now()-t0>90000)break;await new Promise(z=>setTimeout(z,250));}}
    return {prep:p,ap,trustFinal};};
  const buy=args=>mcpTool(AU.pre,tok,'kipurse_buy',{purpose:'daily',merchant:'T1606 Shop',item:'test item',user_request:'buy the test item',...args});
  const tag=Date.now().toString(36);const S=privateKeyToAccount(generatePrivateKey()).address;let paidTotal=0n;const w00=await bal(AU.w);
  // ---------- (a) merchant payments: unknown payee asks -> owner approves (trust) -> later under-limit auto-pay; limits; duplicates; reject; forged; expired
  await tryStep('A','merchant',async()=>{
    const a1=await buy({to:S,amount:'3',idempotencyKey:'a1-'+tag});
    step('A','A1 unknown payee + above the AI per-payment limit (3 > 2) -> ask_owner, nothing paid',a1.out?.decision==='ask_owner'&&!!a1.out?.approvalId&&(await bal(S))===0n,{d:a1.out?.decision,st:a1.out?.state,r:a1.out?.reason});
    if(a1.out?.approvalId){const f=await approveAsk(a1.out.approvalId,'once',{forge:true});step('A','ADV-A1 forged Face ID signature on the approval -> 403, nothing paid',f.ap?.status===403&&(await bal(S))===0n,{prep:f.prep?.status,ap:f.ap?.status,e:f.ap?.j?.error});
      const ai=await call(AU.pre+'/safety/mandates/approve',{method:'POST',headers:{authorization:'Bearer '+tok},body:{id:a1.out.approvalId,mode:'once'}});step('A','ADV-A2 the AI token cannot approve its own request (owner phone session only) -> 401',ai.status===401&&(await bal(S))===0n,{status:ai.status});
      const ok=await approveAsk(a1.out.approvalId,'trust');const got=await bal(S);if(got===3_000_000n)paidTotal+=got;
      step('A','A2 owner approves with the phone key (pay + trust) -> paid exactly 3.00 once, payee trusted on chain',ok.ap?.status===200&&got===3_000_000n&&ok.trustFinal?.state==='trusted',{ap:ok.ap?.status,st:ok.ap?.j?.state,trust:ok.trustFinal,got:String(got)});
      const again=await approveAsk(a1.out.approvalId,'once');step('A','ADV-A3 approving the same request again -> refused, not paid twice',(again.prep?.status??again.ap?.status)>=400&&(await bal(S))===3_000_000n,{prep:again.prep?.status,ap:again.ap?.status});}
    const b0=await bal(S);const a3=await buy({to:S,amount:'1',idempotencyKey:'a3-'+tag});const d3=(await bal(S))-b0;if(d3===1_000_000n)paidTotal+=d3;
    step('A','A3 trusted payee, 1.00 within the AI limits -> auto-paid on chain, no ask',a3.out?.decision!=='ask_owner'&&d3===1_000_000n,{d:a3.out?.decision,st:a3.out?.state,got:String(d3)});
    const a4=await buy({to:S,amount:'1',idempotencyKey:'a3-'+tag});const a4b=await buy({to:S,amount:'1',idempotencyKey:'a3-'+tag});
    step('A','ADV-A4 the same idempotency key resent twice -> replay, never a second charge',(await bal(S))-b0===1_000_000n,{s1:a4.out?.state,s2:a4b.out?.state});
    const b5=await bal(S);const a5=await buy({to:S,amount:'2.5',idempotencyKey:'a5-'+tag});askA5=a5.out?.approvalId??null;
    step('A','ADV-A5 trusted payee but 2.50 > AI per-payment 2 -> not auto-paid',(await bal(S))===b5&&!['paid','already_paid'].includes(a5.out?.state),{d:a5.out?.decision,st:a5.out?.state,r:a5.out?.reason});
    const b6=await bal(S);const a6=await buy({to:S,amount:'6',idempotencyKey:'a6-'+tag});
    step('A','ADV-A6 6.00 > wallet per-payment 5 -> not paid',(await bal(S))===b6&&!['paid','already_paid'].includes(a6.out?.state),{d:a6.out?.decision,st:a6.out?.state,r:a6.out?.reason});
    const Y=privateKeyToAccount(generatePrivateKey()).address;const a7=await buy({to:Y,amount:'1.5',idempotencyKey:'a7-'+tag});
    if(a7.out?.approvalId){const rj=await call(AU.pre+'/safety/mandates/reject',{method:'POST',headers:AU.H,body:{id:a7.out.approvalId}});const st=await mcpTool(AU.pre,tok,'kipurse_approval_status',{approvalId:a7.out.approvalId});
      const late=await approveAsk(a7.out.approvalId,'once');
      step('A','A7 unknown payee asks -> owner REJECTS on the phone -> nothing paid, AI sees it, a late approve is refused',rj.status===200&&(await bal(Y))===0n&&(late.prep?.status??late.ap?.status)>=400,{d:a7.out?.decision,rj:rj.status,status:st.out?.state??st.out?.status,late:late.prep?.status??late.ap?.status});}
    else step('A','A7 unknown payee (1.50) -> asked the owner',false,{d:a7.out?.decision,st:a7.out?.state,bal:String(await bal(Y))});
    const V=privateKeyToAccount(generatePrivateKey()).address;const v=await buy({to:V,amount:'3',idempotencyKey:'a8-'+tag});const vid=v.out?.approvalId;
    if(vid){const T=await M.tenant(AU.w);const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(T.engine().ledgerPath);db.prepare(`UPDATE owner_ask SET expires_at=?,created_at=? WHERE approval_id=?`).run(Date.now()-1,Date.now()-86400e3-1,vid);db.prepare(`UPDATE mandate_proposal SET created_at=? WHERE id=?`).run(Date.now()-86400e3-1000,vid);db.close();
      const e1=await approveAsk(vid,'once');step('A','ADV-A7 expired request (24 h) -> 410 request_gone, nothing paid',e1.prep?.status===410&&(await bal(V))===0n,{prep:e1.prep?.status,e:e1.prep?.j?.error});}
    else step('A','ADV-A7 expired request setup (ask expected)',false,{d:v.out?.decision});
  });
  // ---------- (x) Claude #222 adversarial: duplicate guard, 2nd AI isolation, swapped approval, concurrent daily limit
  let tokB=null;
  await tryStep('X','second AI connect',async()=>{const rc=await connectAI('Gemini',{single:'2000000',daily:'5000000',total:'20000000'});tokB=rc.tok;
    step('X','X0 a SECOND AI (Gemini) connects with its own OAuth+PKCE + phone approval (2/5/20)',!!tokB,{pp:rc.pp,dd:rc.dd,tk:rc.tk});});
  await tryStep('X','adversarial',async()=>{
    {const b0=await bal(S);const d=await buy({to:S,amount:'1',orderRef:'other-'+tag,idempotencyKey:'x-dup-'+tag});
     step('X','ADV-X1 same payee + same 1.00 again within 10 min under a NEW key/order -> not auto-paid (POSSIBLE_DUPLICATE_PURCHASE -> owner once/reject)',(await bal(S))===b0&&d.out?.state!=='paid'&&/DUPLICATE/i.test(JSON.stringify(d.out??'')),{st:d.out?.state,d:d.out?.decision,r:d.out?.reason});}
    if(tokB&&askA5){const v=await mcpTool(AU.pre,tokB,'kipurse_approval_status',{approvalId:askA5});const t=JSON.stringify(v.out??'');
     const pend=await mcpTool(AU.pre,tokB,'kipurse_pending_payments',{});const cn=await mcpTool(AU.pre,tokB,'kipurse_cancel_pending',{holdId:askA5});const own=await mcpTool(AU.pre,tok,'kipurse_approval_status',{approvalId:askA5});
     step('X','ADV-X2 AI B asks about AI A\'s pending request -> not_found exactly like an unknown id, zero payee / amount / state leaked; A still sees its own',v.out?.error==='not_found'&&Object.keys(v.out??{}).every(k=>['error','fix','summary','amountsUnit','amountsNote'].includes(k))&&!t.toLowerCase().includes(S.toLowerCase())&&!/awaiting|"approvalId"|amountDisplay|amountAtomic|payee|2\.5/i.test(JSON.stringify({...(v.out??{}),amountsUnit:undefined,amountsNote:undefined}))&&JSON.stringify(own.out??'').includes('awaiting_owner_approval')&&!JSON.stringify(pend.out??'').toLowerCase().includes(S.toLowerCase())&&cn.out?.ok!==true,{b:t.slice(0,160),keys:Object.keys(v.out??{}),own:own.out?.state,pend:JSON.stringify(pend.out??'').slice(0,120),cancel:cn.out?.error});}
    else step('X','ADV-X2 setup (2nd AI token + A pending ask)',false,{tokB:!!tokB,askA5:!!askA5});
    {const P1=privateKeyToAccount(generatePrivateKey()).address,P2=privateKeyToAccount(generatePrivateKey()).address;const x1=await buy({to:P1,amount:'3',idempotencyKey:'x-t1-'+tag}),x2=await buy({to:P2,amount:'3.5',idempotencyKey:'x-t2-'+tag});
     const i1=x1.out?.approvalId,i2=x2.out?.approvalId;if(i1&&i2){const p1=await call(AU.pre+'/safety/mandates/ask-prepare',{method:'POST',headers:AU.H,body:{id:i1,mode:'once'}});const p2=await call(AU.pre+'/safety/mandates/ask-prepare',{method:'POST',headers:AU.H,body:{id:i2,mode:'once'}});
       const sw=await call(AU.pre+'/safety/mandates/approve',{method:'POST',headers:AU.H,body:{id:i2,mode:'once',...sign(p1.j.sign.digest,AU.phone),pay:sign(p1.j.pay.digest,AU.phone)}});
       const still=(await props()).some(x=>x.id===i1)&&(await props()).some(x=>x.id===i2);
       step('X','ADV-X3 Face ID signatures for request 1 (3.00 to P1) replayed on request 2 (3.50 to P2) -> refused, nothing paid to either, both still pending',sw.status>=400&&(await bal(P1))===0n&&(await bal(P2))===0n&&still,{sw:sw.status,e:sw.j?.error,still});
       await call(AU.pre+'/safety/mandates/reject',{method:'POST',headers:AU.H,body:{id:i1}});await call(AU.pre+'/safety/mandates/reject',{method:'POST',headers:AU.H,body:{id:i2}});}
     else step('X','ADV-X3 setup (two asks)',false,{d1:x1.out?.decision,d2:x2.out?.decision});}
    if(tokB){const s0=await bal(S);const amts=[['A','1.91'],['A','1.92'],['A','1.93'],['A','1.94'],['A','1.95'],['B','1.96'],['B','1.97'],['B','1.98']];
     const rs=await Promise.all(amts.map(([w,a],i)=>mcpTool(AU.pre,w==='A'?tok:tokB,'kipurse_buy',{purpose:'daily',merchant:'T1606 Shop',item:'burst '+i,user_request:'burst',to:S,amount:a,idempotencyKey:'x-burst-'+i+'-'+tag})));
     const paid=w=>rs.map((r,i)=>[amts[i],r]).filter(([[ww],r])=>ww===w&&r.out?.state==='paid').reduce((t,[[,a]])=>t+usdc(Number(a)),0n);const pA=paid('A'),pB=paid('B'),got=(await bal(S))-s0;
     const ref=w=>rs.filter((r,i)=>amts[i][0]===w&&r.out?.state!=='paid').length;paidTotal+=got;
     step('X','ADV-X4 two AIs fire 8 payments at once (A 5 x ~1.9 > its daily 10 left, B 3 x ~1.9 > its daily 5): each AI stays within its daily, some refused for each, chain delta = sum of answers that say paid',pA<=8_750_000n&&pB<=5_000_000n&&ref('A')>=1&&ref('B')>=1&&got===pA+pB&&pA+pB>0n,{paidA:String(pA),paidB:String(pB),chain:String(got),states:rs.map(r=>r.out?.state+':'+(r.out?.reason??''))});}
  });
  // ---------- (b) local x402 paid API on the fork: 402 -> kipurse_paid_fetch pays once -> content; repeat = no second payment; malformed / over-limit / unknown payTo
  const P=privateKeyToAccount(generatePrivateKey()).address,Q=privateKeyToAccount(generatePrivateKey()).address;const FAC=privateKeyToAccount(generatePrivateKey()).address;await tc.impersonateAccount({address:FAC});await tc.setBalance({address:FAC,value:10n**18n});
  const XS={settled:[],price:'250000',payTo:P,bad:false};const TWA=parseAbi(['function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,bytes signature)']);
  const xsrv=nhttp.createServer(async(q,s)=>{const h=q.headers['payment-signature']??q.headers['x-payment'];const u=new URL(q.url,'http://x');const price=u.searchParams.get('p')??XS.price,payTo=u.searchParams.get('to')??XS.payTo;
    if(!h){if(u.pathname==='/bad'){s.writeHead(402,{'PAYMENT-REQUIRED':'%%not-base64-json%%'});return s.end('{}');}
      s.writeHead(402,{'content-type':'application/json','PAYMENT-REQUIRED':Buffer.from(JSON.stringify({x402Version:2,resource:{url:'http://127.0.0.1'+q.url},accepts:[{scheme:'exact',network:'eip155:8453',amount:price,asset:USDC,payTo,maxTimeoutSeconds:120,extra:{name:'USD Coin',version:'2'}}]})).toString('base64')});return s.end('{}');}
    try{const pl=JSON.parse(Buffer.from(String(h),'base64').toString());const a=pl.payload?.authorization??pl.authorization;const sig=pl.payload?.signature??'0x';
      /* t1677 (Claude #285(3)): STRICT x402 exact/EVM schema like CDP (signature >= 65 bytes etc.) before any chain call */{const sc=checkX402ExactEvmPayload(pl);if(sc){(XS.schemaRejects??=[]).push(sc);s.writeHead(402,{'content-type':'application/json'});return s.end(JSON.stringify({error:'invalid_payload_schema',...sc}));}}
      const hash=await tc.sendUnsignedTransaction({from:FAC,to:USDC,data:encodeFunctionData({abi:TWA,functionName:'transferWithAuthorization',args:[getAddress(a.from),getAddress(a.to),BigInt(a.value),BigInt(a.validAfter),BigInt(a.validBefore),a.nonce,sig]}),gas:600000n});
      const rc=await pub.waitForTransactionReceipt({hash});XS.settled.push({path:u.pathname,status:rc.status,value:a.value,from:a.from,to:a.to,tx:hash});
      if(rc.status!=='success'){s.writeHead(402,{'content-type':'application/json'});return s.end('{"error":"settle_failed"}');}
      s.writeHead(200,{'content-type':'application/json','PAYMENT-RESPONSE':Buffer.from(JSON.stringify({success:true,transaction:hash,network:'eip155:8453'})).toString('base64')});s.end(JSON.stringify({content:'T1606-PAID-CONTENT',path:u.pathname}));}
    catch(e){XS.settled.push({path:u.pathname,error:String(e?.message??e).slice(0,300)});s.writeHead(402,{'content-type':'application/json'});s.end('{"error":"settle_error"}');}});
  await new Promise(r=>xsrv.listen(0,'127.0.0.1',r));const XU='http://127.0.0.1:'+xsrv.address().port;R.x402={url:XU,payTo:P};
  await tryStep('B','x402',async()=>{
    // trust the x402 payee P first (AI asks; phone approves on chain), as an owner would after the first ask
    const rq=await mcpTool(AU.pre,tok,'kipurse_request_trust',{payee:P,merchantName:'T1606 x402 API',reason:'x402 test api',perPaymentCap:'1.0',totalCap:'10.0'});
    const stt=await state(AU);const trq=stt?.trustRequests;const rid=(Array.isArray(trq)?trq:Object.values(trq?.pending??trq?.requests??trq??{}).flat()).map(x=>x?.id).filter(Boolean)[0]??(JSON.stringify(rq.out).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)??[])[0];
    let trusted=false;if(rid){const pp=await call(AU.pre+'/approve/trust/phone-prepare',{method:'POST',body:{id:rid}});if(pp.status===200){const ps=await call(AU.pre+'/approve/trust/phone-sign',{method:'POST',body:{id:rid,...sign(await rsh(pp.j.digest),AU.phone)}});trusted=ps.status===200;}}
    step('B','B0 x402 payee trusted by the phone key (AI request -> phone-sign)',trusted,{rid:!!rid,out:rq.out?.state??rq.out?.error});
    const p0=await bal(P);const n0=XS.settled.length;const f1=await mcpTool(AU.pre,tok,'kipurse_paid_fetch',{url:XU+'/api/data',purpose:'x402 test'});
    const txt=JSON.stringify(f1.out??'');const d1=(await bal(P))-p0;if(d1===250_000n)paidTotal+=d1;
    step('B','B1 402 -> kipurse_paid_fetch pays 0.25 once (settled on chain by the facilitator) -> content returned',d1===250_000n&&txt.includes('T1606-PAID-CONTENT')&&XS.settled.length===n0+1,{st:f1.out?.state,got:String(d1),settled:XS.settled.slice(n0),out:txt.slice(0,400)});
    const f2=await mcpTool(AU.pre,tok,'kipurse_paid_fetch',{url:XU+'/api/data',purpose:'x402 test'});
    step('B','B2 the same paid fetch again -> no second payment',(await bal(P))-p0===250_000n&&XS.settled.filter(x=>x.status==='success').length===1,{st:f2.out?.state,settled:XS.settled.length,out:JSON.stringify(f2.out??'').slice(0,300)});
    /* t1646 FORK-ONLY cost probe (temp copy, not in gw-pqa): small x402 prices, user wallet delta vs merchant receipt */
    let COSTPAID=0n;R.t1672suite=await suiteOfW(AU.w);console.log('T1672SUITE '+JSON.stringify(R.t1672suite));R.t1646cost=[];for(const pr of ['1000','10000','100000']){const w0=await bal(AU.w),m0=await bal(P),fac0=await pub.getBalance({address:FAC});const VV=R.t1672suite.vault;const v0=VV?await bal(VV):0n;const bk0=await pub.getBlockNumber();const ns=XS.settled.length;
      const fx=await mcpTool(AU.pre,tok,'kipurse_paid_fetch',{url:XU+'/api/cost'+pr+'?p='+pr,purpose:'t1646 cost'});const w1=await bal(AU.w),m1=await bal(P),fac1=await pub.getBalance({address:FAC});const v1=VV?await bal(VV):0n;COSTPAID+=m1-m0;await new Promise(r=>setTimeout(r,4000));const v2=VV?await bal(VV):0n;const bk1=await pub.getBlockNumber();const pad=x=>'0x'+'0'.repeat(24)+x.slice(2).toLowerCase();const TT0='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';const lg=async(f)=>(await pub.request({method:'eth_getLogs',params:[{fromBlock:'0x'+(bk0+1n).toString(16),toBlock:'0x'+bk1.toString(16),...f}]}));const vIn=await lg({address:USDC,topics:[TT0,null,pad(VV)]}),vOut=await lg({address:USDC,topics:[TT0,pad(VV)]}),wOut=await lg({address:USDC,topics:[TT0,pad(AU.w)]}),uoe=await lg({topics:['0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f',null,pad(VV)]});const T=l=>({tx:l.transactionHash,block:String(BigInt(l.blockNumber)),from:'0x'+l.topics[1].slice(26),to:'0x'+l.topics[2].slice(26),value:String(BigInt(l.data))});var WIN={blocks:[String(bk0+1n),String(bk1)],vaultAfterWait:String(v2),vaultIn:vIn.map(T),vaultOut:vOut.map(T),walletOut:wOut.map(T),vaultUserOps:uoe.map(l=>{const [nonce,success,c,g]=decodeAbiParameters([{type:'uint256'},{type:'bool'},{type:'uint256'},{type:'uint256'}],l.data);return {tx:l.transactionHash,success,actualGasCostWei:String(c),actualGasUsed:String(g)};})};
      let prep=null,prepX=null;try{const ptx=fx.out?.prepareTx;if(ptx){const rc=await pub.getTransactionReceipt({hash:ptx});const tx=await pub.getTransaction({hash:ptx});prep=await feeOf(rc,tx.input,tx.to);const TT='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';const UOE='0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f';prepX={to:tx.to,from:tx.from,effectiveGasPriceWei:String(rc.effectiveGasPrice),gasUsed:String(rc.gasUsed),l1FeeWeiReceipt:rc.l1Fee!=null?String(rc.l1Fee):null,usdcTransfers:rc.logs.filter(l=>l.address.toLowerCase()===USDC.toLowerCase()&&l.topics[0]===TT).map(l=>({from:'0x'+l.topics[1].slice(26),to:'0x'+l.topics[2].slice(26),value:String(BigInt(l.data))})),userOps:rc.logs.filter(l=>l.topics[0]===UOE).map(l=>{const [nonce,success,actualGasCost,actualGasUsed]=decodeAbiParameters([{type:'uint256'},{type:'bool'},{type:'uint256'},{type:'uint256'}],l.data);return {sender:'0x'+l.topics[2].slice(26),paymaster:'0x'+l.topics[3].slice(26),success,actualGasCostWei:String(actualGasCost),actualGasUsed:String(actualGasUsed)};})};}}catch(e){prep='err:'+String(e?.message??e).slice(0,120);}
      let settle=null;try{const st=XS.settled.slice(ns).find(x=>x.tx);if(st){const rc=await pub.getTransactionReceipt({hash:st.tx});const tx=await pub.getTransaction({hash:st.tx});settle=await feeOf(rc,tx.input,tx.to);}}catch(e){settle='err:'+String(e?.message??e).slice(0,120);}
      const row={price:pr,state:fx.out?.state,reason:fx.out?.reason,merchantGot:String(m1-m0),walletDown:String(w0-w1),userOverPrice:String((w0-w1)-BigInt(pr)),gasMode:R.gasMode,prepareTxFee:prep,prepareTxDetail:prepX,vaultDown:String(v0-v1),window:WIN,vaultDownAfterWait:String(v0-BigInt(WIN.vaultAfterWait)),walletPlusVaultDown:String((w0-w1)+(v0-v1)),gatewayOut:(({state,amount,fee,networkFee,feeUsdc,networkFeeUsdc,gasMode,prepareTx,txHash})=>({state,amount,fee,networkFee,feeUsdc,networkFeeUsdc,gasMode,prepareTx,txHash}))(fx.out??{}),facilitatorSettleFee:settle,facEthSpentWei:String(fac0-fac1)};R.t1646cost.push(row);console.log('T1646COST '+JSON.stringify(row));}
    const n3=XS.settled.length;const f3=await mcpTool(AU.pre,tok,'kipurse_paid_fetch',{url:XU+'/bad',purpose:'x402 test'});
    step('B','ADV-B1 malformed 402 (PAYMENT-REQUIRED not decodable) -> nothing signed or paid',XS.settled.length===n3&&(await bal(P))-p0-COSTPAID===250_000n&&!['paid'].includes(f3.out?.state),{st:f3.out?.state,r:f3.out?.reason??f3.out?.error,isError:f3.isError});
    const f4=await mcpTool(AU.pre,tok,'kipurse_paid_fetch',{url:XU+'/api/big?p=3000000',purpose:'x402 test'});
    step('B','ADV-B2 402 asks 3.00 (> AI per-payment 2) -> refused before signing, nothing paid',XS.settled.length===n3&&(await bal(P))-p0-COSTPAID===250_000n&&f4.out?.state!=='paid',{st:f4.out?.state,d:f4.out?.decision,r:f4.out?.reason});
    const q0=await bal(Q);const f5=await mcpTool(AU.pre,tok,'kipurse_paid_fetch',{url:XU+'/api/other?to='+Q,purpose:'x402 test'});
    step('B','ADV-B3 402 pays an UNKNOWN payTo -> not auto-paid',XS.settled.length===n3&&(await bal(Q))===q0&&f5.out?.state!=='paid',{st:f5.out?.state,d:f5.out?.decision,r:f5.out?.reason});
  });
  // ---------- (c) ledger / state agree with the chain; then the owner disables the AI -> refused
  await tryStep('L','after x402',async()=>{await new Promise(z=>setTimeout(z,Number(process.env.T1606_L0_WAIT_MS??0)));
    /* t1610 Claude #226: BEFORE the next payment (so the preflight self-heal cannot be what closed it), the x402 reservation must already be closed by the inline markSettled */
    {const UA=((await suiteOfW(AU.w)).adapter??await adOf(AU.w));const v=getAddress(await pub.readContract({address:UA,abi:parseAbi(['function vaultAddress(address) view returns (address)']),functionName:'vaultAddress',args:[AU.w]}));const rdR=()=>pub.readContract({address:v,abi:parseAbi(['function reserved() view returns (uint256)']),functionName:'reserved'});
     const t0=Date.now();let r=await rdR();while(r>0n&&Date.now()-t0<30000){await new Promise(z=>setTimeout(z,500));r=await rdR();}
     let uops=null;try{const ev=parseAbi(['event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)'])[0];const lp=process.env.ANVIL_RPC?createPublicClient({chain:base,transport:vh(process.env.ANVIL_RPC)}):pub;const bn=await lp.getBlockNumber();const lg=(await lp.getLogs({address:'0x0000000071727De22E5E9d8BAf0edAc6f37da032',event:ev,fromBlock:BigInt(R.block)+1n,toBlock:bn})).filter(l=>getAddress(l.args.sender)===v);uops={count:lg.length,ok:lg.filter(l=>l.args.success).length,lastGasUsdc:lg.length?String(lg.at(-1).args.actualGasCost):null};}catch(e){uops='err:'+String(e?.shortMessage??e).slice(0,80);}
     step('L','L00 after the x402, BEFORE any other payment: the vault closed the settled reservation itself (inline markSettled) -> reserved 0'+(UOP?' (userop: vault userOps on chain)':''),r===0n&&(!UOP||(uops?.ok??0)>=1),{suite:UA.toLowerCase()===V55SA.toLowerCase()?'v5.5s':UA.toLowerCase()===V53A.toLowerCase()?'v5.3':'other',reserved:String(r),ms:Date.now()-t0,gasMode:R.gasMode,vaultUserOps:uops});}
    const b0=await bal(S);const p=await buy({to:S,amount:'0.37',idempotencyKey:'after-x402-'+tag});const d=(await bal(S))-b0;if(d>0n)paidTotal+=d;
    step('L','L0 after the x402 payment, a normal trusted 0.37 pay by the same AI still works',d===370_000n,{st:p.out?.state,r:p.out?.reason,got:String(d),sim:JSON.stringify(p.out??'').match(/revert[^"]{0,200}/)?.[0]??null,reasons:p.out?.reasons,detail:JSON.stringify(p.out?.detail??null).slice(0,700),walletBal:String(await bal(AU.w)),vault:await (async()=>{try{const UA=((await suiteOfW(AU.w)).adapter??await adOf(AU.w));const v=getAddress(await pub.readContract({address:UA,abi:parseAbi(['function vaultAddress(address) view returns (address)']),functionName:'vaultAddress',args:[AU.w]}));const rr=await pub.readContract({address:v,abi:parseAbi(['function reserved() view returns (uint256)']),functionName:'reserved'}).catch(e=>'err:'+String(e?.shortMessage??e).slice(0,80));let uops=null;try{const ev=parseAbi(['event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)'])[0];const bn=await pub.getBlockNumber();const lg=await pub.getLogs({address:'0x0000000071727De22E5E9d8BAf0edAc6f37da032',event:ev,args:{sender:v},fromBlock:bn>400n?bn-400n:0n,toBlock:bn});uops={count:lg.length,ok:lg.filter(l=>l.args.success).length};}catch(e){uops='err:'+String(e?.shortMessage??e).slice(0,80);}
      const ws=await mcpTool(AU.pre,tok,'kipurse_wallet_status',{});return {adapter:UA,suite:UA.toLowerCase()===V55SA.toLowerCase()?"v5.5s":UA.toLowerCase()===V53A.toLowerCase()?"v5.3":"other",vault:v,vaultBal:String(await bal(v)),reserved:String(rr),gasMode:ws.out?.gasMode??null,vaultUserOps:uops};}catch(e){return 'err:'+String(e?.message??e).slice(0,120);}})()});});
  if(process.env.T1606_F2_PROBE==='1')await tryStep('F2','probe',async()=>{const vr=async()=>{const UA=((await suiteOfW(AU.w)).adapter??await adOf(AU.w));const v=getAddress(await pub.readContract({address:UA,abi:parseAbi(['function vaultAddress(address) view returns (address)']),functionName:'vaultAddress',args:[AU.w]}));return {reserved:String(await pub.readContract({address:v,abi:parseAbi(['function reserved() view returns (uint256)']),functionName:'reserved'}).catch(()=>'?')),vaultBal:String(await bal(v)),walletBal:String(await bal(AU.w))};};
    const pf1=await mcpTool(AU.pre,tok,'kipurse_preflight',{to:S,amount:'0.37'});const pf2=await mcpTool(AU.pre,tok,'kipurse_preflight',{to:S,amount:'0.1'});const v0=await vr();
    const sr=await mcpTool(AU.pre,tok,'kipurse_settle_routine',{});const v1=await vr();const b0=await bal(S);const p=await buy({to:S,amount:'0.41',idempotencyKey:'f2-after-settle-'+tag});const d=(await bal(S))-b0;if(d>0n)paidTotal+=d;
    step('F2','PROBE',true,{pf37:{r:pf1.out?.reasons,sim:pf1.out?.simulation??JSON.stringify(pf1.out??'').match(/revert[^"]{0,200}/)?.[0]},pf10:{r:pf2.out?.reasons,sim:pf2.out?.simulation},before:v0,settle:JSON.stringify(sr.out??'').slice(0,400),after:v1,payAfterSettle:{st:p.out?.state,r:p.out?.reason,got:String(d)}});});
  await tryStep('L','ledger',async()=>{const ws=await mcpTool(AU.pre,tok,'kipurse_wallet_status',{});const spent=w00-(await bal(AU.w));
    step('L','L1 wallet USDC went down by exactly what was paid plus network fees (<= 0.50)',spent>=paidTotal&&spent-paidTotal<=500_000n,{paid:String(paidTotal),walletDown:String(spent)});
    const stt=await state(AU);step('L','L2 owner state readable after the run (balance matches chain)',BigInt(stt?.balance??-1)===await bal(AU.w)||stt?.balance===undefined,{bal:stt?.balance,chain:String(await bal(AU.w)),ws:ws.out?.balance??null});
    const m=await call(AU.pre+'/safety/mandates',{headers:AU.H});const ag=(m.j?.agents??[]).find(a=>a.id!=='siri');
    const r=ag?await call(AU.pre+'/safety/agents/stop',{method:'POST',headers:AU.H,body:{agentId:ag.id}}):{status:0};const b0=await bal(S);const n0=XS.settled.length;
    const p=await buy({to:S,amount:'1',idempotencyKey:'c1-'+tag});const f=await mcpTool(AU.pre,tok,'kipurse_paid_fetch',{url:XU+'/api/after-stop',purpose:'x402 test'});
    step('L','ADV-L1 owner disables the AI -> its pay and paid_fetch are refused, nothing moves',r.status===200&&(await bal(S))===b0&&XS.settled.length===n0,{stop:r.status,pay:p.status+':'+(p.out?.state??p.out?.error??''),fetch:f.status+':'+(f.out?.state??f.out?.error??'')});});
  await tryStep('L','after stop + time',async()=>{const ws=await mcpTool(AU.pre,tok,'kipurse_wallet_status',{});
    step('L','ADV-L2 the owner turned the AI off -> its old access token is ended at once: even read-only kipurse_wallet_status -> 401',ws.status===401,{status:ws.status});
    {const rc=await connectAI('ChatGPT',{single:'2000000',daily:'10000000',total:'30000000'});const b0=await bal(S);const p=rc.tok?await mcpTool(AU.pre,rc.tok,'kipurse_buy',{purpose:'daily',merchant:'T1606 Shop',item:'back',user_request:'back',to:S,amount:'0.29',idempotencyKey:'back-'+tag}):{};const d=(await bal(S))-b0;if(d>0n)paidTotal+=d;
     step('L','L3 the owner connects that AI again (new OAuth + phone limits) -> it can pay again (0.29 to the trusted shop)',!!rc.tok&&d===290_000n,{tk:rc.tk,st:p.out?.state,r:p.out?.reason,got:String(d)});}
    if(tokB){await tc.increaseTime({seconds:91*86400});await tc.mine({blocks:1});const b0=await bal(S);const p=await mcpTool(AU.pre,tokB,'kipurse_buy',{purpose:'daily',merchant:'T1606 Shop',item:'late',user_request:'late',to:S,amount:'0.5',idempotencyKey:'late-'+tag});
     step('L','ADV-L4 chain time jumps past the 90-day permission end -> the 2nd AI\'s payment is not made',(await bal(S))===b0&&p.out?.state!=='paid',{st:p.out?.state,r:p.out?.reason,status:p.status});}});
  xsrv.close();}
  R.durationMs=Date.now()-T0;
  R.ok=R.steps.length>0&&R.steps.every(s=>s.ok);R.pass=R.steps.filter(s=>s.ok).length;R.fail=R.steps.filter(s=>!s.ok).length;
  }catch(e){console.log('ERR',String(e.stack??e).slice(0,1500));R.error=String(e?.message??e);}finally{fs.writeFileSync(process.env.REPORT??MD+'/t1606-aipay-report.json',JSON.stringify(R,(k,v)=>typeof v==='bigint'?v.toString():v,1));await M.close().catch(()=>{});try{await BS?.close?.();}catch{}console.log('T1606_RESULT',R.ok?'ALL PASS':'SOME FAIL',R.pass,R.fail);setTimeout(()=>process.exit(R.ok?0:1),500).unref?.();}});
