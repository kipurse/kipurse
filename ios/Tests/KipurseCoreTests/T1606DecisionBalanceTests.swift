// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1606 (decision 332, Claude #213 / R15): money decisions never use a one-node fast balance.
final class T1606DecisionBalanceTests: XCTestCase {
  private func server(_ v: Int64) -> WalletState { WalletState(.object(["balance": .string(String(v)), "setup": .object(["wallet": .string("0x1000000000000000000000000000000000000001")])])) }

  func testFastReadIsShownFreshButMarked() {
    let f = server(0).withFastBalance(300_000)
    XCTAssertEqual(f.balance, 300_000); XCTAssertTrue(f.balanceKnown); XCTAssertFalse(f.balanceRefreshing)   // display: 「正在刷新」 cleared (t1593)
    XCTAssertTrue(f.balanceFastOnly)
    XCTAssertFalse(f.withBalance(300_000).balanceFastOnly, "an agreed / server value clears the mark")
  }
  func testFastOnlyIsNotADecisionValue() {
    let f = server(0).withFastBalance(300_000)
    XCTAssertNil(DecisionBalance.value(f, agreed: nil, demo: false))
    XCTAssertFalse(DecisionBalance.atLeast(200_000, f, agreed: nil, demo: false))
  }
  func testAgreedWinsOverEverything() {
    let f = server(0).withFastBalance(300_000)
    XCTAssertEqual(DecisionBalance.value(f, agreed: 100_000, demo: false), 100_000)
    XCTAssertFalse(DecisionBalance.atLeast(200_000, f, agreed: 100_000, demo: false), "one node says 0.3, two nodes say 0.1 -> not enough")
    XCTAssertEqual(DecisionBalance.value(server(900_000), agreed: 100_000, demo: false), 100_000)
  }
  func testServerStateUsedWithoutAgreed() {
    XCTAssertEqual(DecisionBalance.value(server(250_000), agreed: nil, demo: false), 250_000)
    XCTAssertTrue(DecisionBalance.atLeast(200_000, server(250_000), agreed: nil, demo: false))
  }
  func testCachedAndUnknownAreNotDecisionValues() {
    XCTAssertNil(DecisionBalance.value(server(0).withCachedBalance(500_000), agreed: nil, demo: false), "cached 「正在刷新」")
    XCTAssertNil(DecisionBalance.value(WalletState.shell(wallet: "0x1000000000000000000000000000000000000001"), agreed: nil, demo: false), "placeholder 0")
    XCTAssertNil(DecisionBalance.value(nil, agreed: 1, demo: false))
  }
  func testDemoUsesShown() {
    XCTAssertEqual(DecisionBalance.value(server(0).withFastBalance(70_000), agreed: nil, demo: true), 70_000)
  }
}
