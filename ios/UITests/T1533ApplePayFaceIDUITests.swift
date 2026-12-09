// SPDX-License-Identifier: Apache-2.0
import XCTest

/// t1533s7623 (decision 248): no Face ID on opening the Apple Pay sheet; after Continue with no session, the approved prompt and
/// "[zh]" button appear; tapping it (mock: no real Face ID) then places the order. KYC is still enforced. zh + en screenshots.
final class T1533ApplePayFaceIDUITests: XCTestCase {
  var app: XCUIApplication!
  let dir = NSTemporaryDirectory() + "t1533-shots"
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func shot(_ n: String) {
    sleep(1)
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    try? app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir + "/" + n + ".png"))
    let a = XCTAttachment(screenshot: app.screenshot()); a.name = n; a.lifetime = .keepAlways; add(a)
  }
  @MainActor func launch(_ L: String, _ extra: [String]) {
    app?.terminate(); app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-kpStill", "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US", "-demo", "main", "-tab", "home", "-kpApplePayMock"] + extra
    app.launch(); sleep(3)
  }
  @MainActor func openSheet(_ L: String, _ extra: [String]) -> Bool {
    launch(L, extra)
    let d = el("home.deposit"); guard d.waitForExistence(timeout: 10) else { return false }; d.tap(); sleep(2)
    let ap = el("deposit.applepay"); guard ap.waitForExistence(timeout: 8) else { return false }
    var i = 0; while !ap.isHittable && i < 6 { app.swipeUp(); i += 1 }
    ap.tap(); return el("applepay.intro").waitForExistence(timeout: 8) || el("applepay.needsVerify").waitForExistence(timeout: 8)
  }
  @MainActor func all(_ L: String) {
    // 1. Open with no session: Continue is there, Face ID prompt is not (0A#2 — no Face ID on open)
    XCTAssertTrue(openSheet(L, ["-kpApplePayNoSession"]), L + " open")
    XCTAssertTrue(el("applepay.continue").waitForExistence(timeout: 6), L + " continue on open")
    XCTAssertFalse(el("applepay.faceid.prompt").exists, L + " no Face ID prompt on open")
    XCTAssertFalse(el("applepay.faceid.confirm").exists, L + " no confirm button on open")
    shot("\(L)-01-open-no-faceid")
    // 2. Tap Continue -> approved prompt + button, order is not placed
    let go = el("applepay.continue"); if !go.isHittable { app.swipeUp() }; go.tap()
    XCTAssertTrue(el("applepay.faceid.prompt").waitForExistence(timeout: 6), L + " prompt after continue")
    XCTAssertTrue(el("applepay.faceid.confirm").exists, L + " confirm button")
    XCTAssertFalse(el("applepay.demoPay").exists, L + " order not placed yet")
    let prompt = el("applepay.faceid.prompt").label
    XCTAssertTrue(prompt.contains(L == "zh" ? "请用 Face ID 确认一下" : "Please confirm with Face ID"), L + " prompt text: \(prompt)")
    let btn = el("applepay.faceid.confirm").label
    XCTAssertTrue(btn.contains(L == "zh" ? "确认并继续" : "Confirm and continue"), L + " button text: \(btn)")
    shot("\(L)-02-needs-faceid")
    // 3. Tap confirm -> mock session, then the order is placed (demo pay page)
    el("applepay.faceid.confirm").tap()
    XCTAssertTrue(el("applepay.demoPay").waitForExistence(timeout: 8), L + " order placed after confirm")
    XCTAssertFalse(el("applepay.faceid.prompt").exists, L + " prompt gone after confirm")
    shot("\(L)-03-placed-after-confirm")
    // 4. Real network error (session present) keeps the existing connect text, no Face ID prompt
    XCTAssertTrue(openSheet(L, ["-kpApplePayNetErr"]), L + " net open")
    let go2 = el("applepay.continue"); XCTAssertTrue(go2.waitForExistence(timeout: 6), L + " continue net"); if !go2.isHittable { app.swipeUp() }; go2.tap()
    XCTAssertTrue(el("applepay.unavailable").waitForExistence(timeout: 6), L + " network error shown")
    XCTAssertFalse(el("applepay.faceid.confirm").exists, L + " network is not a Face ID prompt")
    shot("\(L)-04-network-keeps-connect-text")
    // 5. KYC still required: unverified never reaches Continue or the Face ID button
    XCTAssertTrue(openSheet(L, ["-kpApplePayNoSession", "-kpCBV", "later"]), L + " kyc open")
    XCTAssertTrue(el("applepay.needsVerify").waitForExistence(timeout: 8), L + " kyc gate")
    XCTAssertFalse(el("applepay.continue").exists, L + " no continue while unverified")
    XCTAssertFalse(el("applepay.faceid.confirm").exists, L + " no Face ID button while unverified")
    shot("\(L)-05-kyc-still-enforced")
    // 6. After a confirmed mock session, a not_verified reply still opens the KYC page (PGATE is not skipped)
    XCTAssertTrue(openSheet(L, ["-kpApplePayNoSession", "-kpApplePayErr", "not_verified"]), L + " pgate open")
    let go3 = el("applepay.continue"); XCTAssertTrue(go3.waitForExistence(timeout: 6), L + " continue pgate"); if !go3.isHittable { app.swipeUp() }; go3.tap()
    XCTAssertTrue(el("applepay.faceid.confirm").waitForExistence(timeout: 6), L + " confirm first")
    el("applepay.faceid.confirm").tap()
    XCTAssertTrue(el("applepay.needsVerify").waitForExistence(timeout: 8), L + " PGATE still after confirm")
    XCTAssertFalse(el("applepay.demoPay").exists, L + " order not placed when unverified")
    shot("\(L)-06-pgate-after-confirm")
  }
  @MainActor func testZh() { all("zh") }
  @MainActor func testEn() { all("en") }
}
