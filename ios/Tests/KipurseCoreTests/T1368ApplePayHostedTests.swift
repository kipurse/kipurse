// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1368 (decision 172, carrying out decision 168): "[zh]" opens Coinbase's hosted buy page in the in-app browser; the app collects no
/// email or phone number and calls no guest-checkout endpoint. SwiftPM does not build the app target, so these are source guards plus the
/// core Onramp parsing the button depends on.
final class T1368ApplePayHostedTests: XCTestCase {
  private var root: URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() }
  private func src(_ f: String) throws -> String { try String(contentsOf: root.appendingPathComponent(f), encoding: .utf8) }
  /// Code only: comments and string literals are the explanation texts, so drop `//` comments before scanning for calls.
  private func code(_ s: String) -> String { s.split(separator: "\n", omittingEmptySubsequences: false).map { l -> Substring in
    if let r = l.range(of: "///") { return l[..<r.lowerBound] }; if let r = l.range(of: " // ") { return l[..<r.lowerBound] }; return l }.joined(separator: "\n") }

  func testSheetCollectsNoContactAndCallsNoGuestEndpoint() throws {
    let s = code(try src("App/Sources/ApplePayHosted.swift"))
    for bad in ["TextField", "SecureField", "keyboardType", "phone/onramp/applepay", "verify/start", "verify/submit", "\"order\"", "\"status\"", "validPhone", "validEmail", "ApplePayOnramp", "OnrampPayWebView", "WKWebView", "agreedAt", "Guest Checkout", "guest-checkout"] {
      XCTAssertFalse(s.contains(bad), "ApplePayHosted.swift must not contain \(bad)")
    }
    XCTAssertTrue(s.contains("phone/onramp/session")); XCTAssertTrue(s.contains("\"applePay\": true"))
    XCTAssertTrue(s.contains("OnrampReply.parse"), "only a Coinbase session page the core parser accepts is ever opened")
    XCTAssertTrue(s.contains("openFreePage"), "in-app browser, same as account opening")
    XCTAssertTrue(s.contains("onrampPendingRef") && s.contains("OnrampBaseline.read"), "arrival is verified, never assumed")
    XCTAssertFalse(s.contains("UIApplication.shared.open"), "never leaves the app for Safari")
  }
  func testNoGuestCheckoutCopyAnywhereInTheUI() throws {
    let s = try src("App/Sources/ApplePayHosted.swift")
    for bad in ["不用登录 Coinbase", "No Coinbase account or sign-in", "访客结账", "Guest Checkout", "美国手机号", "US mobile number", "发送验证码", "Send code"] { XCTAssertFalse(s.contains(bad), "stale guest-checkout copy: \(bad)") }
    // zh and en come in pairs: every T("zh", "en") has both halves non-empty and they are not the same string
    let re = try NSRegularExpression(pattern: #"T\("([^"]+)",\s*"([^"]+)"\)"#)
    let ns = s as NSString; let ms = re.matches(in: s, range: NSRange(location: 0, length: ns.length))
    XCTAssertGreaterThanOrEqual(ms.count, 12)
    for m in ms { let zh = ns.substring(with: m.range(at: 1)), en = ns.substring(with: m.range(at: 2)); XCTAssertNotEqual(zh, en)
      XCTAssertNotNil(zh.range(of: "\\p{Han}", options: .regularExpression), "zh half has Chinese: \(zh)"); XCTAssertNil(en.range(of: "\\p{Han}", options: .regularExpression), "en half has no Chinese: \(en)") }
  }
  func testButtonLabelStaysAndRoutesToTheSheet() throws {
    let v = try src("App/Sources/MainnetViews.swift")
    XCTAssertTrue(v.contains("T(\"Apple Pay 充值\", \"Add money with Apple Pay\")"), "the button label stays")
    XCTAssertTrue(v.contains("ApplePayHostedSheet().environmentObject(m)")); XCTAssertTrue(v.contains("deposit.applepay"))
  }
  /// Review item (REVIEW-1 A1-A3/D1): the guest-checkout sheet is gone from the app for good; no file under App/ names it or its phone/email controls.
  func testGuestSheetIsGone() throws {
    XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("App/Sources/ApplePayBuy.swift").path))
    let dir = root.appendingPathComponent("App/Sources"); let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
    XCTAssertGreaterThan(files.count, 20)
    for f in files { let s = try String(contentsOf: dir.appendingPathComponent(f), encoding: .utf8)
      for bad in ["ApplePayBuySheet", "applepay.phone", "applepay.email", "phone/onramp/applepay", "OnrampPayWebView"] { XCTAssertFalse(s.contains(bad), "\(f) still has \(bad)") } }
  }
  func testVersion113() throws { XCTAssertTrue(try src("project.yml").contains("CURRENT_PROJECT_VERSION: \"113\"")) }
  func testOnlyACoinbaseSessionPageWithATokenOpens() {
    let ok = "https://pay.coinbase.com/buy/select-asset?sessionToken=T&defaultNetwork=base&defaultAsset=USDC&defaultPaymentMethod=APPLE_PAY&partnerUserRef=kp-0123456789abcdef01234567"
    XCTAssertEqual(OnrampReply.parse(200, ["ok": true, "ref": "kp-0123456789abcdef01234567", "url": ok]), .open(URL(string: ok)!, ref: "kp-0123456789abcdef01234567"))
    for bad in ["https://evil.example/buy/select-asset?sessionToken=T", "http://pay.coinbase.com/buy/select-asset?sessionToken=T", "https://pay.coinbase.com/buy/select-asset"] {
      if case .open = OnrampReply.parse(200, ["ok": true, "url": bad]) { XCTFail("opened \(bad)") } }
    // not configured / refused by Coinbase -> .fallback, which the sheet reports as "can't open" instead of opening a page we did not address
    if case .open = OnrampReply.parse(200, ["ok": false, "error": "onramp_not_configured", "fallbackUrl": "https://www.coinbase.com/buy/usdc"]) { XCTFail("opened a fallback as a session") }
  }
}
