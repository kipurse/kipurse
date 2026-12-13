// SPDX-License-Identifier: AGPL-3.0-only
// FORK-ONLY (Base MAINNET fork via anvil, nothing broadcast, no real funds): t1677 / Claude #289.
// Real deployed v5.5s PayerVaultV55 bytecode + real Base USDC (FiatToken v2.2) + the OFFICIAL @x402/evm 2.28 facilitator verify+settle,
// behind a STRICT CDP-like payload schema (signature >= 65 bytes). Env: T1677_PREPARE_TX = a public mainnet prepareAuthorization tx of a
// v5.5s vault (used only to find the vault address; no wallet address is written in this file). Optional BASE_RPC (default mainnet.base.org).
import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';
import {createPublicClient,createWalletClient,createTestClient,http as vh,parseAbi,getAddress,hashTypedData,keccak256,toHex,publicActions,decodeEventLog,encodeAbiParameters} from 'viem';import {base} from 'viem/chains';
import {x402Header,x402VaultSignature} from '../../src/v5/engine.mjs';import {checkX402Header} from '../../src/v5/x402-schema.mjs';
const TX=process.env.T1677_PREPARE_TX,UP=process.env.BASE_RPC??'https://mainnet.base.org';
const USDC=getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');const NET='eip155:8453';
test('t1677: 32-byte marker refused by strict (CDP-like) schema; ERC-6492 envelope passes schema + official verify + settle on a real v5.5s vault',{skip:!TX,timeout:300000},async()=>{
  const {x402Facilitator}=await import('@x402/core/facilitator');const {registerExactEvmScheme}=await import('@x402/evm/exact/facilitator');const {toFacilitatorEvmSigner}=await import('@x402/evm');
  const port=19800+Math.floor(Math.random()*150);const RPC='http://127.0.0.1:'+port;
  const anvil=spawn(process.env.ANVIL??(process.env.HOME+'/.foundry/bin/anvil'),['--fork-url',UP,'--port',String(port),'--silent']);
  const out={};
  try{
    for(let i=0;i<80;i++){try{await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:'{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}'});break;}catch{await new Promise(r=>setTimeout(r,500));}}
    const pub=createPublicClient({chain:base,transport:vh(RPC)});const tc=createTestClient({chain:base,mode:'anvil',transport:vh(RPC)});
    const ERC=parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)','function balanceOf(address) view returns (uint256)','function authorizationState(address,bytes32) view returns (bool)']);
    const V=parseAbi(['function adapter() view returns (address)','function approveDigest(bytes32,uint256,uint256,bytes32)','function isValidSignature(bytes32,bytes) view returns (bytes4)','function reservation(bytes32) view returns (bytes32,uint256,uint256)','function reserved() view returns (uint256)']);
    const rc=await pub.getTransactionReceipt({hash:TX});let vault,adapter;
    for(const l of rc.logs){if(getAddress(l.address)!==USDC)continue;let ev;try{ev=decodeEventLog({abi:ERC,data:l.data,topics:l.topics});}catch{continue;}if(ev.eventName!=='Transfer')continue;
      try{const a=await pub.readContract({address:ev.args.to,abi:V,functionName:'adapter'});if(getAddress(a)===getAddress(ev.args.from)){vault=getAddress(ev.args.to);adapter=getAddress(a);break;}}catch{}}
    assert.ok(vault,'vault found from the prepare tx');out.vaultCodeBytes=((await pub.getCode({address:vault})).length-2)/2;
    const [a1]=await tc.request({method:'eth_accounts'});
    const facSigner=toFacilitatorEvmSigner(Object.assign(createWalletClient({chain:base,transport:vh(RPC),account:a1}).extend(publicActions),{address:a1}));
    const fac=registerExactEvmScheme(new x402Facilitator(),{signer:facSigner,networks:NET});
    const strict=async(payload,reqs)=>{const h=Buffer.from(JSON.stringify(payload)).toString('base64');const sc=checkX402Header(h);if(sc)return {stage:'schema',sc};
      const vr=await fac.verify(payload,reqs);if(!vr.isValid)return {stage:'verify',vr};const st=await fac.settle(payload,reqs);return {stage:st.success?'settled':'settle',vr,st};};
    // fund the vault so the reservation is backed (FiatToken balances mapping slot 9) and impersonate the adapter for approveDigest
    const bal=a=>pub.readContract({address:USDC,abi:ERC,functionName:'balanceOf',args:[a]});
    const vb0=await bal(vault);await tc.setStorageAt({address:USDC,index:keccak256(encodeAbiParameters([{type:'address'},{type:'uint256'}],[vault,9n])),value:toHex(vb0+5_000_000n,{size:32})});
    await tc.impersonateAccount({address:adapter});await tc.setBalance({address:adapter,value:10n**18n});
    const wa=createWalletClient({chain:base,transport:vh(RPC),account:adapter});
    const payTo=getAddress('0x000000000000000000000000000000000000bEEF');const now=BigInt((await pub.getBlock()).timestamp);
    const mk=async({amount=2000n,reserve=true,nonce}={})=>{const auth={from:vault,to:payTo,value:amount.toString(),validAfter:'0',validBefore:String(now+900n),nonce:nonce??keccak256(toHex('t1677'+Math.random()))};
      const digest=hashTypedData({domain:{name:'USD Coin',version:'2',chainId:8453,verifyingContract:USDC},primaryType:'TransferWithAuthorization',
        types:{TransferWithAuthorization:[{name:'from',type:'address'},{name:'to',type:'address'},{name:'value',type:'uint256'},{name:'validAfter',type:'uint256'},{name:'validBefore',type:'uint256'},{name:'nonce',type:'bytes32'}]},
        message:{...auth,value:amount,validAfter:0n,validBefore:BigInt(auth.validBefore)}});
      if(reserve)await pub.waitForTransactionReceipt({hash:await wa.writeContract({address:vault,abi:V,functionName:'approveDigest',args:[digest,now+900n,amount,auth.nonce]})});
      return {auth,digest};};
    const reqV2={scheme:'exact',network:NET,amount:'2000',asset:USDC,payTo,maxTimeoutSeconds:300,extra:{name:'USD Coin',version:'2'}};
    const reqV1={scheme:'exact',network:'base',maxAmountRequired:'2000',resource:'https://m.example/x',description:'t1677',mimeType:'application/json',asset:USDC,payTo,maxTimeoutSeconds:300,extra:{name:'USD Coin',version:'2'}};
    const n2={standard:'x402-v2',raw:reqV2,resource:{url:'https://m.example/x'}},n1={standard:'x402-v1',raw:reqV1};
    const dec=h=>JSON.parse(Buffer.from(h.value,'base64').toString());
    const p0=await bal(payTo);
    // A) the bare 32-byte marker (what production sends today) -> refused at the schema, like CDP
    const A=await mk();const ra=await strict(dec(x402Header(n2,A.digest,A.auth)),reqV2);out.A_raw32={stage:ra.stage,reason:ra.sc?.reason};assert.equal(ra.stage,'schema');
    // A2) the same bare marker WITHOUT the strict schema -> the lenient official facilitator accepts it (why the old matrix missed it)
    const ra2=await fac.verify(dec(x402Header(n2,A.digest,A.auth)),reqV2);out.A_raw32_lenient_isValid=ra2.isValid;
    // B) ERC-6492 envelope, v2 -> schema ok, official verify ok, settle ok on chain, merchant +2000, vault reservation used
    const wrapped=x402VaultSignature(A.digest);out.B_sigBytes=(wrapped.length-2)/2;
    out.B_isValidSignature_wrapped=await pub.readContract({address:vault,abi:V,functionName:'isValidSignature',args:[A.digest,wrapped]});
    const rb=await strict(dec(x402Header(n2,wrapped,A.auth)),reqV2);out.B_v2={stage:rb.stage,isValid:rb.vr?.isValid,invalid:rb.vr?.invalidReason,tx:rb.st?.transaction,err:rb.st?.errorReason};
    assert.equal(rb.stage,'settled',JSON.stringify(out.B_v2));assert.equal((await pub.getTransactionReceipt({hash:rb.st.transaction})).status,'success');
    assert.equal(await bal(payTo),p0+2000n);assert.equal(await pub.readContract({address:USDC,abi:ERC,functionName:'authorizationState',args:[vault,A.auth.nonce]}),true);
    // C) v1 X-PAYMENT, ERC-6492 envelope
    const Cc=await mk();const rcv1=await strict(dec(x402Header(n1,x402VaultSignature(Cc.digest),Cc.auth)),reqV1);out.C_v1={stage:rcv1.stage,tx:rcv1.st?.transaction};assert.equal(rcv1.stage,'settled');assert.equal(await bal(payTo),p0+4000n);
    // D) envelope without a reservation -> verify refuses (vault falls to the permit path); nothing moves
    const Dd=await mk({reserve:false});const rd=await strict(dec(x402Header(n2,x402VaultSignature(Dd.digest),Dd.auth)),reqV2);out.D_unreserved={stage:rd.stage,invalid:rd.vr?.invalidReason};assert.equal(rd.stage,'verify');
    // E) replay of B's nonce -> refused
    const re=await strict(dec(x402Header(n2,wrapped,A.auth)),reqV2);out.E_replay={stage:re.stage,invalid:re.vr?.invalidReason,err:re.st?.errorReason};assert.notEqual(re.stage,'settled');
    // F) envelope over a DIFFERENT (reserved) digest than the authorization -> refused
    const Ff=await mk({reserve:false});const G2=await mk();/* inner = a reserved digest, authorization = an unreserved one */const rf=await strict(dec(x402Header(n2,x402VaultSignature(G2.digest),Ff.auth)),reqV2);
    out.F_wrong_inner_digest={stage:rf.stage,invalid:rf.vr?.invalidReason,tx:rf.st?.transaction};assert.equal(rf.stage,'verify');
    assert.equal(await bal(payTo),p0+4000n,'no extra money moved by D/E/F');out.merchantGot=String((await bal(payTo))-p0);
    console.log('T1677_FORK',JSON.stringify(out));
  }finally{anvil.kill();}
});
