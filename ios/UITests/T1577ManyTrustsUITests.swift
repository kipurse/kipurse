// SPDX-License-Identifier: Apache-2.0
import XCTest

/// decision 287 App 131 (owner t1577s7996): many trusts — 500 shown + 1 over the 2000 cap line, select all / none (none asks again), search, sort.
/// Demo data only (-kpKeyChange many, Debug). zh + en, light + dark.
final class T1577ManyTrustsUITests: XCTestCase {
  var app: XCUIApplication!
  override func setUp() { continueAfterFailure = false }
  @MainActor func shot(_ n: String) { sleep(1); let a = XCTAttachment(screenshot: app.screenshot()); a.name = n; a.lifetime = .keepAlways; add(a) }
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func waitHittable(_ e: XCUIElement, _ t: TimeInterval = 6) -> Bool {
    let x = expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: e); return XCTWaiter().wait(for: [x], timeout: t) == .completed }
  @MainActor func flow(_ L: String, dark: Bool) {
    let zh = L == "zh", tag = "\(L)-\(dark ? "dark" : "light")"
    app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-AppleLanguages", zh ? "(zh-Hans)" : "(en)", "-AppleLocale", zh ? "zh_CN" : "en_US",
                           "-demo", "main", "-tab", "home", dark ? "-kpDark" : "-kpLight", "-kpKeyChange", "many"]
    app.launch(); sleep(3)
    let card = el("keychange.card"); XCTAssertTrue(card.waitForExistence(timeout: 10), tag)
    XCTAssertTrue(card.label.contains(zh ? "重新确认 500 个信任" : "re-confirm 500 trusts"), card.label); card.tap()
    let title = el("keychange.title"); XCTAssertTrue(title.waitForExistence(timeout: 8), tag)
    XCTAssertEqual(title.label, zh ? "重新确认 500 个信任" : "Re-confirm 500 trusts", "all 500 kept by default, no silent cap")
    let over = el("keychange.overLimit"); XCTAssertTrue(over.waitForExistence(timeout: 4), "the over-the-limit line is shown")
    XCTAssertTrue(over.label.contains(zh ? "另有 1 个超出上限，没有带过来" : "1 more is over the limit and was not carried over"), over.label)
    for bad in ["64", "最多 2000", "up to 2000", "次数", "times"] { XCTAssertFalse(over.label.contains(bad), "no count-limit wording: \(bad)") }
    XCTAssertTrue(el("keychange.item.0").label.contains("shop-000"), "name order")
    let cb = el("keychange.confirm"), tb = app.tabBars.firstMatch; XCTAssertTrue(cb.waitForExistence(timeout: 4))
    let top = tb.exists ? tb.frame.minY : app.frame.maxY - 110; if cb.frame.maxY >= top { shot("\(tag)-FAIL-confirm-under-tabbar") }
    XCTAssertLessThan(cb.frame.maxY, top, "button pinned above the tab bar"); XCTAssertGreaterThan(cb.frame.minY, app.frame.maxY * 0.6, "button pinned at the bottom")
    shot("\(tag)-11-many-top")
    // select none -> asks once more; cancel keeps everything
    el("keychange.none").tap()
    let yes = el("keychange.none.confirm"); XCTAssertTrue(yes.waitForExistence(timeout: 4), "select none asks again")
    XCTAssertTrue(app.staticTexts[zh ? "确定一个都不保留？所有之前的信任都会去掉，自动付款不会再继续。" : "Keep none? Every previous trust will be removed and automatic payments will stop."].exists)
    shot("\(tag)-12-none-confirm")
    app.alerts.buttons[zh ? "取消" : "Cancel"].firstMatch.tap(); sleep(1)
    XCTAssertEqual(el("keychange.title").label, zh ? "重新确认 500 个信任" : "Re-confirm 500 trusts", "cancel changes nothing")
    el("keychange.none").tap(); XCTAssertTrue(el("keychange.none.confirm").waitForExistence(timeout: 4)); el("keychange.none.confirm").tap(); sleep(1)
    XCTAssertEqual(el("keychange.item.0").value as? String, "0", "none kept")
    el("keychange.all").tap(); sleep(1)
    XCTAssertEqual(el("keychange.item.0").value as? String, "1"); XCTAssertEqual(el("keychange.title").label, zh ? "重新确认 500 个信任" : "Re-confirm 500 trusts")
    // sort by limit (highest first; ties by id) -> shop-107; by end date (soonest first) -> shop-000 then shop-300
    el("keychange.sort").tap(); app.buttons[zh ? "按上限" : "By limit"].firstMatch.tap(); sleep(1)
    XCTAssertTrue(el("keychange.item.0").label.contains("shop-107"), "limit sort: \(el("keychange.item.0").label)")
    shot("\(tag)-13-sort-limit")
    el("keychange.sort").tap(); app.buttons[zh ? "按到期" : "By end date"].firstMatch.tap(); sleep(1)
    XCTAssertTrue(el("keychange.item.0").label.contains("shop-000"), "expiry sort 0"); XCTAssertTrue(el("keychange.item.1").label.contains("shop-300"), "expiry sort 1: \(el("keychange.item.1").label)")
    // search
    let s = el("keychange.search"); s.tap(); s.typeText("shop-123"); sleep(1)
    XCTAssertTrue(el("keychange.item.0").label.contains("shop-123")); XCTAssertFalse(el("keychange.item.1").exists, "only the match is shown")
    XCTAssertEqual(el("keychange.title").label, zh ? "重新确认 500 个信任" : "Re-confirm 500 trusts", "search hides rows, never unkeeps them")
    shot("\(tag)-14-search")
    XCTAssertTrue(el("keychange.item.0").isHittable, "while typing, the match is visible (button steps aside)")
    s.typeText("9"); sleep(1); XCTAssertTrue(el("keychange.noMatch").waitForExistence(timeout: 3), "no-match line")
    let all = app.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: "\n")   // Claude #169 / decision 289: zero quantum wording anywhere on the page
    for bad in ["抗量子", "量子", "quantum", "post-quantum", "PQ-safe"] { XCTAssertNil(all.range(of: bad, options: .caseInsensitive), "\(tag) must not say \(bad)") }
    s.typeText("\n"); sleep(1)   // search key: keyboard away, button back
    XCTAssertTrue(el("keychange.confirm").waitForExistence(timeout: 4), "button back after search")
    if L == "en" { XCTAssertNil(app.staticTexts.allElementsBoundByIndex.map(\.label).joined().range(of: "[\\u4e00-\\u9fff]", options: .regularExpression), "en has Chinese") }
    el("keychange.confirm").tap()
    let d = el("keychange.done"); XCTAssertTrue(d.waitForExistence(timeout: 8), tag)
    XCTAssertTrue(d.label.contains(zh ? "已保留 500 个信任" : "Kept 500"), d.label)
    XCTAssertTrue(d.label.contains(zh ? "另有 1 个超出上限，没有带过来" : "1 more is over the limit and was not carried over"), "done says what did not come along: \(d.label)")
    shot("\(tag)-15-done")
    app.terminate()
  }
  @MainActor func testZhLight() { flow("zh", dark: false) }
  @MainActor func testZhDark() { flow("zh", dark: true) }
  @MainActor func testEnLight() { flow("en", dark: false) }
  @MainActor func testEnDark() { flow("en", dark: true) }
}
