#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// t1655 (decision 354): automatic merchant acceptance pipeline CLI. Read-only: never pays, never edits the catalog.
// usage: node scripts/merchant-acceptance.mjs --gate static|probe|compliance|health|all [--catalog f] [--compliance f] [--state f] [--hide f] [--out f] [--now ms] [--apply-hide hide.json]
//   static     : offline, CI (npm run accept:ci). exit 1 on any failure.
//   probe      : unpaid HTTP 402 probe of the fixed catalog domain + path (HTTPS, CIMD SSRF-pinned DNS).
//   compliance : terms / privacy / contact pages. Cloudflare / bot walls -> needs_browser_check.
//   health     : schedulable daily read-only check (run it from cron / CI yourself; this repo creates no resident loop).
//                Also re-checks legal pages (hash change / failure -> hide). Writes the new state and a hide-list SUGGESTION to --out. Only hides; never adds or rewrites.
import fs from 'node:fs';
import {gate1Static,gate2Probe,gate3Compliance,gate4Health,summarize,PIPELINE_VERSION,applyHideSuggestion} from '../src/v5/merchant-acceptance.mjs';
import {unpaidRequest,validateBundled} from '../src/v5/discover-bundled.mjs';
const a=process.argv.slice(2);const arg=(k,d)=>{const i=a.indexOf('--'+k);return i>=0?a[i+1]:d;};
const gate=arg('gate','static');
const here=new URL('../src/v5/discover/',import.meta.url);
const catalog=JSON.parse(fs.readFileSync(arg('catalog',new URL('catalog.bundled.v1.json',here)),'utf8'));
const readJson=(f,d)=>{try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch{return d;}};
const compliance=readJson(arg('compliance',new URL('compliance.v1.json',here)),{merchants:{}});
const now=Number(arg('now',Date.now()));
export async function fetchPage(url,{hops=3,request=unpaidRequest}={}){   // GET, HTTPS only, SSRF-pinned, <=1 MB, <=3 re-vetted redirects
  let u=url;for(let i=0;i<=hops;i++){const r=await request(u,'GET',{maxBytes:1024*1024,timeoutMs:10000});
    if([301,302,303,307,308].includes(r.status)&&r.headers?.location){const n=new URL(r.headers.location,u);if(n.protocol!=='https:')return {status:599,headers:{},body:''};u=n.href;continue;}return r;}
  return {status:598,headers:{},body:''};
}
const report={pipeline:PIPELINE_VERSION,at:new Date(now).toISOString(),gate,results:{}};let exit=0;
const g1=gate1Static(catalog);report.results.static={ok:g1.ok,catalog_error:g1.catalog_error??null,summary:summarize(g1.results),failed:g1.results.filter(r=>r.status!=='pass')};
if(!g1.ok)exit=1;
if(gate!=='static'&&g1.ok){
  validateBundled(catalog);
  if(gate==='probe'||gate==='all'||gate==='health'){
    const probes=[];for(const m of catalog.merchants)probes.push(await gate2Probe(m));
    report.results.probe={summary:summarize(probes),rows:probes};
    if(gate==='health'){
      const stateFile=arg('state',null);const prev=stateFile?readJson(stateFile,null):null;
      const legal=[];for(const m of catalog.merchants)if(compliance.merchants?.[m.id]&&!compliance.merchants[m.id].browser_verified)legal.push(await gate3Compliance(m.id,compliance.merchants[m.id],{fetchPage}));
      const h=gate4Health(catalog,prev,probes,{now,legal,currentHide:readJson(arg('hide','/nonexistent'),{hidden:[]}).hidden??[]});
      report.results.health={hide_suggestion:h.hide_suggestion,reasons:h.reasons};
      const hf=arg('apply-hide',null);if(hf)report.results.health.applied=applyHideSuggestion(hf,catalog,h.hide_suggestion,h.reasons,{now});   // only hides
      if(stateFile)fs.writeFileSync(stateFile,JSON.stringify(h.state,null,1));
    }
  }
  if(gate==='compliance'||gate==='all'){
    const rows=[];for(const m of catalog.merchants)rows.push(await gate3Compliance(m.id,compliance.merchants?.[m.id],{fetchPage}));
    report.results.compliance={summary:summarize(rows),rows};
  }
}
const out=arg('out',null);const s=JSON.stringify(report,null,1);if(out)fs.writeFileSync(out,s);else console.log(s);
process.exitCode=exit;
