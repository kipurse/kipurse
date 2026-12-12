// SPDX-License-Identifier: Apache-2.0
import Foundation

/// t1592 (decision 315 KIP-55): the ONE answer to "are Face ID approvals on for THIS iPhone?".
/// Inputs: the fingerprints of the Secure Enclave keys actually on this phone (read without Face ID), or nil when they
/// could not be read; and the fingerprint the wallet has registered (server phone/status, from the chain seat).
/// A cached fingerprint is never an input here — it used to be overwritten with the server's own value (the KIP-55 bug).
public enum PhoneBinding: Equatable, Sendable {
  /// This phone holds the registered key.
  case on(fingerprint: String)
  /// The wallet has a registered key, but this phone's key(s) are different -> turn on again here (owner signs; never automatic).
  case differs(local: String, registered: String)
  /// This phone has a key, the wallet has none registered.
  case notRegistered(local: String)
  /// No Face ID approval key on this phone.
  case noKey(registered: String?)
  /// Could not read this phone's keys without Face ID, or could not read the wallet: no claim either way.
  case unknown

  public static func state(local: [String]?, registered: String?, serverRead: Bool = true) -> PhoneBinding {
    guard let local else { return .unknown }
    let mine = local.filter { !$0.isEmpty }
    guard let first = mine.first else { return serverRead ? .noKey(registered: registered) : .unknown }
    guard serverRead else { return .unknown }
    guard let r = registered, !r.isEmpty else { return .notRegistered(local: first) }
    if mine.contains(r) { return .on(fingerprint: r) }
    return .differs(local: first, registered: r)
  }
  public var isOn: Bool { if case .on = self { return true }; return false }
  /// The fingerprint worth remembering locally: only a key this phone really has AND the wallet registered.
  public var rememberable: String? { if case .on(let f) = self { return f }; return nil }
}

/// t1594 (decision 320, Claude #214 b): which of several local Secure Enclave keys is "the" key. One rule for every caller (sign-in, enroll, signing):
/// the remembered fingerprint wins when it is among them, else the first. PhoneKey.alignForSignIn() remembers the pick, so the key the
/// Coinbase sign-in names (cached public key) and the key enroll posts are always the same one, whatever order the keychain lists them in.
public enum PhoneKeyChoice {
  public static func index(fingerprints: [String?], remembered: String?) -> Int? {
    guard !fingerprints.isEmpty else { return nil }
    if fingerprints.count > 1, let want = remembered, let i = fingerprints.firstIndex(where: { $0 == want }) { return i }
    return 0
  }
}

/// t1597 (decision 323): "[zh]" proves the phone key BEFORE the sign-in (the sign-in then carries id / r / s and the server writes the
/// read grant at once). Which key: the first local key that really signs with the Face ID the owner just passed. None can sign (Face ID passed,
/// so the keys are unusable, e.g. invalidated by a Face ID change) -> a fresh local key (nothing deleted, nothing on chain). A cancel stops everything.
public enum ReSignInPlan {
  public enum Probe: Equatable { case signed, cancelled, failed }
  public enum Decision: Equatable { case use(Int), stop, createFresh }
  /// probes in the order tried (the caller stops at the first .signed or .cancelled)
  /// registeredOnPhone (Claude #217 guardrail): true = the key registered on chain (phone/status fingerprint) is one of this phone's keys;
  /// nil = unknown (status not read). A fresh key is made ONLY when it is false: never throw away a valid registered key over one failed signature.
  public static func decide(_ probes: [Probe], registeredOnPhone: Bool?) -> Decision {
    for (i, p) in probes.enumerated() {
      if p == .signed { return .use(i) }
      if p == .cancelled { return .stop }
    }
    return registeredOnPhone == false ? .createFresh : .stop
  }
  /// Only a real cancel by the person stops; any other signing failure with an already-passed Face ID means this key can't be used.
  public static func isCancel(domain: String, code: Int) -> Bool {
    if domain == "com.apple.LocalAuthentication" { return [-2, -4, -9].contains(code) }   // userCancel, systemCancel, appCancel
    if domain == "NSOSStatusErrorDomain" || domain == "com.apple.security" { return code == -128 }   // errSecUserCanceled
    return false
  }
  public static func probe(_ error: Error?) -> Probe {
    guard let e = error else { return .signed }
    let n = e as NSError
    return isCancel(domain: n.domain, code: n.code) ? .cancelled : .failed
  }
  /// The kp.phoneFP rule after a "differs" answer: keep it when it is one of this phone's real keys (the key a sign-in was just proven with),
  /// drop it only when it is not (an older build copied the server's fingerprint into it).
  public static func keepRemembered(_ remembered: String?, live: [String]?) -> Bool {
    guard let r = remembered, let l = live else { return false }
    return l.contains(r)
  }
}
