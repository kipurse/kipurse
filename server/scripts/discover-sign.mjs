#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Kipurse Discover OFFLINE signing tool (spec v3 §1.1 / §1.4). Run ONLY on the owner's offline signing machine, never on a server.
// It never prints, uploads or logs a private key. Private keys are written encrypted (passphrase typed by the owner), mode 0600,
// and never inside a git work tree.
//   node scripts/discover-sign.mjs keygen --out /Volumes/<USB>/kipurse-discover --name current|backup --key-id <id> [--pub-out <public-key-folder>]
//   node scripts/discover-sign.mjs sign --in <unsigned.json> --key <key.pem> --state <sign-state.json> --out <catalog.v1.json>
//        [--allow-big-jump --confirm-version <N>] [--passphrase-env <VAR>]
//   node scripts/discover-sign.mjs verify --in <catalog.v1.json> --pub <current.pub.json> [--pub <backup.pub.json>]
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {generateKeyPairSync,createPrivateKey,createPublicKey,createHash} from 'node:crypto';
import {parseStrictJson,validateCatalog,signCatalog,verifyCatalog,normalizePinnedKeys,rawPublicKey,MAX_VERSION_JUMP,MAX_BYTES} from '../src/v5/discover-catalog.mjs';

export class SignError extends Error{constructor(code,msg){super(msg??code);this.code=code;}}
const die=(code,msg)=>{throw new SignError(code,msg);};
/* Claude #246 (3): a private key never lives in the home folder of a machine where AI agents can read files (and Time Machine copies it): use a USB drive */
/* Claude #247: resolve symlinks (a /Volumes/x link into the home folder must not pass); a missing path uses its nearest existing parent */
function realish(p){let d=path.resolve(p);const tail=[];while(!fs.existsSync(d)){tail.unshift(path.basename(d));const up=path.dirname(d);if(up===d)break;d=up;}return path.join(fs.realpathSync(d),...tail);}
function insideHome(p){const h=fs.realpathSync(os.homedir()),r=realish(p);return r===h||r.startsWith(h+path.sep);}
function insideGitTree(p){let d=realish(p);for(;;){if(fs.existsSync(path.join(d,'.git')))return d;const up=path.dirname(d);if(up===d)return null;d=up;}}
const readJsonStrict=f=>{const t=fs.readFileSync(f,'utf8');if(Buffer.byteLength(t)>MAX_BYTES)die('too_large');return parseStrictJson(t);};

/** Version gate: reject <= last; reject > last + 100 unless allowBigJump AND confirmVersion === version. */
export function checkVersion(version,lastVersion,{allowBigJump=false,confirmVersion=null}={}){
  if(!Number.isSafeInteger(version)||version<1)die('version_invalid','version must be a positive integer');
  if(version<=lastVersion)die('version_not_increasing',`version ${version} <= last signed ${lastVersion}`);
  if(version>lastVersion+MAX_VERSION_JUMP){
    if(!allowBigJump)die('version_jump_too_big',`version ${version} > last signed ${lastVersion} + ${MAX_VERSION_JUMP}; check it, then pass --allow-big-jump --confirm-version ${version}`);
    if(Number(confirmVersion)!==version)die('version_jump_not_confirmed','--confirm-version must repeat the exact new version');}
  return true;}

export function readState(file){if(!file||!fs.existsSync(file))return {last_version:0};const s=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Number.isSafeInteger(s.last_version)||s.last_version<0)die('state_invalid');return s;}

/** Sign an unsigned catalog object. Pure except for nothing: callers persist output and state. */
export function signWithState(unsigned,{privateKey,keyId,lastVersion,allowBigJump=false,confirmVersion=null,now=Date.now()}){
  const body={...unsigned};delete body.signature;body.key_id=keyId;
  validateCatalog({...body,signature:'x'});   // full schema / no-address / tag / category / url rules before signing
  checkVersion(body.version,lastVersion,{allowBigJump,confirmVersion});
  if(Date.parse(body.expires_at)<=now)die('expired','expires_at is in the past');
  const signed=signCatalog(body,privateKey,{keyId});
  const pub=rawPublicKey(createPublicKey(privateKey));
  const text=JSON.stringify(signed,null,1)+'\n';
  const v=verifyCatalog(text,{pinned:normalizePinnedKeys([{key_id:keyId,public_key:pub}]),now,minVersion:lastVersion+1});   // self-check
  return {text,signed,sha256:v.sha256,catalog:v.catalog,publicKey:pub};}

async function askHidden(q){if(!process.stdin.isTTY)die('no_tty','passphrase needs an interactive terminal (or --passphrase-env)');
  process.stdout.write(q);const s=process.stdin;s.setRawMode(true);s.resume();s.setEncoding('utf8');let v='';
  return await new Promise((res,rej)=>{const on=ch=>{for(const c of ch){if(c==='\r'||c==='\n'){s.setRawMode(false);s.pause();s.off('data',on);process.stdout.write('\n');return res(v);}
    if(c==='\u0003'){s.setRawMode(false);s.off('data',on);return rej(new SignError('cancelled'));}if(c==='\u007f'){v=v.slice(0,-1);continue;}v+=c;}};s.on('data',on);});}
async function passphrase(a,{confirm=false}={}){if(a['passphrase-env']){const v=process.env[a['passphrase-env']];if(!v)die('passphrase_missing');return v;}
  const p=await askHidden('Passphrase (not shown): ');if(p.length<12)die('passphrase_too_short','use at least 12 characters');
  if(confirm&&p!==await askHidden('Repeat passphrase: '))die('passphrase_mismatch');return p;}

function parseArgs(argv){const a={_:[]};for(let i=0;i<argv.length;i++){const x=argv[i];if(x.startsWith('--')){const k=x.slice(2);const n=argv[i+1];
  if(['allow-big-jump','force'].includes(k))a[k]=true;else if(k==='pub'){(a.pub??=[]).push(n);i++;}else{a[k]=n;i++;}}else a._.push(x);}return a;}

export async function main(argv=process.argv.slice(2),{out=s=>console.log(s)}={}){
  const a=parseArgs(argv);const cmd=a._[0];
  if(cmd==='keygen'){
    if(!a.out||!['current','backup'].includes(a.name)||!/^[A-Za-z0-9._-]{1,64}$/.test(a['key-id']??''))die('usage','keygen --out <dir> --name current|backup --key-id <id>');
    const dir=path.resolve(a.out);if(insideGitTree(dir))die('key_in_git_tree','choose a folder that is NOT inside a git repository');
    if(insideHome(dir))die('key_in_home','write the private key to a USB drive (e.g. --out /Volumes/<USB>/kipurse-discover), not inside your home folder');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});const kf=path.join(dir,`discover-${a.name}.key.pem`),pf=path.join(a['pub-out']?path.resolve(a['pub-out']):dir,`discover-${a.name}.pub.json`);
    if(fs.existsSync(kf)||fs.existsSync(pf))die('exists','a key with this name already exists here; nothing was overwritten');
    const pw=await passphrase(a,{confirm:true});
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    fs.writeFileSync(kf,privateKey.export({type:'pkcs8',format:'pem',cipher:'aes-256-cbc',passphrase:pw}),{mode:0o600,flag:'wx'});
    const pub={key_id:a['key-id'],public_key:rawPublicKey(publicKey)};fs.mkdirSync(path.dirname(pf),{recursive:true});fs.writeFileSync(pf,JSON.stringify(pub,null,1)+'\n',{mode:0o644,flag:'wx'});
    out(`OK ${a.name} key created (private key encrypted, not shown).\nPUBLIC key file: ${pf}\nkey_id: ${pub.key_id}\npublic_key: ${pub.public_key}`);return pub;}
  if(cmd==='sign'){
    if(!a.in||!a.key||!a.state||!a.out)die('usage','sign --in <unsigned.json> --key <key.pem> --state <state.json> --out <catalog.v1.json>');
    if(insideGitTree(a.key))die('key_in_git_tree','the private key must not be inside a git repository');
    if(insideHome(a.key))die('key_in_home','read the private key from the USB drive, not from your home folder');
    const pem=fs.readFileSync(a.key,'utf8');let privateKey;
    if(/^-----BEGIN ENCRYPTED /.test(pem.trimStart()))privateKey=createPrivateKey({key:pem,format:'pem',passphrase:await passphrase(a)});else privateKey=createPrivateKey(pem);
    if(privateKey.asymmetricKeyType!=='ed25519')die('not_ed25519');
    const keyId=a['key-id']??(fs.existsSync(a.key.replace(/\.key\.pem$/,'.pub.json'))?JSON.parse(fs.readFileSync(a.key.replace(/\.key\.pem$/,'.pub.json'),'utf8')).key_id:null);
    if(!keyId)die('usage','--key-id required');
    const st=readState(a.state);const unsigned=readJsonStrict(a.in);
    const r=signWithState(unsigned,{privateKey,keyId,lastVersion:st.last_version,allowBigJump:!!a['allow-big-jump'],confirmVersion:a['confirm-version']??null});
    if(fs.existsSync(a.out)&&!a.force)die('exists','output exists; pass --force to replace it');
    fs.writeFileSync(a.out,r.text);
    fs.writeFileSync(a.state,JSON.stringify({last_version:r.catalog.version,last_sha256:r.sha256,key_id:keyId,signed_at:new Date().toISOString()},null,1)+'\n',{mode:0o600});
    const counts={};for(const m of r.catalog.merchants)counts[m.status]=(counts[m.status]??0)+1;
    out(`SIGNED version ${r.catalog.version} key_id ${keyId} sha256 ${r.sha256}\nmerchants: ${r.catalog.merchants.length} ${JSON.stringify(counts)} revoked: ${r.catalog.revoked_ids.length} expires_at: ${r.catalog.expires_at}`);return r;}
  if(cmd==='verify'){
    if(!a.in||!a.pub?.length)die('usage','verify --in <catalog.v1.json> --pub <pub.json> [--pub <pub2.json>]');
    const pinned=normalizePinnedKeys(a.pub.map(f=>JSON.parse(fs.readFileSync(f,'utf8'))));
    const v=verifyCatalog(fs.readFileSync(a.in,'utf8'),{pinned});out(`VALID version ${v.catalog.version} key_id ${v.catalog.key_id} sha256 ${v.sha256}`);return v;}
  die('usage','commands: keygen | sign | verify');}

if(import.meta.url===`file://${process.argv[1]}`)main().catch(e=>{console.error('REFUSED '+(e.code??'error')+': '+(e.detail??e.message));process.exit(1);});
