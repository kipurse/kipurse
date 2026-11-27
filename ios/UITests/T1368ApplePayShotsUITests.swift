// SPDX-License-Identifier: Apache-2.0
import XCTest

/// t1368 (decision 172) read-only UI audit of the deposit entry and the Apple Pay [zh] sheet, zh + en, demo data only. A tool, never a gate.
final class T1368ApplePayShotsUITests: XCTestCase {
  var app: XCUIApplication!
  @MainActor func shot(_ L: String, _ n: String) { sleep(1); let a = XCTAttachment(screenshot: app.screenshot()); a.name = L + "-" + n; a.lifetime = .keepAlways; add(a) }
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func run(_ L: String, _ extra: [String], _ tag: String, tapContinue: Bool) {
    app?.terminate(); app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US", "-demo", "main", "-tab", "home", "-kpApplePayMock"] + extra
    app.launch(); sleep(3)
    let d = el("home.deposit"); guard d.waitForExistence(timeout: 10) else { return }; d.tap(); sleep(2)
    if tag == "deposit" { shot(L, "1-deposit"); }
    let ap = el("deposit.applepay"); guard ap.waitForExistence(timeout: 8) else { return }
    var i = 0; while !ap.isHittable && i < 6 { app.swipeUp(); i += 1 }
    ap.tap(); sleep(2); shot(L, "2-applepay-" + tag)
    if tapContinue { let go = el("applepay.continue"); if go.waitForExistence(timeout: 5) { if !go.isHittable { app.swipeUp() }; shot(L, "3-applepay-" + tag + "-scrolled"); go.tap(); sleep(2); shot(L, "4-after-continue-" + tag); let pay = el("applepay.demoPay"); if pay.waitForExistence(timeout: 4) { pay.tap(); sleep(2); shot(L, "5-arrived-" + tag) } } }
  }
  @MainActor func testZh() { run("zh", [], "deposit", tapContinue: false); run("zh", [], "ready", tapContinue: true); run("zh", ["-kpApplePayOff"], "off", tapContinue: true); run("zh", ["-kpCBV", "later"], "unverified", tapContinue: false) }
  @MainActor func testEn() { run("en", [], "deposit", tapContinue: false); run("en", [], "ready", tapContinue: true); run("en", ["-kpApplePayOff"], "off", tapContinue: true); run("en", ["-kpCBV", "later"], "unverified", tapContinue: false) }
}
