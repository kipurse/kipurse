// SPDX-License-Identifier: Apache-2.0
import XCTest

/// t1534 / t1535 / t1536 (decision 250): the Apple Pay sheet's failed Face ID sign-in is guidance with ONE primary button to the in-app
/// "[zh]" screen (coming back shows "[zh]" again), iOS Settings only when Face ID is off; and the 15-time cap is big and true.
/// Uses the DEBUG mock flags only, so no real Face ID, session or server is touched. zh + en screenshots.
final class T1534ApplePayGuideUITests: XCTestCase {
  var app: XCUIApplication!
  let dir = NSTemporaryDirectory() + "t1534-shots"
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func shot(_ n: String) {
    sleep(1)
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    try? app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir + "/" + n + ".png"))
    let a = XCTAttachment(screenshot: app.screenshot()); a.name = n; a.lifetime = .keepAlways; add(a)
  }
  @MainActor func openSheet(_ L: String, _ extra: [String]) -> Bool {
    app?.terminate(); app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-kpStill", "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US", "-demo", "main", "-tab", "home", "-kpApplePayMock"] + extra
    app.launch(); sleep(3)
    let d = el("home.deposit"); guard d.waitForExistence(timeout: 10) else { return false }; d.tap(); sleep(2)
    let ap = el("deposit.applepay"); guard ap.waitForExistence(timeout: 8) else { return false }
    var i = 0; while !ap.isHittable && i < 6 { app.swipeUp(); i += 1 }
    ap.tap(); return el("applepay.intro").waitForExistence(timeout: 8)
  }
  @MainActor func inScreen(_ e: XCUIElement, _ ctx: String) {
    XCTAssertTrue(e.exists, ctx + " exists"); let f = e.frame, s = app.frame
    XCTAssertGreaterThanOrEqual(f.minX, -0.5, ctx + " clipped left"); XCTAssertLessThanOrEqual(f.maxX, s.width + 0.5, ctx + " clipped right")
    XCTAssertLessThanOrEqual(f.maxY, s.height + 0.5, ctx + " clipped bottom"); XCTAssertGreaterThanOrEqual(f.minY, 0, ctx + " clipped top")
  }
  @MainActor func all(_ L: String) {
    // 1) t1570: the note says only the dollar facts; no count line and no "remove the limit" block exist any more
    XCTAssertTrue(openSheet(L, ["-kpApplePayNoSession", "-kpApplePayUnbound"]), L + " open")
    let note = el("applepay.limits"); XCTAssertTrue(note.waitForExistence(timeout: 6), L + " limits note")
    XCTAssertFalse(el("applepay.limits.count").exists, L + " no count line"); XCTAssertFalse(el("applepay.limits.removeTitle").exists, L + " no remove block")
    shot("\(L)-01-limits-note")
    app.swipeUp(); shot("\(L)-02-limits-end")
    let all = el("applepay.limits").label
    for bad in ["不登录", "自己的页面", "without a Coinbase login", "own page", "15", "次数", "times in total"] { XCTAssertFalse(all.contains(bad), L + " must not say " + bad) }
    // Continue lives in the pinned bottom bar: no scrolling back (a swipe down at the top would dismiss the sheet)
    // 2) Continue -> approved prompt -> confirm -> sign-in fails (unbound): guidance + ONE primary button, no bare red error
    let go = el("applepay.continue"); XCTAssertTrue(go.waitForExistence(timeout: 4), L + " continue"); go.tap()
    XCTAssertTrue(el("applepay.faceid.confirm").waitForExistence(timeout: 6), L + " confirm button")
    el("applepay.faceid.confirm").tap()
    XCTAssertTrue(el("applepay.guide.bind").waitForExistence(timeout: 6), L + " guide button")
    XCTAssertTrue(el("applepay.guide").exists, L + " guide text")
    XCTAssertFalse(el("applepay.faceid.confirm").exists, L + " confirm hidden while guiding")
    XCTAssertFalse(el("applepay.demoPay").exists, L + " order not placed")
    XCTAssertTrue(el("applepay.guide").label.contains(L == "zh" ? "在这台 iPhone 上开启 Face ID 批准" : "Turn on Face ID approvals on this iPhone"), el("applepay.guide").label)
    XCTAssertTrue(el("applepay.guide.bind").label.contains(L == "zh" ? "开启 Face ID 批准" : "Turn on Face ID approvals"), el("applepay.guide.bind").label)
    inScreen(el("applepay.guide.bind"), L + " bind button"); inScreen(el("applepay.guide.line"), L + " bar line")
    shot("\(L)-03-guide")
    // 3) the button opens the in-app screen; coming back shows the confirm button again (Face ID only after that tap)
    el("applepay.guide.bind").tap(); sleep(2)
    XCTAssertFalse(el("applepay.guide.bind").exists, L + " left the sheet page for the bind screen")
    shot("\(L)-04-bind-screen")
    // the screen's own round back button (top-left, custom chrome)
    let backs = app.buttons.allElementsBoundByIndex.filter { $0.exists && $0.frame.minY < 130 && $0.frame.minX < 90 && $0.frame.width < 80 }
    XCTAssertFalse(backs.isEmpty, L + " back button"); backs.first?.tap()
    XCTAssertTrue(el("applepay.faceid.confirm").waitForExistence(timeout: 6), L + " confirm button is back")
    XCTAssertFalse(el("applepay.guide.bind").exists, L + " guidance cleared")
    XCTAssertFalse(el("applepay.demoPay").exists, L + " Face ID/order wait for the tap")
    shot("\(L)-05-back-confirm")
    el("applepay.faceid.confirm").tap()
    XCTAssertTrue(el("applepay.demoPay").waitForExistence(timeout: 8), L + " order placed after the confirm tap")
    // 4) Face ID off for the whole app: iOS Settings button (only here)
    XCTAssertTrue(openSheet(L, ["-kpApplePayNoSession", "-kpApplePayFaceOff"]), L + " open 2")
    let go2 = el("applepay.continue"); XCTAssertTrue(go2.waitForExistence(timeout: 4)); go2.tap()
    XCTAssertTrue(el("applepay.faceid.confirm").waitForExistence(timeout: 6)); el("applepay.faceid.confirm").tap()
    XCTAssertTrue(el("applepay.settings.open").waitForExistence(timeout: 6), L + " settings button")
    XCTAssertFalse(el("applepay.guide.bind").exists, L + " no bind button when Face ID is off")
    inScreen(el("applepay.settings.open"), L + " settings button"); inScreen(el("applepay.settings.line"), L + " settings line")
    shot("\(L)-06-faceid-off")
  }
  @MainActor func testZH() { all("zh") }
  @MainActor func testEN() { all("en") }
}
