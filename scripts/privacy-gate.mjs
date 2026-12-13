// SPDX-License-Identifier: Apache-2.0
// t1568 hard privacy gate for the open-source export and for pushes (decision 274). FAIL CLOSED. There is no override flag.
// Fails (exit 1) on any of:
//   1. denylist hit: hashed private-denylist.sha256 (full addresses, abbreviated "0x1234…abcd", tokens) and, when
//      PRIVACY_GATE_PLAIN_DENYLIST is set, the operator's local plain denylist
//   2. personal path: /Users/<name>, /home/<name>, C:\Users\<name>, ~/<name>, file:///Users/, or the operator user / machine name
//   3. any 0x + 40-hex address not on the explicit allowlist public-addresses.txt (no "looks synthetic" heuristic)
// Scans the working tree AND all git objects (blobs + commit/tag metadata) reachable from HEAD and every local ref, plus every
// commit named on pre-push stdin (<local ref> <local sha> <remote ref> <remote sha>).
// decision 278 (owner option A, t1568s7905): the OLD public history is kept. A hard-coded, hash-pinned exemption (below) covers ONLY the
// 6 known project-path strings where they occur in that old history (git blob id + file + line). The working tree and every commit
// not reachable from the baseline tips are always checked in full. No flag or environment variable can add or widen an exemption.
//   node scripts/privacy-gate.mjs [--root DIR]
import fs from 'node:fs';import path from 'node:path';import {execFileSync,spawnSync} from 'node:child_process';
import {h,habbr,hexCandidates,loadHashed,loadPlain} from './check-denylist.mjs';import {loadAllowlist} from './check-addresses.mjs';

const args=process.argv.slice(2);
for(let i=0;i<args.length;i++){const a=args[i];
  if(a==='--root'){i++;continue;}
  console.error(`privacy gate: unknown option ${a} refused (no override)`);process.exit(2);}
const ri=args.indexOf('--root');
const ROOT=path.resolve(ri>=0?args[ri+1]:(process.env.GUARD_ROOT??path.join(path.dirname(new URL(import.meta.url).pathname),'..')));
const die=msg=>{console.error('privacy gate: '+msg+' (fail closed)');process.exit(1);};

const short=a=>'0x'+a.replace(/^0x/i,'').slice(0,4)+'…'+a.slice(-4);
const findings=[];const add=(kind,where,line,detail,meta={})=>findings.push({kind,where,line,detail,...meta});
const lineOf=(t,i)=>{let n=1;for(let k=0;k<i;k++)if(t.charCodeAt(k)===10)n++;return n;};

let allow,hashed;
try{allow=loadAllowlist(ROOT);}catch(e){die('cannot load public-addresses.txt: '+e.message);}
try{hashed=loadHashed(ROOT);}catch(e){die('cannot load private-denylist.sha256: '+e.message);}
let plain=null;const plainFile=process.env.PRIVACY_GATE_PLAIN_DENYLIST;
if(plainFile){try{plain=loadPlain(plainFile);}catch(e){die('cannot load plain denylist: '+e.message);}}
const plainAbbr=new Set(),plainPfx=new Set();if(plain)for(const a of plain.addr){plainAbbr.add(a.slice(0,4)+a.slice(-4));plainPfx.add(a.slice(0,4));}

// Third-party public address lists (scam database, OFAC SDN): third-party data, not owner wallets. Declared here in code.
// They are still checked against the denylist and for personal paths; only rule 3 (explicit allowlist) skips address entries in them.
const THIRD_PARTY_LISTS=new Set(['server/src/v5/data/scam-blacklist.json','server/src/v5/data/ofac-sdn-eth.json']);

const ADDR=/(?<![0-9A-Za-z_])0x([0-9a-fA-F]{40})(?![0-9A-Za-z_])/g;
const PATHS=[
  [/\/Users\/[A-Za-z0-9._-]+/g,'personal path /Users/…'],
  [/(?<![A-Za-z0-9_.\/-])\/home\/[A-Za-z0-9._-]+/g,'personal path /home/…'],   // not an API route like code/home/<field>
  [/[A-Za-z]:\\+Users\\+[A-Za-z0-9._-]+/g,'personal path C:\\Users\\…'],
  [/(?<![A-Za-z0-9_.-])~\/(?!\.|Library\/)[A-Za-z0-9._-]+/g,'home path ~/…'],   // generic tool/app config dirs (~/.codex, ~/Library/…) are not personal
];
// operator user / machine names: built from character codes so this guard file itself does not contain them
const cc=a=>String.fromCharCode(...a);// private project directory of the operator (name built from character codes so this file does not contain it)
const PD=cc([107,105,112,117,114,115,101,45,105,111,115]);const T9='~/'+cc([116,57,54,56]);
const PRIVPATHS=[
  [new RegExp('~\\/'+PD+'\\b','g'),'home path ~/<private project dir>/…'],
  [new RegExp('\\bHOME\\b\\s*[+\'"`\\]\\),]{0,6}\\s*[\'"`]\\/?'+PD+'\\b','g'),'home path HOME + <private project dir>/…'],
  [new RegExp('(?:\\.\\.\\/)+'+PD+'\\/','g'),'relative path ../<private project dir>/…'],
  [new RegExp(T9.replace('/','\\/')+'\\b','g'),'home path ~/<private spec dir>/…'],
];
const NAMES=[new RegExp('(?<![a-z0-9])'+cc([98,108,101,115,115,98,114,105])+'(?!dge)','gi'),new RegExp('\\b'+cc([109,97,99,98,111,111,107])+'\\b','gi')];
const HEXRUN=/[0-9a-fA-F]{40,}/g,ABBR=/0x([0-9a-fA-F]{4})\s?(?:…|\.{2,3})\s?([0-9a-fA-F]{4})(?![0-9a-fA-F])/g,TOKEN=/[A-Za-z0-9][A-Za-z0-9._@-]*[A-Za-z0-9]/g;
const abbrCache=new Map();

function scanText(where,text,rel,obj={type:'tree'}){
  for(const [rx,label] of PATHS)for(const m of text.matchAll(rx))add('personal-path',where,lineOf(text,m.index),label,{obj});
  for(const [rx,label] of PRIVPATHS)for(const m of text.matchAll(rx))add('personal-path',where,lineOf(text,m.index),label,{obj});
  for(const rx of NAMES)for(const m of text.matchAll(rx))add('user-or-machine-name',where,lineOf(text,m.index),'operator user/machine name',{obj});
  if(rel!=='public-addresses.txt'&&!THIRD_PARTY_LISTS.has(rel))
    for(const m of text.matchAll(ADDR)){const a=m[1].toLowerCase();if(!allow.has(a))add('address-not-allowlisted',where,lineOf(text,m.index),short(a),{obj});}
  if(rel==='private-denylist.sha256')return;
  const hit=(i,what)=>add('denylist',where,lineOf(text,i),what,{obj});
  for(const m of text.matchAll(HEXRUN))for(const [k,v] of hexCandidates(m[0])){
    if(hashed[k].has(h(k,v)))hit(m.index,`hashed ${k}`);else if(plain&&plain[k]?.has(v))hit(m.index,`plain ${k} ${short(v)}`);}
  for(const m of text.matchAll(ABBR)){const v=(m[1]+m[2]).toLowerCase();
    if(hashed.abbr.size){if(!abbrCache.has(v))abbrCache.set(v,hashed.abbr.has(habbr(v)));if(abbrCache.get(v))hit(m.index,'hashed abbreviated address');}
    if(plain&&plainAbbr.has(v))hit(m.index,'plain abbreviated address 0x'+m[1]+'…');}
  if(plain)for(const m of text.matchAll(/0x([0-9a-fA-F]{4})(?:…|\.{2,3}|(?![0-9a-fA-F]))/g))if(plainPfx.has(m[1].toLowerCase()))hit(m.index,'plain short address prefix 0x'+m[1]);
  if(hashed.token.size||plain?.token.size)for(const m of text.matchAll(TOKEN)){const w=m[0].toLowerCase();
    for(const p of [w,...w.split(/[._@-]/)]){if(hashed.token.has(h('token',p)))hit(m.index,'hashed token');else if(plain?.token.has(p))hit(m.index,'plain token');}}
  if(plain){const lt=text.toLowerCase();for(const p of plain.phrase){const i=lt.indexOf(p);if(i>=0)hit(i,'plain phrase');}}
}
const BIN=new Set(['.png','.jpg','.jpeg','.gif','.ico','.pdf','.woff','.woff2','.ttf','.otf','.car','.zip','.gz','.tgz','.mp4','.mov','.bundle']);
const isBin=(name,buf)=>BIN.has(path.extname(name).toLowerCase())||buf.includes(0);


// ---- decision 278 hard-coded, hash-pinned old-history exemption (owner option A, t1568s7905) ----
// Old public history = every commit reachable from these baseline tips: public main c4eafe0 and the frozen
// PR #1 / dependabot line (rooted at bc5700e). Every other commit is NEW and is checked in full.
const BASELINE_TIPS=[
  'c4eafe0adba70276d18db0f2fe317e07d3107ff7',  // refs/heads/main
  '1bbb46ae665204c9306d2950f7106f9006039249',  // refs/pull/1/head
  'a095d909aca5605d61e50d137bb353daeb0755ac',  // dependabot hono-4.13.21 = refs/pull/2/head
  'b5f87c3eb00dd4ca8009bf6d1908428716d8c747',  // dependabot node-server-2.1.11 = refs/pull/3/head
];
// file + exact git blob (content hash) + line. Only 'personal-path' findings in history blobs can be exempted, and only when that
// blob is not introduced by any NEW commit. Never applies to the working tree or to denylist / address findings.
const PUBLISHED_COMMITTER_EXEMPT_COMMIT='51ce333f3cc9d46ce9c46099dfc268d7c657eed6';
const OLD_HISTORY_PATH_EXEMPTIONS=[
  {file:'ios/App/Sources/DesignSystem.swift',                 blob:'7cd13a2d35390b291e21c0e41ff0dbfb31cf8366', line:5},
  {file:'ios/App/Sources/DesignSystem.swift',                 blob:'ff30f229723305cc7c44735820a7826780b3ab62', line:5},
  {file:'ios/UITests/UISnapshotUITests.swift',                blob:'b8f82c2938b5bb44c2aa1f52c1abed8b560ecda1', line:6},
  {file:'server/scripts/t1281-spend-cost-fixture.mjs',        blob:'05162aa06235c1adf248c3ddba332cfb3b470fff', line:5},
  {file:'server/scripts/t1281-spend-cost-fixture.mjs',        blob:'c74fad63b82d5894bba460a9f9828f8dbab5c520', line:5},
  {file:'server/test/t1275-signin-key-statement.test.mjs',    blob:'bea0a72693da914ae9b1a66770adc3c6d6730c11', line:53},
  {file:'server/test/t1281-fee-counting.test.mjs',            blob:'9e0d0f749ecdea846c6eff91bb16c54db2f37a96', line:91},
  {file:'server/test/t1281-fee-counting.test.mjs',            blob:'c074ad3d146007c686f95a5920126960e60206a9', line:91},
  {file:'server/test/t1281-stranger-cap.test.mjs',            blob:'a23d1562531a960b8137702a3e8249ecd584da3d', line:40},
  {file:'server/test/t1281-stranger-cap.test.mjs',            blob:'6377acdaf00f1db6f86480a0c39bda26a0963212', line:40},
];
const git=(a)=>execFileSync('git',['-C',ROOT,...a],{encoding:'utf8',maxBuffer:2**29});

// ---- working tree (never exempt) ----
function walk(d,out){for(const e of fs.readdirSync(path.join(ROOT,d),{withFileTypes:true})){const r=d?d+'/'+e.name:e.name;
  if(['.git','node_modules','.build','DerivedData','.swiftpm'].includes(e.name))continue;
  if(e.isDirectory())walk(r,out);else if(e.isFile())out.push(r);}return out;}
let treeFiles=0;
for(const f of walk('',[])){const b=fs.readFileSync(path.join(ROOT,f));if(isBin(f,b))continue;treeFiles++;scanText('tree:'+f,b.toString('utf8'),f,{type:'tree'});}

// ---- git history ----
let histObjects=0,histCommits=0;const exempted=[];
const isRepo=spawnSync('git',['-C',ROOT,'rev-parse','--git-dir'],{stdio:'ignore'}).status===0;
if(isRepo){
  const tips=new Set();
  try{for(const l of execFileSync('git',['-C',ROOT,'for-each-ref','--format=%(objectname)'],{encoding:'utf8'}).split('\n'))if(/^[0-9a-f]{40}$/.test(l.trim()))tips.add(l.trim());  }catch{die('cannot list refs');}
  const hd=spawnSync('git',['-C',ROOT,'rev-parse','-q','--verify','HEAD'],{encoding:'utf8'});if(hd.status===0)tips.add(hd.stdout.trim());
  if(process.env.PRIVACY_GATE_PREPUSH==='1'){
    let s;try{s=fs.readFileSync(0,'utf8');}catch{die('cannot read pre-push input');}
    for(const l of s.split('\n')){const p=l.trim().split(/\s+/);if(p.length<2)continue;
      if(!/^[0-9a-f]{40,64}$/.test(p[1]))die('unparseable pre-push input');
      if(!/^0+$/.test(p[1]))tips.add(p[1]);}}
  if(tips.size){
    const T=[...tips];
    let objs;try{objs=execFileSync('git',['-C',ROOT,'rev-list','--objects',...T],{encoding:'utf8',maxBuffer:2**29}).split('\n').filter(Boolean);}catch{die('cannot list history objects');}
    const commits=git(['rev-list',...T]).split('\n').filter(Boolean);
    const present=BASELINE_TIPS.filter(t=>spawnSync('git',['-C',ROOT,'cat-file','-e',t+'^{commit}'],{stdio:'ignore'}).status===0);
    const baseline=new Set();
    if(present.length){try{for(const c of git(['rev-list',...present]).split('\n'))if(c)baseline.add(c);}catch{die('cannot list baseline history');}}
    const newCommits=commits.filter(c=>!baseline.has(c));
    const newUse=new Set();   // (blob id + path) introduced by NEW commits
    if(newCommits.length){
      let no;try{no=git(['rev-list','--objects',...newCommits,'--not',...present]).split('\n').filter(Boolean);}catch{die('cannot list new-commit objects');}
      for(const l of no){const i=l.indexOf(' ');if(i>0)newUse.add(l.slice(0,i)+' '+l.slice(i+1));}}
    const ids=objs.map(l=>l.split(' ')[0]);
    const batch=spawnSync('git',['-C',ROOT,'cat-file','--batch'],{input:ids.join('\n')+'\n',maxBuffer:2**30});
    if(batch.status!==0)die('git cat-file failed');
    const buf=batch.stdout;let off=0,k=0;
    while(off<buf.length&&k<objs.length){
      const nl=buf.indexOf(10,off);const hdr=buf.slice(off,nl).toString();const parts=hdr.split(' ');
      const entry=objs[k++];
      if(parts[1]==='missing'){off=nl+1;continue;}
      const type=parts[1],size=Number(parts[2]);const body=buf.slice(nl+1,nl+1+size);off=nl+1+size+1;
      if(type==='tree')continue;
      const name=entry.split(' ').slice(1).join(' ')||'('+type+' metadata)';
      histObjects++;
      if(isBin(name,body))continue;
      scanText(`history:${name}@${parts[0].slice(0,7)}`,body.toString('utf8'),name,{type,id:parts[0],path:name});
    }
    // t1677s8579 (owner chose plan a): commit 51ce333 is already public; its COMMITTER line (commit metadata line 4 only) carries an operator
    // user/machine name. History is never rewritten, so only that one metadata line of that one commit is exempt; its blobs/trees, its author
    // line, and every other commit stay fully scanned, and new commits are additionally refused by the pre-push author/committer check.
    for(let i=findings.length-1;i>=0;i--){const f=findings[i];
      if(!f.obj||f.obj.type!=='commit'||f.obj.id!==PUBLISHED_COMMITTER_EXEMPT_COMMIT||f.line!==4)continue;
      if(f.kind!=='user-or-machine-name'&&f.kind!=='denylist')continue;
      exempted.push(f);findings.splice(i,1);}
    for(let i=findings.length-1;i>=0;i--){const f=findings[i];
      if(f.kind!=='personal-path'||!f.obj||f.obj.type!=='blob')continue;
      if(!OLD_HISTORY_PATH_EXEMPTIONS.some(e=>e.blob===f.obj.id&&e.line===f.line&&e.file===f.obj.path))continue;
      if(newUse.has(f.obj.id+' '+f.obj.path))continue;          // same blob re-introduced by a new commit: not exempt
      exempted.push(f);findings.splice(i,1);}
  }
}

// ---- report ----
const seen=new Set();const uniq=[];
for(const f of findings){const key=[f.kind,f.where,f.line,f.detail].join('|');if(!seen.has(key)){seen.add(key);uniq.push(f);}}
const counts={};for(const f of uniq)counts[f.kind]=(counts[f.kind]??0)+1;
console.log(`privacy gate: tree files ${treeFiles}; git history ${isRepo?`${histCommits} commit(s), ${histObjects} blob/commit/tag object(s)`:'none'}; plain denylist ${plain?'yes':'no'}; old-history path exemptions applied ${exempted.length}`);
for(const f of uniq.slice(0,200))console.log(`  FAIL [${f.kind}] ${f.where}:${f.line} ${f.detail}`);
if(uniq.length>200)console.log(`  ... ${uniq.length-200} more`);
if(process.env.PRIVACY_GATE_REPORT_JSON)fs.writeFileSync(process.env.PRIVACY_GATE_REPORT_JSON,JSON.stringify(uniq,null,1));   // full findings list for audits (does not change the result)
if(uniq.length){console.log('PRIVACY GATE FAILED: '+Object.entries(counts).map(([k,v])=>`${k}=${v}`).join(', '));process.exit(1);}
console.log('PRIVACY GATE OK');
