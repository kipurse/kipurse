// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1515 (decision 228): phone side of V5.6 owner operations. Fixtures: the digests are printed by forge from KipurseOwnerRelayV1 (24f8a8de1d54, t1521) and
/// stored in the gateway's test/fixtures/t1515-relay-digests.json; the fee vectors are printed by the gateway's quoteFee (src/v5/owner-ops.mjs).
/// The gateway test t1515-owner-ops.test.mjs asserts that every constant below is still in its fixture, so the two sides cannot drift (0A#10).
final class OwnerOpsT1515Tests: XCTestCase {
  let W = "0x1000000000000000000000000000000000000001", R = "0x2000000000000000000000000000000000000002", H = "0x3000000000000000000000000000000000000003"
  let PH = "0x19752204ee537abaf89cdd1df5e8f303d6266fd096c14e25bd0139e3ef9bcf84", OH = "0xdbaa7a0115de6b027bd8bd48fe74dc30ab3b539acebb43f3c171d7eca3b74523"
  let PX = "0x65a2fa44daad46eab0278703edb6c4dcf5e30b8a9aec09fdc71a56f52aa392e4", PY = "0x4a7a9e4604aa36898209997288e902ac544a555e4b5e0a9efef2b59233f3f437"
  let SEAT = "0x4000000000000000000000000000000000000004"
  let DL: UInt64 = 1_800_000_000
  func dg(_ op: OwnerOps.Op, _ fee: UInt64, _ nonce: UInt64) -> String? { OwnerOps.digest(chainId: 8453, relay: R, wallet: W, op: op, fee: fee, nonce: nonce, deadline: DL) }

  func testDigestsEqualTheContract() {
    XCTAssertEqual(dg(.withdraw(to: H, amount: 5_000_000), 3000, 7), "0xcb0a33f6ec39af1f090ff53ad357e4e2a9a2bd5e60b23fcc983c93971f1f1672")
    XCTAssertEqual(dg(.withdraw(to: H, amount: nil), 3000, 8), "0x45da61891844e3d35a214c369716ab58fcefbba05f59c3a6d9321784edf4ec9c")
    XCTAssertEqual(dg(.setPaused(true), 1000, 9), "0x31fbb2f8c9229dbcdfe3024c3ba327c64f50e2a062b7e2657ab446fec6d84b65")
    XCTAssertEqual(dg(.registerPermission(permissionHash: PH, revokeHash: OH), 2000, 10), "0x0e99eedbc7aff7b2e8c22d96507e2603f3839d1ba9253d4ef14b2071e496d838")
    XCTAssertEqual(dg(.setPhoneKey(seat: SEAT, x: PX, y: PY), 2500, 11), "0x063bf97ac1fffc0714275dd7ef064df0754c35d901b49804ad6769b2a4db37aa")
    XCTAssertEqual(dg(.setPhoneKey(seat: SEAT, x: "0x00", y: "0x00"), 2500, 13), "0x568b3b26ddceb5dd23590c61f2287f0271b99e82ad4f9fa607ece8c9b17dba54", "x = y = 0 clears the key")
    XCTAssertEqual(dg(.setSubmitter("0x0000000000000000000000000000000000005b5b"), 0, 12), "0xd855770439c8d3e5d99c2b3fecd7bd6030c6c663b9dc6829f20693eaf94a777c")
  }
  func testDigestRefusesMalformed() {
    XCTAssertNil(dg(.setSubmitter("0x0000000000000000000000000000000000000000"), 0, 1))
    XCTAssertNil(dg(.setPhoneKey(seat: SEAT, x: "0x00", y: PY), 0, 1), "half-zero key"); XCTAssertNil(dg(.setPhoneKey(seat: SEAT, x: PX, y: "0x00"), 0, 1)); XCTAssertNil(dg(.setPhoneKey(seat: "0x12", x: PX, y: PY), 0, 1)); XCTAssertNil(dg(.withdraw(to: "0x12", amount: 1), 0, 1))
  }
  func testFeeVectorsEqualTheGateway() {
    let v: [(UInt64, UInt64, UInt64, UInt64)] = [(500000, 6000000, 1655390000, 5464), (1, 1, 1, 2), (300000, 2000000, 1655390000, 1094),
      (800000, 1000000000, 1655390000, 1456744), (123457, 7654321, 3000000000, 3119), (2000000, 50000000000, 1655390000, 182092900)]
    for (g, f, p, want) in v { XCTAssertEqual(OwnerOps.prefund(totalGas: g, maxFeePerGas: f, usdcPerEth: p), want, "\(g),\(f),\(p)") }
    XCTAssertNil(OwnerOps.prefund(totalGas: UInt64.max, maxFeePerGas: 2, usdcPerEth: 1))
  }
  func testWithdrawReceive() {
    XCTAssertEqual(OwnerOps.withdrawReceive(all: false, amount: 2_000_000, fee: 5000, walletBalance: 9_000_000), 2_000_000)
    XCTAssertNil(OwnerOps.withdrawReceive(all: false, amount: 9_000_000, fee: 5000, walletBalance: 9_000_000))
    XCTAssertEqual(OwnerOps.withdrawReceive(all: true, amount: 0, fee: 5000, walletBalance: 9_000_000, opsBalance: 40_000), 9_035_000)
    XCTAssertNil(OwnerOps.withdrawReceive(all: true, amount: 0, fee: 5000, walletBalance: 5000))
  }
  func testReserveTopUpNotDepositAddress() {
    XCTAssertTrue(OwnerOps.needsReserveTopUp(opsBalance: 0, prefund: 5464)); XCTAssertTrue(OwnerOps.needsReserveTopUp(opsBalance: 5463, prefund: 5464))
    XCTAssertFalse(OwnerOps.needsReserveTopUp(opsBalance: 5464, prefund: 5464)); XCTAssertFalse(OwnerOps.needsReserveTopUp(opsBalance: 0, prefund: 0))
  }
  func request(fee: UInt64 = 5464, op: OwnerOps.Op? = nil, home: String? = nil, deadline: UInt64 = 1_000_000_300, digest: String? = nil) -> OwnerOps.Request {
    let o = op ?? .withdraw(to: H, amount: 5_000_000)
    let d = digest ?? OwnerOps.digest(chainId: 8453, relay: R, wallet: W, op: o, fee: fee, nonce: 7, deadline: deadline)!
    return OwnerOps.Request(chainId: 8453, relay: R, wallet: W, op: o, fee: fee, nonce: 7, deadline: deadline, serverDigest: d, totalGas: 500000, maxFeePerGas: 6_000_000, usdcPerEth: 1_655_390_000, home: home ?? H)
  }
  func testProblemAcceptsAGoodRequest() { XCTAssertNil(OwnerOps.problem(request(), now: 1_000_000_000)) }
  func testProblemStopsEveryDeviation() {
    let now: UInt64 = 1_000_000_000
    XCTAssertNotNil(OwnerOps.problem(request(fee: 5465), now: now), "one atomic unit over the quote")
    XCTAssertNotNil(OwnerOps.problem(request(fee: 5463), now: now), "one under: not the formula")
    XCTAssertNotNil(OwnerOps.problem(request(home: "0x4000000000000000000000000000000000000004"), now: now), "destination is not the owner's own wallet")
    XCTAssertNotNil(OwnerOps.problem(request(deadline: now - 1), now: now)); XCTAssertNotNil(OwnerOps.problem(request(deadline: now + 901), now: now))
    XCTAssertNotNil(OwnerOps.problem(request(digest: "0x" + String(repeating: "11", count: 32)), now: now), "server digest differs from what the phone computes")
    XCTAssertNotNil(OwnerOps.problem(request(fee: 250_001, op: .withdraw(to: H, amount: 1)), now: now))
    XCTAssertNotNil(OwnerOps.problem(request(fee: 50_001, op: .setPaused(false)), now: now))
  }
  func testSetPhoneKeySeatMustBeTheOwnersOwn() {
    let now: UInt64 = 1_000_000_000
    let mine = KipurseV55.seat(owner: H)!   // the seat the phone itself computes for this Base Account (home)
    XCTAssertNil(OwnerOps.problem(request(fee: 5464, op: .setPhoneKey(seat: mine, x: PX, y: PY)), now: now), "own seat: ok")
    XCTAssertNil(OwnerOps.problem(request(fee: 5464, op: .setPhoneKey(seat: mine, x: "0x00", y: "0x00")), now: now), "clear on own seat: ok")
    XCTAssertNotNil(OwnerOps.problem(request(fee: 5464, op: .setPhoneKey(seat: SEAT, x: PX, y: PY)), now: now), "someone else's / unknown seat")
    XCTAssertNotNil(OwnerOps.problem(request(fee: 5464, op: .setPhoneKey(seat: KipurseV55.seat(owner: "0x4000000000000000000000000000000000000004")!, x: PX, y: PY)), now: now), "another account's seat")
  }
  func testTextEnglishHasNoChineseAndNeverImpliesKipursePays() {
    Loc.override = "en"; defer { Loc.override = nil }
    let all = [OwnerOps.Text.feeTitle, OwnerOps.Text.feeValue(5464), OwnerOps.Text.receiveTitle, OwnerOps.Text.receiveValue(all: true, receive: 9_994_536), OwnerOps.Text.footnote,
      OwnerOps.Text.notEnough(balance: 1000, fee: 5464), OwnerOps.Text.allTooSmall(fee: 5464), OwnerOps.Text.limitsLine(fee: 5464), OwnerOps.Text.resumeLine(fee: 5464),
      OwnerOps.Text.coinbaseStep, OwnerOps.Text.reserveTopUp(prefund: 5464), OwnerOps.Text.dailyLimit]
    for s in all { XCTAssertFalse(I18nTests.hasCJK(s), s); XCTAssertFalse(s.lowercased().contains("kipurse pays"), s); XCTAssertFalse(s.lowercased().contains("free of charge"), s) }
    XCTAssertEqual(OwnerOps.approx(5464), "0.006"); XCTAssertEqual(OwnerOps.approx(1), "0.001"); XCTAssertEqual(OwnerOps.approx(6000), "0.006"); XCTAssertEqual(OwnerOps.approx(6001), "0.007")
    XCTAssertTrue(OwnerOps.Text.feeValue(5464).contains("0.006"))
    XCTAssertTrue(OwnerOps.Text.footnote.contains("10%")); XCTAssertTrue(OwnerOps.Text.footnote.contains("doesn't front it"))
    Loc.override = "zh"
    XCTAssertTrue(OwnerOps.Text.footnote.contains("启付不垫付")); XCTAssertTrue(OwnerOps.Text.footnote.contains("10%"))
  }
}
