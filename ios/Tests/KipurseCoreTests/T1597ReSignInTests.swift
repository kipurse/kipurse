// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1597 (decision 323): old user whose phone key differs from the chain seat, or whose old key was invalidated by a Face ID change.
/// "[zh]" must end with a key that REALLY signs, proven inside the sign-in itself (no silent later proof).
final class T1597ReSignInTests: XCTestCase {
  func testOldUserWithOneInvalidatedKeyGetsAFreshLocalKey() {
    // Face ID passed, the only key can't sign (biometryCurrentSet invalidated -> errSecAuthFailed) -> fresh key, never a silent stop
    let e = NSError(domain: "NSOSStatusErrorDomain", code: -25293)
    XCTAssertEqual(ReSignInPlan.probe(e), .failed)
    XCTAssertEqual(ReSignInPlan.decide([.failed], registeredOnPhone: false), .createFresh)
  }
  func testTwoKeysOldInvalidNewUsableUsesTheUsableOne() {
    XCTAssertEqual(ReSignInPlan.decide([.failed, .signed], registeredOnPhone: false), .use(1))
    XCTAssertEqual(ReSignInPlan.decide([.signed, .failed], registeredOnPhone: true), .use(0))
  }
  func testCancelStopsAndNothingIsCreated() {
    for (d, c) in [("com.apple.LocalAuthentication", -2), ("com.apple.LocalAuthentication", -4), ("com.apple.LocalAuthentication", -9), ("NSOSStatusErrorDomain", -128)] {
      XCTAssertEqual(ReSignInPlan.probe(NSError(domain: d, code: c)), .cancelled, "\(d) \(c)")
    }
    XCTAssertEqual(ReSignInPlan.decide([.failed, .cancelled, .signed], registeredOnPhone: false), .stop)
    XCTAssertEqual(ReSignInPlan.probe(nil), .signed)
  }
  func testNoKeysCreatesFresh() { XCTAssertEqual(ReSignInPlan.decide([], registeredOnPhone: false), .createFresh) }
  /// Claude #217: the registered key IS on this phone and this signature failed (stale context, one-off -25293) -> try again, never a new key
  func testRegisteredKeyOnPhoneNeverReplacedByAFailedSignature() {
    XCTAssertEqual(ReSignInPlan.decide([.failed], registeredOnPhone: true), .stop)
    XCTAssertEqual(ReSignInPlan.decide([.failed, .failed], registeredOnPhone: true), .stop)
    XCTAssertEqual(ReSignInPlan.decide([.failed], registeredOnPhone: nil), .stop, "unknown registration -> no new key")
    XCTAssertEqual(ReSignInPlan.decide([], registeredOnPhone: nil), .stop)
  }
  func testOtherFailuresAreFailedNotCancel() {
    for (d, c) in [("com.apple.LocalAuthentication", -1), ("com.apple.LocalAuthentication", -3), ("NSOSStatusErrorDomain", -25300), ("kipurse", 1)] {
      XCTAssertEqual(ReSignInPlan.probe(NSError(domain: d, code: c)), .failed, "\(d) \(c)")
    }
  }
  /// The 133 binding() rule dropped kp.phoneFP on every "differs": with 2 keys, enroll could post another key than the one the sign-in proved.
  func testRememberedRealKeySurvivesDiffersButAServerCopyIsDropped() {
    XCTAssertTrue(ReSignInPlan.keepRemembered("NEW-KEY", live: ["OLD-KEY", "NEW-KEY"]))
    XCTAssertFalse(ReSignInPlan.keepRemembered("SERVER-COPY", live: ["OLD-KEY", "NEW-KEY"]))
    XCTAssertFalse(ReSignInPlan.keepRemembered(nil, live: ["A"]))
    XCTAssertFalse(ReSignInPlan.keepRemembered("A", live: nil))
    // end to end of the pick: proven key remembered -> later pick (existing()) is that key whatever the keychain order
    for order in [["OLD-KEY", "NEW-KEY"], ["NEW-KEY", "OLD-KEY"]] {
      let remembered = ReSignInPlan.keepRemembered("NEW-KEY", live: order) ? "NEW-KEY" : nil
      XCTAssertEqual(order[PhoneKeyChoice.index(fingerprints: order, remembered: remembered)!], "NEW-KEY")
    }
  }
  func testSignInProofTextMatchesTheServer() {
    // server: signinKeyDigest(id) = '0x' + sha256("Kipurse sign-in key v1\nid:" + id)
    let id = String(repeating: "ab", count: 16)
    XCTAssertTrue(SigninKeyProof.serverDigestMatches(Hex.encode(SigninKeyProof.digest(id: id)), id: id))
    XCTAssertTrue(SigninKeyProof.validId(SigninKeyProof.newId()))
  }
}
