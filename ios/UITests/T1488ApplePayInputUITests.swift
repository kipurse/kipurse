// SPDX-License-Identifier: Apache-2.0
import XCTest
import CoreGraphics

/// t1488s (owner 10:12 PM CT 12-01, answer to card t1488s7333): the amount hint must be VISIBLE (above the pinned Continue bar, never behind it or the keyboard) on every phone size,
/// Continue must VISIBLY grey when the amount is invalid, and clearing the field must not send the last typed amount. These tests assert visibility / hittability / frames / pixels, not just existence.
final class T1488ApplePayInputUITests: XCTestCase {
  var app: XCUIApplication!
  @MainActor func shot(_ n: String) { sleep(1); let a = XCTAttachment(screenshot: app.screenshot()); a.name = n; a.lifetime = .keepAlways; add(a) }
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func openSheet(_ L: String, _ C: String) -> Bool {
    app?.terminate(); app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-kpStill", "-kp" + C.capitalized, "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US", "-demo", "main", "-tab", "home", "-kpApplePayMock"]
    app.launch(); sleep(3)
    let d = el("home.deposit"); guard d.waitForExistence(timeout: 10) else { return false }; d.tap(); sleep(2)
    let ap = el("deposit.applepay"); guard ap.waitForExistence(timeout: 8) else { return false }
    var i = 0; while !ap.isHittable && i < 6 { app.swipeUp(); i += 1 }
    ap.tap(); return el("applepay.continue").waitForExistence(timeout: 8)
  }
  @MainActor func reveal(_ e: XCUIElement) { var i = 0; while !e.isHittable && i < 5 { app.swipeUp(); i += 1 } }
  /// Mean absolute per-channel difference (0...255) between two element screenshots, both resampled to 48x12.
  @MainActor func diff(_ a: UIImage, _ b: UIImage) -> Double {
    func px(_ i: UIImage) -> [UInt8] {
      let w = 48, h = 12; var d = [UInt8](repeating: 0, count: w * h * 4)
      let cs = CGColorSpaceCreateDeviceRGB()
      d.withUnsafeMutableBytes { p in
        if let c = CGContext(data: p.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue), let cg = i.cgImage { c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h)) }
      }
      return d
    }
    let x = px(a), y = px(b); var s = 0.0; var n = 0.0
    for k in stride(from: 0, to: x.count, by: 4) { for c in 0..<3 { s += abs(Double(x[k + c]) - Double(y[k + c])); n += 1 } }
    return s / n
  }
  /// The hint must be on screen, tappable-area visible, above Continue, and above the keyboard if one is up.
  @MainActor func assertHintVisible(_ want: String, _ P: String) {
    let hint = el("applepay.custom.hint"), go = el("applepay.continue"), win = app.windows.firstMatch.frame
    XCTAssertTrue(hint.waitForExistence(timeout: 4), P + "hint exists"); XCTAssertTrue(hint.label.contains(want), P + "hint text \(hint.label)")
    XCTAssertTrue(hint.isHittable, P + "hint is hittable (visible, not covered) frame \(hint.frame)")
    XCTAssertGreaterThanOrEqual(hint.frame.minY, win.minY, P + "hint inside window top"); XCTAssertLessThanOrEqual(hint.frame.maxY, win.maxY, P + "hint inside window bottom")
    XCTAssertLessThanOrEqual(hint.frame.maxY, go.frame.minY + 1, P + "hint sits ABOVE the Continue button (hint \(hint.frame) continue \(go.frame))")
    XCTAssertGreaterThan(hint.frame.height, 10, P + "hint has real height")
    let kb = app.keyboards.firstMatch
    if kb.exists { XCTAssertLessThanOrEqual(hint.frame.maxY, kb.frame.minY + 1, P + "hint above keyboard (hint \(hint.frame) kb \(kb.frame))"); XCTAssertLessThanOrEqual(go.frame.maxY, kb.frame.minY + 1, P + "Continue above keyboard") }
    XCTAssertTrue(go.isHittable || !go.isEnabled, P + "Continue is on screen")
    // the typed digits must stay visible too: the amount field sits fully above the hint / Continue bar, never hidden behind it
    let fld = el("applepay.custom"); XCTAssertTrue(fld.isHittable, P + "amount field is visible while typing (frame \(fld.frame))")
    XCTAssertLessThanOrEqual(fld.frame.maxY, hint.frame.minY + 2, P + "amount field is above the hint (field \(fld.frame) hint \(hint.frame))")
    XCTAssertGreaterThanOrEqual(fld.frame.intersection(win).height, fld.frame.height - 2, P + "amount field fully on screen")
    XCTAssertGreaterThanOrEqual(go.frame.intersection(win).height, go.frame.height - 2, P + "Continue fully on screen")
  }
  @MainActor func all(_ L: String) {
    for C in ["light", "dark"] {
      let P = "\(L)-\(C)-"
      XCTAssertTrue(openSheet(L, C), P + "open")
      let f = el("applepay.custom"); XCTAssertTrue(f.waitForExistence(timeout: 6), P + "custom field")
      let go = el("applepay.continue"); XCTAssertTrue(go.isEnabled && go.isHittable, P + "Continue enabled with the default amount")
      XCTAssertFalse(el("applepay.custom.hint").exists, P + "no hint before typing")
      let okImg = go.screenshot().image
      // ---- too low ($4) with the keyboard up
      reveal(f); f.tap(); f.typeText("4")
      assertHintVisible(L == "zh" ? "每笔最少 $5。" : "The minimum per order is $5.", P + "[4] "); XCTAssertFalse(go.isEnabled, P + "Continue disabled for $4")   // t1507 (Claude L-2): the full localized sentence, not just "$5"
      let badImg = go.screenshot().image
      let d = diff(okImg, badImg); XCTAssertGreaterThan(d, 12, P + "Continue must LOOK different (grey) when invalid; mean pixel difference \(d)")
      shot(P + "t1488-01-too-low-keyboard-up")
      // ---- too high ($2501)
      f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText("2501")
      assertHintVisible(L == "zh" ? "每笔最多 $2,500。" : "The maximum per order is $2,500.", P + "[2501] "); XCTAssertFalse(go.isEnabled, P + "Continue disabled for $2501")
      XCTAssertGreaterThan(diff(okImg, go.screenshot().image), 12, P + "Continue still looks disabled for $2501")
      shot(P + "t1488-02-too-high-keyboard-up")
      // ---- not a whole number (t1507, Claude L-2: this step now asserts)
      f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText(XCUIKeyboardKey.delete.rawValue)
      f.typeText("7.5")
      assertHintVisible(L == "zh" ? "请输入整数美元，例如 75。" : "Enter whole dollars, like 75.", P + "[7.5] "); XCTAssertFalse(go.isEnabled, P + "Continue disabled for 7.5")
      XCTAssertGreaterThan(diff(okImg, go.screenshot().image), 12, P + "Continue still looks disabled for 7.5")
      shot(P + "t1507-not-whole-keyboard-up")
      f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText(XCUIKeyboardKey.delete.rawValue)
      XCTAssertEqual((f.value as? String).map { $0.filter(\.isNumber) } ?? "", "", P + "field empty again after 7.5")
      // ---- valid typed amount: hint gone, Continue enabled and looks enabled again
      f.typeText("75")
      XCTAssertFalse(el("applepay.custom.hint").exists, P + "no hint for 75"); XCTAssertTrue(go.isEnabled, P + "Continue enabled for $75")
      XCTAssertLessThan(diff(okImg, go.screenshot().image), 6, P + "Continue looks enabled again for $75")
      shot(P + "t1488-03-ok-75-keyboard-up")
      // ---- clearing the field must NOT send the last typed amount ($75); it falls back to the picked preset ($20 by default)
      f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText(XCUIKeyboardKey.delete.rawValue)
      XCTAssertFalse(el("applepay.custom.hint").exists, P + "no hint for an empty field"); XCTAssertTrue(go.isEnabled, P + "Continue enabled for an empty field (preset used)")
      shot(P + "t1488-04-cleared")
      go.tap(); XCTAssertTrue(el("applepay.demoPay").waitForExistence(timeout: 8), P + "pay page opens")
      let L1 = el("debug.launch"); XCTAssertTrue(L1.waitForExistence(timeout: 4), P + "demo records the launch")
      XCTAssertTrue(L1.label.contains("amount=20"), P + "cleared field sent the preset $20, not $75: \(L1.label)"); XCTAssertFalse(L1.label.contains("amount=75"), P + "must not send the last typed $75: \(L1.label)")
      // ---- preset $50 -> type 75 -> clear: falls back to $50
      XCTAssertTrue(openSheet(L, C), P + "reopen")
      let p50 = el("applepay.amount.50"); reveal(p50); p50.tap()
      let f2 = el("applepay.custom"); reveal(f2); f2.tap(); f2.typeText("75"); f2.typeText(XCUIKeyboardKey.delete.rawValue); f2.typeText(XCUIKeyboardKey.delete.rawValue)
      el("applepay.continue").tap(); XCTAssertTrue(el("applepay.demoPay").waitForExistence(timeout: 8), P + "pay page opens (2)")
      let L2 = el("debug.launch"); XCTAssertTrue(L2.waitForExistence(timeout: 4)); XCTAssertTrue(L2.label.contains("amount=50"), P + "cleared field sent the picked preset $50: \(L2.label)")
      // ---- a valid typed amount is sent as typed
      XCTAssertTrue(openSheet(L, C), P + "reopen (3)")
      let f3 = el("applepay.custom"); reveal(f3); f3.tap(); f3.typeText("2500"); el("applepay.continue").tap()
      XCTAssertTrue(el("applepay.demoPay").waitForExistence(timeout: 8), P + "pay page opens (3)")
      let L3 = el("debug.launch"); XCTAssertTrue(L3.waitForExistence(timeout: 4)); XCTAssertTrue(L3.label.contains("amount=2500"), P + "typed 2500 sent as typed: \(L3.label)")
    }
  }
  @MainActor func testZh() { all("zh") }
  @MainActor func testEn() { all("en") }
}
