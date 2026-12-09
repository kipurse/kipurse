// SPDX-License-Identifier: AGPL-3.0-only
// t1434 / decision 208: strip owner-identifying and Pimlico/bundler/paymaster material from a sandbox trustflow config.
// Never logs field values. Callers should report only changed paths and a dirty/clean flag.
export const ZERO_ADDR='0x0000000000000000000000000000000000000000';
const ADDR=/^0x[0-9a-fA-F]{40}$/;

function get(o, path){
  let cur=o;
  for(const k of path){if(cur==null||typeof cur!=='object')return undefined;cur=cur[k];}
  return cur;
}
function set(o, path, val){
  let cur=o;
  for(let i=0;i<path.length-1;i++){
    const k=path[i];
    if(cur[k]==null||typeof cur[k]!=='object')return false;
    cur=cur[k];
  }
  cur[path.at(-1)]=val;return true;
}
function del(o, path){
  let cur=o;
  for(let i=0;i<path.length-1;i++){
    const k=path[i];
    if(cur[k]==null||typeof cur[k]!=='object')return false;
    cur=cur[k];
  }
  if(Object.prototype.hasOwnProperty.call(cur, path.at(-1))){delete cur[path.at(-1)];return true;}
  return false;
}

function collectAddrs(cfg){
  const paths=[['wallet'],['ownerBaseAccount'],['vault'],['currentPermission','account'],['engine','ownerSigner','wallet']];
  const addrs=new Set();
  for(const p of paths){
    const v=get(cfg,p);
    if(typeof v==='string'&&ADDR.test(v)&&v.toLowerCase()!==ZERO_ADDR)addrs.add(v.toLowerCase());
  }
  return addrs;
}

function walkReplace(o, path, addrs, changed){
  if(Array.isArray(o)){
    o.forEach((v,i)=>walkReplace(v, path+'['+i+']', addrs, changed));
    return;
  }
  if(!o||typeof o!=='object')return;
  for(const [k,v] of Object.entries(o)){
    const p=path+'.'+k;
    if(typeof v==='string'){
      const low=v.toLowerCase();
      if(ADDR.test(v)&&addrs.has(low)){o[k]=ZERO_ADDR;changed.push(p);continue;}
      if(/pimlico/i.test(v)||/(^|[^a-z])bundler([^a-z]|$)/i.test(v)&&/^https?:/i.test(v)||/paymaster/i.test(k)&&/^https?:/i.test(v)){
        o[k]='http://127.0.0.1/sandbox-inert';
        changed.push(p);
        continue;
      }
    }else if(v&&typeof v==='object'){
      walkReplace(v,p,addrs,changed);
    }
  }
}

/** Returns {config, changedPaths, dirty} where dirty lists remaining marker *paths* only (no values). */
export function sanitizeSandboxTrustflowConfig(input){
  const cfg=structuredClone(input);
  const changed=[];
  const addrs=collectAddrs(cfg);
  for(const p of [['wallet'],['ownerBaseAccount'],['vault'],['currentPermission','account'],['engine','ownerSigner','wallet']]){
    const v=get(cfg,p);
    if(typeof v==='string'&&ADDR.test(v)&&v.toLowerCase()!==ZERO_ADDR){
      set(cfg,p,ZERO_ADDR);changed.push('$'+p.map(x=>'.'+x).join(''));
    }
  }
  if(get(cfg,['engine','bundler'])!=null){
    if(del(cfg,['engine','bundler']))changed.push('$.engine.bundler');
  }
  walkReplace(cfg,'$',addrs,changed);
  // unique, stable
  const changedPaths=[...new Set(changed)].sort();
  const dirty=[];
  const leftover=(function scan(o,path){
    if(typeof o==='string'){
      const low=o.toLowerCase();
      if(low.includes('7398')||low.includes('pimlico')||(low.startsWith('http')&&low.includes('bundler'))||addrs.has(low))dirty.push(path);
      return;
    }
    if(Array.isArray(o))return o.forEach((v,i)=>scan(v,path+'['+i+']'));
    if(o&&typeof o==='object')for(const [k,v] of Object.entries(o)){
      const p=path+'.'+k;
      if(/paymaster/i.test(k)&&typeof v==='string'&&/^https?:/i.test(v)&&!v.includes('sandbox-inert'))dirty.push(p);
      scan(v,p);
    }
  })(cfg,'$');
  return {config:cfg, changedPaths, dirty};
}
