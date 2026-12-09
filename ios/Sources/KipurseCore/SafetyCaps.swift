import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// t1094: read the wallet safety limit the same way the server does — the spend permission's
/// Policy extraData (single, daily, term). Read-only. A failed call is unreadable; an empty
/// answer is "never set".
/// t1129: the old read asked one public node for every approval since block 0 (always refused, so the wallet page could
/// never show the limit) and decoded the event without its leading ABI offset word (real logs never matched). Now:
/// newest-first chunked scan of SpendPermissionApproved/Revoked with a saved cursor + last found approval, real ABI layout,
/// and the permission window (start/end) for the [zh] row.
public enum SafetyCaps {
  /// Tests replace this. Production scans public Base nodes. Nil result means the read failed.
  public static var query: ((String) async -> Any?)?
  /// Optional operator RPC. Nil uses the public Base nodes.
  public static var rpc: URL?
  /// Coinbase SpendPermissionManager on Base. Same address RequestVerify uses.
  public static let manager = "0xf85210B21cC50302F477BA56686d2019dC9b67Ad"
  static let tupleSig = "(address,address,address,uint160,uint48,uint48,uint48,uint256,bytes)"
  /// SpendPermissionApproved(bytes32,(address,address,address,uint160,uint48,uint48,uint48,uint256,bytes))
  public static let eventTopic: String = "0x" + Hex.encode(Keccak.hash("SpendPermissionApproved(bytes32," + tupleSig + ")")).replacingOccurrences(of: "0x", with: "")
  public static let revokedTopic: String = "0x" + Hex.encode(Keccak.hash("SpendPermissionRevoked(bytes32," + tupleSig + ")")).replacingOccurrences(of: "0x", with: "")

  public struct Read: Equatable {
    public let caps: AILimitGate.Caps, start: Int64?, end: Int64?
    public init(caps: AILimitGate.Caps, start: Int64? = nil, end: Int64? = nil) { self.caps = caps; self.start = start; self.end = end }
  }

  public static func latest(account: String) async -> AILimitGate.Caps { await read(account: account).caps }

  /// t1530: the permission this phone last found AND confirmed on two nodes (saved scan), decoded at once with no network. For showing only:
  /// it can be out of date (a newer approval, a revoke), so a money action never uses it (CapsForAction.fresh reads the chain again).
  /// nil = nothing confirmed was saved (or the last event was a revoke / unreadable).
  public static func lastKnown(account: String) -> Read? {
    let want = account.lowercased()
    guard let m = memo(want), m.blockConfirmed == true, !m.revoked, let d = m.data else { return nil }
    let r = pick([d], account: want)
    if case .unreadable = r.caps { return nil }
    return r
  }

  public static func read(account: String) async -> Read {
    let want = account.lowercased()
    if let query {
      guard let raw = await query(want) as? [String] else { return Read(caps: .unreadable) }
      return pick(raw, account: want)
    }
    return await scan(account: want)
  }

  /// Pure: the last decodable approval for this account wins.
  static func pick(_ raw: [String], account want: String) -> Read {
    var saw = false
    var found: Read?
    for data in raw {
      guard let one = decode(data, account: want) else { continue }
      saw = true
      if case .unreadable = one { continue }
      let w = window(data, account: want)
      found = Read(caps: one, start: w?.start, end: w?.end)
    }
    if let found { return found }
    return Read(caps: saw ? .unreadable : .unset)
  }

  /// Word offset of the SpendPermission tuple inside the log data: real logs start with the ABI offset word (0x20);
  /// older test fixtures encode the tuple directly.
  static func base(_ b: [UInt8]) -> Int? {
    guard b.count >= 32 else { return nil }
    if let first = u64(b, 0), first == 32, b.count >= 32 * 10 { return 1 }
    return 0
  }

  /// One log's data. nil = not this account. unreadable = this account but the policy bytes are bad.
  public static func decode(_ data: String, account: String) -> AILimitGate.Caps? {
    guard let b = Hex.decode(data), let w0 = base(b), b.count >= 32 * (9 + w0) else { return nil }
    let ao = (w0 * 32)
    let who = "0x" + b[(ao + 12)..<(ao + 32)].map { String(format: "%02x", $0) }.joined()
    guard who == account.lowercased() else { return nil }
    guard let off = u64(b, UInt64(w0 + 8)), Int(off) % 32 == 0 else { return .unreadable }
    let start = ao + Int(off)
    guard start + 32 <= b.count, let n = u64(b, UInt64(start / 32)), n == 384, start + 32 + 384 <= b.count else { return .unreadable }
    let pol = Array(b[(start + 32)..<(start + 32 + 384)])
    guard let s = u64(pol, 2), let d = u64(pol, 3), let t = u64(pol, 4) else { return .unreadable }
    if s == 0 || d == 0 || t == 0 { return .unset }
    guard s <= UInt64(Int64.max), d <= UInt64(Int64.max), t <= UInt64(Int64.max) else { return .unreadable }
    return .ready(single: Int64(s), daily: Int64(d), term: Int64(t))
  }

  /// Permission start / end (unix seconds) of one log for this account.
  public static func window(_ data: String, account: String) -> (start: Int64, end: Int64)? {
    guard let b = Hex.decode(data), let w0 = base(b), b.count >= 32 * (9 + w0) else { return nil }
    let ao = w0 * 32
    let who = "0x" + b[(ao + 12)..<(ao + 32)].map { String(format: "%02x", $0) }.joined()
    guard who == account.lowercased(), let s = u64(b, UInt64(w0 + 5)), let e = u64(b, UInt64(w0 + 6)), s > 0, e > s,
          s <= UInt64(Int64.max), e <= UInt64(Int64.max) else { return nil }
    return (Int64(s), Int64(e))
  }

  private static func u64(_ b: [UInt8], _ word: UInt64) -> UInt64? {
    let o = Int(word) * 32
    guard o >= 0, o + 32 <= b.count else { return nil }
    if b[o..<(o + 24)].contains(where: { $0 != 0 }) { return nil }
    var v: UInt64 = 0
    for i in 0..<8 { v = (v << 8) | UInt64(b[o + 24 + i]) }
    return v
  }

  // MARK: chain scan (read-only)
  // t1282 (decision 156, owner card t1282s6035): FIND the newest permission event with ONE node (only one free public node can scan
  // large block ranges), then CONFIRM it: a second, different node must show that exact log in that one block, and two nodes
  // must agree on SpendPermissionManager.isValid(permission) right now. Replaces t1275 "every log scan needs two agreeing nodes"
  // (no two free nodes can scan Base's ranges any more: mainnet.base.org 429s every eth_getLogs, base.llamarpc.com is down).

  /// Saved per account: blocks already scanned (newest / oldest), the newest permission event seen, and whether a second node
  /// has confirmed that event's block (done once; isValid is re-checked on two nodes every read).
  public struct Memo: Codable, Equatable {
    public var newest: Int64, oldest: Int64
    public var data: String?, revoked: Bool, block: Int64, li: Int64
    public var blockConfirmed: Bool? = nil
  }
  public static var store: UserDefaults = .standard
  static func key(_ a: String) -> String { "kp.safetycaps.memo.v3." + a.lowercased() }   // t1282: v3 = one-node find + two-node contract confirm
  public static func memo(_ a: String) -> Memo? { store.data(forKey: key(a)).flatMap { try? JSONDecoder().decode(Memo.self, from: $0) } }
  static func save(_ m: Memo?, _ a: String) {
    if let m, let d = try? JSONEncoder().encode(m) { store.set(d, forKey: key(a)) } else { store.removeObject(forKey: key(a)) }
  }
  /// t1282: forget every saved scan (public block numbers / public permission data only) when the wallet-scoped state is reset.
  public static func forgetAll() {
    for k in store.dictionaryRepresentation().keys where k.hasPrefix("kp.safetycaps.memo.") { store.removeObject(forKey: k) }
  }
  /// Find budget per read. A wallet's permission is normally found in the first few calls (newest first); a wallet that never set
  /// one walks back to ChainLedger.floorBlock once (~200 calls of 50,000 blocks), then the memo makes later reads cheap.
  /// t1530: Base now makes a block about every 0.2 s (~432,000 a day), so one 50,000-block window is ~2.8 hours and a wallet whose permission is
  /// 10 days old needs ~86 windows. Read one after the other at ~0.22 s each that was 17 s (measured); windows are now read 8 at a time.
  /// 8 is the most a free public node answers without 429 (16 at once still worked, 32 at once got 429).
  public static let maxCalls = 400
  public static let chunk: Int64 = 50_000
  public static let parallelWindows = 8

  /// t1530: the node that last answered a log window comes first for the next windows (the one free node that scans 50,000 blocks),
  /// so the others (which refuse big ranges) are not asked first every time. Process memory only.
  final class NodeMemory: @unchecked Sendable {
    private let lock = NSLock(); private var url: URL?
    var value: URL? { lock.lock(); defer { lock.unlock() }; return url }
    func set(_ u: URL?) { lock.lock(); url = u; lock.unlock() }
  }
  static let lastNode = NodeMemory()
  static var nodes: [URL] {
    var out: [URL] = []
    for n in [rpc].compactMap({ $0 }) + ChainRPC.nodes where !out.contains(n) { out.append(n) }
    return out
  }
  /// The same nodes, the one that answered last first (order of the rest unchanged).
  static func windowNodes() -> [URL] {
    let all = nodes
    guard let l = lastNode.value, all.contains(l) else { return all }
    return [l] + all.filter { $0 != l }
  }

  /// isValid((address,address,address,uint160,uint48,uint48,uint48,uint256,bytes)) selector.
  public static let selIsValid: String = String(Hex.encode(Keccak.hash("isValid(" + tupleSig + ")")).replacingOccurrences(of: "0x", with: "").prefix(8))
  /// Calldata for isValid(permission) from one event's data (the event data IS abi.encode(permission); old fixtures lack the offset word).
  public static func isValidCall(_ data: String) -> String? {
    guard let b = Hex.decode(data), let w0 = base(b) else { return nil }
    let body = data.lowercased().replacingOccurrences(of: "0x", with: "")
    return "0x" + selIsValid + (w0 == 1 ? body : String(repeating: "0", count: 62) + "20" + body)
  }

  typealias Event = (data: String, revoked: Bool, block: Int64, li: Int64)
  static func best(_ arr: [[String: Any]], _ account: String) -> Event? {
    var best: Event?
    for l in arr {
      guard let d = l["data"] as? String, let t0 = (l["topics"] as? [String])?.first?.lowercased(),
            t0 == eventTopic.lowercased() || t0 == revokedTopic.lowercased(),
            let b = Hex.decode(d), let w0 = base(b), b.count >= 32 * (w0 + 1) else { continue }
      let ao = w0 * 32
      let who = "0x" + b[(ao + 12)..<(ao + 32)].map { String(format: "%02x", $0) }.joined()
      guard who == account else { continue }
      let bn = ChainLedger.hexInt(l["blockNumber"]) ?? 0, li = ChainLedger.hexInt(l["logIndex"]) ?? 0
      if let cur = best, (cur.block, cur.li) >= (bn, li) { continue }
      best = (d, t0 == revokedTopic.lowercased(), bn, li)
    }
    return best
  }
  static func logParams(_ from: Int64, _ to: Int64) -> [Any] {
    [["address": manager, "fromBlock": "0x" + String(from, radix: 16), "toBlock": "0x" + String(to, radix: 16), "topics": [[eventTopic, revokedTopic]]]]
  }
  static func rows(_ raw: Any) -> [[String: Any]]? { (raw as? [Any]).map { $0.compactMap { $0 as? [String: Any] } } }

  /// FIND (one node): newest permission event for `account` in [from, to]. ok=false = no node could answer.
  static func events(_ account: String, from: Int64, to: Int64) async -> (ok: Bool, best: Event?, node: URL?) {
    for n in windowNodes() {
      guard let raw = try? await ChainRPC.anyTransport(n, "eth_getLogs", logParams(from, to)), let arr = rows(raw) else { continue }
      lastNode.set(n)
      return (true, best(arr, account), n)
    }
    return (false, nil, nil)
  }
  typealias WindowAnswer = (ok: Bool, best: Event?, node: URL?)
  /// t1530: up to `parallelWindows` windows asked at once; the answers come back in the order of `spans` (never completion order),
  /// so the caller can still advance its cursor only over an unbroken run of answered windows.
  static func windows(_ account: String, _ spans: [(from: Int64, to: Int64)]) async -> [WindowAnswer] {
    await withTaskGroup(of: (Int, WindowAnswer).self) { g in
      for (i, sp) in spans.enumerated() { g.addTask { (i, await events(account, from: sp.from, to: sp.to)) } }
      var out = [WindowAnswer](repeating: (false, nil, nil), count: spans.count)
      for await (i, r) in g { out[i] = r }
      return out
    }
  }

  /// CONFIRM 1 (once per event): a node other than the finder shows the same log (data, block, index) in that single block.
  /// true = confirmed, false = a second node answered and the log is not there (the finder lied or was wrong), nil = no second node answered.
  static func blockCheck(_ m: Memo, account: String, finder: URL?) async -> Bool? {
    guard let d = m.data?.lowercased() else { return nil }
    for n in nodes where n != finder {
      guard let raw = try? await ChainRPC.anyTransport(n, "eth_getLogs", logParams(m.block, m.block)), let arr = rows(raw) else { continue }
      guard let e = best(arr, account) else { return false }
      return e.block == m.block && e.li == m.li && e.revoked == m.revoked && e.data.lowercased() == d
    }
    return nil
  }

  /// CONFIRM 2 (every read): two nodes agree on isValid(permission). nil = can't confirm.
  static func validNow(_ data: String) async -> Bool? {
    guard let c = isValidCall(data), let r = await ChainRPC.agreedFast("eth_call", [["to": manager, "data": c], "latest"], nodes: nodes) else { return nil }
    return VaultCheck.decodeBool(r)
  }

  static func scan(account: String) async -> Read {
    guard FeatureSwitch.chainRead.on else { return Read(caps: .unreadable) }
    var m = memo(account)
    var finder: URL?
    var complete = false
    var incomplete = false   // t1530: a window that could not be read stops the answer (see below)
    if let latest = await ChainRPC.agreedHead(nodes: nodes) {   // a block both nodes have
      var cur = m ?? Memo(newest: latest, oldest: latest + 1, data: nil, revoked: false, block: 0, li: 0)
      var calls = 0
      func take(_ e: Event) {
        guard (e.block, e.li) > (cur.block, cur.li) || (cur.data == nil && !cur.revoked) else { return }
        if e.revoked {
          guard cur.data == nil || cur.data?.lowercased() == e.data.lowercased() else { return }
          cur.data = e.data; cur.revoked = true
        } else { cur.data = e.data; cur.revoked = false }
        cur.block = e.block; cur.li = e.li; cur.blockConfirmed = nil
      }
      var failed = false
      // 1) new blocks since the last read (oldest first so the cursor never skips a gap). t1530: `parallelWindows` windows at a time; the cursor
      // moves over the answered windows in order and stops at the first one that failed (its progress up to there is kept).
      while cur.newest < latest && calls < maxCalls && !failed {
        var spans: [(from: Int64, to: Int64)] = []
        var next = cur.newest + 1
        while next <= latest && spans.count < min(parallelWindows, maxCalls - calls) { let to = min(latest, next + chunk - 1); spans.append((next, to)); next = to + 1 }
        calls += spans.count
        let answers = await windows(account, spans)
        for (sp, r) in zip(spans, answers) {
          guard r.ok else { failed = true; break }
          if let e = r.best { take(e); finder = r.node }
          cur.newest = sp.to
        }
        save(cur, account)
      }
      // 2) nothing found yet: walk back (newest first) until an event or the floor, `parallelWindows` windows at a time.
      if !failed && cur.data == nil && !cur.revoked {
        var found = false
        while cur.oldest > ChainLedger.floorBlock && calls < maxCalls && !failed && !found {
          var spans: [(from: Int64, to: Int64)] = []
          var to = cur.oldest - 1
          while to >= ChainLedger.floorBlock && spans.count < min(parallelWindows, maxCalls - calls) { let from = max(ChainLedger.floorBlock, to - chunk + 1); spans.append((from, to)); to = from - 1 }
          calls += spans.count
          let answers = await windows(account, spans)
          for (sp, r) in zip(spans, answers) {   // newest window first: the first event found is the newest one
            guard r.ok else { failed = true; break }
            cur.oldest = sp.from
            if let e = r.best { take(e); finder = r.node; found = true; break }
          }
          save(cur, account)
        }
      }
      m = cur; save(cur, account)
      complete = !failed && (cur.data != nil || cur.oldest <= ChainLedger.floorBlock)
      incomplete = failed || cur.newest < latest   // t1530 r2 (Claude #117): out of calls before reaching the head = newest blocks unread, so not an answer
    }
    // t1530: if the newest blocks could not all be read, an approval or revoke made in them may be missing: the saved permission is not
    // reported as the answer (the page keeps its last value; a money action stops). The progress made is saved; the next read carries on.
    if incomplete { return Read(caps: .unreadable) }
    guard var cur = m else { return Read(caps: .unreadable) }
    guard let d = cur.data else {
      // Searched all the way to the floor (one node) and saw no permission for this wallet: really never set.
      return Read(caps: complete && cur.oldest <= ChainLedger.floorBlock ? .unset : .unreadable)
    }
    // t1530: the two confirmations do not depend on each other, so they run together (the block check only the first time for an event).
    async let validAsk = validNow(d)
    if cur.blockConfirmed != true {
      switch await blockCheck(cur, account: account, finder: finder) {
      case .some(true): cur.blockConfirmed = true; save(cur, account)
      case .some(false): save(nil, account); return Read(caps: .unreadable)   // a second node does not see it: forget it, search again next time
      case .none: return Read(caps: .unreadable)
      }
    }
    guard let valid = await validAsk else { return Read(caps: .unreadable) }
    if cur.revoked { return Read(caps: valid ? .unreadable : .unset) }
    guard valid else { return Read(caps: .unset) }   // approved once, no longer in force on chain (revoked)
    return pick([d], account: account)
  }

}

/// t1530: a money / limit action (first connect of an AI, saving the everyday limits) never trusts the number shown on the page: the page may
/// come from the saved copy so it opens at once. Before the action goes on, the wallet safety limit is read from the chain again
/// (saved scan cursor => ~0.25 s). Unreadable stays unreadable (the action stops); a lower value on chain wins over a higher one shown.
public enum CapsForAction {
  public static func fresh(account: String, read: (String) async -> SafetyCaps.Read = { await SafetyCaps.read(account: $0) }) async -> SafetyCaps.Read {
    await read(account)
  }
}

/// t1530: how often the app asks the server "did the owner finish?" while a page is open. Money / signing pages keep the old 3 s step;
/// the free Sign in with Coinbase page checks every second (a cheap GET) so the wallet opens about a second after the page closes,
/// not up to 3 s later. Same total patience (20 minutes).
public enum OwnerPoll {
  public static func intervalNs(signing: Bool) -> UInt64 { signing ? 3_000_000_000 : 1_000_000_000 }
  public static func rounds(signing: Bool) -> Int { signing ? 400 : 1200 }
}

/// t1530: what the very first screen of a cold launch is. A saved (encrypted, per wallet) home shows at once, with or without a live
/// read session; the server / chain refresh runs behind it. Only a phone with nothing saved waits for the server (as before).
/// Showing the saved home moves no money: every pay / withdraw / limit action still does its own checks (Face ID, server, chain).
public enum ColdStart {
  public enum First: Equatable { case savedHome, waitForServer, browseGate }
  public static func first(hasSavedHome: Bool, hasSession: Bool) -> First { hasSavedHome ? .savedHome : hasSession ? .waitForServer : .browseGate }
}
