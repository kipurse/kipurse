// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

final class T1593BalanceRaceTests: XCTestCase {
  static let good = "0x" + String(repeating: "0", count: 58) + "6666a6"   // 6.71 USDC
  var saved: ChainRPC.Transport?
  override func setUp() { saved = ChainRPC.transport; super.setUp() }
  override func tearDown() { if let s = saved { ChainRPC.transport = s }; super.tearDown() }

  /// A node that hangs for `s` seconds and ignores cancellation (like a stuck socket).
  static func hang(_ s: Double) async -> String? {
    await withCheckedContinuation { (c: CheckedContinuation<String?, Never>) in
      DispatchQueue.global().asyncAfter(deadline: .now() + s) { c.resume(returning: nil) }
    }
  }

  func testFirstValidAnswerReturnsWithoutWaitingForAHangingNode() async {
    let slow = URL(string: "https://slow.invalid")!, fast = URL(string: "https://fast.invalid")!
    ChainRPC.transport = { url, _, _ in
      if url == slow { _ = await Self.hang(3.0); throw URLError(.timedOut) }
      try? await Task.sleep(nanoseconds: 100_000_000); return Self.good
    }
    let t0 = Date()
    let r = await ChainRPC.race("eth_call", [], nodes: [slow, fast])
    let dt = Date().timeIntervalSince(t0)
    XCTAssertEqual(r, Self.good)
    XCTAssertLessThan(dt, 1.0, "the balance must not wait for the hanging node (took \(dt)s)")
  }

  func testInvalidAnswersAreSkippedAndAllFailGivesNil() async {
    let a = URL(string: "https://a.invalid")!, b = URL(string: "https://b.invalid")!
    ChainRPC.transport = { url, _, _ in url == a ? "0x" : Self.good }
    let r1 = await ChainRPC.race("eth_call", [], nodes: [a, b], valid: { VaultCheck.decodeUInt($0) != nil })
    XCTAssertEqual(r1, Self.good)
    ChainRPC.transport = { _, _, _ in throw URLError(.timedOut) }
    let r2 = await ChainRPC.race("eth_call", [], nodes: [a, b])
    XCTAssertNil(r2)
  }

  func testNoNodesGivesNil() async {
    let r = await ChainRPC.race("eth_call", [], nodes: [])
    XCTAssertNil(r)
  }
}
