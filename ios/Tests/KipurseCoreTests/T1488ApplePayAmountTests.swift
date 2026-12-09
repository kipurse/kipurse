// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1488s: clearing the "other amount" field must never keep (or send) the last typed amount; it falls back to the picked preset.
final class T1488ApplePayAmountTests: XCTestCase {
  func testTypedValidAmountWins() {
    XCTAssertEqual(ApplePayLimits.effective(custom: "75", preset: 20), 75)
    XCTAssertEqual(ApplePayLimits.effective(custom: "$2,500", preset: 20), 2500)
    XCTAssertEqual(ApplePayLimits.effective(custom: " 5 ", preset: 100), 5)
  }
  func testEmptyFieldUsesThePickedPresetNotTheLastTypedNumber() {
    // simulate: pick $50, type 75, clear -> 50 (a stale "75" can't survive because the sheet derives the amount from the text, not from a stored copy)
    XCTAssertEqual(ApplePayLimits.effective(custom: "75", preset: 50), 75)
    XCTAssertEqual(ApplePayLimits.effective(custom: "", preset: 50), 50)
    XCTAssertEqual(ApplePayLimits.effective(custom: "  ", preset: 20), 20)
    XCTAssertEqual(ApplePayLimits.effective(custom: "$", preset: 20), 20)
  }
  func testInvalidTypedAmountIsNeverSent() {
    for t in ["4", "0", "2501", "99999", "12.5", "abc", "1e3", "-5", "12345678"] { XCTAssertNil(ApplePayLimits.effective(custom: t, preset: 20), t) }
  }
  func testBoundariesAndBadPreset() {
    XCTAssertEqual(ApplePayLimits.effective(custom: "5", preset: 20), 5)
    XCTAssertEqual(ApplePayLimits.effective(custom: "2500", preset: 20), 2500)
    XCTAssertNil(ApplePayLimits.effective(custom: "", preset: 4), "an out-of-range preset is never sent")
    XCTAssertNil(ApplePayLimits.effective(custom: "", preset: 2501))
  }
  /// t1488s (owner "[zh]"): every bundled source folder of the app, the widget and the UI tests excludes backup patterns.
  func testProjectYmlExcludesSourceBackupsEverywhere() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let y = try String(contentsOf: root.appendingPathComponent("project.yml"), encoding: .utf8)
    let lines = y.split(separator: "\n").filter { $0.contains("excludes:") }
    XCTAssertGreaterThanOrEqual(lines.count, 7, "every sources: path has an excludes list")
    for l in lines { for pat in ["**/*.pre-*", "**/*.bak*", "**/*.orig", "**/*.removed*", "**/._*", "**/.DS_Store"] { XCTAssertTrue(l.contains("\"\(pat)\""), "missing \(pat) in: \(l)") } }
  }
}
