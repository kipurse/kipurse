// SPDX-License-Identifier: AGPL-3.0-only
// GLOBAL USDC TRANSFER INDEX (t1405, decision 190 item 3). Read-only mirror of public on-chain Transfer logs.
// One shared scanner for every tracked address (wallets, vaults, owners) instead of one getLogs loop per wallet:
//  - addresses that have scanned up to the same block share one frontier; each range costs 2 getLogs calls per CHUNK of addresses
//    (from-side and to-side), not 2 per wallet;
//  - a newly tracked address backfills on its own from its fromBlock until it reaches the shared frontier, then joins it;
//  - rows live in one SQLite file (node:sqlite, WAL), keyed by (tx, logIndex), so overlapping scans never duplicate a row.
// It never sends transactions and holds no secrets. The phone still reads the chain itself (two-node balance, ChainLedger); this
// index only replaces the server's own per-wallet scans. forget() drops an erased user's addresses and every row that no other
// tracked address needs.
import {DatabaseSync} from 'node:sqlite';import {parseAbiItem,getAddress} from 'viem';
const T=parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
const lc=a=>String(a).toLowerCase();

export function createTransferIndex({pub,token,file,chunk=100,maxSpan=2000,minIntervalMs=15000,backfillBudgetMs=20000,log=()=>{},now=()=>Date.now()}){
  if(!pub||!token||!file)throw Error('INDEX: pub, token and file are required');
  const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL');db.exec('PRAGMA busy_timeout=3000');
  db.exec(`CREATE TABLE IF NOT EXISTS xfer(tx TEXT NOT NULL,li INTEGER NOT NULL,block INTEGER NOT NULL,t INTEGER NOT NULL,frm TEXT NOT NULL,too TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tx,li));
    CREATE INDEX IF NOT EXISTS xfer_frm ON xfer(frm,block);CREATE INDEX IF NOT EXISTS xfer_too ON xfer(too,block);
    CREATE TABLE IF NOT EXISTS addr(a TEXT PRIMARY KEY,since INTEGER NOT NULL,next INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS blk(block INTEGER PRIMARY KEY,t INTEGER NOT NULL);`);
  const tok=getAddress(token);
  const q={
    getAddr:db.prepare('SELECT a,since,next FROM addr WHERE a=?'),
    addAddr:db.prepare('INSERT INTO addr(a,since,next) VALUES(?,?,?)'),
    lowerSince:db.prepare('UPDATE addr SET since=?,next=? WHERE a=?'),
    allAddr:db.prepare('SELECT a,next FROM addr'),
    setNext:db.prepare('UPDATE addr SET next=? WHERE a=?'),
    putX:db.prepare('INSERT OR IGNORE INTO xfer(tx,li,block,t,frm,too,value) VALUES(?,?,?,?,?,?,?)'),
    getBlk:db.prepare('SELECT t FROM blk WHERE block=?'),putBlk:db.prepare('INSERT OR IGNORE INTO blk(block,t) VALUES(?,?)'),
    delAddr:db.prepare('DELETE FROM addr WHERE a=?'),
  };
  let busy=null,last=0,span=BigInt(maxSpan),lastSkipped=new Set();
  /** Start indexing these addresses from fromBlock (idempotent; an earlier fromBlock re-backfills from there). */
  function track(addresses,fromBlock){const fb=Number(fromBlock);let changed=0;
    for(const x of addresses){if(!x)continue;const a=lc(getAddress(x));const r=q.getAddr.get(a);
      if(!r){q.addAddr.run(a,fb,fb);changed++;}else if(fb<r.since){q.lowerSince.run(fb,fb,a);changed++;}}
    return changed;/* >0: the caller should force a refresh so the new address backfills now */}
  async function blockTime(bn){const r=q.getBlk.get(bn);if(r)return r.t;const t=Number((await pub.getBlock({blockNumber:BigInt(bn)})).timestamp);q.putBlk.run(bn,t);return t;}
  async function scanGroup(addrs,from,to){/* returns false when the RPC refused the range (caller halves the span) */
    for(let i=0;i<addrs.length;i+=chunk){const part=addrs.slice(i,i+chunk).map(a=>getAddress(a));
      for(const side of ['from','to']){const logs=await pub.getLogs({address:tok,event:T,args:{[side]:part},fromBlock:BigInt(from),toBlock:BigInt(to)});
        for(const l of logs){const bn=Number(l.blockNumber);q.putX.run(l.transactionHash,Number(l.logIndex),bn,await blockTime(bn),lc(l.args.from),lc(l.args.to),l.args.value.toString());}}}}
  /* t1408c (Claude review MEDIUM): (1) the shared FRONTIER (the most advanced group) moves to the chain head first, so new rows for every
     wallet never wait behind someone's long backfill; (2) backfills then run low-first but only within backfillBudgetMs per sync (the rest
     continues next time); (3) a group that the RPC still refuses at the smallest span is split per address, and an address that still fails is
     skipped for this run (logged) instead of failing every wallet's sync. */
  async function sync(){const head=Number(await pub.getBlockNumber());const skip=new Set();const t0=now();let frontierDone=false,advanced=false;
    for(;;){const rows=q.allAddr.all().filter(r=>r.next<=head&&!skip.has(r.a));if(!rows.length)break;
      const hi=Math.max(...rows.map(r=>r.next)),low=Math.min(...rows.map(r=>r.next));
      let from,group,cap;
      if(!frontierDone){from=hi;group=rows.filter(r=>r.next===hi).map(r=>r.a);cap=head;}
      else{if(now()-t0>=backfillBudgetMs)break;from=low;group=rows.filter(r=>r.next===low).map(r=>r.a);const ahead=rows.filter(r=>r.next>low).map(r=>r.next);cap=ahead.length?Math.min(...ahead)-1:head;}
      const to=Math.min(head,cap,from+Number(span)-1);
      try{await scanGroup(group,from,to);}
      catch(e){if(span>50n){span/=2n;continue;}
        if(group.length>1){const ok=[];for(const a of group){try{await scanGroup([a],from,to);ok.push(a);}catch{skip.add(a);try{log('index_address_skipped',{reason:String(e?.code??e?.name??'rpc').slice(0,40)});}catch{}}}group=ok;}
        else{skip.add(group[0]);try{log('index_address_skipped',{reason:String(e?.code??e?.name??'rpc').slice(0,40)});}catch{}continue;}
        if(!group.length)continue;}
      db.exec('BEGIN');try{for(const a of group)q.setNext.run(to+1,a);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}advanced=true;
      if(!frontierDone&&to>=head)frontierDone=true;
      if(span<BigInt(maxSpan))span*=2n;}
    lastSkipped=skip;
    /* t1412 (real-history validation): never fail the whole sync because of a few refused addresses while other addresses are current;
       only when NOTHING is usable (no address advanced and none is at the head) report it like before. The wallets whose addresses were
       skipped find out through failed() and report "can't read right now" themselves (same as the legacy per-wallet scan). */
    const anyCurrent=q.allAddr.all().some(r=>r.next>head);
    if(skip.size&&!advanced&&!anyCurrent)throw Object.assign(Error('index: every pending address failed'),{code:'index_rpc'});
  }
  /** Bring every tracked address up to the chain head (throttled; concurrent callers share one run). */
  function refresh({force=false}={}){if(!force&&now()-last<minIntervalMs)return busy??Promise.resolve();if(busy)return busy;
    busy=sync().then(()=>{last=now();}).finally(()=>{busy=null;});return busy;}
  /** Transfers touching any of `addresses` from fromBlock on, oldest first, in the ledger's shape (value as bigint). */
  function transfersFor(addresses,fromBlock){const A=[...new Set(addresses.filter(Boolean).map(x=>lc(getAddress(x))))];if(!A.length)return [];
    const ph=A.map(()=>'?').join(',');
    const rows=db.prepare(`SELECT tx,li,block,t,frm,too,value FROM xfer WHERE block>=? AND (frm IN (${ph}) OR too IN (${ph})) ORDER BY block,li`).all(Number(fromBlock),...A,...A);
    return rows.map(r=>({tx:r.tx,block:r.block,t:r.t,li:r.li,from:getAddress(r.frm),to:getAddress(r.too),value:BigInt(r.value)}));}
  /** Highest block scanned for ALL of these addresses (-1 if one is not tracked yet). */
  function scannedTo(addresses){let m=Infinity;for(const x of addresses.filter(Boolean)){const r=q.getAddr.get(lc(getAddress(x)));if(!r)return -1;m=Math.min(m,r.next-1);}return m===Infinity?-1:m;}
  /** Erase: stop tracking these addresses and drop every row that no remaining tracked address needs. */
  function forget(addresses){const A=new Set(addresses.filter(Boolean).map(x=>lc(getAddress(x))));
    db.exec('BEGIN');try{for(const a of A)q.delAddr.run(a);
      const keep=new Set(q.allAddr.all().map(r=>r.a));
      const del=db.prepare('DELETE FROM xfer WHERE tx=? AND li=?');
      for(const a of A)for(const r of db.prepare('SELECT tx,li,frm,too FROM xfer WHERE frm=? OR too=?').all(a,a))if(!keep.has(r.frm)&&!keep.has(r.too))del.run(r.tx,r.li);
      db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
    return {ok:true};}
  /** t1412: true when one of these addresses was refused by the RPC in the last sync (its rows may be behind) */
  function failed(addresses){return addresses.filter(Boolean).some(x=>lastSkipped.has(lc(getAddress(x))));}
  function close(){try{db.close();}catch{}}
  return {track,refresh,transfersFor,scannedTo,failed,forget,close,_db:db};}
