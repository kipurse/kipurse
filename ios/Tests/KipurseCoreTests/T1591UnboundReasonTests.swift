// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1591 / decision 311 (KIP-54): a refused session sign-in (403/404/409) always says why, with only public fingerprints.
final class T1591UnboundReasonTests: XCTestCase {
  let a = "A3A4-FB8A-40E5-9875", b = "1111-2222-3333-4444"
  override func tearDown() { Loc.override = nil }
  func testDifferentKeysNameBothFingerprintsAndTheFix() {
    for lang in ["zh", "en"] {
      Loc.override = lang
      let t = SessionErrorCopy.unboundText(localFP: b, serverFP: a, code: 403)
      XCTAssertTrue(t.contains(a) && t.contains(b), t)
      XCTAssertTrue(t.contains(lang == "zh" ? "重新开启" : "turn it on again"), t)
      XCTAssertTrue(t.contains(lang == "zh" ? "没有扣钱" : "Nothing was charged"), t)
      XCTAssertTrue(t.contains(lang == "zh" ? "需要你签名" : "you sign it"), t)   // Claude #208: re-enabling is a signed, possibly fee-bearing step
    }
  }
  func testSameKeyButRefusedSaysSoAndKeepsTheCode() {
    Loc.override = "en"
    let t = SessionErrorCopy.unboundText(localFP: a, serverFP: a.lowercased(), code: 403)
    XCTAssertTrue(t.contains("matches") && t.contains("403") && t.contains("support@kipurse.com"), t)
    XCTAssertFalse(t.contains("not the one"), t)
  }
  func testNotFoundAndUnreadableAndNoKeyAllSpecific() {
    Loc.override = "en"
    XCTAssertTrue(SessionErrorCopy.unboundText(localFP: a, serverFP: a, code: 404).contains("isn't found"))
    XCTAssertTrue(SessionErrorCopy.unboundText(localFP: a, serverFP: nil, code: 409).contains("409"))
    XCTAssertEqual(SessionErrorCopy.unboundText(localFP: nil, serverFP: a, code: 403), SessionErrorCopy.text(.noApprovalKey))
    XCTAssertEqual(SessionErrorCopy.unboundText(localFP: "", serverFP: "", code: 403), SessionErrorCopy.text(.noApprovalKey))
  }
  func testNeverEmptyForAnyInput() {
    for l in [nil, "", a, b] as [String?] { for w in [nil, "", a, b] as [String?] { for c in [403, 404, 409] {
      for lang in ["zh", "en"] { Loc.override = lang; XCTAssertFalse(SessionErrorCopy.unboundText(localFP: l, serverFP: w, code: c).isEmpty) } } } }
  }
}
