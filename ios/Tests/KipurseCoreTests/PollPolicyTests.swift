// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// t1407 (decision 192): slow polling + refresh on push.
final class PollPolicyTests: XCTestCase {
  let t0 = Date(timeIntervalSince1970: 1_800_000_000)

  func testSlowWhenNothingWaits() {
    XCTAssertEqual(PollPolicy.interval(pending: 0, now: t0, fastUntil: nil), 30)
    XCTAssertEqual(PollPolicy.interval(pending: 0, now: t0, fastUntil: t0.addingTimeInterval(-1)), 30, "an expired fast window is slow again")
  }
  func testFastWhileSomethingWaits() {
    XCTAssertEqual(PollPolicy.interval(pending: 1, now: t0, fastUntil: nil), 5)
    XCTAssertEqual(PollPolicy.interval(pending: 3, now: t0, fastUntil: t0.addingTimeInterval(-100)), 5)
  }
  func testFastForOneMinuteAfterANudge() {
    let until = t0.addingTimeInterval(PollPolicy.fastWindow)
    XCTAssertEqual(PollPolicy.interval(pending: 0, now: t0.addingTimeInterval(59), fastUntil: until), 5)
    XCTAssertEqual(PollPolicy.interval(pending: 0, now: t0.addingTimeInterval(60), fastUntil: until), 30)
  }
  func testNudgesAreDebounced() {
    XCTAssertTrue(PollPolicy.shouldNudge(last: nil, now: t0))
    XCTAssertFalse(PollPolicy.shouldNudge(last: t0, now: t0.addingTimeInterval(1.9)))
    XCTAssertTrue(PollPolicy.shouldNudge(last: t0, now: t0.addingTimeInterval(2)))
  }
  func testOnlyOurPushesNudge() {
    XCTAssertTrue(PollPolicy.isNudge(["kp": ["kind": "sync"]]))
    XCTAssertTrue(PollPolicy.isNudge(["aps": ["content-available": 1], "kp": ["kind": "mandate", "approvalId": "a1"]]))
    XCTAssertFalse(PollPolicy.isNudge(["aps": ["alert": "x"]]))
    XCTAssertFalse(PollPolicy.isNudge([:]))
  }
  func testNeverSlowerThanBeforeWhileWaiting() {
    // the old fixed interval was 5 s; anything the owner must act on is never polled slower than that
    for n in 1...10 { XCTAssertLessThanOrEqual(PollPolicy.interval(pending: n, now: t0, fastUntil: nil), 5) }
  }
}
