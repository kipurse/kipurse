// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1520 r2 (Claude #96 TODO): the phone byte-checks the MIGRATION and RESERVE TOP-UP batches exactly like the Apple Pay opening batch, before their page can be sent.
/// Fixture = the REAL gw prepareOpening('migrate') (relay not yet an owner / already an owner) and prepareReserveTopUp (balance / wallet), handoff/run/t1520/v14/openbatches-fixture.json.
final class OpeningBatchesV56Tests: XCTestCase {
  override func tearDown() { OpeningV56.enabled = false; OpeningV56.relay = nil; OpeningV56.opsFactory = nil }
  static let fixture = #"""
{"base":"0xB1B1B1B1b1B1b1b1b1B1B1B1B1b1b1B1b1b1B1B1","wallet":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","ops":"0x0A0A0a0a0a0a0a0A0a0a0A0a0A0A0A0a0a0a0a0a","relay":"0x2121212121212121212121212121212121212121","opsFactory":"0xf1f1f1F1f1f1F1F1f1F1f1F1F1F1F1f1F1f1f1F1","migrateAddOwner":{"ok":true,"wallet":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","ops":"0x0A0A0a0a0a0a0a0A0a0a0A0a0A0A0A0a0a0a0a0a","calls":[{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e880000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000240f0f3f24000000000000000000000000212121212121212121212121212121212121212100000000000000000000000000000000000000000000000000000000"},{"to":"0xf1f1f1F1f1f1F1F1f1F1f1F1F1F1F1f1F1f1f1F1","value":"0x0","data":"0x9ed93318000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f60000000000000000000000002121212121212121212121212121212121212121000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044d1ec9f14000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88000000000000000000000000b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b100000000000000000000000000000000000000000000000000000000"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000000186a000000000000000000000000000000000000000000000000000000000"}],"send":{"chainId":8453,"from":"0xB1B1B1B1b1B1b1b1b1B1B1B1B1b1b1B1b1b1B1B1","atomicRequired":true,"calls":[{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e880000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000240f0f3f24000000000000000000000000212121212121212121212121212121212121212100000000000000000000000000000000000000000000000000000000"},{"to":"0xf1f1f1F1f1f1F1F1f1F1f1F1F1F1F1f1F1f1f1F1","value":"0x0","data":"0x9ed93318000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f60000000000000000000000002121212121212121212121212121212121212121000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044d1ec9f14000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88000000000000000000000000b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b100000000000000000000000000000000000000000000000000000000"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000000186a000000000000000000000000000000000000000000000000000000000"}]},"path":"migrate"},"migrateNoAdd":{"ok":true,"wallet":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","ops":"0x0A0A0a0a0a0a0a0A0a0a0A0a0A0A0A0a0a0a0a0a","calls":[{"to":"0xf1f1f1F1f1f1F1F1f1F1f1F1F1F1F1f1F1f1f1F1","value":"0x0","data":"0x9ed93318000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f60000000000000000000000002121212121212121212121212121212121212121000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044d1ec9f14000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88000000000000000000000000b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b100000000000000000000000000000000000000000000000000000000"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000000186a000000000000000000000000000000000000000000000000000000000"}],"send":{"chainId":8453,"from":"0xB1B1B1B1b1B1b1b1b1B1B1B1B1b1b1B1b1b1B1B1","atomicRequired":true,"calls":[{"to":"0xf1f1f1F1f1f1F1F1f1F1f1F1F1F1F1f1F1f1f1F1","value":"0x0","data":"0x9ed93318000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f60000000000000000000000002121212121212121212121212121212121212121000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044d1ec9f14000000000000000000000000876952c9cf05acbfcbcda19d27539eca748c0e88000000000000000000000000b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b100000000000000000000000000000000000000000000000000000000"},{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000000186a000000000000000000000000000000000000000000000000000000000"}]},"path":"migrate"},"topupBalance":{"ok":true,"wallet":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","ops":"0x0A0A0a0a0a0a0a0A0a0a0A0a0A0A0A0a0a0a0a0a","calls":[{"to":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","value":"0x0","data":"0xa9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000002625a0"}],"send":{"chainId":8453,"from":"0xB1B1B1B1b1B1b1b1b1B1B1B1B1b1b1B1b1b1B1B1","atomicRequired":true,"calls":[{"to":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","value":"0x0","data":"0xa9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000002625a0"}]},"amount":"2500000","source":"balance"},"topupWallet":{"ok":true,"wallet":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","ops":"0x0A0A0a0a0a0a0a0A0a0a0A0a0A0A0A0a0a0a0a0a","calls":[{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000002625a000000000000000000000000000000000000000000000000000000000"}],"send":{"chainId":8453,"from":"0xB1B1B1B1b1B1b1b1b1B1B1B1B1b1b1B1b1b1B1B1","atomicRequired":true,"calls":[{"to":"0x876952c9cf05aCbfcBCDA19d27539eCa748C0E88","value":"0x0","data":"0xb61d27f6000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000000a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a00000000000000000000000000000000000000000000000000000000002625a000000000000000000000000000000000000000000000000000000000"}]},"amount":"2500000","source":"wallet"}}
"""#
  var fx: [String: Any] { try! JSONSerialization.jsonObject(with: Data(Self.fixture.utf8)) as! [String: Any] }
  var base: String { fx["base"] as! String }; var wallet: String { fx["wallet"] as! String }; var ops: String { fx["ops"] as! String }
  var relay: String { fx["relay"] as! String }; var opsFactory: String { fx["opsFactory"] as! String }
  func calls(_ k: String) -> [[String: Any]] { ((fx[k] as! [String: Any])["send"] as! [String: Any])["calls"] as! [[String: Any]] }
  func canon(_ c: [[String: Any]]) -> String? { BatchVerify.canonical(chainId: 8453, from: base, calls: c) }
  func answer(_ k: String, _ edit: (inout [String: Any]) -> Void = { _ in }) -> [String: Any] {
    var j = fx[k] as! [String: Any]; j["id"] = String(repeating: "ab", count: 16); j["url"] = "https://" + SignHost.apiHost + "/owner/open?id=" + String(repeating: "ab", count: 16); edit(&j); return j }
  func sendEdit(_ k: String, _ f: @escaping (inout [String: Any]) -> Void) -> [String: Any] { answer(k) { var s = $0["send"] as! [String: Any]; f(&s); $0["send"] = s } }

  func testExpectedBatchesEqualGatewayBytes() {
    XCTAssertEqual(canon(OpeningV56.expectedMigrationCalls(base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, relayIsOwner: false)!), canon(calls("migrateAddOwner")))
    XCTAssertEqual(canon(OpeningV56.expectedMigrationCalls(base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, relayIsOwner: true)!), canon(calls("migrateNoAdd")))
    XCTAssertEqual(calls("migrateAddOwner").count, 4); XCTAssertEqual(calls("migrateNoAdd").count, 3)
    XCTAssertEqual(canon(OpeningV56.expectedTopUpCalls(wallet: wallet, ops: ops, amount: 2_500_000, fromWallet: false)!), canon(calls("topupBalance")))
    XCTAssertEqual(canon(OpeningV56.expectedTopUpCalls(wallet: wallet, ops: ops, amount: 2_500_000, fromWallet: true)!), canon(calls("topupWallet")))
    XCTAssertNil(OpeningV56.migrationProblem(start: answer("migrateAddOwner"), base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, relayIsOwner: false))
    XCTAssertNil(OpeningV56.migrationProblem(start: answer("migrateNoAdd"), base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, relayIsOwner: true))
    XCTAssertNil(OpeningV56.topUpProblem(start: answer("topupBalance"), base: base, wallet: wallet, ops: ops, amount: 2_500_000, fromWallet: false))
    XCTAssertNil(OpeningV56.topUpProblem(start: answer("topupWallet"), base: base, wallet: wallet, ops: ops, amount: 2_500_000, fromWallet: true))
  }
  func testTopUpLimits() {
    XCTAssertNil(OpeningV56.expectedTopUpCalls(wallet: wallet, ops: ops, amount: 0, fromWallet: false))
    XCTAssertNil(OpeningV56.expectedTopUpCalls(wallet: wallet, ops: ops, amount: OpeningV56.maxTopUp + 1, fromWallet: true))
    XCTAssertNotNil(OpeningV56.expectedTopUpCalls(wallet: wallet, ops: ops, amount: OpeningV56.maxTopUp, fromWallet: true))
    XCTAssertEqual(OpeningV56.maxTopUp, 50_000_000)
  }
  /// every deviation, for every call of every batch: another target, another value, one flipped data nibble, a dropped / added / swapped call, wrong sender, not atomic, wrong chain
  func testAnyDeviationIsRefusedForMigrationAndTopUp() {
    func mig(_ j: [String: Any], owner: Bool = false) -> String? { OpeningV56.migrationProblem(start: j, base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, relayIsOwner: owner) }
    func top(_ j: [String: Any], w: Bool = false) -> String? { OpeningV56.topUpProblem(start: j, base: base, wallet: wallet, ops: ops, amount: 2_500_000, fromWallet: w) }
    let cases: [(String, ([String: Any]) -> String?)] = [("migrateAddOwner", { mig($0) }), ("migrateNoAdd", { mig($0, owner: true) }), ("topupBalance", { top($0) }), ("topupWallet", { top($0, w: true) })]
    for (k, p) in cases {
      XCTAssertNil(p(answer(k)), k)
      XCTAssertNotNil(p(answer(k) { $0["ok"] = false }), k)
      XCTAssertNotNil(p(answer(k) { $0["wallet"] = "0x" + String(repeating: "22", count: 20) }), k)
      XCTAssertNotNil(p(answer(k) { $0["ops"] = "0x" + String(repeating: "22", count: 20) }), k)
      XCTAssertNotNil(p(sendEdit(k) { $0["from"] = "0x" + String(repeating: "22", count: 20) }), k)
      XCTAssertNotNil(p(sendEdit(k) { $0["atomicRequired"] = false }), k)
      XCTAssertNotNil(p(sendEdit(k) { $0["chainId"] = 1 }), k)
      XCTAssertNotNil(p(sendEdit(k) { var c = $0["calls"] as! [[String: Any]]; c.append(c[0]); $0["calls"] = c }), k)
      XCTAssertNotNil(p(sendEdit(k) { var c = $0["calls"] as! [[String: Any]]; c.removeLast(); $0["calls"] = c }), k)
      let n = calls(k).count
      if n > 1 { XCTAssertNotNil(p(sendEdit(k) { var c = $0["calls"] as! [[String: Any]]; c.swapAt(0, 1); $0["calls"] = c }), k) }
      for i in 0..<n {
        XCTAssertNotNil(p(sendEdit(k) { var c = $0["calls"] as! [[String: Any]]; c[i]["to"] = "0x" + String(repeating: "33", count: 20); $0["calls"] = c }), "\(k) \(i) to")
        XCTAssertNotNil(p(sendEdit(k) { var c = $0["calls"] as! [[String: Any]]; c[i]["value"] = "0x1"; $0["calls"] = c }), "\(k) \(i) value")
        XCTAssertNotNil(p(sendEdit(k) { var c = $0["calls"] as! [[String: Any]]; var d = c[i]["data"] as! String; let l = d.removeLast(); d += (l == "0" ? "1" : "0"); c[i]["data"] = d; $0["calls"] = c }), "\(k) \(i) data")
      }
      XCTAssertNotNil(p(answer(k) { var c = $0["calls"] as! [[String: Any]]; c[0]["data"] = "0x"; $0["calls"] = c }), "\(k): top-level calls must match too")
    }
    // the wrong flavour of the same batch is refused: relay already an owner vs not, wrong source, wrong amount
    XCTAssertNotNil(mig(answer("migrateAddOwner"), owner: true)); XCTAssertNotNil(mig(answer("migrateNoAdd"), owner: false))
    XCTAssertNotNil(top(answer("topupBalance"), w: true)); XCTAssertNotNil(top(answer("topupWallet"), w: false))
    XCTAssertNotNil(top(answer("topupBalance") { $0["amount"] = "2500001" })); XCTAssertNotNil(top(answer("topupBalance") { $0["source"] = "wallet" }))
    XCTAssertNotNil(OpeningV56.topUpProblem(start: answer("topupBalance"), base: base, wallet: wallet, ops: ops, amount: 2_500_001, fromWallet: false), "the phone asked for another amount")
  }

  // MARK: prepare()
  struct Chain { var home: String; var baseOwner = true; var relayOwner = false; var ops: String }
  func reads(_ c: Chain, asked: ((String) -> Void)? = nil) -> (String, String) async -> String? {
    let pad = "0x" + String(repeating: "0", count: 24), word = { (a: String) in pad + a.dropFirst(2).lowercased() }, one = "0x" + String(repeating: "0", count: 63) + "1", zero = "0x" + String(repeating: "0", count: 64)
    let base = self.base, relay = self.relay
    return { to, d in asked?(d)
      if d.hasPrefix(BatchVerify.sel("opsAccountOf(address)")) { return word(c.ops) }
      if d.hasPrefix(BatchVerify.sel("home(address)")) { return word(c.home) }
      if d.hasPrefix(BatchVerify.sel("isOwnerAddress(address)")) { let a = "0x" + d.suffix(40).lowercased(); return a == base.lowercased() ? (c.baseOwner ? one : zero) : a == relay.lowercased() ? (c.relayOwner ? one : zero) : zero }
      return nil } }
  var zeroAddr: String { "0x" + String(repeating: "0", count: 40) }
  func run(_ batch: OpeningV56.Batch, _ c: Chain, _ ans: (Int, [String: Any])?, posted: (([String: Any]) -> Void)? = nil) async -> OpeningV56.Prepared {
    OpeningV56.enabled = true; OpeningV56.relay = relay; OpeningV56.opsFactory = opsFactory
    return await OpeningV56.prepare(batch: batch, base: base, wallet: wallet, serverHost: nil, post: { b in posted?(b); return ans }, read: reads(c)) }
  func yes(_ b: Bool, _ m: String = "", line: UInt = #line) { XCTAssertTrue(b, m, line: line) }
  func isFailed(_ p: OpeningV56.Prepared) -> Bool { if case .failed = p { return true }; return false }

  func testMigrationPrepare() async {
    var body: [String: Any] = [:]
    guard case .ready(let r) = await run(.migrate, Chain(home: zeroAddr, ops: ops), (200, answer("migrateAddOwner")), posted: { body = $0 }) else { return XCTFail("migration not ready") }
    XCTAssertEqual(body["path"] as? String, "migrate"); XCTAssertTrue(r.url.absoluteString.contains(BatchVerify.commitment(chainId: 8453, from: base, calls: calls("migrateAddOwner"))!))
    guard case .ready = await run(.migrate, Chain(home: zeroAddr, relayOwner: true, ops: ops), (200, answer("migrateNoAdd"))) else { return XCTFail("migration (relay already owner) not ready") }
    var asked = false
    let post: ([String: Any]) -> Void = { _ in asked = true }
    yes(isFailed(await run(.migrate, Chain(home: base, ops: ops), (200, answer("migrateAddOwner")), posted: post))); XCTAssertFalse(asked, "already bound: the server is not even asked")
    yes(isFailed(await run(.migrate, Chain(home: zeroAddr, baseOwner: false, ops: ops), (200, answer("migrateAddOwner")), posted: post))); XCTAssertFalse(asked, "this Coinbase account does not own the wallet")
    yes(isFailed(await run(.migrate, Chain(home: zeroAddr, relayOwner: true, ops: ops), (200, answer("migrateAddOwner")))), "server added an owner call the phone did not expect")
    yes(isFailed(await run(.migrate, Chain(home: zeroAddr, relayOwner: false, ops: ops), (200, answer("migrateNoAdd")))), "server left the owner call out")
    if case .needsVerify = await run(.migrate, Chain(home: zeroAddr, ops: ops), (403, ["error": "not_verified"])) {} else { XCTFail("not verified") }
    yes(isFailed(await run(.migrate, Chain(home: zeroAddr, ops: zeroAddr), (200, answer("migrateAddOwner")))))
  }
  func testReserveTopUpPrepare() async {
    var body: [String: Any] = [:]
    guard case .ready(let r) = await run(.reserveTopUp(amount: 2_500_000, fromWallet: false), Chain(home: base, ops: ops), (200, answer("topupBalance")), posted: { body = $0 }) else { return XCTFail("top-up not ready") }
    XCTAssertEqual(body["kind"] as? String, "topup"); XCTAssertEqual(body["amount"] as? String, "2500000"); XCTAssertEqual(body["source"] as? String, "balance")
    XCTAssertTrue(r.url.absoluteString.contains(BatchVerify.commitment(chainId: 8453, from: base, calls: calls("topupBalance"))!))
    guard case .ready = await run(.reserveTopUp(amount: 2_500_000, fromWallet: true), Chain(home: base, ops: ops), (200, answer("topupWallet"))) else { return XCTFail("wallet top-up not ready") }
    var asked = false
    let post: ([String: Any]) -> Void = { _ in asked = true }
    yes(isFailed(await run(.reserveTopUp(amount: 2_500_000, fromWallet: false), Chain(home: zeroAddr, ops: ops), (200, answer("topupBalance")), posted: post))); XCTAssertFalse(asked, "wallet not opened")
    yes(isFailed(await run(.reserveTopUp(amount: 2_500_000, fromWallet: false), Chain(home: "0x" + String(repeating: "44", count: 20), ops: ops), (200, answer("topupBalance")), posted: post))); XCTAssertFalse(asked, "home is another account")
    for amt in [UInt64(0), OpeningV56.maxTopUp + 1] { yes(isFailed(await run(.reserveTopUp(amount: amt, fromWallet: false), Chain(home: base, ops: ops), (200, answer("topupBalance")), posted: post))); XCTAssertFalse(asked) }
    yes(isFailed(await run(.reserveTopUp(amount: 2_500_000, fromWallet: false), Chain(home: base, ops: ops), (200, answer("topupWallet")))), "server answered the other source")
    yes(isFailed(await run(.reserveTopUp(amount: 2_000_000, fromWallet: false), Chain(home: base, ops: ops), (200, answer("topupBalance")))), "server answered another amount")
    OpeningV56.enabled = false
    yes(isFailed(await OpeningV56.prepare(batch: .migrate, base: base, wallet: wallet, serverHost: nil, post: { _ in asked = true; return nil }, read: reads(Chain(home: zeroAddr, ops: ops)))), "disabled")
  }
  /// Only the Apple Pay row can open anything today: no App code asks for the migration or top-up batch yet (their trigger needs the owner's OK).
  // t1520 r3 (Claude #98): relayIsOwner is the PHONE's own chain read (two agreeing nodes); a failed / disagreeing / malformed read refuses, and a server field is never used.
  func testRelayIsOwnerComesOnlyFromThePhonesOwnAgreedRead() async {
    var asked = false; let post: ([String: Any]) -> Void = { _ in asked = true }
    OpeningV56.enabled = true; OpeningV56.relay = relay; OpeningV56.opsFactory = opsFactory
    let good = reads(Chain(home: zeroAddr, relayOwner: false, ops: ops))
    func mig(_ read: @escaping (String, String) async -> String?, _ ans: [String: Any]) async -> OpeningV56.Prepared {
      await OpeningV56.prepare(batch: .migrate, base: base, wallet: wallet, serverHost: nil, post: { b in post(b); return (200, ans) }, read: read) }
    let isOwnerSel = BatchVerify.sel("isOwnerAddress(address)"), relayWord = relay.dropFirst(2).lowercased()
    let one = "0x" + String(repeating: "0", count: 63) + "1"
    // the relay-owner read fails (nodes disagree / unreachable => nil): refused, the server is not even asked
    yes(isFailed(await mig({ to, d in (d.hasPrefix(isOwnerSel) && d.hasSuffix(relayWord)) ? nil : await good(to, d) }, answer("migrateNoAdd"))), "relay-owner read failed")
    XCTAssertFalse(asked, "a failed read never reaches the server")
    // malformed answers (short, empty) are refusals too, not "false"
    for bad in ["0x", "0x01", "0x" + String(repeating: "0", count: 62)] {
      yes(isFailed(await mig({ to, d in (d.hasPrefix(isOwnerSel) && d.hasSuffix(relayWord)) ? bad : await good(to, d) }, answer("migrateNoAdd"))), bad)
    }
    // the base-owner read failing is a refusal as well
    yes(isFailed(await mig({ to, d in (d.hasPrefix(isOwnerSel) && !d.hasSuffix(relayWord)) ? nil : await good(to, d) }, answer("migrateNoAdd"))), "base-owner read failed")
    XCTAssertFalse(asked)
    // a server that claims the relay is (not) an owner changes nothing: the phone's read decides
    var lie = answer("migrateAddOwner"); lie["relayIsOwner"] = false; lie["relayOwner"] = true
    yes(isFailed(await mig({ to, d in (d.hasPrefix(isOwnerSel) && d.hasSuffix(relayWord)) ? one : await good(to, d) }, lie)), "chain says owner, server batch adds the relay again")
    var lie2 = answer("migrateNoAdd"); lie2["relayIsOwner"] = true
    yes(isFailed(await mig(good, lie2)), "chain says not an owner, server leaves the add-owner call out and claims it is")
    // and the honest answers pass
    let ok1 = await mig({ to, d in (d.hasPrefix(isOwnerSel) && d.hasSuffix(relayWord)) ? one : await good(to, d) }, answer("migrateNoAdd"))
    let ok2 = await mig(good, answer("migrateAddOwner"))
    for p in [ok1, ok2] { if case .ready = p {} else { XCTFail("honest batch refused: \(p)") } }
  }
  /// The phone's chain reads must be the two-node agreeing ones, and migrationProblem's relayIsOwner must come from a local chain read, not from the server JSON.
  func testSourceLocksRelayIsOwnerToAgreedPhoneReads() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let core = try String(contentsOf: root.appendingPathComponent("Sources/KipurseCore/OpeningV56.swift"), encoding: .utf8)
    XCTAssertEqual(core.components(separatedBy: "let relayIsOwner").count - 1, 1, "one definition, fed by the local read")
    XCTAssertEqual(core.components(separatedBy: "verify = { migrationProblem(").count - 1, 1)
    XCTAssertTrue(core.contains("opsFactory: opsFactory, relayIsOwner: relayIsOwner) }"))
    XCTAssertTrue(core.contains("guard let relayIsOwner = flag(await read(wallet"))
    XCTAssertFalse(core.contains("j[\"relayIsOwner\"]") || core.contains("[\"relayIsOwner\"]") || core.contains("[\"relayOwner\"]"), "never taken from the server answer")
    let dir = root.appendingPathComponent("App/Sources"); var callers = 0
    for f in FileManager.default.enumerator(atPath: dir.path)?.compactMap({ $0 as? String }).filter({ $0.hasSuffix(".swift") }) ?? [] {
      let s = try String(contentsOf: dir.appendingPathComponent(f), encoding: .utf8)
      guard let r = s.range(of: "OpeningV56.prepare(") else { continue }; callers += 1
      let call = String(s[r.lowerBound...].prefix(600))
      XCTAssertTrue(call.contains("read: { to, data in await ChainRPC.agreed(\"eth_call\"") || call.contains("ChainRPC.ethCall(to, data, agreed: true)"), "\(f): the read must be the two-agreeing-nodes one")
    }
    XCTAssertEqual(callers, 1)
  }
  func testNoAppTriggerForMigrationOrTopUpYet() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let dir = root.appendingPathComponent("App/Sources"); var seen = 0
    for f in FileManager.default.enumerator(atPath: dir.path)?.compactMap({ $0 as? String }).filter({ $0.hasSuffix(".swift") }) ?? [] {
      let s = try String(contentsOf: dir.appendingPathComponent(f), encoding: .utf8)
      XCTAssertFalse(s.contains("batch: .migrate") || s.contains(".reserveTopUp(") , f); if s.contains("OpeningV56.prepare(") { seen += 1 } }
    XCTAssertEqual(seen, 1)
  }
}
