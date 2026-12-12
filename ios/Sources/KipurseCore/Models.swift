import Foundation

/// The parts of GET /api/state the app uses (kit/server.mjs API.state).
public struct WalletState {
  public let raw: JSONValue
  public init(_ raw: JSONValue) { self.raw = raw }
  /// t1027: browseable wallet home with no Face ID / no server session (cold launch / after Coinbase login).
  public static func shell(wallet: String, owner: String? = nil) -> WalletState {
    var setup: [String: JSONValue] = ["active": .bool(true), "wallet": .string(wallet)]
    if let o = owner, !o.isEmpty { setup["owner"] = .string(o) }
    return WalletState(.object([
      "mode": .string("MAIN"), "chainId": .number(8453), "balance": .string("0"), "balanceUnknown": .bool(true), "reserve": .string("0"),   // t1282: 0 is a placeholder, never shown
      "setup": .object(setup), "agents": .array([]), "purchases": .array([]), "ledger": .array([])
    ]))
  }
  /// t1036: same state with the on-chain USDC balance (no server session yet: shell / cached state must not stay at 0).
  public func withBalance(_ v: Int64) -> WalletState {
    guard case .object(var o) = raw else { return self }
    o["balance"] = .string(String(v)); o.removeValue(forKey: "balanceUnknown"); o.removeValue(forKey: "balanceCached"); o.removeValue(forKey: "balanceFastOnly"); return WalletState(.object(o))
  }
  /// t1606 (decision 332, Claude #213 / R15): the first one-node answer (t1285 step 0 / t1593 fast read). Shown like a fresh balance (clears
  /// "[zh]", owner t1593), but marked so money decisions (DecisionBalance) wait for the two-node agreed read or the server state.
  public func withFastBalance(_ v: Int64) -> WalletState {
    guard case .object(var o) = withBalance(v).raw else { return self }
    o["balanceFastOnly"] = .bool(true); return WalletState(.object(o))
  }
  public var balanceFastOnly: Bool { raw["balanceFastOnly"]?.bool == true }
  /// t1157: the saved AI limits from the server's connect reply (same shape as state.everyday), so a stale cache never shows them as unset.
  public func withEveryday(_ v: JSONValue) -> WalletState {
    guard case .object(var o) = raw, case .object = v else { return self }
    o["everyday"] = v; return WalletState(.object(o))
  }
  /// t1037: fill activity from on-chain USDC Transfer logs when there is no server ledger yet (shell / cache).
  public func withLedger(_ rows: [JSONValue]) -> WalletState {
    guard case .object(var o) = raw else { return self }
    o["ledger"] = .array(rows); return WalletState(.object(o))
  }
  public var isTestMode: Bool { raw["mode"]?.string == "TEST" }
  public var chainId: Int { Int(raw["chainId"]?.atomic ?? 0) }
  public var hasSetup: Bool { raw["setup"] != nil && raw["setup"] != .null }
  public var active: Bool { raw["setup"]?["active"]?.bool ?? false }
  public var wallet: String? { raw["setup"]?["wallet"]?.string }
  public var owner: String? { raw["setup"]?["owner"]?.string }
  public var balance: Int64 { raw["balance"]?.atomic ?? 0 }
  /// t1282 (decision 156, owner card t1282s6035): false until a real balance was read (two agreeing nodes or the server). The wallet page
  /// shows "[zh]" instead of the placeholder 0 while this is false.
  public var balanceKnown: Bool { raw["balanceUnknown"]?.bool != true }
  /// t1285 (decision 156): the last balance this phone saw for THIS wallet address, shown at once (with a loading spinner) until a fresh read.
  public func withCachedBalance(_ v: Int64) -> WalletState {
    guard case .object(var o) = raw else { return self }
    o["balance"] = .string(String(v)); o.removeValue(forKey: "balanceUnknown"); o["balanceCached"] = .bool(true); return WalletState(.object(o))
  }
  public var balanceRefreshing: Bool { raw["balanceCached"]?.bool == true }
  public var quarantined: Int64 { raw["quarantined"]?.atomic ?? 0 }
  /// Gas reserve kept in the owner's own vault (pays network fees in USDC; returned on take-everything-back).
  public var reserve: Int64 { raw["reserve"]?.atomic ?? 0 }
  public var riskZh: String { raw["riskZh"]?.string ?? L("这个钱包完全由 AI 控制，请只放少量资金。") }
  public var disclosureZh: [String] { raw["disclosure"]?["zh"]?.array.compactMap { $0.string } ?? [] }
  public var limits: [String:Int64] { var o: [String:Int64] = [:]; for k in AnswerRules.usdcKeys { if let v = raw["limits"]?[k]?.atomic { o[k] = v } }; return o }
  public var mainSingle: Int64? { raw["main"]?["single"]?.atomic }
  public var mainDaily: Int64? { raw["main"]?["daily"]?.atomic }
  public var pendingCalls: JSONValue? { raw["setup"]?["calls"] }
  public var walletDeployed: Bool { raw["walletDeployed"]?.bool ?? false }
  public var elsewhere: [JSONValue] { raw["elsewhere"]?.array ?? [] }
  public var purchases: [JSONValue] { raw["purchases"]?.array ?? [] }
  public var agents: [JSONValue] { raw["agents"]?.array ?? [] }
  /// Agent-requested trust (same flow for every AI): owner-only approve (signs in his Coinbase wallet on the kit page) or reject.
  public var trustRequests: [TrustRequest] { (raw["trustRequests"]?["pending"]?.array ?? []).compactMap(TrustRequest.init) }

  /// Everything that needs the owner's tap, as stable ids + plain Chinese text (drives notifications and the [zh] list).
  public var approvals: [Approval] {
    var out: [Approval] = []
    for p in raw["trust"]?["pending"]?.array ?? [] { if let id = p["id"]?.string {
      out.append(.init(id: "trust:" + id, kind: .trust, serverId: id, titleZh: L("AI 想信任一个收款方"),
        bodyZh: L("\(p["subject"]?["id"]?.string ?? "")：每笔 \(AnswerRules.format(p["single"]?.atomic ?? 0)) / 每天 \(AnswerRules.format(p["daily"]?.atomic ?? 0)) USDC。理由：\(p["reason"]?.string ?? "")"))) } }
    for r in trustRequests {
      out.append(.init(id: "treq:" + r.id, kind: .trustRequest, serverId: r.id, titleZh: L("AI 请求信任收款方"),
        bodyZh: L("\(r.payee) · \(r.chainLabel) · 每笔 ≤ \(AnswerRules.format(r.single)) / 每天 ≤ \(AnswerRules.format(r.total)) USDC"))) }
    for c in raw["pending"]?["changes"]?.array ?? [] { if let id = c["id"]?.string {
      out.append(.init(id: "limits:" + id, kind: .loosenLimits, serverId: id, titleZh: L("AI 想调高上限"), bodyZh: L("需要你同意才会生效。"))) } }
    for w in raw["pending"]?["withdrawals"]?.array ?? [] { if let id = w["id"]?.string {
      out.append(.init(id: "withdraw:" + id, kind: .withdraw, serverId: id, titleZh: L("提现申请"), bodyZh: L("\(AnswerRules.format(w["amount"]?.atomic ?? 0)) USDC 转到你的钱包"))) } }
    for o in raw["oauthPending"]?.array ?? [] { if let id = o["id"]?.string {
      out.append(.init(id: "connect:" + id, kind: .connectAgent, serverId: id, titleZh: L("\(o["client"]?.string ?? "AI") 想连接你的钱包"),
        bodyZh: L("批准后它能查余额、在你设的上限内付款；信任新收款方和提现仍要你批准。来自：\(o["host"]?.string ?? "")。这个钱包完全由 AI 控制，请只放少量资金。"))) } }
    return out
  }
}

public struct Approval: Identifiable, Equatable, Hashable {
  public enum Kind: String { case trust, trustRequest, loosenLimits, withdraw, connectAgent }
  public let id: String, kind: Kind, serverId: String, titleZh: String, bodyZh: String
}

/// Which approvals are new since the last poll (for local notifications). Pure, so it is unit-tested.
public enum ApprovalDiff {
  public static func newOnes(previous: Set<String>, current: [Approval]) -> [Approval] { current.filter { !previous.contains($0.id) } }
}

/// Stable sheet identities for agent sheets (derived from server ids, never random), so periodic refreshes can't re-present a sheet.
public enum SheetIdentity {
  public static func result(_ r: JSONValue) -> String { "result:" + (r["keyId"]?.string ?? r["id"]?.string ?? "") }
  public static func manage(_ key: JSONValue) -> String { "manage:" + (key["id"]?.string ?? "") }
}

/// One pending agent trust request (kit/server.mjs state.trustRequests.pending). merchantName / reason are written by the AI: UNVERIFIED.
public struct TrustRequest: Identifiable, Equatable, Hashable {
  public let id: String, status: String, payee: String, chain: String, chainId: Int, single: Int64, total: Int64, expiresInDays: Int
  public let merchantName: String, reason: String, requestedBy: [String]
  public init?(_ j: JSONValue) {
    guard let id = j["id"]?.string, let payee = j["payee"]?.string else { return nil }
    self.id = id; self.payee = payee; status = j["status"]?.string ?? "awaiting_owner"; chain = j["chain"]?.string ?? ""
    chainId = Int(j["chainId"]?.atomic ?? 0); single = j["single"]?.atomic ?? 0; total = j["total"]?.atomic ?? 0
    expiresInDays = Int(j["expiresInDays"]?.atomic ?? 90); merchantName = j["merchantName"]?.string ?? ""; reason = j["reason"]?.string ?? ""
    requestedBy = j["requestedBy"]?.array.compactMap { $0.string } ?? []
  }
  public var chainLabel: String { chainId == 8453 ? "Base" : chainId == 84532 ? "Base Sepolia (TEST)" : chain }
}

/// t1285 (decision 156): last balance seen per wallet address (public on-chain number; no keys, no session). Kept across [zh] so the
/// same wallet shows its balance at once after signing back in; removed with everything else by [zh] / logout's LocalWipe.
public enum LastBalance {
  public static var store: UserDefaults = .standard
  static func key(_ w: String) -> String { "kp.lastbalance.v1." + w.lowercased() }
  public static func save(_ w: String, _ v: Int64) { guard v >= 0, store.object(forKey: key(w)) as? Int64 != v else { return }; store.set(v, forKey: key(w)) }
  public static func load(_ w: String) -> Int64? { (store.object(forKey: key(w)) as? NSNumber)?.int64Value }
}
