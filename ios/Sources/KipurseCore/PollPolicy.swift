// SPDX-License-Identifier: Apache-2.0
import Foundation

/// t1407 (decision 192): how often the app asks the server for its state while it is open.
/// Before: every 5 s, always. Now: 5 s only while something waits for the owner (approvals, trust / allowance / connect requests,
/// a 10-minute hold) or for one minute after the server nudged us with a push; otherwise 30 s.
/// A push is only a hint to refresh now: what the app shows always comes from the refreshed server state and the chain.
public enum PollPolicy {
  public static let fast: TimeInterval = 5
  public static let slow: TimeInterval = 30
  /// After a push, stay fast this long so the follow-up (payment settled, card gone) shows quickly.
  public static let fastWindow: TimeInterval = 60
  /// Two immediate refreshes at least this far apart (a burst of pushes causes one refresh, not ten).
  public static let minNudgeGap: TimeInterval = 2

  /// Seconds to wait before the next refresh. `pending` = the same count the pending badge shows.
  public static func interval(pending: Int, now: Date, fastUntil: Date?) -> TimeInterval {
    if pending > 0 { return fast }
    if let f = fastUntil, now < f { return fast }
    return slow
  }

  /// Whether a push may trigger an immediate refresh now.
  public static func shouldNudge(last: Date?, now: Date) -> Bool {
    guard let last else { return true }
    return now.timeIntervalSince(last) >= minNudgeGap
  }

  /// A remote notification asks for a refresh when it carries our `kp` dictionary (alert pushes and the silent `kind: sync` push).
  public static func isNudge(_ userInfo: [AnyHashable: Any]) -> Bool {
    userInfo["kp"] is [AnyHashable: Any] || userInfo["kp"] is [String: Any]
  }
}
