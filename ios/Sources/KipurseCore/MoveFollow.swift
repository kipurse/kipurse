import Foundation

/// t1253 (decision 122): after the owner-signed V5.4 -> V5.5 move the phone switches to the new wallet ONLY on its own chain checks,
/// never because the server says so (address-integrity rule). The phone derives the V5.5 wallet and key seat from the owner's Base
/// Account itself, then requires, from the chain (two independent nodes agreeing):
///   1. the new wallet has code, and both the owner's Base Account and that seat are its owners;
///   2. the seat is bound to that wallet (immutable `wallet()`);
///   3. the seat holds THIS phone's own P-256 key (x, y).
/// Any check that fails or can't be confirmed -> no switch (nil).
public enum MoveFollow {
  /// eth_call(to, data) -> hex result (nil = could not confirm). Production: ChainRPC.ethCall(..., agreed: true).
  public typealias Call = (String, String) async -> String?
  /// eth_getCode(address) -> hex code (nil = could not confirm).
  public typealias Code = (String) async -> String?

  static let selX = "0x0c55699c", selY = "0xa56dfe4a", selWallet = "0x521eb273", selIsOwnerAddress = "0xa2e1a8d8"

  static func word(_ h: String?) -> [UInt8]? {
    guard let h, let b = Hex.decode(h), b.count == 32 else { return nil }
    return b
  }
  static func pad(_ a: String) -> String? {
    guard let b = Hex.decode(a), b.count == 20 else { return nil }
    return String(repeating: "0", count: 24) + Hex.encode(b).replacingOccurrences(of: "0x", with: "")
  }
  static func isTrue(_ h: String?) -> Bool { word(h).map { $0.last == 1 && $0.dropLast().allSatisfy { $0 == 0 } } ?? false }

  /// The V5.5 wallet this phone should use instead of `current`, or nil (stay on `current`).
  public static func target(current: String, owner: String, x: [UInt8], y: [UInt8], call: Call, code: Code) async -> String? {
    guard x.count == 32, y.count == 32, Hex.decode(owner)?.count == 20,
          let nw = KipurseV55.wallet(owner: owner), let seat = KipurseV55.seat(owner: owner),
          nw.lowercased() != current.lowercased() else { return nil }
    guard let c = await code(nw), c.count > 2, let sc = await code(seat), sc.count > 2 else { return nil }
    guard let po = pad(owner), let ps = pad(seat),
          isTrue(await call(nw, selIsOwnerAddress + po)), isTrue(await call(nw, selIsOwnerAddress + ps)) else { return nil }
    guard let w = word(await call(seat, selWallet)), Hex.encode(Array(w[12...])).lowercased() == nw.lowercased() else { return nil }
    guard let sx = word(await call(seat, selX)), let sy = word(await call(seat, selY)), sx == x, sy == y else { return nil }
    return nw
  }

  /// Production wiring: two public nodes must agree on every read.
  public static func target(current: String, owner: String, x: [UInt8], y: [UInt8]) async -> String? {
    await target(current: current, owner: owner, x: x, y: y,
                 call: { to, data in await ChainRPC.ethCall(to, data, agreed: true) },
                 code: { a in await ChainRPC.agreed("eth_getCode", [a, "latest"]) })
  }
}

// ===================== KIP-49 (decision 252): follow a chain of moves, e.g. V5.4 -> V5.5 -> v5.5s =====================
extension MoveFollow {
  /// One seat-V2 suite in the move chain (oldest -> newest). Adding a future suite = appending one hop here.
  public struct Hop: Equatable {
    public let suite: KipurseSuite
    public init(suite: KipurseSuite) { self.suite = suite }
    public var adapter: String { suite.adapter }
    public var trust: String { suite.trust }
    public func wallet(owner: String) -> String? { KeySeat.predictWallet(owner: owner, trust: trust) }
    public func seat(owner: String) -> String? { KeySeat.address(owner: owner, trust: trust) }
  }
  /// Seat-V2 suites in the order the owner's wallet moves through them. v5.5s = the Safe-administered redeploy.
  public static let chain: [Hop] = [Hop(suite: .v55), Hop(suite: .v55s)]

  /// eth_getStorageAt(address, slot) -> hex word (nil = could not confirm).
  public typealias Storage = (String, String) async -> String?
  public struct Follow: Equatable { public let wallet: String; public let suite: KipurseSuite }

  static let selPaused = "0x2e48152c", selVaultAddress = "0x1cb3d314", selPermissionHash = "0x06bc264a"
  static let spm = RequestVerify.spendPermissionManager
  /// Coinbase SpendPermissionManager: `mapping(bytes32 => bool) _isRevoked` is storage slot 1.
  static let revokedSlotIndex: UInt8 = 1

  /// Storage slot of `_isRevoked[permissionHash]` = keccak256(abi.encode(permissionHash, 1)).
  public static func revokedSlot(permissionHash: [UInt8]) -> String? {
    guard permissionHash.count == 32 else { return nil }
    return Hex.encode(Keccak.hash(permissionHash + [UInt8](repeating: 0, count: 31) + [revokedSlotIndex]))
  }

  /// "Migrated out" = the wallet is paused on ITS suite's trust (the owner's own pause, `paused(account)`, not the temporary
  /// executor pause) AND its spend permission is revoked in the SpendPermissionManager. Both must be confirmed by the chain;
  /// any read that fails -> false (stay on the current wallet).
  public static func migratedOut(wallet: String, hop: Hop, call: Call, storage: Storage) async -> Bool {
    guard let pw = pad(wallet), isTrue(await call(hop.trust, selPaused + pw)) else { return false }
    guard let v = word(await call(hop.adapter, selVaultAddress + pw)), !v.allSatisfy({ $0 == 0 }) else { return false }
    let vault = Hex.encode(Array(v[12...]))
    guard let ph = word(await call(vault, selPermissionHash)), !ph.allSatisfy({ $0 == 0 }), let slot = revokedSlot(permissionHash: ph) else { return false }
    return isTrue(await storage(spm, slot))
  }

  /// The wallet this phone should use instead of `current`, walking the chain of seat-V2 suites forward:
  ///   - `current` before the chain (e.g. the V5.4 wallet): the first hop (V5.5) is taken exactly as `target` does today
  ///     (new wallet + seat deployed, owner + seat are owners, seat bound to the wallet, seat holds THIS phone's key);
  ///   - leaving a seat-V2 wallet (V5.5 -> v5.5s): only if that wallet is migrated out (paused + permission revoked);
  ///   - stops at the first hop that is not confirmed, so it never jumps over a suite.
  /// Returns nil = stay on `current`. Never trusts the server: every address is derived on the phone, every fact read from chain.
  public static func follow(current: String, owner: String, x: [UInt8], y: [UInt8], chain: [Hop] = chain,
                            call: Call, code: Code, storage: Storage) async -> Follow? {
    guard x.count == 32, y.count == 32, Hex.decode(owner)?.count == 20 else { return nil }
    let cur = current.lowercased()
    var derived: [(Hop, String, String)] = []
    for h in chain { guard let w = h.wallet(owner: owner), let s = h.seat(owner: owner) else { return nil }; derived.append((h, w.lowercased(), s)) }
    let at = derived.firstIndex { $0.1 == cur }          // nil = current is a predecessor of the chain (V5.4 or older)
    var leaving: (Hop, String, String)? = at.map { derived[$0] }
    var best: Follow? = nil
    for j in ((at ?? -1) + 1)..<derived.count {
      if let l = leaving { guard await migratedOut(wallet: l.1, hop: l.0, call: call, storage: storage) else { break } }
      let (h, nw, seat) = derived[j]
      guard await confirmed(nw: nw, seat: seat, owner: owner, x: x, y: y, call: call, code: code) else { break }
      best = Follow(wallet: nw, suite: h.suite); leaving = derived[j]
    }
    return best
  }

  /// Same three checks as `target` (deployed, owners, seat bound, this phone's key).
  static func confirmed(nw: String, seat: String, owner: String, x: [UInt8], y: [UInt8], call: Call, code: Code) async -> Bool {
    guard let c = await code(nw), c.count > 2, let sc = await code(seat), sc.count > 2 else { return false }
    guard let po = pad(owner), let ps = pad(seat),
          isTrue(await call(nw, selIsOwnerAddress + po)), isTrue(await call(nw, selIsOwnerAddress + ps)) else { return false }
    guard let w = word(await call(seat, selWallet)), Hex.encode(Array(w[12...])).lowercased() == nw.lowercased() else { return false }
    guard let sx = word(await call(seat, selX)), let sy = word(await call(seat, selY)), sx == x, sy == y else { return false }
    return true
  }

  /// Production wiring: two public nodes must agree on every read.
  public static func follow(current: String, owner: String, x: [UInt8], y: [UInt8]) async -> Follow? {
    await follow(current: current, owner: owner, x: x, y: y,
                 call: { to, data in await ChainRPC.ethCall(to, data, agreed: true) },
                 code: { a in await ChainRPC.agreed("eth_getCode", [a, "latest"]) },
                 storage: { a, slot in await ChainRPC.agreed("eth_getStorageAt", [a, slot, "latest"]) })
  }
}
