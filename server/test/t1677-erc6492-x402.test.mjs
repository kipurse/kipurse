// SPDX-License-Identifier: AGPL-3.0-only
// t1677: ERC-6492 wrapping of the vault's 32-byte reservation marker + strict x402 payload schema (Claude #289 / #285(3))
import test from 'node:test';import assert from 'node:assert/strict';
import {parseErc6492Signature,isErc6492Signature,keccak256,toHex,zeroAddress} from 'viem';
import {x402Header,x402VaultSignature} from '../src/v5/engine.mjs';
import {checkX402ExactEvmPayload,checkX402Header} from '../src/v5/x402-schema.mjs';
const digest=keccak256(toHex('t1677-digest'));
const auth={from:'0x'+'11'.repeat(20),to:'0x'+'22'.repeat(20),value:'2000',validAfter:'0',validBefore:'1797175314',nonce:keccak256(toHex('n'))};
const n2={standard:'x402-v2',raw:{scheme:'exact',network:'eip155:8453',amount:'2000'},resource:{url:'https://m.example/x'}};
const n1={standard:'x402-v1',raw:{scheme:'exact',network:'base'}};
test('x402VaultSignature: ERC-6492 envelope (factory 0, no calldata) around the 32-byte digest, >= 65 bytes, inner = digest',()=>{
  const s=x402VaultSignature(digest);assert.ok(isErc6492Signature(s));assert.ok((s.length-2)/2>=65);assert.ok(s.toLowerCase().endsWith('6492'.repeat(16)));
  const p=parseErc6492Signature(s);assert.equal(p.address,zeroAddress);assert.equal(p.data,'0x');assert.equal(p.signature,digest);
  assert.equal(x402VaultSignature(digest),s);/* deterministic */assert.throws(()=>x402VaultSignature('0x1234'));});
test('strict schema: raw 32-byte marker is refused exactly like CDP (/payload/signature), the 6492 envelope passes (v1 + v2)',()=>{
  for(const n of [n1,n2]){const raw=x402Header(n,digest,auth);assert.deepEqual(checkX402Header(raw.value),{path:'/payload/signature',reason:'shorter_than_65_bytes'});
    const ok=x402Header(n,x402VaultSignature(digest),auth);assert.equal(checkX402Header(ok.value),null);}});
test('strict schema: malformed fields are refused (fail-closed)',()=>{
  const good={x402Version:2,accepted:{scheme:'exact'},payload:{signature:x402VaultSignature(digest),authorization:auth}};assert.equal(checkX402ExactEvmPayload(good),null);
  const bad=[['/payload/signature',{signature:'0x'+'ab'.repeat(64)}],['/payload/signature',{signature:'0xzz'+'ab'.repeat(70)}],['/payload/signature',{signature:'0x'+'a'.repeat(131)}],
    ['/payload/authorization/value',{authorization:{...auth,value:'2000.5'}}],['/payload/authorization/nonce',{authorization:{...auth,nonce:'0x12'}}],['/payload/authorization/from',{authorization:{...auth,from:'0x12'}}]];
  for(const [path,over] of bad)assert.equal(checkX402ExactEvmPayload({...good,payload:{...good.payload,...over}})?.path,path);
  assert.equal(checkX402ExactEvmPayload({...good,x402Version:3})?.path,'/x402Version');assert.equal(checkX402Header('%%%')?.reason,'not_base64_json');});
test('engine: the vault x402 path sends the 6492 envelope (not the bare digest); float path keeps its 65-byte ECDSA voucher',async()=>{
  const fs=await import('node:fs');const src=fs.readFileSync(new URL('../src/v5/engine.mjs',import.meta.url),'utf8');
  assert.match(src,/const header=x402Header\(n,x402VaultSignature\(digest\),auth\);/);assert.match(src,/const header=x402Header\(n,v\.signature,v\.auth\);/);
  assert.doesNotMatch(src,/x402Header\(n,digest,auth\)/);});
