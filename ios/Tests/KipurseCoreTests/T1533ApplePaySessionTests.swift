// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1533s7623 (decision 248): Apple Pay without a write session shows a Face ID prompt and button;
/// Face ID runs only after the explicit tap; a real network error keeps the existing connect text; KYC/PGATE still blocks the order.
final class T1533ApplePaySessionTests: XCTestCase {
  func testApprovedWording() {
    let zh = Locale(identifier: "zh-Hans"), en = Locale(identifier: "en")
    // T() follows the process locale; we assert both strings are the approved ones and are distinct.
    XCTAssertEqual(ApplePaySessionGate.prompt, T("请用 Face ID 确认一下", "Please confirm with Face ID"))
    XCTAssertEqual(ApplePaySessionGate.confirmButton, T("确认并继续", "Confirm and continue"))
    XCTAssertNotEqual(ApplePaySessionGate.prompt, ServerText.connectText, "the Face ID prompt is not the network error")
    XCTAssertFalse(ApplePaySessionGate.prompt.isEmpty); XCTAssertFalse(ApplePaySessionGate.confirmButton.isEmpty)
    _ = zh; _ = en
  }
  func testNoTokenIsNeedsSessionNotNetwork() {
    XCTAssertEqual(ApplePaySessionGate.classify(threwNeedsSignIn: true), .needsSession)
    XCTAssertEqual(ApplePaySessionGate.classify(httpStatus: 401, error: "invalid_session"), .needsSession)
    XCTAssertEqual(ApplePaySessionGate.classify(httpStatus: 401, error: "phone_session_required"), .needsSession)
    XCTAssertEqual(ApplePaySessionGate.classify(httpStatus: 200, error: "phone_session_required"), .needsSession)
  }
  func testRealNetworkStaysNetwork() {
    XCTAssertEqual(ApplePaySessionGate.classify(threw: true), .network)
    XCTAssertNotEqual(ApplePaySessionGate.classify(threw: true), .needsSession)
    // A live 5xx from our server (or Coinbase wrapped as 502) is not a missing session.
    if case .http(let s, _) = ApplePaySessionGate.classify(httpStatus: 502, error: "applepay_unavailable") { XCTAssertEqual(s, 502) }
    else { XCTFail("502 must stay an HTTP result, not needsSession/network") }
  }
  func testSuccessfulOrderIsHttp() {
    if case .http(let s, let e) = ApplePaySessionGate.classify(httpStatus: 200, error: nil) { XCTAssertEqual(s, 200); XCTAssertNil(e) }
    else { XCTFail() }
  }
  func testKYCStillBlocksAfterSession() {
    XCTAssertEqual(ApplePaySessionGate.afterSession(status: 403, error: "not_verified"), .needsVerify)
    XCTAssertEqual(ApplePaySessionGate.afterSession(status: 503, error: "verify_unavailable"), .verifyUnavailable)
    XCTAssertEqual(ApplePaySessionGate.afterSession(status: 200, error: nil), .proceed)
    XCTAssertEqual(ApplePaySessionGate.afterSession(status: 429, error: "rate_limited"), .proceed)  // not a KYC skip; the sheet still shows the existing limit text
    XCTAssertNotEqual(ApplePaySessionGate.afterSession(status: 403, error: "not_verified"), .proceed)
  }
  func testSheetSourceNeverSignsInOnOpenAndOnlyOnConfirm() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("App/Sources/ApplePayTopUp.swift")
    guard let s = try? String(contentsOf: url, encoding: .utf8) else { throw XCTSkip("App sources not present") }
    // load() must not request a session or Face ID
    guard let loadR = s.range(of: "func load() async {"), let openR = s.range(of: "func open() async {") else { return XCTFail("load/open") }
    let load = String(s[loadR.lowerBound..<openR.lowerBound])
    XCTAssertFalse(load.contains("signIn"), "opening the sheet must not call signIn (0A#2)")
    XCTAssertFalse(load.contains("authedPost"), "opening the sheet must not post the order")
    XCTAssertTrue(load.contains("0A#2") || load.contains("never requests Face ID"), "the rule is written next to load()")
    // Face ID / signIn exists only in confirmAndContinue
    XCTAssertTrue(s.contains("func confirmAndContinue() async"))
    XCTAssertTrue(s.contains("MainnetSession.signIn()"))
    let others = s.replacingOccurrences(of: "func confirmAndContinue() async", with: "")
    // After removing the function name, the only remaining signIn() call should still be inside that function.
    // Count signIn() calls in the file: exactly one, and it sits after confirmAndContinue.
    let idxs = s.ranges(of: "MainnetSession.signIn()")
    XCTAssertEqual(idxs.count, 1, "exactly one Face ID sign-in, on the confirm button")
    XCTAssertGreaterThan(idxs[0].lowerBound, s.range(of: "func confirmAndContinue() async")!.lowerBound)
    XCTAssertTrue(s.contains("applepay.faceid.prompt"))
    XCTAssertTrue(s.contains("applepay.faceid.confirm"))
    XCTAssertTrue(s.contains("ApplePaySessionGate.prompt"))
    XCTAssertTrue(s.contains("ServerText.connectText"), "network errors keep the existing text")
    XCTAssertFalse(s.contains("try? await MainnetSession.authedPost"), "no swallowed session error")
  }
}
