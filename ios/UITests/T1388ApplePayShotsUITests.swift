// SPDX-License-Identifier: Apache-2.0
import XCTest

/// t1388 (independent review of 113) read-only UI audit, zh + en, demo data only. A tool, never a gate. Every state gets its own launch so each screenshot is a different screen:
/// deposit, Apple Pay ready (default $20 / $100 picked), off, unverified, demo pay page, cancel, error, arriving, arrived, failed, wrong destination, privacy page (top + one shot per swipe).
final class T1388ApplePayShotsUITests: XCTestCase {
  var app: XCUIApplication!
  @MainActor func shot(_ L: String, _ n: String) { sleep(1); let a = XCTAttachment(screenshot: app.screenshot()); a.name = L + "-" + n; a.lifetime = .keepAlways; add(a) }
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func launch(_ L: String, _ tab: String, _ extra: [String]) {
    app?.terminate(); app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US", "-demo", "main", "-tab", tab] + extra
    app.launch(); sleep(3)
  }
  @MainActor func openSheet(_ L: String, _ extra: [String]) -> Bool {
    launch(L, "home", ["-kpApplePayMock"] + extra)
    let d = el("home.deposit"); guard d.waitForExistence(timeout: 10) else { return false }; d.tap(); sleep(2)
    let ap = el("deposit.applepay"); guard ap.waitForExistence(timeout: 8) else { return false }
    var i = 0; while !ap.isHittable && i < 6 { app.swipeUp(); i += 1 }
    ap.tap(); sleep(2); return true
  }
  @MainActor func toPaying() -> Bool { let go = el("applepay.continue"); guard go.waitForExistence(timeout: 6) else { return false }; if !go.isHittable { app.swipeUp() }; go.tap(); return el("applepay.demoPay").waitForExistence(timeout: 8) }
  /// t1397: raw pixels below the status bar (no clock), to tell whether a drag really moved the page.
  @MainActor func mid() -> Data? { let i = app.screenshot().image; guard let c = i.cgImage, let r = c.cropping(to: CGRect(x: 0, y: c.height / 10, width: c.width, height: c.height - c.height / 10)) else { return nil }; return UIImage(cgImage: r).pngData() }
  @MainActor func step() { let s = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75)), e = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)); s.press(forDuration: 0.1, thenDragTo: e, withVelocity: .slow, thenHoldForDuration: 0.5); sleep(2) /* let the scroll indicator fade so a page that did not move compares equal */ }
  @MainActor func all(_ L: String) {
    launch(L, "home", ["-kpApplePayMock"]); let d = el("home.deposit"); if d.waitForExistence(timeout: 10) { d.tap(); sleep(2); shot(L, "01-deposit") }
    if openSheet(L, []) { shot(L, "02-applepay-ready-top"); let a100 = el("applepay.amount.100"); if a100.waitForExistence(timeout: 4) { a100.tap(); shot(L, "03-applepay-ready-amount-100") } /* t1395 decision 179: the ready page has nothing to scroll, so the 2nd shot is a really different state */ }
    if openSheet(L, ["-kpApplePayOff"]) { let go = el("applepay.continue"); if go.waitForExistence(timeout: 6) { if !go.isHittable { app.swipeUp() }; go.tap(); _ = el("applepay.unavailable").waitForExistence(timeout: 8); shot(L, "04-off-unavailable-no-money-moved") } }
    if openSheet(L, ["-kpCBV", "later"]) { _ = el("applepay.needsVerify").waitForExistence(timeout: 8); shot(L, "05-unverified-needs-coinbase-check") }
    if openSheet(L, []), toPaying() { shot(L, "06-paying-demo-page"); el("applepay.demoCancel").tap(); _ = el("applepay.unavailable").waitForExistence(timeout: 4); shot(L, "07-canceled-nothing-paid") }
    if openSheet(L, []), toPaying() { el("applepay.demoError").tap(); _ = el("applepay.unavailable").waitForExistence(timeout: 4); shot(L, "08-error-card-declined") }
    if openSheet(L, ["-kpApplePayStatus", "arriving"]), toPaying() { el("applepay.demoPay").tap(); _ = el("applepay.arriving").waitForExistence(timeout: 8); shot(L, "09-arriving") }
    if openSheet(L, []), toPaying() { el("applepay.demoPay").tap(); _ = el("applepay.arrived").waitForExistence(timeout: 8); shot(L, "10-arrived") }
    if openSheet(L, ["-kpApplePayStatus", "failed"]), toPaying() { el("applepay.demoPay").tap(); sleep(3); shot(L, "11-failed-nothing-reached-wallet") }
    if openSheet(L, ["-kpApplePayStatus", "wrong_destination"]), toPaying() { el("applepay.demoPay").tap(); sleep(3); shot(L, "12-wrong-destination-warning") }
    launch(L, "settings", []); let pv = el("settings.privacy"); var i = 0; while pv.waitForExistence(timeout: 4) && !pv.isHittable && i < 8 { app.swipeUp(); i += 1 }
    if pv.exists { pv.tap(); sleep(2); shot(L, "13-privacy-top"); var prev = mid(); for k in 1...14 { step(); let cur = mid(); if cur == prev { break }; shot(L, "\(13 + k)-privacy-scroll-\(k)"); prev = cur } /* t1397 decision 183: slow drag of ~half a screen with no fling (swipeUp flung to the bottom, so zh-17/zh-18 were near-duplicates); stop as soon as the page stops moving, so every shot shows new text */ }
  }
  @MainActor func testZh() { all("zh") }
  @MainActor func testEn() { all("en") }
}
