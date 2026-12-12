// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

final class T1592PhoneBindingTests: XCTestCase {
  let reg = "A3A4-FB8A-40E5-9875"
  func testOnOnlyWhenThisPhoneHoldsTheRegisteredKey() {
    XCTAssertEqual(PhoneBinding.state(local: [reg], registered: reg), .on(fingerprint: reg))
    XCTAssertEqual(PhoneBinding.state(local: ["1111-2222-3333-4444", reg], registered: reg), .on(fingerprint: reg))
    XCTAssertTrue(PhoneBinding.state(local: [reg], registered: reg).isOn)
  }
  func testDifferentKeyIsNotOn() {   // KIP-55: Settings said 已开启 while signing was refused
    let s = PhoneBinding.state(local: ["1111-2222-3333-4444"], registered: reg)
    XCTAssertEqual(s, .differs(local: "1111-2222-3333-4444", registered: reg))
    XCTAssertFalse(s.isOn); XCTAssertNil(s.rememberable)
  }
  func testUnreadableIsNeverOn() {
    XCTAssertEqual(PhoneBinding.state(local: nil, registered: reg), .unknown)
    XCTAssertEqual(PhoneBinding.state(local: [reg], registered: nil, serverRead: false), .unknown)
    XCTAssertFalse(PhoneBinding.state(local: nil, registered: reg).isOn)
  }
  func testNoKeyAndNotRegistered() {
    XCTAssertEqual(PhoneBinding.state(local: [], registered: reg), .noKey(registered: reg))
    XCTAssertEqual(PhoneBinding.state(local: ["1111-2222-3333-4444"], registered: nil), .notRegistered(local: "1111-2222-3333-4444"))
  }
  func testOnlyTheRealMatchingKeyIsRemembered() {
    XCTAssertEqual(PhoneBinding.state(local: [reg], registered: reg).rememberable, reg)
    XCTAssertNil(PhoneBinding.state(local: [], registered: reg).rememberable)
  }
  func testNotPhoneSignerSaysKeyDiffers() {
    let zh = ServerText.message(from: ["error": "not_phone_signer"]) ?? ""
    XCTAssertFalse(zh.contains("还没开启"), zh)
  }
}
