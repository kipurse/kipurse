// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1534 / t1535 / t1536 (decision 250): a failed Face ID sign-in on the Apple Pay sheet is guidance with ONE primary button,
/// and the 15-time cap text is true for every (signed-in) Kipurse user.
final class T1534ApplePayGuideTests: XCTestCase {
  override func tearDown() { Loc.override = nil; super.tearDown() }
  func ns(_ domain: String, _ code: Int) -> Error { NSError(domain: domain, code: code) }

  func testUnboundOrNoKeyLeadsToTurningApprovalsOn() {
    XCTAssertEqual(ApplePaySessionGate.guide(unboundOrNoKey: true, error: ns("x", 0)), .turnOnApprovals)
    // a Face ID change invalidates the key: same screen
    XCTAssertEqual(ApplePaySessionGate.guide(unboundOrNoKey: false, error: ns("CryptoTokenKit", 1)), .turnOnApprovals)
    XCTAssertEqual(ApplePaySessionGate.guide(unboundOrNoKey: false, error: ns("NSOSStatusErrorDomain", -25300)), .turnOnApprovals)
  }
  func testFaceIDOffLeadsToSettingsOnlyForThatCase() {
    XCTAssertEqual(ApplePaySessionGate.guide(unboundOrNoKey: false, error: ns("com.apple.LocalAuthentication", -6)), .openSettings)
    for c in [-1, -2, -3, -4, -8, -9] { XCTAssertNotEqual(ApplePaySessionGate.guide(unboundOrNoKey: false, error: ns("com.apple.LocalAuthentication", c)), .openSettings, "\(c)") }
  }
  func testCancelNetworkAndLockoutKeepTheirOwnCalmSentenceNoButton() {
    for e in [ns("com.apple.LocalAuthentication", -2), ns("com.apple.LocalAuthentication", -8), ns(NSURLErrorDomain, -1009)] { XCTAssertEqual(ApplePaySessionGate.guide(unboundOrNoKey: false, error: e), .message) }
  }
  func testGuidanceTextSaysWhatIsMissingTheFeeAndWhoPays() {
    for lang in ["zh", "en"] {
      Loc.override = lang
      let title = ApplePaySessionGate.guideTitle, why = ApplePaySessionGate.guideWhy, fee = ApplePaySessionGate.guideFee, bar = ApplePaySessionGate.guideBarLine, btn = ApplePaySessionGate.guideButton
      for t in [title, why, fee, bar, btn, ApplePaySessionGate.settingsWhy, ApplePaySessionGate.settingsButton] { assertOneLanguage(t, lang) }
      XCTAssertEqual(title, Unbound.cardTitle); XCTAssertEqual(btn, Unbound.bindLabel, "the one primary button reuses the wallet's own button text")
      XCTAssertTrue(fee.contains(lang == "zh" ? "最多 0.05 USDC" : "at most 0.05 USDC"), "the fee is stated before the tap: \(fee)")
      XCTAssertTrue(fee.contains(lang == "zh" ? "从启付钱包付" : "from your Kipurse wallet") || fee.contains("Kipurse wallet"), "paid from the Kipurse wallet, never fronted: \(fee)")
      XCTAssertTrue(why.contains(lang == "zh" ? "没有扣钱" : "nothing was charged"), why)
      XCTAssertTrue(bar.contains(ApplePaySessionGate.confirmButton), "tells the user to come back to 「确认并继续」")
    }
  }
  func testGuidanceNeverShowsACodeOrStatus() {
    for lang in ["zh", "en"] { Loc.override = lang
      for t in [ApplePaySessionGate.guideWhy, ApplePaySessionGate.guideBarLine, ApplePaySessionGate.settingsWhy] { for bad in ["403", "409", "not_phone_signer", "no_phone_signer", "401"] { XCTAssertFalse(t.contains(bad), bad) } } }
  }
  // MARK: t1570: no purchase-count / lifetime-cap wording; guest-ineligible refusals go to the hosted purchase page
  func testNoCountLimitWordingAnywhereInTheApplePayTexts() {
    for lang in ["zh", "en"] { Loc.override = lang
      var all = ApplePayLimits.noteLines + [ApplePayLimits.noteTitle, ApplePayLimits.genericWidgetText]
      for c in ["coinbase_guest_transaction_count", "coinbase_guest_transaction_limit", "coinbase_daily_transaction_limit_exceeded"] { all.append(ApplePayLimits.serverText(code: c) ?? "") }
      for c in ["ERROR_CODE_GUEST_TRANSACTION_COUNT", "ERROR_CODE_GUEST_TRANSACTION_LIMIT"] { all.append(ApplePayLimits.widgetText(code: c) ?? "") }
      for t in all { XCTAssertFalse(t.isEmpty)
        for bad in ["15", "次数", "购买次数", "几次", "社保", "生日", "解除", "upgrade your limit", "guest purchases", "15 times", "times in total", "SSN", "date of birth", "purchases"] { XCTAssertFalse(t.contains(bad), "\(bad) in \(t)") } }
    }
  }
  func testRefusalCodesOpenTheHostedPageAndOtherCodesDoNot() {
    for c in ["coinbase_guest_transaction_limit", "coinbase_guest_transaction_count", "coinbase_guest_daily_transaction_count", "coinbase_guest_permission_denied", " Coinbase_Guest_Transaction_Count ", "coinbase_daily_amount_limit_exceeded", "coinbase_daily_transaction_limit_exceeded"] { XCTAssertTrue(ApplePayLimits.usesHostedPage(serverCode: c), c) }
    for c in ["ERROR_CODE_GUEST_TRANSACTION_LIMIT", "ERROR_CODE_GUEST_TRANSACTION_COUNT", "error_code_guest_permission_denied", "ERROR_CODE_GUEST_DAILY_TRANSACTION_LIMIT"] { XCTAssertTrue(ApplePayLimits.usesHostedPage(widgetCode: c), c) }
    for c in ["bad_amount", "applepay_not_enabled", "", nil] { XCTAssertFalse(ApplePayLimits.usesHostedPage(serverCode: c), c ?? "nil") }
    for c in ["ERROR_CODE_SOMETHING_NEW", "", nil] { XCTAssertFalse(ApplePayLimits.usesHostedPage(widgetCode: c), c ?? "nil") }
  }
  func testFallbackTextIfHostedCannotOpenHasNoLimitTalkAndNoNotSignedInWording() {
    for lang in ["zh", "en"] { Loc.override = lang
      for t in [ApplePayLimits.serverText(code: "coinbase_guest_transaction_count"), ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_TRANSACTION_COUNT")] {
        let s = t ?? ""; XCTAssertFalse(s.isEmpty)
        XCTAssertFalse(s.contains("不登录") || s.contains("自己的页面") || s.lowercased().contains("guest apple pay") || s.contains("own page"), s)
        XCTAssertTrue(s.contains(lang == "zh" ? "钱没有动" : "No money moved"), s)
      } }
  }
  func assertOneLanguage(_ s: String, _ lang: String, file: StaticString = #filePath, line: UInt = #line) {
    if lang == "zh" {
      var r = s; for w in ["Coinbase", "Apple Pay", "Kipurse", "USDC", "Face ID", "Base", "iPhone", "iOS", "AI"] { r = r.replacingOccurrences(of: w, with: "") }
      XCTAssertNil(r.range(of: "[A-Za-z]", options: .regularExpression), "Latin letters in zh text: \(s)", file: file, line: line)
    } else {
      XCTAssertNil(s.range(of: "[\u{4E00}-\u{9FFF}「」，。（）]", options: .regularExpression), "Chinese in en text: \(s)", file: file, line: line)
    }
  }
}
