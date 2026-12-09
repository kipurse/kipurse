// SPDX-License-Identifier: Apache-2.0
import XCTest
import Security
@testable import KipurseCore

/// decision 286 App 130: the SHARED fixture is written by the gateway test (test/kip-pqa-key-change.test.mjs, test-only keys) and read here.
/// The phone must rebuild exactly the digest the server lists (kind 6 + kind 5), refuse any changed field, and the NEW key's signatures
/// in the fixture (which the server accepted) must verify over the phone's own digest.
final class KIPPQAKeyChangeTests: XCTestCase {
  static func file(_ n: String) -> URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(n) }
  var fx: [String: Any] = [:]
  override func setUpWithError() throws {
    fx = try XCTUnwrap((try? JSONSerialization.jsonObject(with: Data(contentsOf: Self.file("kip-pqa-keychange-vectors.json.txt")))) as? [String: Any])
  }
  var now: Date { Date(timeIntervalSince1970: (fx["nowS"] as! NSNumber).doubleValue) }
  var wallet: String { fx["wallet"] as! String }
  var adapter: String { fx["adapter"] as! String }
  func items() -> [KeyChange.Item] { KeyChange.list(["items": fx["items"] as Any, "status": "awaiting_resign", "wallet": wallet, "adapter": adapter]).items }
  func digest(_ it: KeyChange.Item, wallet w: String? = nil, adapter a: String? = nil, serverAdapter sa: String? = nil) -> [UInt8]? {
    KeyChange.checkedDigest(it, wallet: w ?? wallet, adapter: a ?? adapter, serverWallet: wallet, serverAdapter: sa ?? adapter, now: now)
  }

  func testFixtureIsTheSuiteAdapterAndListParses() {
    XCTAssertEqual((fx["adapter"] as! String).lowercased(), KipurseV55.adapter.lowercased())
    XCTAssertEqual((fx["listAdapter"] as! String).lowercased(), KipurseV55.adapter.lowercased(), "server list carries the adapter")
    let L = KeyChange.list(["items": fx["items"] as Any, "status": "awaiting_resign", "skipped": [["reason": "epoch_moved"]]])
    XCTAssertEqual(L.items.map(\.kind).sorted(), [5, 6]); XCTAssertEqual(L.status, .awaiting_resign); XCTAssertEqual(L.skippedCount, 1)
    XCTAssertTrue(KeyChange.needsReconfirm(.awaiting_resign)); XCTAssertTrue(KeyChange.needsReconfirm(.resign_late)); XCTAssertFalse(KeyChange.needsReconfirm(.done))
  }

  func testPhoneRebuildsTheSameDigestsAsTheServer() throws {
    for it in items() {
      let d = try XCTUnwrap(digest(it), "kind \(it.kind) digest rebuilt on the phone")
      XCTAssertEqual(Hex.encode(d).lowercased(), it.phoneDigest.lowercased())
    }
    let k6 = try XCTUnwrap(items().first { $0.kind == 6 })
    XCTAssertEqual(k6.phoneDigest.lowercased(), (fx["phoneDigest"] as! String).lowercased(), "same vector as the server's kind-6 fixture")
  }

  func testAnyChangedFieldIsRefusedNothingIsSigned() throws {
    let k6 = try XCTUnwrap(items().first { $0.kind == 6 }), k5 = try XCTUnwrap(items().first { $0.kind == 5 })
    func with(_ it: KeyChange.Item, expiry: String? = nil, single: String? = nil, daily: String? = nil, payees: [String]? = nil, name: String? = nil, digest d: String? = nil, ownerIndex: String? = nil, kind: Int? = nil, signers: [String]? = nil) -> KeyChange.Item {
      KeyChange.Item(id: it.id, kind: kind ?? it.kind, name: name ?? it.name, merchant: it.merchant, payees: payees ?? it.payees, signers: signers ?? it.signers, single: single ?? it.single, daily: daily ?? it.daily,
                     expiry: expiry ?? it.expiry, deadline: it.deadline, nonce: it.nonce, epoch: it.epoch, ownerIndex: ownerIndex ?? it.ownerIndex, phoneDigest: d ?? it.phoneDigest)
    }
    let longer = String((UInt64(k6.expiry) ?? 0) + 86_400 * 30)
    XCTAssertNil(digest(with(k6, expiry: longer)), "a longer end date is never signed (no extend)")
    XCTAssertNil(digest(with(k5, expiry: String((UInt64(k5.expiry) ?? 0) + 86_400)))); XCTAssertNil(digest(with(k6, single: "2000000"))); XCTAssertNil(digest(with(k6, daily: "9000000")))
    XCTAssertNil(digest(with(k6, payees: ["0x000000000000000000000000000000000000dEaD"])))
    XCTAssertNil(digest(with(k6, name: "othershop")), "merchant must equal keccak(name)")
    XCTAssertNil(digest(with(k6, ownerIndex: "0")), "only phone-seat (index 1) signatures are re-confirmed")
    XCTAssertNil(digest(with(k6, kind: 4)), "kind 4 approvals are never re-signed")
    XCTAssertNil(digest(with(k5, signers: [])))
    XCTAssertNil(digest(with(k6, digest: "0x" + String(repeating: "ab", count: 32))), "server digest that the phone cannot rebuild")
    XCTAssertNil(digest(k6, wallet: "0x0000000000000000000000000000000000000B0b"), "another wallet")
    XCTAssertNil(digest(k6, adapter: KipurseV55S.adapter), "another suite's domain")
    XCTAssertNil(KeyChange.checkedDigest(k6, wallet: wallet, adapter: adapter, serverWallet: wallet, serverAdapter: adapter, now: Date(timeIntervalSince1970: (UInt64(k6.expiry).map(Double.init) ?? 0))), "ended trusts are not revived")
  }

  func testFixtureNewKeySignaturesVerifyOverThePhoneDigest() throws {
    let nk = fx["newKey"] as! [String: String]
    let pub = try XCTUnwrap(SecKeyCreateWithData(Data([4] + Hex.decode(nk["x"]!)! + Hex.decode(nk["y"]!)!) as CFData,
                                                 [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary, nil))
    let sigs = fx["itemSigs"] as! [[String: String]]
    for it in items() {
      let d = try XCTUnwrap(digest(it)); let s = try XCTUnwrap(sigs.first { $0["id"] == it.id })
      let der = Self.der(r: Hex.decode(s["r"]!)!, s: Hex.decode(s["s"]!)!)
      XCTAssertTrue(SecKeyVerifySignature(pub, .ecdsaSignatureDigestX962SHA256, Data(d) as CFData, Data(der) as CFData, nil), "new-key signature for \(it.kind)")
    }
    let body = KeyChange.resignBody(sigs: [(id: "k6:x", r: [1], s: [2])], dropped: ["k5:y"], changeId: "")
    XCTAssertEqual((body["sigs"] as? [[String: String]])?.first?["r"], "0x01"); XCTAssertEqual(body["dropped"] as? [String], ["k5:y"])
  }

  func testCopy() {
    XCTAssertEqual(KeyChange.message(.awaiting_resign, zh: true), "正在换手机钥匙，几分钟后会自动继续。")
    XCTAssertEqual(KeyChange.message(.resign_late, zh: true), "新手机还没重新确认信任。打开启付确认一次，之前的信任就会恢复。")
    XCTAssertEqual(KeyChange.message(.resign_late, zh: false), "The new phone has not re-confirmed your trusts yet. Open Kipurse and confirm once to bring them back.")
    XCTAssertEqual(KeyChange.title(2, zh: true), "重新确认 2 个信任"); XCTAssertEqual(KeyChange.title(1, zh: false), "Re-confirm 1 trust")
    for s in [KeyChange.intro(zh: true), KeyChange.intro(zh: false), KeyChange.holdingZH, KeyChange.lateZH] {
      XCTAssertFalse(s.contains("抗量子")); XCTAssertFalse(s.contains("每次用完就换")); XCTAssertFalse(s.contains("0x"))
    }
  }

  // Claude #163: the phone checks the chain itself
  func fakeChain(seatX: String, seatY: String, logX: String, logY: String, epoch: String = "0", keyEpoch: String = "0x2", seat: String = "0x00000000000000000000000000000000000005ea") -> KeyChange.Chain {
    func w(_ h: String) -> String { String(Hex.encode(KeyChange.word(h)!).dropFirst(2)) }
    let ownerBytes = "0x" + w("0x20") + w("0x20") + w(seat)
    return KeyChange.Chain(call: { to, d in
      if d.hasPrefix(BatchVerify.sel("ownerAtIndex(uint256)")) { return ownerBytes }
      if d == KeyChange.keyEpochData { return "0x" + w(keyEpoch) }
      if d == KeyChange.seatXData { return "0x" + w(seatX) }; if d == KeyChange.seatYData { return "0x" + w(seatY) }
      if d.hasPrefix(BatchVerify.sel("trustOf(address,bytes32)")) { return "0x" + w(epoch) + w("0x0") + w("0x0") + w("0x0") + w("0x0") }
      if to.lowercased() == KeyChange.multicall3.lowercased(), d.hasPrefix(BatchVerify.sel("aggregate3((address,bool,bytes)[])")) {
        return Self.encodeResults(Array(repeating: (true, "0x" + w(epoch) + w("0x0") + w("0x0") + w("0x0") + w("0x0")), count: Self.callCount(d)))
      }
      return nil
    }, logs: { f in [["address": seat, "topics": [KeyChange.keySetTopic, "0x" + w("0x1")], "data": "0x" + w(logX) + w(logY)]] })
  }
  func testChainCheckOnThePhone() async throws {
    let nk = fx["newKey"] as! [String: String], ok = fx["oldKey"] as! [String: String]
    var L = KeyChange.list(["items": fx["items"] as Any, "status": "awaiting_resign", "wallet": wallet, "adapter": adapter, "oldKey": ok, "oldKeyBlock": 123])
    XCTAssertEqual(L.oldKeyBlock, 123); XCTAssertFalse(L.items.contains { $0.oldR.isEmpty }, "server sends the old (r, s)")
    let kept = L.items.map { ($0, digest($0)!) }; let px = Hex.decode(nk["x"]!)!, py = Hex.decode(nk["y"]!)!
    for (it, d) in kept { XCTAssertTrue(KeyChange.p256Valid(digest: d, x: ok["x"]!, y: ok["y"]!, r: it.oldR, s: it.oldS), "old signature under the old key (kind \(it.kind))") }
    let good = fakeChain(seatX: nk["x"]!, seatY: nk["y"]!, logX: ok["x"]!, logY: ok["y"]!)
    var r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: good); XCTAssertTrue(r)
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: fakeChain(seatX: nk["x"]!, seatY: nk["y"]!, logX: ok["x"]!, logY: ok["y"]!, epoch: "1"))
    XCTAssertFalse(r, "untrusted on chain (epoch moved): never brought back")
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: fakeChain(seatX: nk["x"]!, seatY: nk["y"]!, logX: nk["x"]!, logY: nk["y"]!))
    XCTAssertFalse(r, "the claimed old key was never set on the seat")
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: fakeChain(seatX: ok["x"]!, seatY: ok["y"]!, logX: ok["x"]!, logY: ok["y"]!))
    XCTAssertFalse(r, "the seat does not hold this phone's key")
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: KeyChange.Chain(call: { _, _ in nil }, logs: { _ in nil }))
    XCTAssertFalse(r, "chain unreadable -> nothing signed")
    let bad = kept.map { (KeyChange.Item(id: $0.0.id, kind: $0.0.kind, name: $0.0.name, merchant: $0.0.merchant, payees: $0.0.payees, signers: $0.0.signers, single: $0.0.single, daily: $0.0.daily, expiry: $0.0.expiry, deadline: $0.0.deadline, nonce: $0.0.nonce, epoch: $0.0.epoch, ownerIndex: $0.0.ownerIndex, phoneDigest: $0.0.phoneDigest, oldR: $0.0.oldR, oldS: "0x" + String(repeating: "11", count: 32)), $0.1) }
    r = await KeyChange.chainCheck(L, kept: bad, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: good); XCTAssertFalse(r, "server-made old signature")
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: fakeChain(seatX: nk["x"]!, seatY: nk["y"]!, logX: ok["x"]!, logY: ok["y"]!, keyEpoch: "0x3"))
    XCTAssertFalse(r, "old key is not the one right before this key (Face ID off or another change in between) -> nothing carried")
    L.oldKeyBlock = nil; r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: good); XCTAssertFalse(r, "no KeySet block -> not signed")
    XCTAssertEqual(KeyChange.epochFrom(trustOfResult: "0x" + String(repeating: "0", count: 63) + "7" + String(repeating: "0", count: 256)), "7")
    XCTAssertEqual(KeyChange.cardLine(.awaiting_resign, n: 2, zh: true), "你换了手机，点这里重新确认 2 个信任")
    XCTAssertEqual(KeyChange.cardLine(.resign_late, n: 2, zh: false), "You moved to a new phone. Tap here to re-confirm 2 trusts")
    // the card speaks to the owner, not the AI line
    for s in [KeyChange.Status.awaiting_resign, .resign_late] { for zh in [true, false] {
      XCTAssertNotEqual(KeyChange.cardLine(s, n: 2, zh: zh), KeyChange.message(.awaiting_resign, zh: zh)) } }
  }
  /// Claude #163 confirm: screen 07 is only the old-phone begin timeout, never plan B.
  func testScreen07OnlyOnBeginTimeout() {
    for s in [KeyChange.Status.none, .changing, .awaiting_resign, .resign_late, .done, .cancelled] {
      XCTAssertFalse(KeyChange.showsNotCompleted(s), "\(s)")
      for zh in [true, false] { for t in [KeyChange.cardLine(s, n: 1, zh: zh), KeyChange.cardDetail(s, zh: zh), KeyChange.message(s, zh: zh)].compactMap({ $0 }) {
        XCTAssertFalse(t.contains(KeyChange.notCompletedZH) || t.contains(KeyChange.notCompletedEN) || t.contains("换钥匙没完成"), "\(s): \(t)") } }
    }
    XCTAssertTrue(KeyChange.showsNotCompleted(.not_completed)); XCTAssertEqual(KeyChange.message(.not_completed, zh: true), "换钥匙没完成，已继续用原来的钥匙。")
    XCTAssertFalse(KeyChange.needsReconfirm(.not_completed))
  }

  static func der(r: [UInt8], s: [UInt8]) -> [UInt8] {
    func int(_ b: [UInt8]) -> [UInt8] { var v = Array(b.drop { $0 == 0 }); if v.isEmpty { v = [0] }; if v[0] & 0x80 != 0 { v = [0] + v }; return [0x02, UInt8(v.count)] + v }
    let body = int(r) + int(s); return [0x30, UInt8(body.count)] + body
  }
  // decision 287 helpers: count the calls in aggregate3 calldata; encode a Multicall3 Result[] (bool, bytes)[]
  static func callCount(_ d: String) -> Int { guard let b = Hex.decode(d), b.count >= 68 else { return 0 }; return b[36..<68].reduce(0) { $0 << 8 | Int($1) } }
  static func encodeResults(_ rs: [(Bool, String)]) -> String {
    func w(_ v: Int) -> [UInt8] { BatchVerify.w(UInt64(v)) }
    var heads: [UInt8] = [], tails: [UInt8] = []; let base = rs.count * 32
    for (ok, h) in rs { let d = Hex.decode(h) ?? []; heads += w(base + tails.count)
      // t1587 (decision 299): split into sub-expressions; the one-line sum made the CI compiler give up (type-check time limit). Same bytes.
      let flag: [UInt8] = [UInt8](repeating: 0, count: 31) + [ok ? 1 : 0]
      let padLen: Int = (32 - d.count % 32) % 32
      let pad: [UInt8] = [UInt8](repeating: 0, count: padLen)
      var item: [UInt8] = flag
      item += w(64); item += w(d.count); item += d; item += pad
      tails += item }
    return Hex.encode(w(32) + w(rs.count) + heads + tails)
  }

  /// decision 287: Multicall3 calldata is byte-identical to viem encodeFunctionData; the decoder reads viem encodeAbiParameters output.
  func testMulticall3MatchesViem() {
    let calls = [(target: "0x0000000000000000000000000000000000000abc", data: "0x12345678"), (target: "0x0000000000000000000000000000000000000def", data: "0x" + String(repeating: "11", count: 68))]
    XCTAssertEqual(KeyChange.aggregate3Data(calls)?.lowercased(), "0x82ad56cb00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000e00000000000000000000000000000000000000000000000000000000000000abc00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000412345678000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000def000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000")
    XCTAssertEqual(Self.callCount("0x82ad56cb00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000e00000000000000000000000000000000000000000000000000000000000000abc00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000412345678000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000def000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000"), 2)
    let r = KeyChange.aggregate3Results("0x00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000001400000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000070000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000")
    XCTAssertEqual(r?.count, 2); XCTAssertEqual(r?[0].0, true); XCTAssertEqual(KeyChange.epochFrom(trustOfResult: r?[0].1 ?? ""), "7"); XCTAssertEqual(r?[1].0, false)
    XCTAssertEqual(Self.encodeResults([(true, "0x" + String(repeating: "00", count: 31) + "07" + String(repeating: "00", count: 128)), (false, "0x")]).lowercased(), "0x00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000001400000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000070000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000")
    XCTAssertNil(KeyChange.aggregate3Results("0x1234"), "truncated result -> nil")
  }
  /// decision 287: pages + total + too_many read truthfully; no cap of 64 on the phone.
  func testListParsesTotalOverLimitNoCap() {
    let its: [[String: Any]] = (0..<500).map { n in ["id": "k6:\(n)", "kind": 6, "name": "s\(n)", "payees": ["0xabc"], "signers": [String](), "merchant": "0x00"] }
    let L = KeyChange.list(["items": its, "total": 2000, "skipped": [["reason": "too_many"], ["reason": "expired"]], "skippedByReason": ["too_many": 1, "expired": 1],
                            "skippedCount": 2, "changeId": "0xc1", "listId": "0xl1", "status": "awaiting_resign"])
    XCTAssertEqual(L.items.count, 500, "no 64 cap"); XCTAssertEqual(L.total, 2000); XCTAssertEqual(L.overLimit, 1); XCTAssertEqual(L.skippedCount, 1); XCTAssertEqual(L.changeId, "0xc1"); XCTAssertEqual(L.listId, "0xl1")
    XCTAssertEqual(KeyChange.overLimitLine(1, zh: true), "另有 1 个超出上限，没有带过来。"); XCTAssertEqual(KeyChange.overLimitLine(3, zh: false), "3 more are over the limit and were not carried over.")
    XCTAssertEqual(KeyChange.pageSize, 200); XCTAssertEqual(KeyChange.hardCap, 2000); XCTAssertTrue((100...200).contains(KeyChange.multicallBatch))
    XCTAssertTrue(KeyChange.selectNoneConfirm(zh: true).contains("一个都不保留"))
  }
  /// decision 287: batches of 100, drops on the first one only, every signature exactly once; select none still sends one batch; search / sort.
  func testBatchesSearchSort() {
    let sigs = (0..<250).map { (id: "k6:\($0)", r: [UInt8](repeating: 1, count: 32), s: [UInt8](repeating: 2, count: 32)) }
    let b = KeyChange.batches(sigs: sigs, dropped: ["x", "y"], size: 100)
    XCTAssertEqual(b.map { $0.sigs.count }, [100, 100, 50]); XCTAssertEqual(b[0].dropped, ["x", "y"]); XCTAssertTrue(b[1].dropped.isEmpty && b[2].dropped.isEmpty)
    XCTAssertEqual(Set(b.flatMap { $0.sigs.map(\.id) }).count, 250)
    XCTAssertEqual(KeyChange.batches(sigs: [], dropped: ["all"], size: 100).count, 1, "select none still sends one batch with the drops")
    let body = KeyChange.resignBody(sigs: b[0].sigs, dropped: b[0].dropped, changeId: "0xc1"); XCTAssertEqual(body["changeId"] as? String, "0xc1"); XCTAssertEqual(body["final"] as? Bool, false)
    func it(_ n: String, _ e: String, _ s: String, _ p: String) -> KeyChange.Item { KeyChange.Item(id: n, kind: 6, name: n, merchant: "0x", payees: [p], signers: [], single: s, daily: "1", expiry: e, deadline: e, nonce: "0x", epoch: "0", ownerIndex: "1", phoneDigest: "0x") }
    let xs = [it("beta", "300", "5", "0xaaa1"), it("alpha", "200", "9", "0xbbb2"), it("gamma", "100", "1", "0xccc3")]
    XCTAssertEqual(KeyChange.filterSort(xs, query: "", by: "name").map(\.name), ["alpha", "beta", "gamma"])
    XCTAssertEqual(KeyChange.filterSort(xs, query: "", by: "expiry").map(\.name), ["gamma", "alpha", "beta"])
    XCTAssertEqual(KeyChange.filterSort(xs, query: "", by: "limit").map(\.name), ["alpha", "beta", "gamma"])
    XCTAssertEqual(KeyChange.filterSort(xs, query: "BBB", by: "name").map(\.name), ["alpha"], "search by address, case-insensitive")
    XCTAssertEqual(KeyChange.filterSort(xs, query: "zzz", by: "name").count, 0)
  }
  /// decision 287: 450 kept -> 3 Multicall3 reads (150 each); one bad epoch, a failed sub-call, or a wrong result count refuses everything.
  func testChainCheckUsesMulticallBatchesAndRefusesAnyMismatch() async throws {
    let nk = fx["newKey"] as! [String: String], ok = fx["oldKey"] as! [String: String]
    let L = KeyChange.list(["items": fx["items"] as Any, "status": "awaiting_resign", "wallet": wallet, "adapter": adapter, "oldKey": ok, "oldKeyBlock": 123])
    let base = L.items.map { ($0, digest($0)!) }; var kept: [(KeyChange.Item, [UInt8])] = []; while kept.count < 450 { kept += base }; kept = Array(kept.prefix(450))
    let px = Hex.decode(nk["x"]!)!, py = Hex.decode(nk["y"]!)!
    let good = fakeChain(seatX: nk["x"]!, seatY: nk["y"]!, logX: ok["x"]!, logY: ok["y"]!)
    final class N: @unchecked Sendable { var n = 0 }; let mc = N()
    let counting = KeyChange.Chain(call: { to, d in if to.lowercased() == KeyChange.multicall3.lowercased() { mc.n += 1 }; return await good.call(to, d) }, logs: good.logs)
    var r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: counting)
    XCTAssertTrue(r); XCTAssertEqual(mc.n, 3, "450 trustOf reads in 3 Multicall3 calls")
    func w(_ h: String) -> String { String(Hex.encode(KeyChange.word(h)!).dropFirst(2)) }
    let oneBad = KeyChange.Chain(call: { to, d in
      if to.lowercased() == KeyChange.multicall3.lowercased() { let n = Self.callCount(d)
        var rs = Array(repeating: (true, "0x" + w("0x0") + w("0x0") + w("0x0") + w("0x0") + w("0x0")), count: n); rs[n - 1] = (true, "0x" + w("0x1") + w("0x0") + w("0x0") + w("0x0") + w("0x0"))
        return Self.encodeResults(rs) }
      return await good.call(to, d) }, logs: good.logs)
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: oneBad); XCTAssertFalse(r, "one changed item in a batch -> nothing signed")
    let failed = KeyChange.Chain(call: { to, d in if to.lowercased() == KeyChange.multicall3.lowercased() { return Self.encodeResults(Array(repeating: (false, "0x"), count: Self.callCount(d))) }; return await good.call(to, d) }, logs: good.logs)
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: failed); XCTAssertFalse(r, "a failed read inside the multicall -> nothing signed")
    let short = KeyChange.Chain(call: { to, d in if to.lowercased() == KeyChange.multicall3.lowercased() { return Self.encodeResults([]) }; return await good.call(to, d) }, logs: good.logs)
    r = await KeyChange.chainCheck(L, kept: kept, wallet: wallet, trust: KipurseV55.trust, phoneX: px, phoneY: py, chain: short); XCTAssertFalse(r, "wrong result count -> nothing signed")
  }
  /// t1577c (Claude #170): the done text says what did not come along.
  func testDoneTextSaysNotCarried() {
    XCTAssertEqual(KeyChange.notCarriedLine(10, zh: true), "另有 10 个没确认，没有带过来。")
    let t = KeyChange.doneText(kept: 20, dropped: 0, notCarried: 10, overLimit: 1, zh: true)
    XCTAssertTrue(t.contains("另有 10 个没确认，没有带过来。") && t.contains("另有 1 个超出上限，没有带过来。"), t)
    XCTAssertEqual(KeyChange.doneText(kept: 2, dropped: 0, notCarried: 0, overLimit: 0, zh: false), KeyChange.done(kept: 2, dropped: 0, zh: false))
    XCTAssertTrue(KeyChange.doneText(kept: 1, dropped: 0, notCarried: 1, overLimit: 0, zh: false).contains("1 more was not confirmed"))
  }
}
