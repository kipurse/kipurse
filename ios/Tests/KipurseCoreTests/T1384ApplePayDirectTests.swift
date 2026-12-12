// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1384 (decision 175): every top-up starts inside Kipurse and the USDC lands directly in the user's Kipurse wallet; nothing may stay in a Coinbase account.
/// "[zh]" = Coinbase Headless Onramp embedded order: Coinbase verifies email/phone on its own page, buys and sends to this wallet.
/// SwiftPM does not build the app target, so these are source guards plus the core parsing the sheet depends on.
final class T1384ApplePayDirectTests: XCTestCase {
  private var root: URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() }
  private func src(_ f: String) throws -> String { try String(contentsOf: root.appendingPathComponent(f), encoding: .utf8) }
  private func appSources() throws -> [(String, String)] {
    let dir = root.appendingPathComponent("App/Sources"); let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
    XCTAssertGreaterThan(files.count, 20); return try files.map { ($0, try String(contentsOf: dir.appendingPathComponent($0), encoding: .utf8)) }
  }
  /// Code only: drop `///` and trailing `// ` comments (they explain what is forbidden).
  private func code(_ s: String) -> String { s.split(separator: "\n", omittingEmptySubsequences: false).map { l -> Substring in
    if let r = l.range(of: "///") { return l[..<r.lowerBound] }; if let r = l.range(of: " // ") { return l[..<r.lowerBound] }; return l }.joined(separator: "\n") }

  func testSheetCollectsNoContactAndOnlyPlacesAnEmbeddedOrder() throws {
    let s = code(try src("App/Sources/ApplePayTopUp.swift"))
    // t1485 (owner-approved): the ONLY input in the sheet is the whole-dollar "other amount" field (numberPad, id applepay.custom). Any other TextField / keyboard type / contact hint still fails.
    XCTAssertEqual(s.components(separatedBy: "TextField(").count - 1, 1, "exactly one TextField: the amount field")
    XCTAssertEqual(s.components(separatedBy: "keyboardType(").count - 1, 1); XCTAssertTrue(s.contains("keyboardType(.numberPad)"), "digits only")
    XCTAssertTrue(s.contains("\"applepay.custom\""), "the one field is the amount field")
    for bad in ["textContentType", "emailAddress", "phonePad", ".namePhonePad", "telephoneNumber", "SSN", "birth"] { XCTAssertFalse(s.contains(bad), "ApplePayTopUp.swift must not contain \(bad)") }
    for bad in ["SecureField", "validPhone", "validEmail", "verify/start", "verify/submit", "\"order\"", "agreedAt", "phone/onramp/session", "coinbase.com/buy", "InApp.open", "UIApplication.shared.open", "openFreePage", "fallbackUrl"] {
      XCTAssertFalse(s.contains(bad), "ApplePayTopUp.swift must not contain \(bad)")
    }
    XCTAssertTrue(s.contains("phone/onramp/applepay/")); XCTAssertTrue(s.contains("\"embedded\""))
    XCTAssertTrue(s.contains("ApplePayOnramp.payURL"), "only a Coinbase https pay link is ever loaded")
    XCTAssertTrue(s.contains("navigationDelegate") && s.contains("ApplePayOnramp.allowsNavigation"), "t1401 A2: WebView only navigates to allowed URLs")
    XCTAssertTrue(s.contains("targetFrame") && s.contains("isMainFrame"), "t1402 A2: allowlist is only for the main frame")
    XCTAssertTrue(s.contains("ApplePayOnramp.allowsMessageOrigin") && s.contains("frameInfo.securityOrigin"), "t1401 A2: cbOnramp origin is checked")
    XCTAssertTrue(s.contains("OnrampChainConfirm.confirmed") && s.contains("OnrampBaseline.read"), "arrival shows only after the phone confirms the USDC on chain")
  }
  func testNoCoinbaseHoldPathOrCopyAnywhereInTheApp() throws {
    let stale = ["may stay", "coins may", "币可能先留在", "币还在你的 Coinbase", "still in your Coinbase", "stay in your Coinbase", "留在你的 Coinbase", "BuyWithCoinbaseAccount", "ApplePayBuySheet", "ApplePayHostedSheet", "applepay.phone", "applepay.email"]
    for (f, s) in try appSources() { let c = code(s)
      for bad in stale { XCTAssertFalse(c.contains(bad), "\(f) still has \(bad)") }
      XCTAssertFalse(c.contains("coinbase.com/buy"), "\(f) opens a Coinbase buy page that could leave coins in the account")
      XCTAssertFalse(c.contains("phone/onramp/session") && f != "HostedTopUp.swift", "\(f) calls the hosted-session route outside the t1567 hosted sheet (its destination is always the Kipurse wallet)") }   // t1567: HostedTopUp.swift is the one allowed caller
    XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("App/Sources/ApplePayBuy.swift").path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("App/Sources/ApplePayHosted.swift").path))
  }
  func testUICopyPairsAreCleanAndNothingPromisesAHold() throws {
    let s = try src("App/Sources/ApplePayTopUp.swift")
    for bad in ["不用登录 Coinbase", "No Coinbase account or sign-in", "访客结账页", "美国手机号", "US mobile number", "发送验证码", "Send code"] { XCTAssertFalse(s.contains(bad), "stale guest-checkout copy: \(bad)") }
    let re = try NSRegularExpression(pattern: #"T\("([^"]+)",\s*"([^"]+)"\)"#)
    let ns = s as NSString; let ms = re.matches(in: s, range: NSRange(location: 0, length: ns.length))
    XCTAssertGreaterThanOrEqual(ms.count, 14)
    for m in ms { let zh = ns.substring(with: m.range(at: 1)), en = ns.substring(with: m.range(at: 2)); XCTAssertNotEqual(zh, en)
      XCTAssertNotNil(zh.range(of: "\\p{Han}", options: .regularExpression), "zh half has Chinese: \(zh)"); XCTAssertNil(en.range(of: "\\p{Han}", options: .regularExpression), "en half has no Chinese: \(en)") }
  }
  func testButtonLabelStaysAndRoutesToTheSheet() throws {
    let v = try src("App/Sources/MainnetViews.swift")
    XCTAssertTrue(v.contains("T(\"Apple Pay 充值\", \"Add money with Apple Pay\")"), "the button label stays")
    XCTAssertTrue(v.contains("ApplePayTopUpSheet().environmentObject(m)")); XCTAssertTrue(v.contains("deposit.applepay"))
    XCTAssertFalse(v.contains("HostedOnrampSheet"), "t1475 / decision 217: sandbox Hosted entry is gone")
    XCTAssertTrue(v.contains("deposit.hosted"), "t1567: the Coinbase hosted purchase page is the main top-up entry")
    let a = try src("App/Sources/ApplePayTopUp.swift")
    XCTAssertFalse(a.contains("struct HostedOnrampSheet"), "t1475 / decision 217: sandbox Hosted sheet is gone")
    XCTAssertFalse(a.contains("no real charge"))
    XCTAssertFalse(a.contains("不扣真实的钱"))
    XCTAssertFalse(a.contains("EmailSandbox"), "t1527 / t1528: no session type skips Coinbase Verified on the client")
    let c = try src("App/Sources/CoinbaseSignIn.swift")
    XCTAssertFalse(c.contains("HostedOnrampSheet"))
    XCTAssertFalse(c.contains("不扣真实的钱"), "t1507 (Claude L-3): the sandbox page says exactly what is true")
    XCTAssertFalse(c.contains("No real charge"))
    XCTAssertFalse(c.contains("请不要往里转真钱") || c.contains("EmailSandboxHome"), "t1528s7575: the reviewer sandbox page is deleted with the email sign-in")
    XCTAssertFalse(c.contains("email.hosted"))
    XCTAssertTrue(c.contains("ServerText.isTransportFailure") && c.contains("RescueText.banner"), "R1 offline banner stays")
  }
  func testVersion137() throws { XCTAssertTrue(try src("project.yml").contains("CURRENT_PROJECT_VERSION: \"137\"")) }   // decision 336 137 = DecisionBalance fix (t1606/t1611); was decision 323 136 = decision 323 136 = re-sign-in proves the key first (grant at sign-in); was decision 320 135 = sign_in_first has a way out (Settings button + wording); was 134 = balance refresh parallel; decision 318 134 = balance refresh parallel; 133 = KIP-55 one PhoneBinding answer; 132 = KIP-54 unbound reason; decision 287 131 = many trusts (paging, 2000 cap, batches, Multicall3); 130 = key change re-confirm screen; t1553s7759: 124 = KIP-49 App part (v4 patch, MoveFollow chain [V5.5, v5.5s]); was 123 = t1530 caps speed + t1531/1532 withdraw vault read + t1533 Apple Pay option B (OpeningV56.enabled still false); was 122 = opening entry / upgrade row
  func testOnlyACoinbaseHttpsPayLinkLoads() {
    XCTAssertNotNil(ApplePayOnramp.payURL(["url": "https://pay.coinbase.com/v2/api-onramp/embedded?x=1"]))
    for bad in ["https://evil.example/x", "http://pay.coinbase.com/x", "https://coinbase.com.evil.example/x", "javascript:alert(1)"] { XCTAssertNil(ApplePayOnramp.payURL(["url": bad]), bad) }
    XCTAssertNil(ApplePayOnramp.payURL(["ok": false, "error": "applepay_not_enabled"]), "not enabled -> nothing loads")
  }
}
