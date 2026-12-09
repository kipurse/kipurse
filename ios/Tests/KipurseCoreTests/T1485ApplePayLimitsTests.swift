// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1485: the Apple Pay sheet shows Coinbase's limits before paying, validates a typed amount, and turns limit errors (server codes and Coinbase pay-page codes) into one clear sentence.
final class T1485ApplePayLimitsTests: XCTestCase {
  override func tearDown() { Loc.override = nil; super.tearDown() }
  static let serverCodes = ["coinbase_guest_transaction_limit", "coinbase_guest_transaction_count", "coinbase_daily_transaction_limit_exceeded", "coinbase_daily_amount_limit_exceeded", "coinbase_guest_daily_transaction_count", "bad_amount"]
  static let widgetCodes = ["ERROR_CODE_GUEST_TRANSACTION_LIMIT", "ERROR_CODE_GUEST_TRANSACTION_COUNT", "ERROR_CODE_GUEST_DAILY_TRANSACTION_COUNT", "ERROR_CODE_DAILY_TRANSACTION_COUNT", "ERROR_CODE_GUEST_DAILY_TRANSACTION_LIMIT", "ERROR_CODE_GUEST_CARD_SOFT_DECLINED", "ERROR_CODE_CARD_SOFT_DECLINED", "ERROR_CODE_GUEST_CARD_PREPAID_DECLINED", "ERROR_CODE_CARD_PREPAID_DECLINED", "ERROR_CODE_GUEST_CARD_HARD_DECLINED", "ERROR_CODE_GUEST_CARD_INSUFFICIENT_BALANCE", "ERROR_CODE_GUEST_INVALID_CARD", "ERROR_CODE_GUEST_CARD_RISK_DECLINED", "ERROR_CODE_INVALID_BILLING_ZIP", "ERROR_CODE_INVALID_BILLING_ADDRESS", "ERROR_CODE_INVALID_BILLING_NAME", "ERROR_CODE_GUEST_TRANSACTION_AVS_VALIDATION_FAILED", "ERROR_CODE_GUEST_REGION_MISMATCH", "ERROR_CODE_GUEST_REGION_FORBIDDEN", "ERROR_CODE_GUEST_PERMISSION_DENIED", "ERROR_CODE_GUEST_APPLE_PAY_NOT_SETUP", "ERROR_CODE_GUEST_APPLE_PAY_NOT_SUPPORTED", "ERROR_CODE_GUEST_TRANSACTION_BUY_FAILED", "ERROR_CODE_GUEST_TRANSACTION_SEND_FAILED"]

  func testRangeMatchesGateway() { XCTAssertEqual(ApplePayLimits.minUSD, 5); XCTAssertEqual(ApplePayLimits.maxUSD, 2500) }

  func testAmountCheck() {
    XCTAssertEqual(ApplePayLimits.check(""), .empty); XCTAssertEqual(ApplePayLimits.check("  "), .empty); XCTAssertEqual(ApplePayLimits.check("$"), .empty)
    XCTAssertEqual(ApplePayLimits.check("5"), .ok(5)); XCTAssertEqual(ApplePayLimits.check("75"), .ok(75)); XCTAssertEqual(ApplePayLimits.check("2500"), .ok(2500))
    XCTAssertEqual(ApplePayLimits.check("$2,500"), .ok(2500)); XCTAssertEqual(ApplePayLimits.check(" 501 "), .ok(501)); XCTAssertEqual(ApplePayLimits.check("0100"), .ok(100))
    XCTAssertEqual(ApplePayLimits.check("4"), .tooLow); XCTAssertEqual(ApplePayLimits.check("0"), .tooLow)
    XCTAssertEqual(ApplePayLimits.check("2501"), .tooHigh); XCTAssertEqual(ApplePayLimits.check("99999"), .tooHigh)
    for bad in ["7.5", "75.00", "abc", "-5", "5e3", "１０", "12345678901234567890"] { XCTAssertEqual(ApplePayLimits.check(bad), .invalid, bad) }
  }

  func testHintsAreOneLanguage() {
    for lang in ["zh", "en"] {
      Loc.override = lang
      XCTAssertNil(ApplePayLimits.hint(.empty)); XCTAssertNil(ApplePayLimits.hint(.ok(20)))
      for c in [ApplePayLimits.Check.invalid, .tooLow, .tooHigh] { let h = ApplePayLimits.hint(c); XCTAssertNotNil(h); assertOneLanguage(h ?? "", lang) }
    }
    Loc.override = "en"; XCTAssertTrue(ApplePayLimits.hint(.tooHigh)!.contains("$2,500")); XCTAssertTrue(ApplePayLimits.hint(.tooLow)!.contains("$5"))
  }

  func testNoteSaysOnlyDollarFactsAndNoCountLimitTalk() {   // t1570: no purchase-count / lifetime wording (replaces the 15-time cap lines)
    Loc.override = "en"
    func whole() -> String { ApplePayLimits.noteLines.joined(separator: "\n") }
    let en = whole()
    for must in ["$5–$2,500", "$500 per rolling 7 days", "up to $2,500", "Move in from Coinbase Wallet"] { XCTAssertTrue(en.contains(must), must) }
    Loc.override = "zh"
    let zh = whole()
    for must in ["$5–$2,500", "$500", "滚动 7 天", "最多 $2,500", "从 Coinbase 钱包转入"] { XCTAssertTrue(zh.contains(must), must) }
    for bad in ["不登录", "没登录", "自己的页面", "不收集", "15", "次数", "解除", "社保", "购买次数"] { XCTAssertFalse(zh.contains(bad), bad) }
    for bad in ["Without a Coinbase login", "Coinbase's own page", "never collects", "15", "times in total", "purchases", "SSN", "date of birth", "limit for good"] { XCTAssertFalse(en.contains(bad), bad) }
    let re = try! NSRegularExpression(pattern: "\\$[0-9][0-9,]*")
    for t in [en, zh] { for m in re.matches(in: t, range: NSRange(t.startIndex..., in: t)) { let f = String(t[Range(m.range, in: t)!]); XCTAssertTrue(["$5", "$2,500", "$500"].contains(f), f) } }
    for lang in ["zh", "en"] { Loc.override = lang; assertOneLanguage(ApplePayLimits.noteTitle, lang); (ApplePayLimits.noteLines + [ApplePayLimits.serverText(code: "coinbase_guest_transaction_count") ?? "", ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_TRANSACTION_COUNT") ?? ""]).forEach { assertOneLanguage($0, lang) } }
  }

  func testServerLimitCodesMapToNoMoneyMovedAndMoveIn() {
    for lang in ["zh", "en"] {
      Loc.override = lang
      for c in Self.serverCodes {
        let t = ApplePayLimits.serverText(code: c); XCTAssertNotNil(t, c); guard let t else { continue }
        assertOneLanguage(t, lang)
        XCTAssertTrue(t.contains(lang == "zh" ? "钱没有动" : "No money moved"), "\(c) \(lang)")
        if c != "bad_amount" { XCTAssertTrue(t.contains(lang == "zh" ? "从 Coinbase 钱包转入" : "Move in from Coinbase Wallet"), "\(c) \(lang)") }
      }
      XCTAssertNil(ApplePayLimits.serverText(code: "applepay_not_enabled"), "non-limit codes keep their own text")
      XCTAssertNil(ApplePayLimits.serverText(code: nil))
    }
    Loc.override = "en"
    XCTAssertEqual(ApplePayLimits.serverText(code: "coinbase_daily_transaction_limit_exceeded"), ApplePayLimits.serverText(code: "coinbase_daily_amount_limit_exceeded"))
    XCTAssertEqual(ApplePayLimits.serverText(code: "coinbase_guest_transaction_limit"), ApplePayLimits.serverText(code: "coinbase_guest_transaction_count"), "both guest-limit server codes share the neutral fallback text")
    for c in ["coinbase_guest_transaction_limit", "coinbase_guest_transaction_count"] {
      let t = ApplePayLimits.serverText(code: c) ?? ""
      for bad in ["7 天", "7 days", "15", "次数", "purchases"] { XCTAssertFalse(t.contains(bad), "\(c) must not say \(bad): \(t)") }
    }
  }

  func testWidgetErrorCodes() {
    for lang in ["zh", "en"] {
      Loc.override = lang
      for c in Self.widgetCodes { let t = ApplePayLimits.widgetText(code: c); XCTAssertNotNil(t, c); assertOneLanguage(t ?? "", lang); XCTAssertTrue((t ?? "").contains(lang == "zh" ? "从 Coinbase 钱包转入" : "Move in from Coinbase Wallet"), c) }
      XCTAssertNil(ApplePayLimits.widgetText(code: "ERROR_CODE_SOMETHING_NEW")); XCTAssertNil(ApplePayLimits.widgetText(code: nil))
      assertOneLanguage(ApplePayLimits.genericWidgetText, lang)
    }
    Loc.override = "en"
    XCTAssertTrue(ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_TRANSACTION_LIMIT")!.contains("No money moved"))
    for lang in ["zh", "en"] {   // #157: if the hosted-page fallback itself fails, show the accurate amount-limit text (7 days OK, no count)
      Loc.override = lang
      let t = ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_TRANSACTION_LIMIT") ?? ""
      XCTAssertTrue(t.contains(lang == "zh" ? "7 天" : "7 days"), t)
      for bad in ["15", "次数", "purchases", "times in total"] { XCTAssertFalse(t.contains(bad), "\(bad) in \(t)") }
    }
    XCTAssertTrue(ApplePayLimits.widgetText(code: "error_code_guest_transaction_count")!.contains("No money moved"), "case-insensitive")
  }

  func testPayPageEventsCarryTheCodeAndNeverShowCoinbaseEnglish() {
    let e = ApplePayOnramp.event(["eventName": "onramp_api.commit_error", "data": ["errorCode": "ERROR_CODE_GUEST_TRANSACTION_LIMIT", "errorMessage": "Guest transaction limit reached"]])
    XCTAssertEqual(e, .coded("ERROR_CODE_GUEST_TRANSACTION_LIMIT", "Guest transaction limit reached"))
    XCTAssertEqual(ApplePayOnramp.event(#"{"eventName":"onramp_api.session_error","errorCode":"ERROR_CODE_GUEST_TRANSACTION_COUNT"}"#), .coded("ERROR_CODE_GUEST_TRANSACTION_COUNT", "onramp_api.session_error"))
    XCTAssertEqual(ApplePayOnramp.event(["eventName": "onramp_api.commit_error", "data": ["errorMessage": "Card declined"]]), .error("Card declined"), "no code -> as before")
    XCTAssertEqual(ApplePayOnramp.event(["eventName": "onramp_api.commit_error", "data": ["errorCode": " ", "errorMessage": "x"]]), .error("x"))
    for lang in ["zh", "en"] {
      Loc.override = lang
      let limit = ApplePayOnramp.errorText(e!); XCTAssertEqual(limit, ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_TRANSACTION_LIMIT"))
      let unknown = ApplePayOnramp.errorText(.coded("ERROR_CODE_SOMETHING_NEW", "Some English text from Coinbase")); XCTAssertEqual(unknown, ApplePayLimits.genericWidgetText)
      XCTAssertFalse(unknown!.contains("Some English text")); XCTAssertEqual(ApplePayOnramp.errorText(.error("Card declined")), ApplePayLimits.genericWidgetText)
      XCTAssertNil(ApplePayOnramp.errorText(.started)); XCTAssertNil(ApplePayOnramp.errorText(.canceled))
    }
  }

  func testOfficialWidgetCodesAndAliases() {
    // Official names: https://docs.cdp.coinbase.com/onramp/headless-onramp/overview (onramp_api.commit_error)
    for lang in ["zh", "en"] {
      Loc.override = lang
      XCTAssertEqual(ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_CARD_SOFT_DECLINED"), ApplePayLimits.widgetText(code: "ERROR_CODE_CARD_SOFT_DECLINED"), "unofficial spelling is a harmless alias")
      XCTAssertEqual(ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_CARD_PREPAID_DECLINED"), ApplePayLimits.widgetText(code: "ERROR_CODE_CARD_PREPAID_DECLINED"))
      XCTAssertEqual(ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_DAILY_TRANSACTION_COUNT"), ApplePayLimits.widgetText(code: "ERROR_CODE_DAILY_TRANSACTION_COUNT"))
      XCTAssertEqual(ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_DAILY_TRANSACTION_COUNT"), ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_DAILY_TRANSACTION_LIMIT"))
      let soft = ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_CARD_SOFT_DECLINED")!
      XCTAssertTrue(soft.contains(lang == "zh" ? "没有加到钱包" : "nothing was added"), soft)
      XCTAssertFalse(soft.contains("ERROR_CODE"), "never show the raw code")
    }
    Loc.override = "en"
    XCTAssertNotEqual(ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_CARD_SOFT_DECLINED"), ApplePayLimits.widgetText(code: "ERROR_CODE_GUEST_CARD_PREPAID_DECLINED"))
    XCTAssertNotNil(ApplePayLimits.widgetText(code: "ERROR_CODE_INTERNAL"))
    XCTAssertEqual(ApplePayLimits.widgetText(code: "ERROR_CODE_INTERNAL"), ApplePayLimits.genericWidgetText)
  }

  /// zh text: no Latin words except our own product names; en text: no Chinese characters.
  func assertOneLanguage(_ s: String, _ lang: String, file: StaticString = #filePath, line: UInt = #line) {
    if lang == "zh" {
      var r = s; for w in ["Coinbase", "Apple Pay", "Kipurse", "USDC", "Face ID", "Base"] { r = r.replacingOccurrences(of: w, with: "") }
      XCTAssertNil(r.range(of: "[A-Za-z]", options: .regularExpression), "Latin letters in zh text: \(s)", file: file, line: line)
    } else {
      XCTAssertNil(s.range(of: "[\u{4E00}-\u{9FFF}「」，。（）]", options: .regularExpression), "Chinese in en text: \(s)", file: file, line: line)
    }
  }
}
