// SPDX-License-Identifier: AGPL-3.0-only
// t1408 (decision 191 item 4): optional 90-day deletion of free text in a wallet's payment ledger, chosen by the owner in the app
// (Settings -> Privacy). Only words people or agents wrote are cleared: agent purpose / goal text, owner notes, labels, event details,
// proposal reason / user request. Never touched: amounts, payees, states, tx hashes, fees, times, idempotency / dedupe / approval-use keys
// (the anti-duplicate layers, 0A#7), and anything still pending. Times in the ledger are milliseconds.
export const RETENTION_DAYS=90;
export const PRUNE_EVERY_MS=12*3600e3;
/** days: 90 (on) or anything else (off) -> stored value or null. */
export const retentionValue=d=>d===RETENTION_DAYS?RETENTION_DAYS:null;   // t1408c: exactly the number 90 (on); 0 = off; anything else is refused by the route
/** t1408c: free-text keys an agent or person writes (never amounts, addresses, ids, states). */
export const TEXT_KEYS=['item','what','product','merchant','merchant_name','merchantName','seller','order_merchant','user_request','userRequest','user_quote','userQuote','price_comparison','priceComparison','offers','note','reason','description','goal','purpose_text'];
const dropKeys=o=>{if(!o||typeof o!=='object'||Array.isArray(o))return false;let ch=false;for(const k of TEXT_KEYS)if(k in o){delete o[k];ch=true;}return ch;};
export const stripOrder=j=>dropKeys(j);
export const stripSpec=j=>{let ch=dropKeys(j);if(j&&typeof j.args==='object'){ch=dropKeys(j.args)||ch;if(j.args&&typeof j.args.order==='object')ch=dropKeys(j.args.order)||ch;}return ch;};
export const stripItems=j=>{let ch=false;for(const it of Array.isArray(j)?j:[]){if(it&&typeof it==='object'){if(it.label!=null&&it.label!==''){it.label='';ch=true;}if(it.oneOff&&typeof it.oneOff==='object'&&it.oneOff.note!=null){delete it.oneOff.note;ch=true;}}}return ch;};
function jsonStrip(db,has,out,t,sel,upd,c,fn){if(!has(t))return;const u=db.prepare(upd);let n=0;
  for(const r of db.prepare(sel).all(c)){let j;try{j=JSON.parse(r.j);}catch{continue;}if(fn(j)){u.run(JSON.stringify(j),r.k);n++;}}
  out[t]=(out[t]??0)+n;}
/** Clears free text older than cutoffMs. Every table is optional (older ledgers lack some). Returns the number of rows changed per table. */
export function pruneOldTexts(db,cutoffMs){if(!db)return {};const c=Number(cutoffMs);if(!Number.isFinite(c)||c<=0)throw Error('PRUNE: bad cutoff');
  const has=t=>{try{return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);}catch{return false;}};
  const out={};const run=(t,sql,...a)=>{if(!has(t))return;out[t]=(out[t]??0)+Number(db.prepare(sql).run(...a).changes??0);};
  try{db.exec('PRAGMA secure_delete=ON');}catch{}
  db.exec('BEGIN IMMEDIATE');try{
    run('purchase_label',`DELETE FROM purchase_label WHERE purchase_key IN (SELECT purchase_key FROM purchases WHERE created_at<? AND state IN ('paid','failed','reclaimed'))`,c);
    run('intents',`UPDATE intents SET goal='' WHERE created_at<? AND goal<>''`,c);
    run('claims',`UPDATE claims SET note=NULL WHERE created_at<? AND note IS NOT NULL`,c);
    run('events',`UPDATE events SET detail=NULL WHERE at<? AND detail IS NOT NULL`,c);
    run('mandate_proposal',`UPDATE mandate_proposal SET user_request=NULL, reason=NULL WHERE created_at<? AND state<>'pending' AND (user_request IS NOT NULL OR reason IS NOT NULL)`,c);
    run('owner_ask',`UPDATE owner_ask SET note=NULL WHERE created_at<? AND state<>'pending' AND note IS NOT NULL`,c);
    /* t1408c (Claude review, HIGH): the agent's purpose text mostly lives in JSON columns - strip only the free-text keys, keep every
       structured key (mandateId is matched with LIKE for allowance spending, tier / source / statusUrl / domain / amounts stay). */
    jsonStrip(db,has,out,'purchase_order',`SELECT o.purchase_key AS k,o.order_json AS j FROM purchase_order o JOIN purchases p ON p.purchase_key=o.purchase_key WHERE o.created_at<? AND p.state IN ('paid','failed','reclaimed')`,`UPDATE purchase_order SET order_json=? WHERE purchase_key=?`,c,stripOrder);
    run('payment_hold',`UPDATE payment_hold SET args_json='{}' WHERE created_at<? AND state NOT IN ('pending','releasing','executing') AND args_json<>'{}'`,c);
    jsonStrip(db,has,out,'owner_ask',`SELECT approval_id AS k,spec_json AS j FROM owner_ask WHERE created_at<? AND state<>'pending'`,`UPDATE owner_ask SET spec_json=? WHERE approval_id=?`,c,stripSpec);
    /* proposals the owner did NOT approve: the note / label inside the items can go. APPROVED proposals keep their items untouched, because
       the signed digest covers them (the privacy policy says so). */
    jsonStrip(db,has,out,'mandate_proposal',`SELECT id AS k,items_json AS j FROM mandate_proposal WHERE created_at<? AND state IN ('rejected','expired')`,`UPDATE mandate_proposal SET items_json=? WHERE id=?`,c,stripItems);
    db.exec('COMMIT');}catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
  try{db.exec('PRAGMA wal_checkpoint(TRUNCATE)');}catch{}
  try{db.exec('PRAGMA secure_delete=OFF');}catch{}   // t1408c: do not leave it on for the engine's shared connection
  return out;}
/** Per-tenant throttle: prune at most every PRUNE_EVERY_MS while the owner has the option on. */
export function createRetention({getDb,getDays,now=()=>Date.now(),log=()=>{}}){let last=0;
  return {maybe(force=false){const d=getDays();if(d!==RETENTION_DAYS)return null;if(!force&&now()-last<PRUNE_EVERY_MS)return null;let db=null;try{db=getDb();}catch{}if(!db)return null;/* engine not built yet: try again next time */last=now();
    try{const r=pruneOldTexts(db,now()-d*864e5);try{log('text_retention',{count:Object.values(r).reduce((a,b)=>a+b,0)});}catch{}return r;}catch(e){last=now()-PRUNE_EVERY_MS+3600e3;/* t1408c: retry in an hour, not on every poll */try{log('text_retention_failed',{reason:String(e?.message??e).slice(0,60)});}catch{}return null;}}};}
