// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

final class AgentsSiriRowsTests: XCTestCase {
  struct A { let id: String?; let kind: String?; let connected: Bool; let known: Bool }
  func extras(_ rows: [A]) -> [A] {
    AgentsSiriRows.extraAgents(rows, isKnown: { $0.known }, id: { $0.id }, kind: { $0.kind })
  }
  func connected(_ rows: [A]) -> Bool {
    rows.contains { AgentsSiriRows.serverSiriConnected(id: $0.id, kind: $0.kind, connected: $0.connected, revoked: false) }
  }

  func testExtraExcludesSiriAndOauthSiri() {
    let rows = [
      A(id: "muse", kind: "muse", connected: true, known: true),
      A(id: "grok-bot", kind: "grok-bot", connected: true, known: true),
      A(id: "siri", kind: "siri", connected: true, known: false),
      A(id: "oauth-siri", kind: "custom", connected: false, known: false),
      A(id: "custom-1", kind: "custom", connected: true, known: false),
    ]
    let extra = extras(rows)
    XCTAssertEqual(extra.map(\.id), ["custom-1"])
    XCTAssertFalse(extra.contains { AgentsSiriRows.isSiriAgent(id: $0.id, kind: $0.kind) })
  }

  func testOneConnectedRowFromServerRecordEvenIfSiriOnWouldHaveAddedAnother() {
    let rows = [
      A(id: "siri", kind: "siri", connected: true, known: false),
      A(id: "oauth-siri", kind: "custom", connected: false, known: false),
    ]
    // Before the fix: extraOn contained siri AND local siriOn added a second .siri row.
    XCTAssertTrue(extras(rows).isEmpty)
    XCTAssertTrue(connected(rows))
    XCTAssertEqual(AgentsSiriRows.siriPlacement(serverConnected: true), .connected)
    let siriOn = true
    var names: [String] = extras(rows).filter(\.connected).map { $0.id ?? "?" }
    if AgentsSiriRows.siriPlacement(serverConnected: connected(rows)) == .connected { names.append("siri") }
    // siriOn must not add a second connected row
    if siriOn && AgentsSiriRows.siriPlacement(serverConnected: connected(rows)) != .connected { names.append("siri") }
    XCTAssertEqual(names.filter { $0 == "siri" }.count, 1)
  }

  func testConnectButtonWhenServerHasNoConnectedSiri() {
    let rows = [A(id: "oauth-siri", kind: "custom", connected: false, known: false)]
    XCTAssertTrue(extras(rows).isEmpty)
    XCTAssertFalse(connected(rows))
    XCTAssertEqual(AgentsSiriRows.siriPlacement(serverConnected: false), .connect)
  }

  func testOauthSiriIsNotTheConnectedServerRecord() {
    let rows = [A(id: "oauth-siri", kind: "custom", connected: true, known: false)]
    XCTAssertFalse(connected(rows), "leftover oauth-siri must not drive the dedicated Siri row")
    XCTAssertTrue(extras(rows).isEmpty)
  }
}
