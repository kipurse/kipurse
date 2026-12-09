// SPDX-License-Identifier: Apache-2.0
import Foundation

/// KIP-49 decision 266 (owner t1558): one [zh] timeline across the owner's earlier wallets and the current one, read straight from Base
/// (public USDC Transfer logs), so it works without a server session. Mirrors the server's src/v5/move-carry.mjs lineageLedger:
///  - a transaction whose USDC only moves between the owner's own wallets is ONE row "[zh]" (delta 0);
///  - every other transaction is classified exactly like today's chain rows for the wallet it happened on;
///  - rows of earlier wallets carry `oldWallet: true` (the list shows "[zh]").
/// The scanned transfers are cached per lineage on the phone (public chain data) with a block cursor, so opening [zh] shows the
/// saved rows at once and only new blocks are read.
public enum LineageLedger {
  public struct Cache: Codable, Equatable {
    public var scannedTo: Int64 = 0
    public var transfers: [ChainLedger.Transfer] = []
    public init() {}
  }
  static func cacheKey(_ wallets: [String]) -> String { "kp.lineageledger.v1." + wallets.map { $0.lowercased() }.sorted().joined(separator: "-").prefix(200) }
  static var store: UserDefaults { UserDefaults.standard }
  public static func loadCache(_ wallets: [String]) -> Cache {
    guard let d = store.data(forKey: cacheKey(wallets)), let c = try? JSONDecoder().decode(Cache.self, from: d) else { return Cache() }
    return c
  }
  public static func saveCache(_ c: Cache, _ wallets: [String]) { if let d = try? JSONEncoder().encode(c) { store.set(d, forKey: cacheKey(wallets)) } }

  static func usd(_ a: Int64) -> String {
    let m = a < 0 ? -a : a
    let w = m / 1_000_000, f = m % 1_000_000
    if f == 0 { return "\(w)" }
    var s = String(format: "%06d", f)
    while s.hasSuffix("0") { s.removeLast() }
    return "\(w).\(s)"
  }

  /// lineage: oldest → newest, last = current wallet.
  /// `vaults`: the fee vault of each lineage wallet (same order as `lineage`; "" if unknown). A vault counts as its wallet's position,
  /// so a move (old vault -> old wallet -> new wallet -> new vault) is ONE "[zh]" row.
  public static let defaultPaymasters = ["0x6C973eBe80dCD8660841D4356bf15c32460271C9", "0xc0de9762a5f06d7f98293b77d74230c750cba078"]
  public static let defaultOwnerPaymasters = ["0x28Da22dcc90c4d9f4caeE6D0BFe11aEC413Ef609"]

  public static func rows(transfers: [ChainLedger.Transfer], lineage: [String], vaults: [String] = [], owner: String?, feeTo: String? = ChainLedger.feeTo,
                          paymasters: [String] = LineageLedger.defaultPaymasters, ownerPaymasters: [String] = LineageLedger.defaultOwnerPaymasters) -> [JSONValue] {
    var vaultOf: [String: String] = [:]
    for (i, x) in lineage.enumerated() where i < vaults.count && !vaults[i].isEmpty { vaultOf[x.lowercased()] = vaults[i].lowercased() }
    let lin = lineage.map { $0.lowercased() }
    guard let current = lin.last else { return [] }
    var index: [String: Int] = [:]
    for (i, w) in lin.enumerated() { index[w] = i }
    for (i, v) in vaults.enumerated() where i < lin.count && !v.isEmpty { index[v.lowercased()] = i }
    var byTx: [String: [ChainLedger.Transfer]] = [:]
    var order: [String] = []
    let sorted = transfers.sorted { ($0.block, $0.li, $0.t, $0.tx) < ($1.block, $1.li, $1.t, $1.tx) }
    var seenT = Set<String>()
    var txTouchesOwn = Set<String>()
    for t in sorted where index[t.from] != nil || index[t.to] != nil { txTouchesOwn.insert(t.tx) }
    for t in sorted {
      let k = t.tx + ":" + String(t.li)
      guard seenT.insert(k).inserted else { continue }
      // decision 268: keep every transfer of a tx that touches an own wallet/vault (the server classifies the whole tx, e.g. the owner's
      // Base Account -> paymaster fee), exactly like the server's lineageLedger.
      // (The server keeps every transfer it is given, e.g. an owner Base Account -> paymaster fee tx that touches no wallet.)
      if byTx[t.tx] == nil { order.append(t.tx) }
      byTx[t.tx, default: []].append(t)
    }
    var out: [JSONValue] = []
    for tx in order {
      let xs = byTx[tx] ?? []
      // decision 268: only transfers that touch an own wallet/vault decide (server lineageLedger): the owner's Base Account paymaster fee in the
      // same move tx must not turn the move into "[zh]".
      let touching = xs.filter { index[$0.from] != nil || index[$0.to] != nil }
      let internalTx = lin.count > 1 && !touching.isEmpty && touching.allSatisfy { index[$0.from] != nil && index[$0.to] != nil }
      if internalTx {
        var moved: Int64 = 0
        for x in xs { if let a = index[x.from], let b = index[x.to], b > a { moved += x.amount } }
        let t0 = xs.first?.t ?? 0
        var row: [String: JSONValue] = ["tx": .string(tx), "t": .string(String(t0)), "account": .string("wallet"), "kind": .string("move"),
                                        "delta": .string("0"), "moved": .string(String(moved)),
                                        "zh": .string(moved > 0 ? "钱包搬家 \(usd(moved)) USDC（总额不变）" : "钱包内部调整（总额不变）")]
        if let b = xs.first?.block, b > 0 { row["block"] = .string(String(b)) }
        out.append(.object(row))
        continue
      }
      // the wallet of the lineage this tx belongs to: newest lineage wallet touched
      // decision 268: a tx that touches only a fee vault (or only the owner's Base Account) is classified on the newest lineage wallet, like the
      // server, which hands every lineage entry the full transfer list.
      var which: String? = nil
      for (i, w) in lin.enumerated().reversed() {
        let v = i < vaults.count ? vaults[i].lowercased() : ""
        if xs.contains(where: { $0.from == w || $0.to == w || (!v.isEmpty && ($0.from == v || $0.to == v)) }) { which = w; break }
      }
      let w = which ?? current
      // decision 268 (0A#10, Claude #145 (2)): the SAME classification as the server's ledger.mjs classify (wallet + vault rows, server zh),
      // so the phone's lineage rows equal the server's lineageLedger rows line by line (cross-test KIP49LineageCrossTests).
      let v = vaultOf[w] ?? w
      for r in Self.serverClassify(transfers: xs, wallet: w, vault: v, owner: owner, paymasters: paymasters, ownerPaymasters: ownerPaymasters, feeTo: feeTo) {
        guard case .object(var o) = r else { continue }
        if w != current && (o["account"]?.string ?? "") != "owner" { o["oldWallet"] = .bool(true) }
        out.append(.object(o))
      }
    }
    return out.sorted { a, b in (a["block"]?.atomic ?? 0) < (b["block"]?.atomic ?? 0) }
  }

  static func usd6(_ a: Int64) -> String {
    let sgn = a < 0 ? "-" : ""
    let m = a < 0 ? -a : a
    let w = m / 1_000_000, f = m % 1_000_000
    if f == 0 { return sgn + "\(w)" }
    var s = String(format: "%06d", f)
    while s.hasSuffix("0") { s.removeLast() }
    return sgn + "\(w).\(s)"
  }
  static func shortAddr(_ a: String) -> String { let l = a.lowercased(); return String(l.prefix(6)) + "…" + String(l.suffix(4)) }

  /// Port of the server's src/v5/ledger.mjs `classify` (same rows, same zh). Transfers of ONE lineage wallet's transactions.
  static func serverClassify(transfers: [ChainLedger.Transfer], wallet: String, vault: String, owner: String?, paymasters: [String], ownerPaymasters: [String], feeTo: String?) -> [JSONValue] {
    let W = wallet.lowercased(), V = vault.lowercased()
    let PM = Set(paymasters.map { $0.lowercased() }), O = owner?.lowercased(), OPM = Set(ownerPaymasters.map { $0.lowercased() })
    let FEE: Set<String>? = feeTo.map { FeeAddress.historicalFeeRecipients.union([$0.lowercased()]) }
    let names: [String: String] = O.map { [$0: "你的 Base Account"] } ?? [:]
    let nm: (String) -> String = { a in names[a.lowercased()] ?? shortAddr(a) }
    var order: [String] = []; var by: [String: [ChainLedger.Transfer]] = [:]
    for x in transfers.sorted(by: { ($0.block, $0.li) < ($1.block, $1.li) }) { if by[x.tx] == nil { order.append(x.tx) }; by[x.tx, default: []].append(x) }
    var rows: [JSONValue] = []
    for tx in order {
      let xs = by[tx] ?? []
      let t = xs.first?.t ?? 0, block = xs.first?.block ?? 0
      let d: (String) -> Int64 = { acc in xs.reduce(Int64(0)) { $0 + ($1.to == acc ? $1.amount : 0) - ($1.from == acc ? $1.amount : 0) } }
      let wd = d(W), vd = d(V)
      let payee = xs.filter { $0.from == V && !PM.contains($0.to) && $0.to != W }
      let paid = payee.reduce(Int64(0)) { $0 + $1.amount }
      let pmNet = xs.reduce(Int64(0)) { $0 + (($1.from == V && PM.contains($1.to)) ? $1.amount : 0) - (($1.to == V && PM.contains($1.from)) ? $1.amount : 0) }
      func row(_ account: String, _ kind: String, _ delta: Int64, _ zh: String, _ detail: [String: JSONValue]? = nil) -> JSONValue {
        var o: [String: JSONValue] = ["tx": .string(tx), "block": .string(String(block)), "t": .string(String(t)), "account": .string(account), "kind": .string(kind), "delta": .string(String(delta)), "zh": .string(zh)]
        if let dt = detail { o["detail"] = .object(dt) }
        return .object(o)
      }
      if wd != 0 {
        if wd > 0 { let src = xs.first { $0.to == W }; rows.append(row("wallet", "deposit", wd, "充值（来自 \(nm(src?.from ?? ""))）")) }
        else if paid > 0 { let over = -wd - paid; rows.append(row("wallet", "payment", wd, "AI 付款 \(usd6(paid)) 给 \(nm(payee[0].to))" + (over > 0 ? "（含手续费 \(usd6(over))）" : ""), ["paid": .string(String(paid)), "overhead": .string(String(-wd - paid))])) }
        else {
          let outs = xs.filter { $0.from == W && $0.to != W && $0.to != V }
          let fee = FEE.map { f in outs.filter { f.contains($0.to) }.reduce(Int64(0)) { $0 + $1.amount } } ?? 0
          let main = outs.filter { !(FEE?.contains($0.to) ?? false) }
          let sent = main.reduce(Int64(0)) { $0 + $1.amount }
          if fee > 0 && sent == 0 { rows.append(row("wallet", "walletfee", wd, "手续费 \(usd6(fee))（钱包操作，用 USDC 付）", ["fee": .string(String(fee))])) }
          else {
            let dst = main.first ?? xs.first { $0.from == W }
            rows.append(row("wallet", "withdraw", wd, "转出到 \(nm(dst?.to ?? ""))" + (fee > 0 ? " \(usd6(sent))，手续费 \(usd6(fee))" : ""), fee > 0 ? ["sent": .string(String(sent)), "fee": .string(String(fee))] : nil))
          }
        }
      }
      if let o = O {
        let fee = xs.filter { $0.from == o && OPM.contains($0.to) }.reduce(Int64(0)) { $0 + $1.amount }
        if fee > 0 { rows.append(row("owner", "ownerfee", -fee, "确认手续费 · 你的 Base Account")) }
      }
      if vd != 0 {
        if paid > 0 && wd < 0 { rows.append(row("vault", "settle", vd, "备用金：收回本笔费用 \(usd6(-wd - paid))，付手续费 \(usd6(pmNet))")) }
        else if pmNet != 0 && xs.allSatisfy({ [$0.from, $0.to].contains { $0 == V || PM.contains($0) } }) { rows.append(row("vault", "gas", vd, "备用金：付手续费（钱包操作）")) }
        else if vd > 0 { rows.append(row("vault", "topup", vd, "备用金充值")) }
        else { rows.append(row("vault", "vault-out", vd, "备用金转出")) }
      }
    }
    return rows
  }

  /// Merge lineage rows into the rows already shown: a lineage row replaces a plain current-wallet chain row of the same tx
  /// (e.g. the move shown as "[zh]"), and is never added twice. Newest first with balances from `endingBalance`.
  public static func merge(existing: [JSONValue], lineage lineageRows: [JSONValue], endingBalance: Int64) -> [JSONValue] {
    func id(_ r: JSONValue) -> String { (r["tx"]?.string?.lowercased() ?? "") + "|" + (r["account"]?.string ?? "wallet") }
    let lin = Set(lineageRows.map(id))
    var kept = existing.filter { r in
      guard lin.contains(id(r)) else { return true }
      let fromChain = r["src"]?.string == "chain" || ["充值", "提现", "支出"].contains(r["zh"]?.string ?? "")
      let isLineage = r["kind"]?.string == "move" || r["oldWallet"]?.bool == true
      return !(fromChain && !isLineage)   // a plain chain row of the current wallet is replaced by the lineage row
    }
    var seen = Set(kept.map(id))
    for r in lineageRows where seen.insert(id(r)).inserted { kept.append(r) }
    return ChainLedger.rebalance(kept, endingBalance: endingBalance)
  }

  /// Incremental scan of USDC transfers touching any lineage wallet, from the cached cursor to the head. Nil = nothing read.
  public static func scanStep(lineage: [String], cacheKey keyWallets: [String]? = nil, usdc: String = VaultCheck.usdc, nodes: [URL] = ChainRPC.nodes) async -> Cache? {
    guard FeatureSwitch.chainRead.on else { return nil }
    let pads = lineage.compactMap { ChainLedger.topicAddress($0) }
    guard !pads.isEmpty else { return nil }
    guard let latestHex = try? await ChainRPC.call("eth_blockNumber", [], nodes: nodes),
          let latest = Int64(String(latestHex.dropFirst(2)), radix: 16) else { return nil }
    var cache = loadCache(keyWallets ?? lineage)
    var from = cache.scannedTo > 0 ? cache.scannedTo + 1 : ChainLedger.floorBlock
    if from > latest { return cache }
    var seen = Set(cache.transfers.map { $0.tx + ":" + String($0.li) })
    for chunk in [Int64(500_000), 100_000, 20_000, 5_000] {
      var ok = true
      while from <= latest {
        let to = min(latest, from + chunk - 1)
        let topicSets: [[Any]] = [[ChainLedger.transferTopic, NSNull(), pads], [ChainLedger.transferTopic, pads, NSNull()]]
        var got: [[String: Any]] = []
        for topics in topicSets {
          guard let batch = await ChainLedger.logs(usdc: usdc, fromBlock: from, toBlock: to, topics: topics, nodes: nodes) else { got = []; ok = false; break }
          got += batch
        }
        if !ok { break }
        for log in got {
          guard var tr = ChainLedger.parseLog(log) else { continue }
          if tr.t == 0, let bn = log["blockNumber"] as? String,
             let block = try? await ChainRPC.callAny("eth_getBlockByNumber", [bn, false], nodes: nodes) as? [String: Any],
             let v = hexTimestamp(block["timestamp"]) {
            tr = ChainLedger.Transfer(tx: tr.tx, t: v, from: tr.from, to: tr.to, amount: tr.amount, block: tr.block, li: tr.li)
          }
          if seen.insert(tr.tx + ":" + String(tr.li)).inserted { cache.transfers.append(tr) }
        }
        cache.scannedTo = to
        from = to + 1
      }
      if ok { break }
    }
    saveCache(cache, keyWallets ?? lineage)
    return cache
  }
  static func hexTimestamp(_ v: Any?) -> Int64? {
    guard let s = v as? String, s.hasPrefix("0x") else { return nil }
    return Int64(s.dropFirst(2), radix: 16)
  }
}
