import Foundation

/// t1156 (owner t1156s5267, decision 75): what a save that needs the phone session says when it does not go through.
/// "[zh]" is only for real network / server errors. Face ID problems get calm guidance; nothing was sent.
public enum SessionErrorCopy {
  public enum Kind: Equatable { case faceID(FaceIDNotice), noApprovalKey, cancelled, network }

  public static let noKeyZH = "这台 iPhone 还没开启 Face ID 批准。请到 设置 › Face ID 批准 开启。这次没有保存，也没有扣钱。"
  public static let noKeyEN = "Face ID approvals aren't on for this iPhone. Go to Settings › Face ID approvals and turn them on. Nothing was saved or charged."
  public static let cancelZH = "Face ID 没有确认，这次没有保存，也没有扣钱。"
  public static let cancelEN = "Face ID wasn't confirmed. Nothing was saved or charged."
  public static let networkZH = "暂时连不上，请稍后再试。"
  public static let networkEN = "Can't connect right now. Try again later."

  static let laDomain = "com.apple.LocalAuthentication"
  /// LAError authenticationFailed / userCancel / systemCancel / userFallback / appCancel / notInteractive, and errSecUserCanceled.
  static let laCancel: Set<Int> = [-1, -2, -3, -4, -9, -1004]

  public static func kind(_ error: Error) -> Kind {
    let n = error as NSError
    if let f = FaceIDNotice.from(error) { return .faceID(f) }
    if n.domain == laDomain, laCancel.contains(n.code) { return .cancelled }
    if n.domain == "NSOSStatusErrorDomain", n.code == -128 { return .cancelled }
    return .network
  }
  /// t1591 / decision 311 (KIP-54): the server refused this phone's session sign-in (HTTP 403 / 404 / 409). Say exactly why, using only the two
  /// public fingerprints (the signing key's own, and the one the wallet lists). Never a secret; nothing is changed or charged.
  public static func unboundText(localFP: String?, serverFP: String?, code: Int) -> String {
    let fix = T("请到 设置 › Face ID 批准 重新开启（需要你签名，可能产生少量网络费，用 USDC 从你的启付钱包扣）。", "Go to Settings › Face ID approvals and turn it on again (you sign it, and it may cost a small network fee in USDC from your Kipurse wallet). ")
    let safe = T("没有扣钱，也没有修改任何东西。", "Nothing was charged or changed.")
    guard let l = localFP, !l.isEmpty else { return T(noKeyZH, noKeyEN) }
    if code == 404 { return T("钱包里找不到这台 iPhone（\(code)）。", "This iPhone isn't found on your wallet (\(code)). ") + fix + safe }
    guard let w = serverFP, !w.isEmpty else {
      return T("读不到钱包登记的 Face ID 钥匙，没法核对（\(code)）。请稍后再试。", "Couldn't read the key your wallet lists, so it can't be checked (\(code)). Try again later. ") + safe }
    if l.uppercased() != w.uppercased() {
      return T("这台 iPhone 的 Face ID 钥匙（\(l)）和钱包登记的（\(w)）不一样，所以不能打开。", "This iPhone's Face ID key (\(l)) is not the one your wallet lists (\(w)), so it can't open. ") + fix + safe }
    return T("这台 iPhone 的钥匙（\(l)）和钱包登记的一致，但服务器没有接受这次签名（\(code)）。请稍后再试，一直这样请联系 support@kipurse.com。", "This iPhone's key (\(l)) matches the one your wallet lists, but the server did not accept this signature (\(code)). Try again later; if it keeps happening, contact support@kipurse.com. ") + safe
  }
  public static func text(_ k: Kind) -> String {
    switch k {
    case .faceID(let f): return f.text
    case .noApprovalKey: return T(noKeyZH, noKeyEN)
    case .cancelled: return T(cancelZH, cancelEN)
    case .network: return T(networkZH, networkEN)
    }
  }
}

/// t1156: the session-refresh rule for a user-initiated, idempotent save. No session -> sign in once (one Face ID), then POST.
/// HTTP 401 (session gone on the server) -> clear, sign in once more, POST once more. Never more than two POSTs.
public enum SessionRefresh {
  public static func post(hasSession: () -> Bool, signIn: () async throws -> Void, clear: () -> Void,
                          send: () async throws -> (Int, [String: Any])) async throws -> (Int, [String: Any]) {
    if !hasSession() { try await signIn() }
    let first = try await send()
    guard first.0 == 401 else { return first }
    clear(); try await signIn()
    return try await send()
  }
}
