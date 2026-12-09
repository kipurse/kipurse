// SPDX-License-Identifier: Apache-2.0
import XCTest

/// t1530: how long the wallet safety limit and the home take for a returning user. Live public Base reads (no server session, no Face ID,
/// nothing signed). Needs TEST_RUNNER_KP_LIVE_WALLET; skipped otherwise. Prints "KPT1530 <step> <seconds>" lines.
final class T1530TimingUITests: XCTestCase {
  override func setUp() { continueAfterFailure = false }
  private func measure(_ app: XCUIApplication, _ label: String) -> (limit: Double, home: Double, text: String) {
    let t0 = Date()
    let limit = app.descendants(matching: .any)["wallet.totalLimit"]
    var home = -1.0, ready = -1.0, lt = ""
    while Date().timeIntervalSince(t0) < 150 {
      if home < 0, limit.exists { home = Date().timeIntervalSince(t0) }
      if limit.exists { lt = limit.label; if lt.contains("每笔") || lt.contains("Per payment") || lt.contains("还没有设置") || lt.contains("Not set") { ready = Date().timeIntervalSince(t0); break } }
      usleep(100_000)
    }
    print("KPT1530 \(label) home=\(home) limitReady=\(ready) text=\(lt)")
    return (ready, home, lt)
  }
  func testTiming() throws {
    guard let w = ProcessInfo.processInfo.environment["KP_LIVE_WALLET"], w.count == 42 else { throw XCTSkip("set TEST_RUNNER_KP_LIVE_WALLET") }
    let lang = ProcessInfo.processInfo.environment["KP_LANG"] ?? "zh"
    func launch(_ extra: [String]) -> XCUIApplication { let a = XCUIApplication(); a.launchArguments = ["-kp.lang", lang, "-kpSkipFaceID", "-tab", "home", "-kp.launchedBefore", "YES"] + extra; a.launch(); return a }
    // A: first sign-in on a clean phone: no cache, no saved scan
    var app = launch(["-kpReloginWallet", w]); let a = measure(app, "A-first-signin"); app.terminate()
    XCTAssertGreaterThanOrEqual(a.limit, 0, "limit never resolved")
    // B: the user closes and reopens the app (cache on disk, no session)
    app = launch([]); let b = measure(app, "B-reopen"); let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "t1530-reopen-\(lang)"; shot.lifetime = .keepAlways; add(shot); app.terminate()
    XCTAssertGreaterThanOrEqual(b.limit, 0)
    // C: sign out and sign in again ([zh] → [zh]): cache on disk, scan state as the app keeps it
    app = launch(["-kpReloginWallet", w]); let c = measure(app, "C-signout-signin-again"); let s2 = XCTAttachment(screenshot: app.screenshot()); s2.name = "t1530-resignin-\(lang)"; s2.lifetime = .keepAlways; add(s2); app.terminate()
    XCTAssertGreaterThanOrEqual(c.limit, 0)
    print("KPT1530 SUMMARY lang=\(lang) A=\(a.limit) B=\(b.limit) C=\(c.limit) homeA=\(a.home) homeB=\(b.home) homeC=\(c.home)")
  }
}
