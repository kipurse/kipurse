import Foundation

/// t767s: the phone reads adapter.vaultAddress(wallet) on-chain itself and refuses when it differs from the server's vault.
public enum VaultCheck {
  public static let selVaultAddress = "1cb3d314"
  public static var publicRPC: URL { ChainRPC.publicNodes[0] }   // t1282 (decision 156): was mainnet.base.org (rate-limited); same first node as ChainRPC
  public static func callData(wallet: String) -> String? {
    let h = wallet.lowercased().replacingOccurrences(of: "0x", with: "")
    guard h.count == 40, h.allSatisfy({ $0.isHexDigit }) else { return nil }
    return "0x" + selVaultAddress + String(repeating: "0", count: 24) + h }
  /// ABI address word -> 0x-lowercase, nil if malformed
  public static func decode(_ result: String) -> String? {
    let h = result.lowercased().replacingOccurrences(of: "0x", with: "")
    guard h.count == 64, h.allSatisfy({ $0.isHexDigit }), h.prefix(24).allSatisfy({ $0 == "0" }) else { return nil }
    let a = "0x" + h.suffix(40); return a == "0x" + String(repeating: "0", count: 40) ? nil : a }
  /// nil = OK; otherwise a problem. A missing server vault is OK here (BatchVerify then refuses any fee-slot step).
  public static func problem(server: String?, chain: String?) -> String? {
    guard let s = server else { return nil }
    guard let c = chain else { return "couldn't confirm your vault address on-chain" }
    return s.lowercased() == c ? nil : "the server's vault address does not match the chain" }
  /// t1531 (decision 246): what the chain says about this wallet's vault. `.unreadable` (no two nodes agreed / no answer) is NOT a mismatch.
  public enum Read: Equatable, Sendable { case vault(String), noVault, unreadable
    public var address: String? { if case .vault(let a) = self { return a }; return nil } }
  /// Default (rpc == nil): two different nodes must give the same answer (ChainRPC.ethCall agreed), one retry when nothing could be read.
  /// An explicit `rpc` keeps the old single-node call (tests / tools only).
  public static func fetchResult(adapter: String = PhoneTrust.mainnetAdapter, wallet: String, rpc: URL? = nil, retries: Int = 1, retryDelayNs: UInt64 = 600_000_000) async -> Read {
    guard let d = callData(wallet: wallet) else { return .unreadable }
    for attempt in 0...max(0, retries) {
      let r: String?
      if let rpc { r = try? await GasCheck.call(rpc, "eth_call", [["to": adapter, "data": d], "latest"]) }
      else { r = await ChainRPC.ethCall(adapter, d, agreed: true) }
      if let r { if let a = decode(r) { return .vault(a) }
        let h = r.lowercased().replacingOccurrences(of: "0x", with: "")
        if h.count == 64, h.allSatisfy({ $0 == "0" }) { return .noVault }   // the chain answered: this wallet has no vault under this adapter
        return .unreadable }   // malformed answer: never a vault, never "no vault"
      if attempt < retries { try? await Task.sleep(nanoseconds: retryDelayNs) }
    }
    return .unreadable }
  public static func fetch(adapter: String = PhoneTrust.mainnetAdapter, wallet: String, rpc: URL? = nil) async -> String? {
    await fetchResult(adapter: adapter, wallet: wallet, rpc: rpc).address }
  /// t1531: the withdraw check. The suite is resolved first (KipurseSuite.detect: a remembered suite is never changed; a suite is
  /// adopted only when the server's vault is exactly the vault THIS phone computes for it AND two nodes see code there), then the chain is read
  /// under that suite's adapter. The caller still requires `problem(server:chain:) == nil`, so the server's vault must equal the chain's.
  public static func readForServerVault(wallet: String, serverVault: String?, code: ((String) async -> String?)? = nil,
                                        retries: Int = 1, retryDelayNs: UInt64 = 600_000_000) async -> Read {
    let suite = await KipurseSuite.detect(wallet: wallet, serverVault: serverVault, code: code)
    return await fetchResult(adapter: suite.adapter, wallet: wallet, retries: retries, retryDelayNs: retryDelayNs) }
  /// True when the problem is only that the chain could not be read (so the screen must not say "doesn't match").
  public static func isUnreadable(_ r: Read) -> Bool { r == .unreadable }

  // t784: pre-sign facts read from the chain by the phone itself (never from the Kipurse server).
  public static let usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
  public static let selBalanceOf = "70a08231", selIsOwnerAddress = "a2e1a8d8"
  public static func addrCall(_ sel: String, _ a: String) -> String? {
    let h = a.lowercased().replacingOccurrences(of: "0x", with: "")
    guard h.count == 40, h.allSatisfy({ $0.isHexDigit }) else { return nil }
    return "0x" + sel + String(repeating: "0", count: 24) + h }
  /// uint256 word -> Int64 (nil when malformed or too large for USDC amounts we show)
  public static func decodeUInt(_ result: String) -> Int64? {
    let h = result.lowercased().replacingOccurrences(of: "0x", with: "")
    guard h.count == 64, h.allSatisfy({ $0.isHexDigit }), h.prefix(48).allSatisfy({ $0 == "0" }) else { return nil }
    return Int64(h.suffix(16), radix: 16) }
  public static func decodeBool(_ result: String) -> Bool? { decodeUInt(result).flatMap { $0 == 1 ? true : $0 == 0 ? false : nil } }
  public static func usdcBalance(_ holder: String, rpc: URL? = nil) async -> Int64? {
    guard let d = addrCall(selBalanceOf, holder), let r = try? await GasCheck.call(rpc ?? GasCheck.rpc ?? publicRPC, "eth_call", [["to": usdc, "data": d], "latest"]) else { return nil }
    return decodeUInt(r) }
  /// t1266 (fix 12): USDC balance only when two different public nodes give the same answer (nil = can't confirm).
  public static func usdcBalanceAgreed(_ holder: String, call: (String, String) async -> String? = { to, data in await ChainRPC.ethCall(to, data, agreed: true) }) async -> Int64? {
    guard let d = addrCall(selBalanceOf, holder), let r = await call(usdc, d) else { return nil }
    return decodeUInt(r) }
  /// t1285 (decision 156): the balance to SHOW right away = the first valid answer of all nodes asked at once (primary CDP + free backups).
  /// The two-node agreed read still runs after it (records, money decisions) and replaces the shown number if they differ.
  public static func usdcBalanceFast(_ holder: String) async -> Int64? {
    guard let d = addrCall(selBalanceOf, holder),
          let r = await ChainRPC.race("eth_call", [["to": usdc, "data": d], "latest"], valid: { VaultCheck.decodeUInt($0) != nil }) else { return nil }
    return decodeUInt(r) }
  /// Coinbase Smart Wallet isOwnerAddress(address)
  public static func isOwner(wallet: String, address: String, rpc: URL? = nil) async -> Bool? {
    guard let d = addrCall(selIsOwnerAddress, address), let r = try? await GasCheck.call(rpc ?? GasCheck.rpc ?? publicRPC, "eth_call", [["to": wallet, "data": d], "latest"]) else { return nil }
    return decodeBool(r) }
  /// nil = OK. The amount the server wants to withdraw may never exceed what the chain says is in the wallet + its vault.
  public static func withdrawProblem(planAmount: Int64, onchainTotal: Int64?) -> String? {
    guard let t = onchainTotal else { return "couldn't read the balance on-chain" }
    return planAmount <= t ? nil : "the amount is more than the on-chain balance" }
}
