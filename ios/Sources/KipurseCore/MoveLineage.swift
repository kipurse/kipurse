// SPDX-License-Identifier: Apache-2.0
import Foundation

/// KIP-49 decision 266 (owner t1558 / t1559 / t1560): after an owner-signed wallet move the app switched to the new wallet and wiped the
/// old wallet's cached records and scan cursors, so "[zh]" lost every old [zh]. The old movements are still on chain under
/// the earlier wallet addresses.
///
/// This keeps a small LINEAGE per owner (Coinbase / Base Account): the owner's earlier Kipurse wallets, oldest first. The candidates are
/// the wallet addresses the Coinbase factory gives this owner in every Kipurse layout (computed on the phone, WalletVerify.predicted),
/// kept only when the chain shows code there (two public nodes agreeing, via MoveFollow.Code). Cached on the phone (public addresses
/// only), so after the first discovery every later read is local = milliseconds.
public enum MoveLineage {
  public struct Entry: Codable, Equatable, Sendable {
    public let wallet: String
    public var vault: String?
    public init(wallet: String, vault: String? = nil) { self.wallet = wallet.lowercased(); self.vault = vault?.lowercased() }
  }
  static func key(_ owner: String) -> String { "kp.movelineage.v1." + owner.lowercased() }
  static var store: UserDefaults { UserDefaults.standard }

  /// Earlier wallets known on this phone for `owner` (oldest first as stored). Empty = none known (yet).
  public static func cached(owner: String) -> [Entry] {
    guard let d = store.data(forKey: key(owner)), let e = try? JSONDecoder().decode([Entry].self, from: d) else { return [] }
    return e
  }
  public static func save(_ entries: [Entry], owner: String) {
    var seen = Set<String>(); let uniq = entries.filter { seen.insert($0.wallet.lowercased()).inserted }
    if let d = try? JSONEncoder().encode(uniq) { store.set(d, forKey: key(owner)) }
  }
  /// Adds entries (e.g. the wallet the app just moved away from, or the server's `priorWallets`) without losing known ones.
  public static func add(_ entries: [Entry], owner: String) {
    var cur = cached(owner: owner)
    for e in entries where !cur.contains(where: { $0.wallet == e.wallet.lowercased() }) { cur.append(e) }
    save(cur, owner: owner)
  }
  /// Merge the server's `priorWallets` (same owner, registry move chain) into the phone's lineage.
  public static func absorbServer(_ raw: JSONValue?, owner: String) {
    guard let arr = raw?["priorWallets"]?.array, !arr.isEmpty else { return }
    add(arr.compactMap { j in j["wallet"]?.string.map { Entry(wallet: $0, vault: j["vault"]?.string) } }, owner: owner)
  }

  /// Candidate earlier wallets: every predicted Kipurse wallet of this owner except `current`, that has code on chain.
  /// `code`: eth_getCode (two agreeing nodes). Returns nil when a node could not answer (caller retries later; cache kept).
  public static func discover(owner: String, current: String, predicted: Set<String>, code: MoveFollow.Code) async -> [Entry]? {
    var out: [Entry] = []
    for w in predicted.map({ $0.lowercased() }).sorted() where w != current.lowercased() {
      guard let c = await code(w) else { return nil }
      if c.count > 2 { out.append(Entry(wallet: w)) }
    }
    return out
  }

  /// eth_getCode at the latest block from any public node (nil = no node answered).
  public static let code: MoveFollow.Code = { w in (try? await ChainRPC.callAny("eth_getCode", [w, "latest"])) as? String }

  /// Ordered lineage oldest → newest, ending with `current`. Order = deployment order on chain (birth block), cached.
  public static func ordered(owner: String, current: String) async -> [Entry] {
    var list = cached(owner: owner).filter { $0.wallet != current.lowercased() }
    guard let headHex = try? await ChainRPC.call("eth_blockNumber", [], nodes: ChainRPC.nodes), let head = Int64(headHex.dropFirst(2), radix: 16) else { return list + [Entry(wallet: current)] }
    var births: [(Entry, Int64)] = []
    for e in list { births.append((e, await ChainLedger.birth(wallet: e.wallet, head: head, nodes: ChainRPC.nodes) ?? Int64.max)) }
    list = births.sorted { $0.1 < $1.1 }.map(\.0)
    return list + [Entry(wallet: current)]
  }
}
