// SPDX-License-Identifier: Apache-2.0
import XCTest

/// decision 273 (owner t1567 "[zh]"): top-up screen in zh + en, demo data only. Main entry = Coinbase-hosted purchase page; Apple Pay stays below. t1570: no purchase-count / limit wording on any of these screens.
final class T1567HostedTopUpShotsUITests: XCTestCase {
  var app: XCUIApplication!
  @MainActor func shot(_ n: String) { sleep(1); let a = XCTAttachment(screenshot: app.screenshot()); a.name = n; a.lifetime = .keepAlways; add(a) }
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func all(_ L: String) {
    app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US", "-demo", "main", "-tab", "home", "-kpApplePayMock"]
    app.launch(); sleep(3)
    let d = el("home.deposit"); XCTAssertTrue(d.waitForExistence(timeout: 10), L); d.tap(); sleep(2)
    let h = el("deposit.hosted"); XCTAssertTrue(h.waitForExistence(timeout: 8), "hosted main entry (\(L))")
    let ap = el("deposit.applepay"); XCTAssertTrue(ap.waitForExistence(timeout: 8), "Apple Pay secondary entry (\(L))")
    XCTAssertLessThan(h.frame.minY, ap.frame.minY, "hosted entry is above Apple Pay (\(L))")
    shot("\(L)-01-deposit-hosted-main-applepay-below")
    let copy = el("hosted.entry.copy").label
    if L == "zh" { XCTAssertFalse(copy.range(of: "[A-Za-z]{3,}", options: .regularExpression) != nil && copy.replacingOccurrences(of: "Coinbase", with: "").replacingOccurrences(of: "USDC", with: "").range(of: "[A-Za-z]{2,}", options: .regularExpression) != nil, "zh copy has English words: \(copy)") }
    else { XCTAssertNil(copy.range(of: "[\\u4e00-\\u9fff]", options: .regularExpression), "en copy has Chinese: \(copy)") }
    for bad in ["15", "次数", "15-purchase", "purchase limit"] { XCTAssertFalse(copy.contains(bad), "\(L) entry copy must not say \(bad): \(copy)") }
    h.tap(); sleep(2)
    XCTAssertTrue(el("hosted.open").waitForExistence(timeout: 8), L); shot("\(L)-02-hosted-intro")
    el("hosted.open").tap(); XCTAssertTrue(el("hosted.demoPage").waitForExistence(timeout: 8), L); shot("\(L)-03-hosted-demo-page")
    el("hosted.demoDone").tap(); sleep(2); shot("\(L)-04-hosted-checking")
    let ck = el("hosted.checking"); XCTAssertTrue(ck.waitForExistence(timeout: 6), L)
    XCTAssertFalse(ck.label.hasSuffix("…") && ck.label.count < 6, "checking text is whole: \(ck.label)")
    XCTAssertLessThanOrEqual(ck.frame.maxX, app.frame.width + 0.5, "checking text not clipped right"); XCTAssertGreaterThanOrEqual(ck.frame.minX, -0.5)
    XCTAssertGreaterThan(ck.frame.height, 15)
    let seen = [copy, ck.label].joined(separator: "\n")
    for bad in ["15", "次数", "times in total", "purchase limit", "15-purchase"] { XCTAssertFalse(seen.contains(bad), "\(L) must not say \(bad): \(seen)") }
  }
  @MainActor func testZh() { all("zh") }
  @MainActor func testEn() { all("en") }
}
