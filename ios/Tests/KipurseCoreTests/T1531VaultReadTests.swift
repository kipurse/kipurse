// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1531 (decision 246): the withdraw page said "the vault address doesn't match the chain" on a build-122 phone with no server session.
/// Causes fixed here: (1) the suite was never resolved without a session (detect needs one) so the V5.2 adapter was asked for a V5.5 wallet;
/// (2) the chain was read from ONE node and a failed read looked like a mismatch. The safety stop itself is unchanged.
final class T1531VaultReadTests: XCTestCase {
  // Public chain facts read on Base mainnet 2026-12-03: the owner's V5.5 wallet and the vault the V5.5 adapter gives it.
  let W = "0x4494ced7f076c523b3da8e013e6706ac4d9d3ae6", V55 = "0xea304e4a74abc3a4cc4ec621452c1e4896c14e27"
  let V52Chain = "0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a"
  var saved: ChainRPC.Transport!
  func word(_ a: String) -> String { "0x" + String(repeating: "0", count: 24) + a.lowercased().dropFirst(2) }
  override func setUp() { super.setUp(); saved = ChainRPC.transport; KipurseSuite.pin(nil); UserDefaults.standard.removeObject(forKey: "kp.suite." + W) }
  override func tearDown() { ChainRPC.transport = saved; KipurseSuite.pin(nil); UserDefaults.standard.removeObject(forKey: "kp.suite." + W); super.tearDown() }
  /// A chain where adapter -> vault word is given; every node answers the same unless `bad` says otherwise.
  func chain(_ vaults: [String: String], bad: @escaping @Sendable (URL) -> Bool = { _ in false }) {
    ChainRPC.transport = { url, method, params in
      if bad(url) { throw URLError(.timedOut) }
      guard method == "eth_call", let c = params.first as? [String: Any], let to = (c["to"] as? String)?.lowercased(), let v = vaults[to] else { throw URLError(.badServerResponse) }
      return v }
  }
  let a55 = KipurseSuite.v55.adapter.lowercased(), a52 = KipurseSuite.v52.adapter.lowercased()

  func testOwnerV55VaultMatchesTheChain() {
    XCTAssertEqual(KipurseSuite.v55.vault(wallet: W), V55, "the phone computes the same V5.5 vault the chain gives the owner's wallet")
    XCTAssertNotEqual(KipurseSuite.v52.vault(wallet: W), V55)
  }
  func testOneNodeDownStillReads() async {
    let first = ChainRPC.nodes[0]
    chain([a55: word(V55)], bad: { $0 == first })
    let r = await VaultCheck.fetchResult(adapter: KipurseSuite.v55.adapter, wallet: W, retries: 0)
    XCTAssertEqual(r, .vault(V55)); XCTAssertNil(VaultCheck.problem(server: V55, chain: r.address))
  }
  func testNodesDisagreeIsUnreadableNotAVault() async {
    var n = 0; let lock = NSLock()
    ChainRPC.transport = { _, _, _ in lock.lock(); n += 1; let i = n; lock.unlock(); return "0x" + String(repeating: "0", count: 62) + String(format: "%02x", i) }   // every node a different word
    let r = await VaultCheck.fetchResult(adapter: KipurseSuite.v55.adapter, wallet: W, retries: 0)
    XCTAssertEqual(r, .unreadable); XCTAssertNotNil(VaultCheck.problem(server: V55, chain: r.address))
  }
  func testFailedReadIsDistinctFromMismatchAndRetries() async {
    var calls = 0; let lock = NSLock()
    ChainRPC.transport = { _, _, _ in lock.lock(); calls += 1; lock.unlock(); throw URLError(.notConnectedToInternet) }
    let r = await VaultCheck.fetchResult(adapter: KipurseSuite.v55.adapter, wallet: W, retries: 1, retryDelayNs: 0)
    XCTAssertEqual(r, .unreadable); XCTAssertTrue(VaultCheck.isUnreadable(r)); XCTAssertEqual(calls, ChainRPC.nodes.count * 2, "one retry")
    XCTAssertNotNil(VaultCheck.problem(server: V55, chain: r.address), "still never passes the check")
    chain([a55: word(V52Chain)])   // a real answer that differs from the server's vault
    let m = await VaultCheck.fetchResult(adapter: KipurseSuite.v55.adapter, wallet: W, retries: 0)
    XCTAssertFalse(VaultCheck.isUnreadable(m)); XCTAssertNotNil(VaultCheck.problem(server: V55, chain: m.address))
  }
  func testZeroAnswerIsNoVault() async {
    chain([a55: "0x" + String(repeating: "0", count: 64)])
    let r = await VaultCheck.fetchResult(adapter: KipurseSuite.v55.adapter, wallet: W, retries: 0)
    XCTAssertEqual(r, .noVault); XCTAssertFalse(VaultCheck.isUnreadable(r)); XCTAssertNotNil(VaultCheck.problem(server: V55, chain: r.address))
  }
  func testNoSessionFreshPhoneResolvesV55AndPasses() async {
    chain([a55: word(V55), a52: word(V52Chain)])
    XCTAssertNil(KipurseSuite.stored(wallet: W))
    let r = await VaultCheck.readForServerVault(wallet: W, serverVault: V55, code: { _ in "0x363d3d37" }, retries: 0)
    XCTAssertEqual(r, .vault(V55)); XCTAssertNil(VaultCheck.problem(server: V55, chain: r.address))
    XCTAssertEqual(KipurseSuite.stored(wallet: W), .v55)
  }
  func testNoCodeOnChainStaysV52AndStops() async {
    chain([a55: word(V55), a52: word(V52Chain)])
    let r = await VaultCheck.readForServerVault(wallet: W, serverVault: V55, code: { _ in "0x" }, retries: 0)
    XCTAssertEqual(r, .vault(V52Chain)); XCTAssertNotNil(VaultCheck.problem(server: V55, chain: r.address), "the stop stays")
    XCTAssertNil(KipurseSuite.stored(wallet: W))
  }
  func testServerVaultNotThePhonesV55VaultNeverMovesSuite() async {
    chain([a55: word(V55), a52: word(V52Chain)])
    let forged = "0x1111111111111111111111111111111111111111"
    let r = await VaultCheck.readForServerVault(wallet: W, serverVault: forged, code: { _ in "0x363d3d37" }, retries: 0)
    XCTAssertNotNil(VaultCheck.problem(server: forged, chain: r.address)); XCTAssertNil(KipurseSuite.stored(wallet: W))
  }
  func testRememberedSuiteIsNeverChanged() async {
    KipurseSuite.remember(.v52, wallet: W)
    chain([a55: word(V55), a52: word(V52Chain)])
    let r = await VaultCheck.readForServerVault(wallet: W, serverVault: V55, code: { _ in "0x363d3d37" }, retries: 0)
    XCTAssertEqual(KipurseSuite.stored(wallet: W), .v52); XCTAssertEqual(r, .vault(V52Chain)); XCTAssertNotNil(VaultCheck.problem(server: V55, chain: r.address))
  }
  func testWithdrawPageSourceUsesTheSplitAndKeepsTheTexts() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("App/Sources/MainnetViews.swift")
    guard let s = try? String(contentsOf: url, encoding: .utf8) else { throw XCTSkip("App sources not present") }
    XCTAssertTrue(s.contains("VaultCheck.readForServerVault(wallet: x.wallet, serverVault: v)"))
    XCTAssertTrue(s.contains("VaultCheck.isUnreadable(chainRead)"))
    XCTAssertTrue(s.contains("VaultCheck.problem(server: v, chain: chainRead.address)"))
    XCTAssertTrue(s.contains("启付钱包地址和链上记录对不上。"), "the mismatch text stays for a real mismatch")
    XCTAssertFalse(s.contains("VaultCheck.fetch(wallet: x.wallet)"), "no single-node, suite-blind read left in the withdraw page")
  }
}
