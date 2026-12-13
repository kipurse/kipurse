// SPDX-License-Identifier: AGPL-3.0-only
// t362 (decision 362, Claude #286(4)): the owner's one-payment approval card shows the protocol fee + network-fee estimate BEFORE Face ID.
// Display only: a separate "fees" field, never inside items / digest / signText (what the phone signs never changes).
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {getAddress} from 'viem';import {engineFor} from './helpers/v5-fixture.mjs';import {BEGINNER_DEFAULTS} from '../src/v5/mandates.mjs';import {createBuy} from '../src/v5/buy.mjs';import {askView} from '../src/v5/owner-ask.mjs';
let seq=0x36200;const fresh=()=>{seq++;return getAddress('0x'+seq.toString(16).padStart(6,'0')+'b'.repeat(28)+seq.toString(16).padStart(6,'0'));};
const mk=()=>{const props=[];const e=engineFor({onMandateProposal:v=>props.push(v),ownerRulesDir:mkdtempSync(join(tmpdir(),'t362-'))},{bal:5000000000n,delayMs:1},{openSingle:'10050000',openDaily:'900000000',single:'100050000',daily:'900000000',term:'900000000'});
  e.engine.mandates.propose({items:BEGINNER_DEFAULTS.filter(d=>d.on),by:'owner'});for(const p of e.engine.mandates.proposals())e.engine.mandates.approve(p.id,()=>true);return {...e,props,buy:createBuy(e.engine,{sleep:async()=>{},waitMs:0})};};
const ceil=(a,p)=>(BigInt(a)*BigInt(p)+999999n)/1000000n;
test('t362 ask card (new payee over the AI limit): AI view + phone card carry fees; protocol fee = live feePpm, rounded up like the contract',async()=>{
  const e=mk();const r=await e.buy.buy({purpose:'daily',item:'desk',merchant:'Desk Shop',to:fresh(),amount:'50',idempotencyKey:'t362-a'},'grok');
  assert.equal(r.decision,'ask_owner');assert.ok(r.fees,'AI view has fees');const ppm=BigInt(r.fees.feePpm);assert.ok(ppm>0n);
  assert.equal(r.fees.protocolFeeAtomic,ceil(50000000n,ppm).toString());assert.equal(r.fees.feePercent,Number(ppm)/10000);assert.equal(r.fees.x402,false);assert.equal(r.fees.networkFeeEstimate,null,'direct payment: no prepare / close estimate (Claude #291 (1))');assert.equal(r.fees.estimatedTotalAtomic,null);
  const p=e.engine.mandates.getProposal(r.approvalId);assert.deepEqual(p.fees,r.fees,'phone card = AI view');
  assert.doesNotMatch(p.signText,/fee|protocol|network/i,'fees never in the signed text');assert.equal(JSON.stringify(p.items).includes('protocolFee'),false,'never inside items');
  const st=await e.buy.approvalStatus({approvalId:r.approvalId});assert.equal(st.fees.protocolFeeAtomic,r.fees.protocolFeeAtomic);});
test('t362 plain one-payment card (x402 host): fees present, x402 flagged, no fake 0 network fee when no live estimate',()=>{
  const e=mk();const pr=e.engine.mandates.propose({items:[{purpose:'daily',single:'0.002',oneOff:{payee:fresh(),host:'api.bitrefill.com',remember:true}}],by:'agent:grok',reason:'NEW_PAYEE_NEEDS_OWNER'});
  const f=pr.fees;assert.ok(f);assert.equal(f.x402,true);assert.equal(f.protocolFeeAtomic,ceil(2000n,f.feePpm).toString());
  assert.ok(f.networkFeeEstimate===null||(BigInt(f.networkFeeEstimate.total)===BigInt(f.networkFeeEstimate.prepare)+BigInt(f.networkFeeEstimate.close)&&BigInt(f.networkFeeEstimate.total)>0n));
  if(f.networkFeeEstimate===null)assert.equal(f.estimatedTotalAtomic,null,'no total without an estimate (app shows the 0.005–0.01 range)');});
test('t362 allowance (non one-payment) proposals carry no fees; askView without fees unchanged',()=>{
  const e=mk();const pr=e.engine.mandates.propose({items:[{agentId:'claude',daily:'5',monthly:'50'}],by:'owner'});assert.equal(pr.fees,undefined);
  const a={approvalId:'apr_x',payee:'0x'+'12'.repeat(20),amount:'1000000',name:null,note:null,expiresAt:Date.now()+1e6,state:'pending'};assert.equal(askView(a).fees,undefined);assert.deepEqual(askView(a,{fees:{protocolFeeAtomic:'1000'}}).fees,{protocolFeeAtomic:'1000'});});
test('t362 source: x402 estimate is cached for the card (prepare + close, same KIP-64 function); fees stay out of digest/signText',()=>{
  const s=fs.readFileSync(new URL('../src/v5/engine.mjs',import.meta.url),'utf8');assert.match(s,/lastNfEst=\{v:out,at:Date\.now\(\)\}/);assert.match(s,/feesOf:x=>cardFees\(x\)/);assert.match(s,/const nf=x402&&gasMode==='userop'\?lastNfEst\?\.v\?\?null:null;/,'close only for x402');assert.match(s,/networkFeeEstimate:nf\?\{prepare:nf\.prepare,close:nf\.close,total:nf\.total/);
  const m=fs.readFileSync(new URL('../src/v5/mandates.mjs',import.meta.url),'utf8');assert.match(m,/\.\.\.feesView\(r\.id,items\)\};\}/);assert.doesNotMatch(m.match(/export function proposalText[\s\S]*?\n\}/)?.[0]??'',/fees/);});

