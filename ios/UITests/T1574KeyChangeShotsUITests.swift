// SPDX-License-Identifier: Apache-2.0
import XCTest

/// decision 286 App 130 (owner t1574s7960): "[zh]" on a new phone, zh + en, light + dark. Demo data only (-kpKeyChange, Debug).
final class T1574KeyChangeShotsUITests: XCTestCase {
  var app: XCUIApplication!
  override func setUp() { continueAfterFailure = false }
  @MainActor func shot(_ n: String) { sleep(1); let a = XCTAttachment(screenshot: app.screenshot()); a.name = n; a.lifetime = .keepAlways; add(a) }
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func launch(_ L: String, dark: Bool, mode: String) {
    app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US",
                           "-demo", "main", "-tab", "home", dark ? "-kpDark" : "-kpLight", "-kpKeyChange", mode]
    app.launch(); sleep(3)
  }
  @MainActor func clean(_ s: String, _ L: String) {
    for bad in ["抗量子", "量子", "每次用完就换", "15 次", "15 times", "次数", "quantum", "Quantum", "post-quantum", "PQ-safe"] { XCTAssertNil(s.range(of: bad, options: .caseInsensitive), "\(L) must not say \(bad): \(s)") }
    if L == "en" { XCTAssertNil(s.range(of: "[\\u4e00-\\u9fff]", options: .regularExpression), "en has Chinese: \(s)") }
  }
  @MainActor func allText() -> String { app.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: "\n") }
  @MainActor func waitHittable(_ e: XCUIElement, _ t: TimeInterval = 6) -> Bool {
    let x = expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: e); return XCTWaiter().wait(for: [x], timeout: t) == .completed }
  @MainActor func flow(_ L: String, dark: Bool) {
    let tag = "\(L)-\(dark ? "dark" : "light")"
    launch(L, dark: dark, mode: "awaiting")
    let card = el("keychange.card"); XCTAssertTrue(card.waitForExistence(timeout: 10), tag)
    XCTAssertTrue(card.label.contains(L == "zh" ? "你换了手机，点这里重新确认 2 个信任" : "You moved to a new phone. Tap here to re-confirm 2 trusts"), card.label)   // Claude #163: the card asks the owner to act
    XCTAssertFalse(card.label.contains(L == "zh" ? "几分钟后会自动继续" : "continue on their own"), "the AI line is not the card")
    shot("\(tag)-01-home-card-holding"); clean(card.label, L)
    card.tap()
    let title = el("keychange.title"); XCTAssertTrue(title.waitForExistence(timeout: 8), tag)
    XCTAssertEqual(title.label, L == "zh" ? "重新确认 2 个信任" : "Re-confirm 2 trusts")
    for i in 0..<2 { let t = el("keychange.item.\(i)"); XCTAssertTrue(t.waitForExistence(timeout: 5)); XCTAssertEqual(t.value as? String, "1", "item \(i) kept by default (\(tag))") }
    do {   // Claude #164: at rest the primary button and the Face ID line sit above the floating tab bar
      let cb0 = el("keychange.confirm"), tb0 = app.tabBars.firstMatch; let top0 = tb0.exists ? tb0.frame.minY : app.frame.maxY - 110
      let ok0 = waitHittable(cb0); if !ok0 { shot("\(tag)-FAIL-confirm-not-hittable") }; XCTAssertTrue(ok0, tag); XCTAssertLessThan(cb0.frame.maxY, top0, "button under the tab bar (\(tag) 02)")
    }
    let pm = el("keychange.message"); XCTAssertTrue(pm.waitForExistence(timeout: 4))
    XCTAssertTrue(allText().contains(L == "zh" ? "最多 10 分钟" : "up to 10 minutes"), "paused line"); XCTAssertTrue(allText().contains(L == "zh" ? "正在换手机钥匙，几分钟后会自动继续" : "Payments will continue on their own"), "what the AI is told")
    XCTAssertTrue(allText().contains(L == "zh" ? "下单身份 0x1c2D" : "Order signer 0x1c2D"), "kind 5 shows the signer address in full")
    shot("\(tag)-02-reconfirm-all-kept"); clean(allText(), L)
    let row = el("keychange.item.1")
    for _ in 0..<3 where !row.switches.firstMatch.isHittable { app.swipeUp(); sleep(1) }   // 131: the select/search row moves item 1 lower; bring its switch above the pinned button
    for _ in 0..<3 where (row.value as? String) != "0" {
      let sw = row.switches.firstMatch
      if sw.exists && sw.isHittable { sw.tap() } else { row.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap() }
      sleep(1)
    }
    XCTAssertEqual(el("keychange.item.1").value as? String, "0", "untickable")
    XCTAssertEqual(el("keychange.title").label, L == "zh" ? "重新确认 1 个信任" : "Re-confirm 1 trust")
    shot("\(tag)-03-one-unticked")
    let b = el("keychange.confirm"); if !b.isHittable { app.swipeUp() }; b.tap()
    let d = el("keychange.done"); XCTAssertTrue(d.waitForExistence(timeout: 6), tag)
    XCTAssertTrue(d.label.contains(L == "zh" ? "已保留 1 个信任，去掉 1 个" : "Kept 1, removed 1"), d.label)
    shot("\(tag)-04-done"); clean(allText(), L)
    app.terminate()
    launch(L, dark: dark, mode: "late")
    let c2 = el("keychange.card"); XCTAssertTrue(c2.waitForExistence(timeout: 10), tag)
    XCTAssertTrue(c2.label.contains(L == "zh" ? "新手机还没重新确认信任。打开启付确认一次，之前的信任就会恢复。" : "The new phone has not re-confirmed your trusts yet."), c2.label)
    XCTAssertFalse(c2.label.contains(L == "zh" ? "换钥匙没完成" : "did not finish"), "plan B late never shows screen 07"); XCTAssertFalse(el("keychange.notCompleted").exists, "no screen 07 on resign_late"); shot("\(tag)-05-home-card-late"); c2.tap()
    XCTAssertTrue(el("keychange.message").waitForExistence(timeout: 6)); XCTAssertTrue(el("keychange.skipped").exists, "cancelled / ended trusts are said to stay gone")
    shot("\(tag)-06-reconfirm-late"); clean(allText(), L)
    // Claude #163 UI 3: scrolled to the end, the Face ID line and the button sit above the floating tab bar
    app.swipeUp(); sleep(1)
    let fl = el("keychange.faceIDLine"), cb = el("keychange.confirm"), tb = app.tabBars.firstMatch
    XCTAssertTrue(fl.exists && cb.exists, tag)
    let barTop = tb.exists ? tb.frame.minY : app.frame.maxY - 110
    XCTAssertLessThan(fl.frame.maxY, barTop, "Face ID line under the tab bar (\(tag))"); XCTAssertLessThan(cb.frame.maxY, barTop, "button under the tab bar (\(tag))")
    shot("\(tag)-06-reconfirm-late-bottom")
    app.terminate()
    launch(L, dark: dark, mode: "notdone")
    let n = el("keychange.notCompleted"); XCTAssertTrue(n.waitForExistence(timeout: 10), tag)
    XCTAssertTrue(n.label.contains(L == "zh" ? "换钥匙没完成，已继续用原来的钥匙。" : "The key change did not finish."), n.label)
    shot("\(tag)-07-home-not-completed")
  }
  @MainActor func testZhLight() { flow("zh", dark: false) }
  @MainActor func testZhDark() { flow("zh", dark: true) }
  @MainActor func testEnLight() { flow("en", dark: false) }
  @MainActor func testEnDark() { flow("en", dark: true) }
}
