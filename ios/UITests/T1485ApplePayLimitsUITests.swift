// SPDX-License-Identifier: Apache-2.0
import XCTest

/// t1485 (owner-approved UI change): the Apple Pay sheet shows Coinbase's limits before paying, has a whole-dollar "other amount" field with inline validation,
/// and shows clear one-language messages for limit errors (server codes via -kpApplePayErr, Coinbase pay-page codes via the demo buttons). zh + en, light + dark. Demo data only.
final class T1485ApplePayLimitsUITests: XCTestCase {
  var app: XCUIApplication!
  @MainActor func shot(_ n: String) { sleep(1); let a = XCTAttachment(screenshot: app.screenshot()); a.name = n; a.lifetime = .keepAlways; add(a) }
  @MainActor func el(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
  @MainActor func openSheet(_ L: String, _ C: String, _ extra: [String]) -> Bool {
    app?.terminate(); app = XCUIApplication()
    app.launchArguments = ["-kp.lang", L, "-kpSkipFaceID", "-kpStill", "-kp" + C.capitalized, "-AppleLanguages", L == "zh" ? "(zh-Hans)" : "(en)", "-AppleLocale", L == "zh" ? "zh_CN" : "en_US", "-demo", "main", "-tab", "home", "-kpApplePayMock"] + extra
    app.launch(); sleep(3)
    let d = el("home.deposit"); guard d.waitForExistence(timeout: 10) else { return false }; d.tap(); sleep(2)
    let ap = el("deposit.applepay"); guard ap.waitForExistence(timeout: 8) else { return false }
    var i = 0; while !ap.isHittable && i < 6 { app.swipeUp(); i += 1 }
    ap.tap(); return el("applepay.continue").waitForExistence(timeout: 8)
  }
  @MainActor func reveal(_ e: XCUIElement) { var i = 0; while !e.isHittable && i < 5 { app.swipeUp(); i += 1 } }
  @MainActor func tapContinue() { let go = el("applepay.continue"); reveal(go); go.tap() }
  @MainActor func err(_ L: String) -> String { let u = el("applepay.unavailable"); XCTAssertTrue(u.waitForExistence(timeout: 8), L); return u.label }
  @MainActor func one(_ s: String, _ L: String, _ ctx: String) {
    if L == "zh" {
      var r = s; for w in ["Coinbase", "Apple Pay", "Kipurse", "USDC", "Base"] { r = r.replacingOccurrences(of: w, with: "") }
      XCTAssertNil(r.range(of: "[A-Za-z]", options: .regularExpression), "\(ctx) mixed language: \(s)")
    } else { XCTAssertNil(s.range(of: "[\u{4E00}-\u{9FFF}]", options: .regularExpression), "\(ctx) mixed language: \(s)") }
  }
  @MainActor func all(_ L: String) {
    for C in ["light", "dark"] {
      let P = "\(L)-\(C)-"
      // 1) ready page: limits note + other-amount field
      XCTAssertTrue(openSheet(L, C, []), P + "open")
      let note = el("applepay.limits"); XCTAssertTrue(note.waitForExistence(timeout: 6), P + "limits note")
      let nl = note.label
      for must in L == "zh" ? ["$5–$2,500", "$500", "最多 $2,500", "从 Coinbase 钱包转入"] : ["$5–$2,500", "$500 per rolling 7 days", "up to $2,500", "Move in from Coinbase Wallet"] { XCTAssertTrue(nl.contains(must), "\(P)note missing \(must): \(nl)") }
      for bad in ["15", "次数", "times in total", "SSN", "purchases"] { XCTAssertFalse(nl.contains(bad), "\(P)note must not say \(bad): \(nl)") }   // t1570
      let f = el("applepay.custom"); XCTAssertTrue(f.exists, P + "custom field")
      var frames: [CGRect] = []
      for a in [5, 20, 50, 100] {
        let b = el("applepay.amount.\(a)"); XCTAssertTrue(b.exists, P + "preset \(a)")
        frames.append(b.frame)
      }
      // 320pt screen with 20pt side padding -> 280pt content. The four presets must sit in that width, no wrap/overlap.
      let span = frames[3].maxX - frames[0].minX
      XCTAssertGreaterThan(span, 0, P + "presets laid out"); XCTAssertLessThanOrEqual(span, 280, P + "4 presets must fit in 320pt (got \(span))")
      for i in 1..<4 { XCTAssertGreaterThanOrEqual(frames[i].minX, frames[i-1].maxX - 1, P + "preset overlap \(i)") }
      let go = el("applepay.continue"); XCTAssertTrue(go.waitForExistence(timeout: 2) && go.isHittable, P + "Continue visible on the ready page")
      shot(P + "01-ready-top"); app.swipeUp(); shot(P + "02-ready-bottom"); app.swipeDown()
      XCTAssertTrue(go.isHittable, P + "Continue still visible after scrolling the note")
      // 2) inline validation
      reveal(f); f.tap(); f.typeText("4")
      XCTAssertTrue(el("applepay.custom.hint").waitForExistence(timeout: 3), P + "hint for 4"); XCTAssertTrue(el("applepay.custom.hint").label.contains("$5"), el("applepay.custom.hint").label)
      XCTAssertFalse(el("applepay.continue").isEnabled, P + "continue disabled for $4"); shot(P + "03-custom-too-low")
      f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText("2501")
      XCTAssertTrue(el("applepay.custom.hint").waitForExistence(timeout: 3), P + "hint for 2501"); XCTAssertTrue(el("applepay.custom.hint").label.contains("$2,500"), el("applepay.custom.hint").label)
      XCTAssertFalse(el("applepay.continue").isEnabled, P + "continue disabled for $2501"); shot(P + "04-custom-too-high")
      f.typeText(XCUIKeyboardKey.delete.rawValue); f.typeText(XCUIKeyboardKey.delete.rawValue)   // 25
      XCTAssertFalse(el("applepay.custom.hint").exists, P + "no hint for 25"); XCTAssertTrue(el("applepay.continue").isEnabled, P + "continue enabled for $25"); shot(P + "05-custom-ok-25")
      app.swipeUp()   // dismisses the number pad
      let p50 = el("applepay.amount.50"); reveal(p50); p50.tap(); XCTAssertNotEqual(f.value as? String, "25", P + "preset clears the typed amount")
      // 3) a valid typed amount goes through to the (demo) pay page, and the limit-error demo buttons show clear one-language text
      reveal(f); f.tap(); f.typeText("2500"); app.swipeUp(); tapContinue()
      XCTAssertTrue(el("applepay.demoPay").waitForExistence(timeout: 8), P + "$2500 opens the pay page")
      for (c, must) in [("SOMETHING_NEW", L == "zh" ? ["Coinbase 会退回", "从 Coinbase 钱包转入"] : ["Coinbase refunds it", "Move in from Coinbase Wallet"])] {
        let b = el("applepay.demo.ERROR_CODE_" + c); reveal(b); b.tap(); let t = err(L)
        for m in must { XCTAssertTrue(t.contains(m), "\(P)\(c) missing \(m): \(t)") }
        XCTAssertFalse(t.contains("English text that must never be shown"), P + "never Coinbase's own English text")
        one(t, L, P + c); if C == "light" || c == "GUEST_TRANSACTION_LIMIT" { shot(P + "06-widget-" + c.lowercased()) }
      }
      // t1570: a guest-ineligible refusal (widget code) opens the hosted purchase page by itself: no error text, no limit popup
      do {   // #157: widget weekly-limit also opens the hosted page (closing it also closes the Apple Pay sheet, so this is the last in-sheet widget check)
        let b = el("applepay.demo.ERROR_CODE_GUEST_TRANSACTION_LIMIT"); reveal(b); b.tap()
        XCTAssertTrue(el("hosted.demoPage").waitForExistence(timeout: 8), P + "LIMIT hosted page opens by itself")
        XCTAssertFalse(el("applepay.unavailable").exists, P + "LIMIT no error text")
        shot(P + "06-widget-guest_transaction_limit")
      }
      // 4) Claude #154: server guest-limit codes open the hosted page; daily dollar-limit (129.1, Claude #161) opens it too; its accurate text only shows if the hosted page cannot open
      for code in ["coinbase_guest_transaction_count", "coinbase_guest_transaction_limit", "coinbase_daily_amount_limit_exceeded"] {
        XCTAssertTrue(openSheet(L, C, ["-kpApplePayErr", code]), P + code); tapContinue()
        XCTAssertTrue(el("hosted.demoPage").waitForExistence(timeout: 8), P + code + " server refusal -> hosted page by itself")
        XCTAssertFalse(el("applepay.unavailable").exists, P + code + " no error text")
        let seen = (el("hosted.demoPage").label) + (el("hosted.title").exists ? el("hosted.title").label : "")
        for bad in ["7 天", "7 days", "15", "次数", "times in total"] { XCTAssertFalse(seen.contains(bad), "\(P)\(code) must not say \(bad)") }
        shot(P + "07-server-" + code)
      }
    }
  }
  @MainActor func testZh() { all("zh") }
  @MainActor func testEn() { all("en") }
}
