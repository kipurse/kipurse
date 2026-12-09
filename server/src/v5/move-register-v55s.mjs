// SPDX-License-Identifier: AGPL-3.0-only
// KIP-49 (decision 258; Claude #136 (2)): register the owner's V5.5 -> v5.5s move from CHAIN EVIDENCE ONLY. Nothing a client sends is trusted:
// there is no route for this; it runs inside the server (startup + a periodic in-process check) and reads Base itself.
// Evidence required, all read from chain:
//   1 old wallet paused on the live V5.5 trust
//   2 old V5.5 spend permission revoked (isRevoked)
//   3 new wallet has code and owners are exactly [same Base Account, new seat V2 bound to the v5.5s trust, SPM]
//   4 new vault on the v5.5s adapter has code and its registered permissionHash = hash(new permission built for this wallet with the
//     vault's own sessionSigner as executor)
//   5 the new seat V2 has code and holds the same phone key as the old wallet's seat
//   6 new suite wiring: adapter.fees = v5.5s FeeController, controller.admin = company Safe
// Only when all hold: add the new record (suite v5.5s, movedFrom = old) and mark the old record retired + movedTo = new.
// The old record is kept, never deleted. Idempotent. Off unless KIPURSE_V55S=1.
import {getAddress,parseAbi,decodeAbiParameters,encodeAbiParameters} from 'viem';
import {V55,V55S} from './suite-v55.mjs';
import {seatV2Init,seatV2Owners,cbswAddress,SEAT_V2_ABI} from './seat-v2.mjs';
import {perm} from './wallet-v55.mjs';import {encodePolicyV5} from './abi.mjs';
import {decodePolicyV5,permissionToJson} from './abi.mjs';

const ZERO='0x0000000000000000000000000000000000000000';
const lc=a=>String(a??'').toLowerCase();
const hasCode=c=>!!c&&c!=='0x';
const SPM_T='{ address account; address spender; address token; uint160 allowance; uint48 period; uint48 start; uint48 end; uint256 salt; bytes extraData; }';
const A=parseAbi([`struct SP ${SPM_T}`,'function isValid(SP) view returns (bool)','function isRevoked(SP) view returns (bool)','function getHash(SP) view returns (bytes32)',
  'function initCodeHash() view returns (bytes32)','function vaultAddress(address) view returns (address)','function paused(address) view returns (bool)',
  'function ownerAtIndex(uint256) view returns (bytes)','function nextOwnerIndex() view returns (uint256)','function sessionSigner() view returns (address)',
  'function permissionHash() view returns (bytes32)','function fees() view returns (address)','function admin() view returns (address)']);

/** New permission exactly as move-safe-suite.mjs permissionNew builds it: same limits / window / registry, spender = v5.5s adapter, executor = the new vault's session. */
export function permissionNewV55S(old,{newWallet,executor}){const o=perm(old);const pol=decodePolicyV5(o.extraData);
  return {...o,account:getAddress(newWallet),spender:getAddress(V55S.adapter),salt:0n,extraData:encodePolicyV5({...pol,executor:getAddress(executor)})};}
export function predictedNewWallet({owner,initCodeHash}){
  const seat=seatV2Init({owner:getAddress(owner),trust:getAddress(V55S.trust)});
  const owners=seatV2Owners(owner,seat.address);
  return {seat:getAddress(seat.address),wallet:getAddress(cbswAddress({owners,initCodeHash}))};
}

/** Read-only: returns {moved, reasons[], evidence{}}. Never writes. */
export async function verifyMoveOnChain(pub,{owner,oldWallet,oldPermission}){
  const O=getAddress(owner),W=getAddress(oldWallet),P=perm(oldPermission);const R=(a,f,args=[])=>pub.readContract({address:getAddress(a),abi:A,functionName:f,args});
  const reasons=[];const ev={};
  if(lc(P.account)!==lc(W))reasons.push('old_permission_not_for_old_wallet');
  if(lc(P.spender)!==lc(V55.adapter))reasons.push('old_permission_not_v55');
  const ich=await R(V55.cbswFactory,'initCodeHash');
  const pred=predictedNewWallet({owner:O,initCodeHash:ich});const NW=pred.wallet;ev.newWallet=NW;ev.seat=pred.seat;
  const [oldPaused,oldRevoked,oldValid,nwCode,seatCode,adCode]=await Promise.all([
    R(V55.trust,'paused',[W]),R(V55.spm,'isRevoked',[P]),R(V55.spm,'isValid',[P]),
    pub.getCode({address:NW}),pub.getCode({address:pred.seat}),pub.getCode({address:getAddress(V55S.adapter)})]);
  ev.oldPaused=!!oldPaused;ev.oldRevoked=!!oldRevoked;ev.oldValid=!!oldValid;ev.newWalletCode=hasCode(nwCode);ev.seatCode=hasCode(seatCode);ev.newAdapterCode=hasCode(adCode);
  if(!oldPaused)reasons.push('old_not_paused_on_v55_trust');
  if(!oldRevoked)reasons.push('old_permission_not_revoked');
  if(oldValid)reasons.push('old_permission_still_valid');
  if(!hasCode(nwCode))reasons.push('new_wallet_no_code');
  if(!hasCode(seatCode))reasons.push('new_seat_no_code');
  if(!hasCode(adCode))reasons.push('new_suite_not_deployed');
  if(reasons.some(r=>['new_wallet_no_code','new_seat_no_code','new_suite_not_deployed'].includes(r)))return {moved:false,reasons,evidence:ev};
  // 6 suite wiring
  const fee=await R(V55S.adapter,'fees');const adm=await R(fee,'admin');
  ev.adapterFees=getAddress(fee);ev.feeAdmin=getAddress(adm);
  if(lc(fee)!==lc(V55S.feeController)||lc(adm)!==lc(V55S.feeAdmin))reasons.push('new_suite_wiring_mismatch');
  // 3 owners exactly [Base, new seat V2, SPM]
  const n=await R(NW,'nextOwnerIndex');const own=[];
  for(let i=0n;i<n&&i<8n;i++){const b=await R(NW,'ownerAtIndex',[i]);own.push(getAddress('0x'+String(b).slice(26)));}
  ev.owners=own;
  const want=[O,pred.seat,getAddress(V55.spm)].map(lc);
  if(n!==3n||own.map(lc).join()!==want.join())reasons.push('new_wallet_owners_mismatch');
  // old owner index 0 must be the same Base Account
  const o0=getAddress('0x'+String(await R(W,'ownerAtIndex',[0n])).slice(26));ev.oldOwner0=o0;
  if(lc(o0)!==lc(O))reasons.push('old_wallet_owner_mismatch');
  // 4 new vault
  const vault=getAddress(await R(V55S.adapter,'vaultAddress',[NW]));ev.newVault=vault;
  const vc=await pub.getCode({address:vault});
  if(!hasCode(vc)){reasons.push('new_vault_no_code');return {moved:false,reasons,evidence:ev};}
  const [sess,ph]=await Promise.all([R(vault,'sessionSigner'),R(vault,'permissionHash')]);
  ev.vaultSession=getAddress(sess);ev.vaultPermissionHash=ph;
  if(lc(sess)===lc(ZERO))reasons.push('new_vault_no_session');
  const PN=permissionNewV55S(P,{newWallet:NW,executor:getAddress(sess)});
  const [wantHash,pnValid]=await Promise.all([R(V55.spm,'getHash',[perm(PN)]),R(V55.spm,'isValid',[perm(PN)])]);
  ev.newPermissionValid=!!pnValid;
  if(lc(ph)!==lc(wantHash))reasons.push('new_vault_permission_not_registered');
  if(!pnValid)reasons.push('new_permission_not_valid');
  // 5 phone key: old seat (old wallet owner index 1) vs new seat
  const phone=await (async()=>{try{const s=getAddress('0x'+String(await R(W,'ownerAtIndex',[1n])).slice(26));
      const [x,y]=await Promise.all([pub.readContract({address:s,abi:SEAT_V2_ABI,functionName:'x'}),pub.readContract({address:s,abi:SEAT_V2_ABI,functionName:'y'})]);
      return BigInt(x)!==0n?{x,y}:null;}catch{return null;}})();
  const nphone=await (async()=>{try{const [x,y,w,t]=await Promise.all(['x','y','wallet','trust'].map(f=>pub.readContract({address:pred.seat,abi:SEAT_V2_ABI,functionName:f})));
      return {x,y,wallet:getAddress(w),trust:getAddress(t)};}catch{return null;}})();
  ev.phoneKeySame=!!phone&&!!nphone&&BigInt(phone.x)===BigInt(nphone.x)&&BigInt(phone.y)===BigInt(nphone.y);
  if(nphone&&lc(nphone.trust)!==lc(V55S.trust))reasons.push('new_seat_trust_mismatch');
  if(nphone&&lc(nphone.wallet)!==lc(NW))reasons.push('new_seat_wallet_mismatch');
  if(phone&&!ev.phoneKeySame)reasons.push('phone_key_differs');
  return {moved:reasons.length===0,reasons,evidence:ev,newWallet:NW,seat:pred.seat,vault,newPermission:permissionToJson(PN),phone:nphone&&BigInt(nphone.x)!==0n?{x:nphone.x,y:nphone.y}:null};
}

/** Registry step, only after verifyMoveOnChain says moved. hooks: {registerNew(v, oldRec), retireOld(oldRec, newWallet)} do the writes. */
export async function registerMoveV55S({pub,reg,owner,log=()=>{},registerNew,retireOld,permissionOf=r=>r.permission,serverExecutorOf}){
  const O=getAddress(owner);
  const old=reg.byOwner(O).find(r=>r.suite==='v5.5'&&!r.retired);
  if(!old){const done=reg.byOwner(O).find(r=>r.suite==='v5.5s'&&r.movedFrom&&!r.retired);return {status:done?'already_registered':'no_live_v55_wallet'};}
  const oldPerm=await permissionOf(old);if(!oldPerm){log('move_v55s_not_on_chain',{reasons:['old_permission_unknown']});return {status:'not_moved',reasons:['old_permission_unknown']};}
  const v=await verifyMoveOnChain(pub,{owner:O,oldWallet:old.wallet,oldPermission:oldPerm});
  if(!v.moved){log('move_v55s_not_on_chain',{reasons:v.reasons});return {status:'not_moved',reasons:v.reasons,evidence:v.evidence};}
  const NW=getAddress(v.newWallet);
  /* Claude #137 (2) (decision 259): condition 4 also requires the new vault's sessionSigner to be the executor key the SERVER holds for this new
     wallet (KR.address, read-only, never creates a key). Otherwise the server would register a wallet it cannot pay from. */
  {let srv=null;try{srv=serverExecutorOf?await serverExecutorOf(NW):null;}catch{srv=null;}
    v.evidence.serverExecutor=srv?getAddress(srv):null;
    if(!srv||lc(srv)!==lc(v.evidence.vaultSession)){const reasons=[srv?'new_vault_session_not_server_executor':'server_executor_key_missing_for_new_wallet'];
      log('move_v55s_not_on_chain',{reasons});return {status:'not_moved',reasons,evidence:v.evidence};}}
  const ex=reg.get(NW);
  if(ex&&(ex.suite!=='v5.5s'||lc(ex.movedFrom)!==lc(old.wallet))){log('move_v55s_conflict',{});return {status:'conflict_new_record_exists'};}
  if(!ex)await registerNew(v,old);
  retireOld(old,NW);
  log('tenant_moved_v55s',{count:1});
  return {status:'registered',newWallet:NW,oldWallet:getAddress(old.wallet),evidence:v.evidence};
}
