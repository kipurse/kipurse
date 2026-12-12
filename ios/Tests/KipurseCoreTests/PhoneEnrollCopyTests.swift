import XCTest
@testable import KipurseCore

final class PhoneEnrollCopyTests: XCTestCase {
  override func tearDown() { Loc.override = nil }

  private func http(_ code: String, status: Int) -> NSError {
    ServerText.error(["error": code], status: status)
  }

  func testOnlyRealNetworkErrorsUseTheNetworkSentence() {
    Loc.override = "zh"
    for c in [NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorTimedOut, NSURLErrorCannotConnectToHost, NSURLErrorDNSLookupFailed] {
      XCTAssertEqual(PhoneEnrollCopy.line(NSError(domain: NSURLErrorDomain, code: c)), PhoneEnrollCopy.networkZH, "\(c)")
    }
    XCTAssertNotEqual(PhoneEnrollCopy.line(URLError(.cancelled)), PhoneEnrollCopy.networkZH)
    XCTAssertEqual(PhoneEnrollCopy.line(URLError(.cancelled)), "你取消了，没有开启")
  }

  func testFaceIDCancelAndBiometricFailure() {
    Loc.override = "zh"
    let cancel = NSError(domain: "com.apple.LocalAuthentication", code: -2)
    let failed = NSError(domain: "com.apple.LocalAuthentication", code: -1)
    XCTAssertEqual(PhoneEnrollCopy.line(cancel), PhoneEnrollCopy.faceIDZH)
    XCTAssertEqual(PhoneEnrollCopy.line(failed), PhoneEnrollCopy.faceIDZH)
    let keyCancel = NSError(domain: "NSOSStatusErrorDomain", code: -128)
    XCTAssertEqual(PhoneEnrollCopy.line(keyCancel), PhoneEnrollCopy.faceIDZH)
  }

  func testSecureEnclaveAndAppAttest() {
    Loc.override = "zh"
    XCTAssertEqual(PhoneEnrollCopy.line(NSError(domain: "NSOSStatusErrorDomain", code: -50)), PhoneEnrollCopy.secureKeyZH)
    XCTAssertEqual(PhoneEnrollCopy.line(NSError(domain: "com.apple.devicecheck.error", code: 1)), PhoneEnrollCopy.attestZH)
    XCTAssertEqual(PhoneEnrollCopy.line(http("app_attest_required", status: 403)), PhoneEnrollCopy.attestZH)
  }

  func testServerCodes() {
    Loc.override = "zh"
    XCTAssertEqual(PhoneEnrollCopy.line(http("needs_usdc", status: 400)), PhoneEnrollCopy.usdcZH)
    XCTAssertEqual(PhoneEnrollCopy.line(http("bad_key", status: 400)), PhoneEnrollCopy.badKeyZH)
    XCTAssertEqual(PhoneEnrollCopy.line(http("no_price", status: 400)), PhoneEnrollCopy.noPriceZH)
    XCTAssertEqual(PhoneEnrollCopy.line(http("unauthorized", status: 401)), PhoneEnrollCopy.loginZH)
    XCTAssertEqual(PhoneEnrollCopy.line(http("anything", status: 401)), PhoneEnrollCopy.loginZH)
    XCTAssertEqual(PhoneEnrollCopy.line(http("failed", status: 500)), PhoneEnrollCopy.serverZH)
    XCTAssertEqual(PhoneEnrollCopy.line(NSError(domain: "kipurse", code: 503, userInfo: [NSLocalizedDescriptionKey: "raw"])), PhoneEnrollCopy.serverZH)
    let unknown = http("weird_code", status: 400)
    XCTAssertEqual(PhoneEnrollCopy.line(unknown), unknown.localizedDescription)
    XCTAssertNotEqual(PhoneEnrollCopy.line(unknown), PhoneEnrollCopy.networkZH)
  }

  func testEnglishNetworkLine() {
    Loc.override = "en"
    XCTAssertEqual(PhoneEnrollCopy.line(URLError(.notConnectedToInternet)), PhoneEnrollCopy.networkEN)
    XCTAssertEqual(PhoneEnrollCopy.line(http("needs_usdc", status: 400)), "The Kipurse wallet doesn't have enough USDC for the fee to turn on Face ID approvals.")
  }
}

/// t1594 (decision 320): the server's 401 sign_in_first has its own sentence and is the only error that offers "sign in again".
final class T1594SignInFirstTests: XCTestCase {
  override func tearDown() { Loc.override = nil }
  private func http(_ code: String, status: Int) -> NSError { ServerText.error(["error": code], status: status) }

  func testSignInFirstHasItsOwnSentenceAndNeedsASignIn() {
    Loc.override = "zh"
    let e = http("sign_in_first", status: 401)
    XCTAssertTrue(PhoneEnrollCopy.needsCoinbaseSignIn(e))
    XCTAssertEqual(PhoneEnrollCopy.line(e), PhoneEnrollCopy.signInFirstZH)
    XCTAssertNotEqual(PhoneEnrollCopy.line(e), PhoneEnrollCopy.loginZH)
    Loc.override = "en"
    XCTAssertEqual(PhoneEnrollCopy.line(e), PhoneEnrollCopy.signInFirstEN)
  }

  func testOtherErrorsNeverOfferTheSignInButton() {
    Loc.override = "zh"
    for (c, s) in [("unauthorized", 401), ("invalid_token", 401), ("phone_session_required", 401), ("sign_in_first", 400), ("sign_in_first", 500), ("needs_usdc", 402), ("bad_key", 400)] {
      XCTAssertFalse(PhoneEnrollCopy.needsCoinbaseSignIn(http(c, status: s)), "\(c) \(s)")
    }
    XCTAssertFalse(PhoneEnrollCopy.needsCoinbaseSignIn(URLError(.notConnectedToInternet)))
    XCTAssertFalse(PhoneEnrollCopy.needsCoinbaseSignIn(NSError(domain: "kipurse", code: 401)))
    // the generic 401 line is unchanged
    XCTAssertEqual(PhoneEnrollCopy.line(http("unauthorized", status: 401)), PhoneEnrollCopy.loginZH)
    XCTAssertEqual(PhoneEnrollCopy.line(NSError(domain: "kipurse", code: 401)), PhoneEnrollCopy.loginZH)
  }

  func testSignInFirstSentenceIsPlainAndPromisesNothingExtra() {
    for t in [PhoneEnrollCopy.signInFirstZH, PhoneEnrollCopy.signInFirstEN] {
      XCTAssertFalse(t.contains("sign_in_first")); XCTAssertFalse(t.isEmpty)
    }
    XCTAssertTrue(PhoneEnrollCopy.signInFirstZH.contains("Coinbase")); XCTAssertTrue(PhoneEnrollCopy.signInFirstZH.contains("钱没有动"))
  }
}

/// t1594 (Claude #214 b): the key the sign-in names and the key enroll posts are the same, even with two local keys and no remembered fingerprint.
final class T1594KeyChoiceTests: XCTestCase {
  func testTwoKeysNoRememberedFingerprintPicksTheFirstDeterministically() {
    XCTAssertEqual(PhoneKeyChoice.index(fingerprints: ["A", "B"], remembered: nil), 0)
    XCTAssertEqual(PhoneKeyChoice.index(fingerprints: ["A", "B"], remembered: "ZZZ"), 0)
  }
  func testAfterAlignmentSignInAndEnrollAgreeWhateverTheKeychainOrder() {
    // sign-in names the key picked now; alignForSignIn remembers it; enroll later picks with that remembered value
    for order in [["A", "B"], ["B", "A"]] {
      let picked = order[PhoneKeyChoice.index(fingerprints: order, remembered: nil)!]
      for later in [["A", "B"], ["B", "A"]] {
        XCTAssertEqual(later[PhoneKeyChoice.index(fingerprints: later, remembered: picked)!], picked, "\(order) -> \(later)")
      }
    }
  }
  func testOneKeyEmptyAndUnknownFingerprint() {
    XCTAssertNil(PhoneKeyChoice.index(fingerprints: [], remembered: "A"))
    XCTAssertEqual(PhoneKeyChoice.index(fingerprints: ["A"], remembered: "B"), 0)
    XCTAssertEqual(PhoneKeyChoice.index(fingerprints: [nil, "B"], remembered: "B"), 1)
  }
  func testSiriNoteIsThereAndPlain() {
    XCTAssertTrue(PhoneEnrollCopy.signInAgainNoteZH.contains("Siri")); XCTAssertTrue(PhoneEnrollCopy.signInAgainNoteZH.contains("钱"))
  }
}
