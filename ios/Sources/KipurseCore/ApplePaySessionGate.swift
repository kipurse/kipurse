// SPDX-License-Identifier: Apache-2.0
import Foundation

/// t1533s7623 (decision 248): when Apple Pay has no write session, the sheet shows this prompt and button.
/// Face ID runs only after the user taps the button (a pay action), never on opening the sheet (0A#2).
public enum ApplePaySessionGate {
  public static var prompt: String { T("请用 Face ID 确认一下", "Please confirm with Face ID") }
  public static var confirmButton: String { T("确认并继续", "Confirm and continue") }

  public enum Outcome: Equatable, Sendable {
    case http(status: Int, error: String?)
    case needsSession
    case network
    public var error: String? { if case .http(_, let e) = self { return e }; return nil }
    public var status: Int? { if case .http(let s, _) = self { return s }; return nil }
  }

  /// Classify a POST to /phone/onramp/applepay/*. A missing or expired write session is not a network failure.
  public static func classify(threwNeedsSignIn: Bool = false, httpStatus: Int? = nil, error: String? = nil, threw: Bool = false) -> Outcome {
    if threwNeedsSignIn { return .needsSession }
    if let s = httpStatus {
      if s == 401 || error == "phone_session_required" { return .needsSession }
      return .http(status: s, error: error)
    }
    if threw { return .network }
    return .network
  }

  /// After a session is obtained, KYC / purchase-gate replies still block the order (never skipped).
  public static func afterSession(status: Int, error: String?) -> AfterSession {
    if status == 403, error == "not_verified" { return .needsVerify }
    if status == 503, error == "verify_unavailable" { return .verifyUnavailable }
    return .proceed
  }
  public enum AfterSession: Equatable, Sendable { case needsVerify, verifyUnavailable, proceed }
  // MARK: t1534 (decision 250): a failed one-Face-ID sign-in is guidance with ONE primary button, never a bare red error.
  /// What the sheet does after "[zh]" -> sign-in failed.
  public enum SignInGuide: Equatable, Sendable {
    /// The server (or this phone) has no Face ID approval key for this wallet: lead to the in-app "[zh]" screen.
    case turnOnApprovals
    /// Face ID is off for the whole app / phone (LAError -6): lead to iOS Settings.
    case openSettings
    /// Cancelled, locked, network...: the existing calm sentence, no button.
    case message
  }
  /// `unboundOrNoKey` = MainnetSession.Failure.unbound / .noKey (the App passes it; the enum lives in the App target).
  public static func guide(unboundOrNoKey: Bool, error: Error) -> SignInGuide {
    if unboundOrNoKey { return .turnOnApprovals }
    switch SessionErrorCopy.kind(error) {
    case .noApprovalKey: return .turnOnApprovals
    case .faceID(.keyInvalid): return .turnOnApprovals   // Face ID changed -> the old key is gone -> turn approvals on again
    case .faceID(.faceIDOff): return .openSettings
    default: return .message
    }
  }
  public static var guideTitle: String { Unbound.cardTitle }
  /// One plain sentence: what is missing and what happened to the money.
  public static var guideWhy: String {
    T("要先在这台 iPhone 上开启 Face ID 批准，才能确认这次充值。现在还没开启，所以这次没有继续，也没有扣钱。",
      "To confirm this top-up, Face ID approvals must be on for this iPhone. They aren't yet, so this didn't go ahead and nothing was charged.")
  }
  /// The fee, from the existing wording (paid from the Kipurse wallet, quote shown first, never fronted by us).
  public static var guideFee: String { Unbound.cardBody }
  public static var guideBarLine: String { T("先开启 Face ID 批准，回来再点「确认并继续」。", "Turn on Face ID approvals first, then come back and tap Confirm and continue.") }
  public static var guideButton: String { Unbound.bindLabel }
  public static var settingsWhy: String { T("这台 iPhone 上 Kipurse 的 Face ID 是关的。到 iOS 设置里打开，再回来点「确认并继续」。这次没有扣钱。", "Face ID is off for Kipurse on this iPhone. Turn it on in iOS Settings, then come back and tap Confirm and continue. Nothing was charged.") }
  public static var settingsButton: String { T("打开 iOS 设置", "Open iOS Settings") }
}
