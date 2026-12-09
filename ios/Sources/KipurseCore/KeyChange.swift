// SPDX-License-Identifier: Apache-2.0
import Foundation
import Security

/// decision 286 (KIP-PQA plan A / Claude #159 B): moving Face ID to a new phone keeps the owner's trusts.
/// After the owner's Coinbase-signed setKey, the server lists the trusts the OLD key signed (kind 6 remembered payees, kind 5 signed
/// shops). The NEW phone shows them (all kept by default), recomputes every digest ITSELF from the shown fields and signs only those,
/// with ONE Face ID. Same caps, same payees, same expiry: nothing is extended; a cancelled / expired trust is never offered.
public enum KeyChange {
  // MARK: copy (owner-approved t1574s7960)
  public static let holdingZH = "正在换手机钥匙，几分钟后会自动继续。"
  public static let holdingEN = "Moving to the new phone key. Payments will continue on their own in a few minutes."
  public static let lateZH = "新手机还没重新确认信任。打开启付确认一次，之前的信任就会恢复。"
  public static let lateEN = "The new phone has not re-confirmed your trusts yet. Open Kipurse and confirm once to bring them back."
  public static let notCompletedZH = "换钥匙没完成，已继续用原来的钥匙。"
  public static let notCompletedEN = "The key change did not finish. The previous key is still in use."
  public static func title(_ n: Int, zh: Bool) -> String { zh ? "重新确认 \(n) 个信任" : (n == 1 ? "Re-confirm 1 trust" : "Re-confirm \(n) trusts") }
  public static func intro(zh: Bool) -> String {
    zh ? "你换了手机。下面是之前信任的商家，默认全部保留。上限、收款方和到期日都不变。不要的可以取消勾选。"
       : "You moved to a new phone. These are the shops you trusted before; all are kept by default. Limits, payees and end dates stay the same. Untick any you no longer want."
  }
  public static func done(kept: Int, dropped: Int, zh: Bool) -> String {
    zh ? (dropped > 0 ? "✅ 已保留 \(kept) 个信任，去掉 \(dropped) 个。自动付款已恢复。" : "✅ 已保留 \(kept) 个信任。自动付款已恢复。")
       : (dropped > 0 ? "✅ Kept \(kept), removed \(dropped). Automatic payments are back on." : "✅ Kept \(kept). Automatic payments are back on.")
  }
  public static func refusedText(zh: Bool) -> String { zh ? "安全检查没通过，没有确认任何信任。" : "Safety check failed. No trust was confirmed." }

  public enum Status: String { case none, changing, awaiting_resign, resign_late, not_completed, done, cancelled }
  /// The App opens the re-confirm screen only for these.
  public static func needsReconfirm(_ s: Status) -> Bool { s == .awaiting_resign || s == .resign_late }
  /// Home card headline (Claude #163: tells the OWNER what to do; the holding line is only what the AI hears). Same for both plan-B states.
  public static func cardLine(_ s: Status, n: Int, zh: Bool) -> String? {
    guard needsReconfirm(s) else { return nil }
    return zh ? "你换了手机，点这里重新确认 \(n) 个信任" : (n == 1 ? "You moved to a new phone. Tap here to re-confirm 1 trust" : "You moved to a new phone. Tap here to re-confirm \(n) trusts")
  }
  /// Second line of the card. Plan B only: never the "key change did not finish" line (that is the old-phone begin timeout alone).
  public static func cardDetail(_ s: Status, zh: Bool) -> String? {
    switch s {
    case .awaiting_resign: return zh ? "确认之前，用到这些信任的自动付款先暂停（最多 10 分钟）。" : "Until you confirm, automatic payments that use these trusts are paused (up to 10 minutes)."
    case .resign_late: return zh ? lateZH : lateEN
    default: return nil }
  }
  /// Screen 07 ("did not finish, previous key still in use"): ONLY the old-phone begin path that timed out (server status not_completed).
  public static func showsNotCompleted(_ s: Status) -> Bool { s == .not_completed }
  /// Top of the re-confirm screen while payments are paused: what is paused, for how long, and what the AI is told.
  public static func pausedLine(zh: Bool) -> String {
    zh ? "确认之前，用到这些信任的自动付款先暂停（最多 10 分钟）。AI 收到的是：「\(holdingZH)」"
       : "Until you confirm, automatic payments that use these trusts are paused (up to 10 minutes). Your AI is told: “\(holdingEN)”"
  }
  public static func chainUnreadable(zh: Bool) -> String { zh ? "暂时读不到链上的记录，没有确认任何信任。请稍后再试。" : "Can't read the chain right now. No trust was confirmed. Please try again later." }
  public static func message(_ s: Status, zh: Bool) -> String? {
    switch s {
    case .awaiting_resign, .changing: return zh ? holdingZH : holdingEN
    case .resign_late: return zh ? lateZH : lateEN
    case .not_completed: return zh ? notCompletedZH : notCompletedEN
    default: return nil }
  }

  // MARK: items
  public struct Item: Identifiable, Equatable {
    public let id: String, kind: Int, name: String, merchant: String, payees: [String], signers: [String]
    public let single: String, daily: String, expiry: String, deadline: String, nonce: String, epoch: String, ownerIndex: String, phoneDigest: String
    /// The OLD key's (r, s), checked on the phone under the old key read from the chain (Claude #163).
    public var oldR: String = "", oldS: String = ""
    public init(id: String, kind: Int, name: String, merchant: String, payees: [String], signers: [String], single: String, daily: String, expiry: String,
                deadline: String, nonce: String, epoch: String, ownerIndex: String, phoneDigest: String, oldR: String = "", oldS: String = "") {
      self.oldR = oldR; self.oldS = oldS
      self.id = id; self.kind = kind; self.name = name; self.merchant = merchant; self.payees = payees; self.signers = signers; self.single = single
      self.daily = daily; self.expiry = expiry; self.deadline = deadline; self.nonce = nonce; self.epoch = epoch; self.ownerIndex = ownerIndex; self.phoneDigest = phoneDigest }
    /// What the signature covers, rebuilt on the phone from the shown fields (never the server's digest).
    public var request: KipurseV55.Request? {
      switch kind {
      case 6: return .inlineTrust(.init(merchant: merchant, name: name, payees: payees, signers: signers, single: single, daily: daily, expiry: expiry), nonce: nonce, deadline: deadline)
      case 5: return .signerTrust(.init(merchant: merchant, name: name, signers: signers, single: single, daily: daily, expiry: expiry), nonce: nonce, deadline: deadline)
      default: return nil }
    }
  }
  static func str(_ o: [String: Any], _ k: String) -> String { (o[k] as? String) ?? (o[k] as? NSNumber)?.stringValue ?? "" }
  public static func item(_ o: [String: Any]) -> Item? {
    guard let kind = (o["kind"] as? NSNumber)?.intValue ?? Int(str(o, "kind")), kind == 5 || kind == 6 else { return nil }
    let id = str(o, "id"); guard !id.isEmpty else { return nil }
    return Item(id: id, kind: kind, name: str(o, "name"), merchant: str(o, "merchant"), payees: (o["payees"] as? [String]) ?? [], signers: (o["signers"] as? [String]) ?? [],
                single: str(o, "single"), daily: str(o, "daily"), expiry: str(o, "expiry"), deadline: str(o, "deadline"), nonce: str(o, "nonce"), epoch: str(o, "epoch"),
                ownerIndex: str(o, "ownerIndex"), phoneDigest: str(o, "phoneDigest"),
                oldR: str((o["oldSig"] as? [String: Any]) ?? [:], "r"), oldS: str((o["oldSig"] as? [String: Any]) ?? [:], "s"))
  }
  public struct List { public var items: [Item]; public let status: Status; public let wallet: String; public let adapter: String
    public let skippedCount: Int; public let overLimit: Int; public let total: Int; public let changeId: String; public let listId: String
    public var oldX: String = "", oldY: String = ""; public var oldKeyBlock: Int64? = nil
    public init(items: [Item], status: Status, wallet: String, adapter: String, skippedCount: Int = 0, overLimit: Int = 0, total: Int? = nil,
                changeId: String = "", listId: String = "", oldX: String = "", oldY: String = "", oldKeyBlock: Int64? = nil) {
      self.items = items; self.status = status; self.wallet = wallet; self.adapter = adapter; self.skippedCount = skippedCount; self.overLimit = overLimit
      self.total = total ?? items.count; self.changeId = changeId; self.listId = listId; self.oldX = oldX; self.oldY = oldY; self.oldKeyBlock = oldKeyBlock }
  }
  public static let pageSize = 200, hardCap = 2000
  public static func list(_ j: [String: Any]) -> List {
    let raw = (j["items"] as? [[String: Any]]) ?? []; let ok = (j["oldKey"] as? [String: Any]) ?? [:]
    let skipped = (j["skipped"] as? [[String: Any]]) ?? []; let by = (j["skippedByReason"] as? [String: Any]) ?? [:]
    let over = (by["too_many"] as? NSNumber)?.intValue ?? skipped.filter { str($0, "reason") == "too_many" }.count
    let other = (j["skippedCount"] as? NSNumber)?.intValue ?? skipped.count
    return List(items: raw.compactMap(item), status: Status(rawValue: str(j, "status")) ?? .none, wallet: str(j, "wallet"), adapter: str(j, "adapter"),
                skippedCount: max(0, other - over), overLimit: over, total: (j["total"] as? NSNumber)?.intValue ?? raw.count,
                changeId: str(j, "changeId"), listId: str(j, "listId"), oldX: str(ok, "x"), oldY: str(ok, "y"),
                oldKeyBlock: (j["oldKeyBlock"] as? NSNumber)?.int64Value)
  }
  public static func overLimitLine(_ n: Int, zh: Bool) -> String {
    zh ? "另有 \(n) 个超出上限，没有带过来。" : (n == 1 ? "1 more is over the limit and was not carried over." : "\(n) more are over the limit and were not carried over.")
  }
  /// t1577c (Claude #170): what was neither signed nor dropped when the change finished is not carried (removed), and said so.
  public static func notCarriedLine(_ n: Int, zh: Bool) -> String {
    zh ? "另有 \(n) 个没确认，没有带过来。" : (n == 1 ? "1 more was not confirmed and was not carried over." : "\(n) more were not confirmed and were not carried over.")
  }
  /// The done text, with every trust that did not come along said out loud (never silent).
  public static func doneText(kept: Int, dropped: Int, notCarried: Int, overLimit: Int, zh: Bool) -> String {
    var t = done(kept: kept, dropped: dropped, zh: zh)
    if notCarried > 0 { t += (zh ? "" : " ") + notCarriedLine(notCarried, zh: zh) }
    if overLimit > 0 { t += (zh ? "" : " ") + overLimitLine(overLimit, zh: zh) }
    return t
  }
  public static func selectNoneConfirm(zh: Bool) -> String {
    zh ? "确定一个都不保留？所有之前的信任都会去掉，自动付款不会再继续。" : "Keep none? Every previous trust will be removed and automatic payments will stop."
  }

  /// The digest the phone will sign for this item, or nil = do not sign it. Checks, all on the phone:
  /// kind 5 / 6 only, seat owner index 1, the server's wallet / adapter are THIS phone's wallet / suite adapter, merchant == keccak(name),
  /// the trust has not ended, KR-05 rules for kind 6, and the digest rebuilt from the shown fields equals what the server says the old key signed.
  public static func checkedDigest(_ it: Item, wallet: String, adapter: String, serverWallet: String, serverAdapter: String, now: Date = Date()) -> [UInt8]? {
    guard it.ownerIndex == "1", wallet.lowercased() == serverWallet.lowercased(), adapter.lowercased() == serverAdapter.lowercased(),
          let req = it.request, !it.name.isEmpty, Hex.encode(Keccak.hash(Array(it.name.utf8))).lowercased() == it.merchant.lowercased(),
          let exp = UInt64(it.expiry), exp > UInt64(max(0, now.timeIntervalSince1970)) + 60, let dl = UInt64(it.deadline), dl > UInt64(max(0, now.timeIntervalSince1970)) else { return nil }
    if it.kind == 6, case .inlineTrust(let t, _, let d) = req, !KipurseV55.trustProblems(t, inline: true, deadline: d, now: now).isEmpty { return nil }
    if it.kind == 5, it.signers.isEmpty { return nil }
    guard let d = KipurseV55.phoneDigest(req, wallet: wallet, epoch: it.epoch.isEmpty ? "0" : it.epoch, adapter: adapter),
          Hex.encode(d).lowercased() == it.phoneDigest.lowercased() else { return nil }
    return d
  }
  /// POST /phone/keychange/resign: one batch. Same changeId each time; final:true = owner taps [zh] (apply what is in).
  public static func resignBody(sigs: [(id: String, r: [UInt8], s: [UInt8])], dropped: [String], changeId: String, final: Bool = false) -> [String: Any] {
    var b: [String: Any] = ["sigs": sigs.map { ["id": $0.id, "r": Hex.encode($0.r), "s": Hex.encode($0.s)] }, "dropped": dropped, "final": final]
    if !changeId.isEmpty { b["changeId"] = changeId }; return b
  }
  public static let resignBatch = 100
  /// Split into batches: dropped ids ride on the first batch; every batch carries at most `size` signatures.
  public static func batches(sigs: [(id: String, r: [UInt8], s: [UInt8])], dropped: [String], size: Int) -> [(sigs: [(id: String, r: [UInt8], s: [UInt8])], dropped: [String])] {
    let n = max(1, size); var out: [(sigs: [(id: String, r: [UInt8], s: [UInt8])], dropped: [String])] = []
    var i = 0; repeat { out.append((Array(sigs[min(i, sigs.count)..<min(i + n, sigs.count)]), out.isEmpty ? dropped : [])); i += n } while i < sigs.count
    return out
  }
  /// The shown list: search (name / payee / signer / merchant, case-insensitive) and sort (name, expiry soonest first, limit highest first).
  public static func filterSort(_ items: [Item], query: String, by: String) -> [Item] {
    let q = query.trimmingCharacters(in: .whitespaces).lowercased()
    let f = q.isEmpty ? items : items.filter { it in it.name.lowercased().contains(q) || it.payees.contains { $0.lowercased().contains(q) } || it.signers.contains { $0.lowercased().contains(q) } }
    switch by {
    case "expiry": return f.sorted { (UInt64($0.expiry) ?? .max, $0.id) < (UInt64($1.expiry) ?? .max, $1.id) }
    case "limit": return f.sorted { (Int64($0.single) ?? 0, $1.id) > (Int64($1.single) ?? 0, $0.id) }
    default: return f.sorted { ($0.name.lowercased(), $0.id) < ($1.name.lowercased(), $1.id) }
    }
  }

  // MARK: the phone checks the server against the chain (Claude #163). Any read that fails or disagrees -> nothing is signed.
  static func word(_ h: String) -> [UInt8]? { guard let b = Hex.decode(h), b.count <= 32 else { return nil }; return [UInt8](repeating: 0, count: 32 - b.count) + b }
  public static let keySetTopic = Hex.encode(Keccak.hash("KeySet(uint64,uint256,uint256)"))
  public static func ownerAtIndexData(_ i: UInt64) -> String { BatchVerify.sel("ownerAtIndex(uint256)") + String(Hex.encode(BatchVerify.w(i)).dropFirst(2)) }
  public static func trustOfData(wallet: String, merchant: String) -> String? {
    guard let w = word(wallet), let m = word(merchant), Hex.decode(merchant)?.count == 32 else { return nil }
    return BatchVerify.sel("trustOf(address,bytes32)") + String(Hex.encode(w + m).dropFirst(2)) }
  public static let seatXData = BatchVerify.sel("x()"), seatYData = BatchVerify.sel("y()"), keyEpochData = BatchVerify.sel("keyEpoch()")
  /// Base Multicall3 (Claude #168 / decision 287): many trustOf reads in one call. Both nodes must agree on the whole result.
  public static let multicall3 = "0xcA11bde05977b3631167028862bE2a173976CA11"
  public static let multicallBatch = 150
  public static func aggregate3Data(_ calls: [(target: String, data: String)]) -> String? {
    guard !calls.isEmpty else { return nil }
    // ABI: aggregate3((address target, bool allowFailure, bytes callData)[] calls)
    // outer: offset(32) | length | head[i]=offset_i | each Call3: address | bool | offset(96) | length | data | pad
    func pad32(_ b: [UInt8]) -> [UInt8] { b + [UInt8](repeating: 0, count: (32 - b.count % 32) % 32) }
    var bodies: [[UInt8]] = []
    for c in calls {
      guard let t = word(c.target), let d = Hex.decode(c.data) else { return nil }
      let boolWord = [UInt8](repeating: 0, count: 31) + [1]   // allowFailure = true
      let dataPart = BatchVerify.w(UInt64(d.count)) + pad32(d)
      bodies.append(t + boolWord + BatchVerify.w(UInt64(96)) + dataPart)
    }
    let headBase = calls.count * 32   // offsets count from the start of the array body (after the length word); caught by the viem vector test
    var heads: [UInt8] = [], tails: [UInt8] = []
    for b in bodies { heads += BatchVerify.w(UInt64(headBase + tails.count)); tails += b }
    let arr = BatchVerify.w(UInt64(32)) + BatchVerify.w(UInt64(calls.count)) + heads + tails
    return BatchVerify.sel("aggregate3((address,bool,bytes)[])") + String(Hex.encode(arr).dropFirst(2))
  }
  /// Decode Multicall3 Result[] -> [(ok, returnData hex)].
  public static func aggregate3Results(_ r: String) -> [(Bool, String)]? {
    guard let b = Hex.decode(r), b.count >= 64 else { return nil }
    let off = Int(b[28..<32].reduce(0) { $0 << 8 | Int($1) }); guard off + 32 <= b.count else { return nil }
    let n = Int(b[off+28..<off+32].reduce(0) { $0 << 8 | Int($1) }); var out: [(Bool, String)] = []; var p = off + 32
    for _ in 0..<n {
      guard p + 32 <= b.count else { return nil }
      let ro = Int(b[p+28..<p+32].reduce(0) { $0 << 8 | Int($1) }); p += 32; let base = off + 32 + ro
      guard base + 64 <= b.count else { return nil }
      let ok = b[base+31] != 0; let dOff = Int(b[base+32+28..<base+64].reduce(0) { $0 << 8 | Int($1) }); let dBase = base + dOff
      guard dBase + 32 <= b.count else { return nil }
      let dn = Int(b[dBase+28..<dBase+32].reduce(0) { $0 << 8 | Int($1) }); guard dBase + 32 + dn <= b.count else { return nil }
      out.append((ok, Hex.encode(Array(b[dBase+32..<dBase+32+dn]))))
    }
    return out
  }
  /// ownerAtIndex returns `bytes` (abi: offset, length, data); the seat is a 32-byte padded address owner.
  public static func seatFrom(ownerAtIndexResult r: String) -> String? {
    guard let b = Hex.decode(r), b.count >= 96, b[63] == 32 else { return nil }; let o = Array(b[64..<96]); guard o.prefix(12).allSatisfy({ $0 == 0 }) else { return nil }
    return Hex.encode(Array(o.suffix(20))) }
  /// trustOf returns (uint64 epoch, expiry, active, single, daily): the first word. Inline trusts (kinds 5/6) are never stored, so
  /// active is false for them by design; the seat itself reads only this epoch into their digest (KipurseKeySeatV2 l.123/143), and an
  /// untrust bumps it, so epoch equality is exactly the chain's own liveness test for an inline trust.
  public static func epochFrom(trustOfResult r: String) -> String? {
    guard let b = Hex.decode(r), b.count >= 32 else { return nil }; var v: UInt64 = 0; for x in b[24..<32] { v = v << 8 | UInt64(x) }
    return b[0..<24].allSatisfy({ $0 == 0 }) ? String(v) : nil }
  static func same(_ a: String, _ b: String) -> Bool { guard let x = word(a), let y = word(b) else { return false }; return x == y }
  /// A KeySet log on `seat` that set exactly (x, y).
  /// `epoch` (when given) must be the indexed KeySet epoch: the phone passes keyEpoch() - 1 so only the key IMMEDIATELY before the
  /// current one counts (a Face ID off/clear in between, or two changes, never carries old trusts across).
  public static func keySetMatches(_ logs: [[String: Any]], seat: String, x: String, y: String, epoch: UInt64? = nil) -> Bool {
    logs.contains { l in
      guard (l["address"] as? String)?.lowercased() == seat.lowercased(), let t = l["topics"] as? [String], t.first?.lowercased() == keySetTopic.lowercased(),
            epoch == nil || (t.count > 1 && word(t[1]) == BatchVerify.w(epoch!)),
            let d = Hex.decode((l["data"] as? String) ?? ""), d.count == 64, let wx = word(x), let wy = word(y) else { return false }
      return Array(d[0..<32]) == wx && Array(d[32..<64]) == wy }
  }
  /// P-256 signature (r, s) over a 32-byte digest under the public key (x, y).
  public static func p256Valid(digest: [UInt8], x: String, y: String, r: String, s: String) -> Bool {
    guard let wx = word(x), let wy = word(y), let rb = word(r), let sb = word(s), digest.count == 32,
          let pub = SecKeyCreateWithData(Data([4] + wx + wy) as CFData, [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary, nil) else { return false }
    func int(_ b: [UInt8]) -> [UInt8] { var v = Array(b.drop { $0 == 0 }); if v.isEmpty { v = [0] }; if v[0] & 0x80 != 0 { v = [0] + v }; return [0x02, UInt8(v.count)] + v }
    let body = int(rb) + int(sb); let der = [0x30, UInt8(body.count)] + body
    return SecKeyVerifySignature(pub, .ecdsaSignatureDigestX962SHA256, Data(digest) as CFData, Data(der) as CFData, nil)
  }
  public struct Chain {
    public var call: (_ to: String, _ data: String) async -> String?
    public var logs: (_ filter: [String: Any]) async -> [[String: Any]]?
    public init(call: @escaping (_ to: String, _ data: String) async -> String?, logs: @escaping (_ filter: [String: Any]) async -> [[String: Any]]?) { self.call = call; self.logs = logs }
    /// Two public nodes must agree on every read.
    public static let live = Chain(call: { to, d in await ChainRPC.ethCall(to, d, agreed: true) },
                                   logs: { f in await ChainRPC.agreedAny("eth_getLogs", [f], canon: ChainRPC.logsCanon) as? [[String: Any]] })
  }
  /// true only when: the seat on chain now holds THIS phone's key; the server's old key really was set on that seat (KeySet log at
  /// oldKeyBlock, with epoch = keyEpoch() - 1, i.e. the key right before this one) and differs from the new one; every kept trust's epoch on chain equals the listed epoch (so an untrusted shop cannot be
  /// brought back); and every old (r, s) verifies under the old key over the digest the phone rebuilt.
  public static func chainCheck(_ l: List, kept: [(Item, [UInt8])], wallet: String, trust: String, phoneX: [UInt8], phoneY: [UInt8], chain: Chain = .live) async -> Bool {
    guard !kept.isEmpty else { return true }
    guard let blk = l.oldKeyBlock, blk > 0, !l.oldX.isEmpty, !l.oldY.isEmpty, !(same(l.oldX, Hex.encode(phoneX)) && same(l.oldY, Hex.encode(phoneY))) else { return false }
    guard let o = await chain.call(wallet, ownerAtIndexData(1)), let seat = seatFrom(ownerAtIndexResult: o),
          let cx = await chain.call(seat, seatXData), let cy = await chain.call(seat, seatYData),
          same(cx, Hex.encode(phoneX)), same(cy, Hex.encode(phoneY)),
          let ke = await chain.call(seat, keyEpochData), let kw = word(ke), kw.prefix(24).allSatisfy({ $0 == 0 }) else { return false }
    let nowEpoch = kw.suffix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
    guard nowEpoch >= 2 else { return false }
    let hb = "0x" + String(blk, radix: 16)
    guard let lg = await chain.logs(["address": seat, "fromBlock": hb, "toBlock": hb, "topics": [keySetTopic]]), keySetMatches(lg, seat: seat, x: l.oldX, y: l.oldY, epoch: nowEpoch - 1) else { return false }
    // decision 287: Multicall3 batches of 100–200 trustOf; both nodes must agree (Chain.live uses agreed eth_call).
    for i in stride(from: 0, to: kept.count, by: multicallBatch) {
      let part = Array(kept[i..<min(i + multicallBatch, kept.count)])
      let calls: [(String, String)] = part.compactMap { it, _ in trustOfData(wallet: wallet, merchant: it.merchant).map { (trust, $0) } }
      guard calls.count == part.count, let data = aggregate3Data(calls), let raw = await chain.call(multicall3, data),
            let res = aggregate3Results(raw), res.count == part.count else { return false }
      for (j, (it, d)) in part.enumerated() {
        let (ok, rr) = res[j]; guard ok, let ep = epochFrom(trustOfResult: rr), ep == (it.epoch.isEmpty ? "0" : it.epoch),
              p256Valid(digest: d, x: l.oldX, y: l.oldY, r: it.oldR, s: it.oldS) else { return false }
      }
    }
    return true
  }

  // MARK: display
  public static func usdc(_ atomic: String) -> String { MoneyText.usdc(Int64(atomic) ?? 0) }
  public static func limits(_ it: Item, zh: Bool) -> String {
    zh ? "每笔最多 \(usdc(it.single))\n每天最多 \(usdc(it.daily))" : "Up to \(usdc(it.single)) each, \(usdc(it.daily)) a day"
  }
  public static func ends(_ it: Item, zh: Bool) -> String {
    guard let e = UInt64(it.expiry), e < UInt64.max else { return zh ? "不过期" : "No end date" }
    let f = DateFormatter(); f.locale = Locale(identifier: zh ? "zh_CN" : "en_US"); f.dateFormat = zh ? "yyyy年M月d日" : "MMM d, yyyy"
    let s = f.string(from: Date(timeIntervalSince1970: TimeInterval(e)))
    return zh ? "\(s) 到期" : "Ends \(s)"
  }
  public static func kindLine(_ it: Item, zh: Bool) -> String {
    it.kind == 5 ? (zh ? "这个商家发来的订单" : "Orders from this shop") : (zh ? "付给这个收款方" : "Payments to this payee")
  }
}
