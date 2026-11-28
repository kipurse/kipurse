import test from 'node:test';import assert from 'node:assert/strict';
import {createPush,apnsConfigFromEnv} from '../src/v5/push.mjs';
test('push: off without config; payloads carry id only: no name, amount or address (t1406), category per kind',async()=>{
  assert.equal(apnsConfigFromEnv({}),null);const p=createPush({config:null});assert.equal(p.enabled,false);assert.deepEqual(await p.notify({list:()=>[{token:'ab'}]},{kind:'hold'}),{sent:0,disabled:true});
  const c=p.payloadFor({kind:'payee_confirm',id:'r1',name:'Landlord Li',amount:'15'},'zh');assert.equal(c.aps.category,'KP_PAYEE_CONFIRM');assert.equal(c.kp.trustRequestId,'r1');/* t1406 (decision 191): lock-screen privacy - no name, amount or address in the alert */assert.doesNotMatch(JSON.stringify(c.aps),/Landlord Li|15 USDC/);assert.match(c.aps.alert.body,/打开启付/);assert.doesNotMatch(JSON.stringify(c),/0x[0-9a-f]{8}/i);
  const h=p.payloadFor({kind:'hold',id:'h1',name:'Shop',amount:'25'},'en');assert.equal(h.aps.category,'KP_HOLD');assert.doesNotMatch(JSON.stringify(h),/[\u3400-\u9fff]/);
  assert.equal(p.payloadFor({kind:'anomaly',reason:'x'}).aps.category,'KP_ANOMALY');
  /* t1406: every kind - nothing identifying in aps; kp keeps only kind + request id */
  const ev={id:'i1',name:'Shop Z',amount:'12.5',payee:'0x1111111111111111111111111111111111111111',domain:'shopz.example',text:'今天花了 12.5 USDC 给 Shop Z',zh:'付 12.5 USDC 给 Shop Z',en:'12.5 USDC to Shop Z'};
  for(const kind of ['payee_confirm','hold','owner_ask','auto_paid','merchant_paused','mandate','summary'])for(const lang of ['zh','en']){
    const x=p.payloadFor({...ev,kind},lang);const a=JSON.stringify(x.aps);
    assert.doesNotMatch(a,/Shop Z|shopz|12\.5|0x1111|1111…1111/,kind+' '+lang);assert.ok(!('domain' in x.kp),kind);}});
test('t1406: alert pushes carry content-available; sync() sends a silent background push with no text',async()=>{
  const p0=createPush({config:null});assert.equal(p0.payloadFor({kind:'hold',id:'h'}).aps['content-available'],1);assert.deepEqual(await p0.sync({list:()=>[{token:'ab'}]}),{sent:0,disabled:true});
  const reqs=[];const connect=()=>({on(){},close(){},request(h){const r={h,body:'',on(ev,f){if(ev==='response')setTimeout(()=>f({':status':200}),0);if(ev==='end')setTimeout(f,1);return r;},end(b){r.body=b;reqs.push(r);}};return r;}});
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),{generateKeyPairSync}=await import('node:crypto');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kp-apns-'));const kf=path.join(dir,'k.p8');fs.writeFileSync(kf,generateKeyPairSync('ec',{namedCurve:'P-256'}).privateKey.export({type:'pkcs8',format:'pem'}));
  const p=createPush({config:{keyFile:kf,keyId:'K',teamId:'T',topic:'x.y'},connect});
  const r=await p.sync({list:()=>[{token:'aa',env:'production'}],remove(){},setEnv(){}});assert.equal(r.sent,1);
  const q=reqs[0];assert.equal(q.h['apns-push-type'],'background');assert.equal(q.h['apns-priority'],'5');assert.equal(q.h['apns-collapse-id'],'sync');
  assert.deepEqual(JSON.parse(q.body),{aps:{'content-available':1},kp:{kind:'sync'}});});

