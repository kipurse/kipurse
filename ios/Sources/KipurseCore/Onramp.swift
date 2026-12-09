import Foundation

/// Coinbase Onramp status (Apple Pay [zh] = Coinbase embedded guest checkout; Coinbase sends the USDC straight to this wallet).
/// HONESTY (owner 2026-10-27): never say the money arrived before the server AND the chain confirmed it (POST /phone/onramp/applepay/status).
/// t1388: the hosted-session reply parser (OnrampReply) and the Coinbase-buy-page fallback are deleted - no path may leave coins in a Coinbase account.
/// What the server verified about one purchase.
public enum OnrampState: Equatable {
  case checking                                   // no answer yet
  case arrived(amount: String?, txHash: String?)  // verified: Coinbase send tx to this wallet, or wallet balance went up
  case arriving(amount: String?)                  // Coinbase is sending
  case failed
  case wrongDestination                           // must never happen; loud warning
  case notSeen                                    // nothing reached this wallet: say so, claim nothing
  public static func validRef(_ r: String) -> Bool { r.range(of: "^(sandbox-)?kp-[0-9a-f]{24}$", options: .regularExpression) != nil }
  /// `secondsSinceReturn`: time since checkout came back to the app. No Onramp record 90 s after returning -> notSeen ("nothing was added").
  public static func parse(_ code: Int?, _ j: [String: Any]?, secondsSinceReturn: Double) -> OnrampState {
    guard code == 200, let j, j["ok"] as? Bool == true else { return .checking }
    let amt = j["amount"] as? String
    switch j["state"] as? String {
    case "arrived": return .arrived(amount: amt, txHash: j["txHash"] as? String)
    case "arriving": return .arriving(amount: amt)
    case "failed": return .failed
    case "wrong_destination": return .wrongDestination
    case "awaiting_payment", "unknown": return .checking
    case "not_found": return (j["maybeInCoinbaseAccount"] as? Bool == true || secondsSinceReturn >= 90) ? .notSeen : .checking
    default: return .checking
    }
  }
  public var isFinal: Bool { switch self { case .arrived, .failed, .wrongDestination: return true; default: return false } }
}

/// Apple Pay direct (Coinbase Headless Onramp, guest checkout): Coinbase buys and sends straight to this wallet on Base.
/// t1401 A3: validPhone/validEmail removed (unused; Coinbase collects contact on its own page).
public enum ApplePayOnramp {
  /// t1401 A2: https + coinbase.com / *.coinbase.com. Matches the server payment-link check and Coinbase Headless Onramp docs (pay.coinbase.com).
  public static func allowedPayHost(_ host: String?) -> Bool {
    guard let h = host?.lowercased(), !h.isEmpty else { return false }
    return h == "coinbase.com" || h.hasSuffix(".coinbase.com")
  }
  /// Navigation in the pay WebView. t1402 (Claude #10): only the main frame (or a request with no target frame) is limited to Coinbase https / about:blank|srcdoc. Subframes may load other hosts (CAPTCHA, 3DS, Apple Pay session).
  public static func allowsNavigation(_ url: URL?, isMainFrame: Bool = true) -> Bool {
    if !isMainFrame { return true }
    guard let url, let scheme = url.scheme?.lowercased() else { return false }
    if scheme == "about" { return url.absoluteString == "about:blank" || url.absoluteString.hasPrefix("about:srcdoc") }
    return scheme == "https" && allowedPayHost(url.host)
  }
  /// cbOnramp messages must come from a Coinbase https frame (WKFrameInfo.securityOrigin).
  public static func allowsMessageOrigin(scheme: String?, host: String?, port: Int = 0) -> Bool {
    guard (scheme ?? "").lowercased() == "https", allowedPayHost(host) else { return false }
    return port == 0 || port == 443
  }
  /// t1485: what the sheet shows for a pay-page error event. Known Coinbase codes (limits, declines) -> one clear local sentence; anything else -> one calm local sentence.
  /// Coinbase's own English errorMessage is never shown (it would mix languages in the Chinese UI).
  public static func errorText(_ e: Event) -> String? {
    switch e {
    case .coded(let c, _): return ApplePayLimits.widgetText(code: c) ?? ApplePayLimits.genericWidgetText
    case .error: return ApplePayLimits.genericWidgetText
    default: return nil
    }
  }
  /// Pay link must be Coinbase https.
  public static func payURL(_ j: [String: Any]?) -> URL? {
    guard let s = j?["url"] as? String, let u = URL(string: s), allowsNavigation(u), u.scheme == "https" else { return nil }; return u
  }
  /// Events from the Coinbase pay button (window.webkit.messageHandlers.cbOnramp).
  /// t1485: `coded` = an error event that carries Coinbase's errorCode (ERROR_CODE_...); `error` = an error event with no code (message only).
  public enum Event: Equatable { case loaded, started, canceled, done, error(String), coded(String, String) }
  public static func event(_ body: Any) -> Event? {
    var j = body as? [String: Any]
    if j == nil, let s = body as? String, let d = s.data(using: .utf8) { j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] }
    guard let name = j?["eventName"] as? String else { return nil }
    let msg = ((j?["data"] as? [String: Any])?["errorMessage"] as? String) ?? (j?["errorMessage"] as? String) ?? name
    let code = (((j?["data"] as? [String: Any])?["errorCode"] as? String) ?? (j?["errorCode"] as? String))?.trimmingCharacters(in: .whitespaces)
    switch name {
    case "onramp_api.load_success": return .loaded
    case "onramp_api.commit_success": return .started
    case "onramp_api.cancel": return .canceled
    case "onramp_api.polling_success": return .done
    default:
      guard name.hasSuffix("error") else { return nil }
      if let code, !code.isEmpty { return .coded(code, msg) }
      return .error(msg)
    }
  }
}
