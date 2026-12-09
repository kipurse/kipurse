// SPDX-License-Identifier: Apache-2.0
import Foundation

/// t1516 (decision 229; owner t1516 "[zh]", t1518 "[zh]").
/// Rule (owner t1526 "[zh]"): OPENING is always the one batch the user confirms in Coinbase;
/// Apple Pay and the Coinbase balance are only ways to FUND the wallet and are never an opening path.
/// V5.6 option A: Apple Pay still pays straight to the precomputed wallet. When money has arrived and the wallet is not opened yet, the
/// Apple Pay status shows ONE added status "[zh]" with ONE line of text; the user then confirms the opening batch once in Coinbase.
/// The owner approved only that status and that line (no layout change).
/// Coinbase identity (t1518): the status (and therefore the way to the opening confirmation) is shown ONLY when the Coinbase Verified
/// Account check has passed on this phone (`verified`); the server refuses the opening batch on its own as well (gw opening-v56.mjs).
/// Verification is enforced by the SERVER and this APP only — the chain does not enforce it (decision 231): every entry point checks it first.
/// t1527 / t1528: there is NO exemption from the Coinbase identity check of any kind (the earlier reviewer-sandbox exception, t1520s7533, was withdrawn and its code removed).
/// `enabled` stays false until the owner approves the deploy (the server page that builds the batch is not live yet).
public enum OpeningV56 {
  public static var enabled = false
  /// Set with the contract deploy (the owner's approval). nil = not deployed -> nothing is offered.
  public static var relay: String? = nil
  public static var opsFactory: String? = nil
  public static let seed: UInt64 = 100_000          // 0.10 USDC into the user's own network-fee reserve (same as gw SEED)
  public static let minOpen: UInt64 = 150_000       // same as gw MIN_OPEN
  public static let usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
  public enum State: Equatable { case none, pendingOpen, open }
  /// arrived: chain-confirmed arrival at the precomputed wallet; opened: the wallet has code AND the relay has a home for it (code alone is not
  /// "opened": the wallet exists before the opening batch binds it — Claude #94 / #14). Not verified -> never pending.
  public static func state(arrived: Bool, verified: Bool, opened: Bool) -> State {
    if opened { return .open }
    guard enabled, arrived, verified else { return .none }
    return .pendingOpen }
  /// The one gate every opening entry point asks (funded-wallet, Coinbase-balance and migration alike): the Coinbase identity check must have passed.
  public static func mayOfferOpening(verified: Bool) -> Bool { enabled && verified }
  /// Opened = code at the wallet AND relay.home(wallet) != 0, each on two agreeing nodes. nil (could not confirm) = NOT opened: the offer may then be
  /// shown, which is harmless — the server answers already_open and the opening batch reverts as a whole for a wallet that is already bound.
  public static func opened(wallet: String, code: (String) async -> String?, home: (String) async -> String?) async -> Bool {
    guard let c = await code(wallet), c.count > 2, let h = await home(wallet), let b = Hex.decode(h), b.count >= 20 else { return false }
    return b.contains { $0 != 0 } }

  /// The app's own chain reads (two agreeing nodes each): code at the wallet and relay.home(wallet).
  public static func openedOnChain(wallet: String) async -> Bool {
    await opened(wallet: wallet, code: { await ChainRPC.agreed("eth_getCode", [$0, "latest"]) },
      home: { w in
        guard let r = relay, let a = BatchVerify.addrBytes(w) else { return nil }
        return await ChainRPC.agreed("eth_call", [["to": r, "data": BatchVerify.sel("home(address)") + Hex.encode(BatchVerify.word(a)).dropFirst(2)], "latest"]) }) }

  /// t1528s7575 (owner-approved): what the phone offers for THIS wallet right now, whatever way money reached it. nil = offer nothing: off (`enabled` false, no chain read at all),
  /// Coinbase identity not passed, already open, or any read could not be confirmed (fail closed: never offer on a guess). Always an opening/migration the user confirms in Coinbase.
  /// `.migrate` = the V5.5 wallet of this Coinbase account only, owned by it, holding >= minOpen. code/home/isOwner/usdcBalance are the caller's reads (two agreeing nodes each in the app); isOwner(wallet, who) = wallet.isOwnerAddress(who).
  public static func entry(verified: Bool, base: String, wallet: String, code: (String) async -> String?, home: (String) async -> String?,
                           isOwner: (String, String) async -> Bool?, usdcBalance: (String) async -> UInt64?) async -> Batch? {
    guard mayOfferOpening(verified: verified), Hex.decode(wallet)?.count == 20, Hex.decode(base)?.count == 20 else { return nil }
    guard let c = await code(wallet), let h = await home(wallet), let hb = Hex.decode(h), hb.count >= 20 else { return nil }
    let hasCode = c.count > 2, bound = hb.contains { $0 != 0 }
    if bound { return nil }
    if hasCode {
      // t1526-r12 (Claude B3): ONLY the V5.5 wallet of this Coinbase account (owner t1528s7575 "[zh]"); wallets of older generations (V5.2 - V5.4) are out of scope.
      guard let v55 = KeySeat.predictWallet(owner: base, trust: KipurseV55S.trust), v55.lowercased() == wallet.lowercased() else { return nil }
      // and only when this Coinbase account really owns it (two agreeing nodes)
      guard await isOwner(wallet, base) == true else { return nil }
      // t1526-r12 (Claude B2): the server refuses a migration below minOpen (too_small: the 0.10 USDC seed is moved out of this wallet), so the row is not shown then
      guard let bal = await usdcBalance(wallet), bal >= minOpen else { return nil }
      return openingBatch(walletHasCode: true, isBound: false, walletFunded: true) }
    guard let bal = await usdcBalance(wallet) else { return nil }
    return openingBatch(walletHasCode: false, isBound: false, walletFunded: bal >= minOpen) }
  /// t1526-r14: should the entry row re-read now? Off -> never. Already reading or the user is confirming -> no. A forced load (page appears, Apple Pay arrival) always goes;
  /// the load that follows every `AppModel.refresh()` (the add-money screen calls it every 5 s) waits until the last one is >= `minReloadSeconds` old.
  public static let minReloadSeconds: Double = 15
  public static func shouldReload(enabled: Bool, loading: Bool, busy: Bool, force: Bool, secondsSinceLast: Double) -> Bool {
    guard enabled, !loading, !busy else { return false }
    return force || secondsSinceLast >= minReloadSeconds }
  /// The app's own reads for `entry`.
  public static func entryOnChain(verified: Bool, base: String, wallet: String) async -> Batch? {
    guard enabled, let r = relay else { return nil }
    return await entry(verified: verified, base: base, wallet: wallet,
      code: { await ChainRPC.agreed("eth_getCode", [$0, "latest"]) },
      home: { w in
        guard let a = BatchVerify.addrBytes(w) else { return nil }
        return await ChainRPC.agreed("eth_call", [["to": r, "data": BatchVerify.sel("home(address)") + Hex.encode(BatchVerify.word(a)).dropFirst(2)], "latest"]) },
      isOwner: { w, who in
        guard let a = BatchVerify.addrBytes(who), let h = await ChainRPC.agreed("eth_call", [["to": w, "data": BatchVerify.sel("isOwnerAddress(address)") + Hex.encode(BatchVerify.word(a)).dropFirst(2)], "latest"]),
              let b = Hex.decode(h), b.count == 32 else { return nil }
        return b.contains { $0 != 0 } },
      usdcBalance: { w in
        guard let a = BatchVerify.addrBytes(w), let h = await ChainRPC.agreed("eth_call", [["to": usdc, "data": BatchVerify.sel("balanceOf(address)") + Hex.encode(BatchVerify.word(a)).dropFirst(2)], "latest"]),
              let b = Hex.decode(h), b.count == 32, b.prefix(24).allSatisfy({ $0 == 0 }) else { return nil }
        return b.suffix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) } }) }

  // MARK: the exact batches the phone expects — same bytes as gw opening-v56.mjs (prepareOpening 'funded' / 'migrate', prepareReserveTopUp)
  static func addr(_ a: String) -> ABIValue? { guard let b = BatchVerify.addrBytes(a) else { return nil }; return .word(b) }
  static func data(_ sig: String, _ items: [ABIValue]) -> String { BatchVerify.sel(sig) + Hex.encode(ABIValue.encode(items)).dropFirst(2) }
  static func execute(wallet: String, target: String, inner: String) -> [String: Any]? {
    guard let t = addr(target), let b = Hex.decode(inner) else { return nil }
    return ["to": wallet.lowercased(), "value": "0x0", "data": data("execute(address,uint256,bytes)", [t, .word(BatchVerify.w(0)), .bytes(b)])] }
  /// Opening of a funded wallet (money already at the precomputed wallet — from Apple Pay or any other source), t1521 (Claude #101/#102): the new wallet has the V5.5 shape [Base Account, KeySeatV2, SPM], nonce 0.
  /// [0x4e59 deploys THIS Base Account's KeySeatV2, CBSW createAccount([base, seat, SPM], 0), the Base Account itself calls wallet.addOwnerAddress(relay), ops create,
  ///  wallet.execute(relay.bind), wallet.execute(USDC.transfer(ops, SEED))]. Seat, its deploy bytes and the owners list are computed HERE (KeySeat.*), never taken from the server.
  public static func expectedCalls(base: String, wallet: String, ops: String, relay: String, opsFactory: String, spm: String) -> [[String: Any]]? {
    guard let b = addr(base), let w = addr(wallet), let o = addr(ops), let r = addr(relay),
          spm.lowercased() == BatchVerify.spm.lowercased(),                                   // the owners list below is built with the pinned SPM
          let deploy = KeySeat.deployData(owner: base, trust: KipurseV55S.trust), let create = KeySeat.createAccountData(owner: base, trust: KipurseV55S.trust),
          KeySeat.predictWallet(owner: base, trust: KipurseV55S.trust) == wallet.lowercased() else { return nil }
    guard let bind = execute(wallet: wallet, target: relay, inner: data("bind(address,address)", [w, b])),
          let seedTx = execute(wallet: wallet, target: usdc, inner: data("transfer(address,uint256)", [o, .word(BatchVerify.w(seed))])) else { return nil }
    return [["to": BatchVerify.deployer, "value": "0x0", "data": deploy],
            ["to": BatchVerify.factory, "value": "0x0", "data": create],
            ["to": wallet.lowercased(), "value": "0x0", "data": data("addOwnerAddress(address)", [r])],
            ["to": opsFactory.lowercased(), "value": "0x0", "data": data("create(address)", [w])], bind, seedTx] }
  /// Opening with the Coinbase balance (t1528s7575): the same first five calls as the funded batch, then the Base Account itself sends USDC.transfer(ops, SEED) and USDC.transfer(wallet, amount - SEED).
  /// Same bytes as gw prepareOpening path 'balance'. `amount` is chosen by the user and must be at least `minOpen`.
  public static func expectedBalanceCalls(base: String, wallet: String, ops: String, relay: String, opsFactory: String, spm: String, amount: UInt64) -> [[String: Any]]? {
    guard amount >= minOpen, var calls = expectedCalls(base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, spm: spm), calls.count == 6, let o = addr(ops), let w = addr(wallet) else { return nil }
    calls.removeLast()   // the wallet-executed seed is replaced by two transfers from the Base Account
    return calls + [["to": usdc, "value": "0x0", "data": data("transfer(address,uint256)", [o, .word(BatchVerify.w(seed))])],
                    ["to": usdc, "value": "0x0", "data": data("transfer(address,uint256)", [w, .word(BatchVerify.w(amount - seed))])]] }
  /// Migration of an EXISTING wallet the Base Account already owns: [wallet.execute(addOwnerAddress(relay)) unless the relay already is an owner, ops create, bind, seed].
  public static func expectedMigrationCalls(base: String, wallet: String, ops: String, relay: String, opsFactory: String, relayIsOwner: Bool) -> [[String: Any]]? {
    guard let b = addr(base), let w = addr(wallet), let o = addr(ops), let r = addr(relay),
          let bind = execute(wallet: wallet, target: relay, inner: data("bind(address,address)", [w, b])),
          let seedTx = execute(wallet: wallet, target: usdc, inner: data("transfer(address,uint256)", [o, .word(BatchVerify.w(seed))])) else { return nil }
    var calls = [[String: Any]]()
    if !relayIsOwner { guard let add = execute(wallet: wallet, target: wallet, inner: data("addOwnerAddress(address)", [r])) else { return nil }; calls.append(add) }
    return calls + [["to": opsFactory.lowercased(), "value": "0x0", "data": data("create(address)", [w])], bind, seedTx] }
  /// Reserve top-up: ONE USDC transfer into the user's own gas account, from the Base Account balance, or via wallet.execute from the wallet.
  public static let maxTopUp: UInt64 = 50_000_000   // same as gw prepareReserveTopUp (50 USDC)
  public static func expectedTopUpCalls(wallet: String, ops: String, amount: UInt64, fromWallet: Bool) -> [[String: Any]]? {
    guard amount > 0, amount <= maxTopUp, let o = addr(ops) else { return nil }
    let tr = data("transfer(address,uint256)", [o, .word(BatchVerify.w(amount))])
    if fromWallet { return execute(wallet: wallet, target: usdc, inner: tr).map { [$0] } }
    return [["to": usdc, "value": "0x0", "data": tr]] }

  /// What the phone checks on the server's answer for ANY of the three batches: ok, same wallet and gas account, `send` = from the Base Account, atomic, Base chain, and calls
  /// (in `send` and at the top level) byte for byte equal to what the phone itself built. nil = fine, else a short reason (never shown raw).
  static func check(_ j: [String: Any], base: String, wallet: String, ops: String, want: [[String: Any]]?) -> String? {
    guard j["ok"] as? Bool == true else { return "not ok" }
    guard (j["wallet"] as? String)?.lowercased() == wallet.lowercased() else { return "wallet" }
    guard (j["ops"] as? String)?.lowercased() == ops.lowercased() else { return "ops" }
    guard let send = j["send"] as? [String: Any], (send["from"] as? String)?.lowercased() == base.lowercased(), send["atomicRequired"] as? Bool == true,
          (send["chainId"] as? Int) == BatchVerify.chainId, let sc = send["calls"] as? [[String: Any]] else { return "send" }
    guard let want, let a = BatchVerify.canonical(chainId: BatchVerify.chainId, from: base, calls: want),
          let b = BatchVerify.canonical(chainId: BatchVerify.chainId, from: base, calls: sc) else { return "calls" }
    guard a == b else { return "calls differ" }
    if let top = j["calls"] as? [[String: Any]] { guard BatchVerify.canonical(chainId: BatchVerify.chainId, from: base, calls: top) == a else { return "calls differ" } }
    return nil }
  public static func problem(start j: [String: Any], base: String, wallet: String, ops: String, relay: String, opsFactory: String, spm: String) -> String? {
    check(j, base: base, wallet: wallet, ops: ops, want: expectedCalls(base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, spm: spm)) }
  public static func balanceProblem(start j: [String: Any], base: String, wallet: String, ops: String, relay: String, opsFactory: String, spm: String, amount: UInt64) -> String? {
    check(j, base: base, wallet: wallet, ops: ops, want: expectedBalanceCalls(base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, spm: spm, amount: amount)) }
  public static func migrationProblem(start j: [String: Any], base: String, wallet: String, ops: String, relay: String, opsFactory: String, relayIsOwner: Bool) -> String? {
    check(j, base: base, wallet: wallet, ops: ops, want: expectedMigrationCalls(base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, relayIsOwner: relayIsOwner)) }
  public static func topUpProblem(start j: [String: Any], base: String, wallet: String, ops: String, amount: UInt64, fromWallet: Bool) -> String? {
    guard (j["amount"] as? String) == String(amount) else { return "amount" }
    guard (j["source"] as? String) == (fromWallet ? "wallet" : "balance") else { return "source" }
    return check(j, base: base, wallet: wallet, ops: ops, want: expectedTopUpCalls(wallet: wallet, ops: ops, amount: amount, fromWallet: fromWallet)) }

  public struct Ready { public let url: URL; public let id: String }
  public enum Prepared { case ready(Ready), needsVerify, failed(String) }
  /// Which batch to ask for. `.funded` = open the precomputed wallet that money has already reached (Apple Pay, a Coinbase transfer, any source; Apple Pay is not an opening path).
  /// `.openWithBalance` = open it and move `amount` from the user's Coinbase balance in the same batch (7 calls). `.migrate` = an existing V5.5 wallet, inside Coinbase.
  public enum Batch: Equatable { case funded, openWithBalance(amount: UInt64), migrate, reserveTopUp(amount: UInt64, fromWallet: Bool) }
  /// Which OPENING batch applies to this phone's wallet — always a Coinbase-confirmed batch, never an Apple Pay step (rule t1526); routing is by wallet state only, never by how money arrived.
  /// bound -> nothing to open; code but not bound -> an existing V5.5 wallet (`.migrate`); no code and funded -> `.funded`; no code, not funded -> `.openWithBalance` only when the user
  /// has chosen an amount (>= minOpen), otherwise nothing yet. Used by the "[zh]" / "[zh]" rows through `entry`.
  public static func openingBatch(walletHasCode: Bool, isBound: Bool, walletFunded: Bool, balanceAmount: UInt64? = nil) -> Batch? {
    if isBound { return nil }
    if walletHasCode { return .migrate }
    if walletFunded { return .funded }
    if let a = balanceAmount, a >= minOpen { return .openWithBalance(amount: a) }
    return nil }
  /// Ask the server for the batch, check it completely, and return the page to open (with the #vh commitment). Nothing is opened here.
  /// post: POST owner/open/start. read: eth_call(to, data) on two agreeing nodes (nil = can't confirm). All checks fail closed, and every one happens BEFORE the server is asked.
  public static func prepare(batch: Batch = .funded, base: String, wallet: String, serverHost: String?, post: ([String: Any]) async -> (Int, [String: Any])?,
                             read: (String, String) async -> String?) async -> Prepared {
    guard enabled, let relay, let opsFactory, Hex.decode(wallet)?.count == 20, Hex.decode(base)?.count == 20, let wa = addr(wallet), let ba = addr(base) else { return .failed(Text.unavailable) }
    let spm = RequestVerify.spendPermissionManager
    /// nil = no answer / not a 32-byte word (a failed or disagreeing read); never defaults to false.
    func flag(_ h: String?) -> Bool? { guard let h, let b = Hex.decode(h), b.count == 32 else { return nil }; return b.contains { $0 != 0 } }
    // the gas account is the one the relay derives for this wallet
    guard let o = await read(relay, data("opsAccountOf(address)", [wa])), let ops = lastAddr(o), ops != zeroAddr else { return .failed(Text.mismatch) }
    let home = await read(relay, data("home(address)", [wa])).flatMap(lastAddr)
    var body: [String: Any], verify: ([String: Any]) -> String?
    switch batch {
    case .funded, .openWithBalance:
      // t1521: the wallet this phone shows IS the CBSW the factory derives for [this Coinbase account, ITS key seat, SPM], nonce 0 — worked out on the phone (KeySeat.predictWallet)
      // AND read back from the factory on two agreeing nodes. A Base Account whose seat already exists (a V5.5 owner) is refused by the server (seat_exists -> migration path); if a stale batch were sent anyway the second 0x4e59 deploy reverts and the whole atomic batch fails: no money moves.
      guard let seat = KeySeat.address(owner: base, trust: KipurseV55S.trust), let ob = BatchVerify.addrBytes(base), let seb = BatchVerify.addrBytes(seat), let sb = BatchVerify.addrBytes(spm),
            KeySeat.predictWallet(owner: base, trust: KipurseV55S.trust) == wallet.lowercased() else { return .failed(Text.unavailable) }
      let owners = ABIValue.array([.bytes(BatchVerify.word(ob)), .bytes(BatchVerify.word(seb)), .bytes(BatchVerify.word(sb))])
      guard let w = await read(BatchVerify.factory, data("getAddress(bytes[],uint256)", [owners, .word(BatchVerify.w(0))])), lastAddr(w) == wallet.lowercased() else { return .failed(Text.mismatch) }
      if case .openWithBalance(let amount) = batch {
        // the Coinbase balance must really cover the amount (read by THIS phone on two agreeing nodes), and the amount must open the wallet
        guard amount >= minOpen, let ba2 = addr(base), let balHex = await read(usdc, data("balanceOf(address)", [ba2])), let bb = Hex.decode(balHex), bb.count == 32, bb.prefix(24).allSatisfy({ $0 == 0 }),
              bb.suffix(8).reduce(UInt64(0), { $0 << 8 | UInt64($1) }) >= amount else { return .failed(Text.unavailable) }
        body = ["path": "balance", "amount": String(amount)]
        verify = { balanceProblem(start: $0, base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, spm: spm, amount: amount) }
      } else {
        body = ["path": "funded"]
        verify = { problem(start: $0, base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, spm: spm) }
      }
    case .migrate:
      // KIP-49 (decision 255): V5.6 `.migrate` adds the relay to the v5.5s wallet of this Coinbase account, not to the old V5.5 wallet.
      // The old V5.5 wallet is moved by the separate KIP-49 migration batch. Fail closed if this wallet is not the v5.5s wallet.
      guard let v55s = KeySeat.predictWallet(owner: base, trust: KipurseV55S.trust), v55s == wallet.lowercased() else { return .failed(Text.mismatch) }
      // an existing wallet this Coinbase account owns, not bound yet; whether the relay is already an owner decides the first call
      // t1520 r3 (Claude #98): `relayIsOwner` is read by THIS phone from the chain (two agreeing nodes, the caller's `read`) and nowhere else: never from a
      // field the server returns. A failed read, a malformed answer or two nodes that disagree (read = nil) refuses the batch BEFORE the server is asked.
      guard home == zeroAddr, let baseOwns = flag(await read(wallet, data("isOwnerAddress(address)", [ba]))), baseOwns else { return .failed(Text.mismatch) }
      guard let ra = addr(relay) else { return .failed(Text.unavailable) }
      guard let relayIsOwner = flag(await read(wallet, data("isOwnerAddress(address)", [ra]))) else { return .failed(Text.mismatch) }
      body = ["path": "migrate"]
      verify = { migrationProblem(start: $0, base: base, wallet: wallet, ops: ops, relay: relay, opsFactory: opsFactory, relayIsOwner: relayIsOwner) }
    case .reserveTopUp(let amount, let fromWallet):
      // only the Base Account this wallet was opened with, a sane amount
      guard amount > 0, amount <= maxTopUp, home == base.lowercased() else { return .failed(Text.mismatch) }
      body = ["kind": "topup", "amount": String(amount), "source": fromWallet ? "wallet" : "balance"]
      verify = { topUpProblem(start: $0, base: base, wallet: wallet, ops: ops, amount: amount, fromWallet: fromWallet) }
    }
    // the server's batch
    guard let (code, j) = await post(body) else { return .failed(Text.unavailable) }
    if code == 403, (j["error"] as? String) == "not_verified" { return .needsVerify }
    guard code == 200 else { return .failed(Text.unavailable) }
    if verify(j) != nil { return .failed(Text.mismatch) }
    // the page: a Kipurse signing page, the opening path, the same id
    guard let id = j["id"] as? String, id.count == 32, Hex.decode(id) != nil, let us = j["url"] as? String, let u = URL(string: us), SignHost.corePath(u.path) == "/owner/open",
          URLComponents(url: u, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "id" })?.value == id, SignHost.signingPage(u, serverHost: serverHost) != nil,
          let sc = (j["send"] as? [String: Any])?["calls"] as? [[String: Any]],
          let committed = BatchVerify.committedURL(u, chainId: BatchVerify.chainId, from: base, calls: sc) else { return .failed(Text.mismatch) }
    return .ready(Ready(url: committed, id: id)) }
  static let zeroAddr = "0x" + String(repeating: "0", count: 40)
  static func lastAddr(_ hex: String) -> String? { guard let b = Hex.decode(hex), b.count >= 32 else { return nil }; return Hex.encode(Array(b.suffix(20))).lowercased() }

  public enum Text {
    public static var pendingTitle: String { T("待确认开通", "Waiting for you to activate") }
    public static var pendingLine: String {
      T("钱已到账。在 Coinbase 里确认一次即可开通（确认本身不花钱，其中 0.10 USDC 放进你的网络费备用金）。",
        "Your money has arrived. Confirm once in Coinbase to activate (confirming is free; 0.10 USDC goes into your network-fee reserve).") }
    /// t1528s7575 (owner-approved wording): the row an existing V5.5 owner sees. ONE replaceable pair of strings: if the owner changes the wording
    /// (Claude #105 suggests naming the 0.10 USDC that goes into his own fee reserve), only these two constants change — until then it stays his approved text.
    public static let migrateZh = "升级你的钱包：在 Coinbase 里确认一次（0.10 USDC 转入你自己的手续费储备）"
    public static let migrateEn = "Upgrade your wallet: confirm once in Coinbase (0.10 USDC moves into your own fee reserve)"
    public static var migrateLine: String { T(migrateZh, migrateEn) }
    /// Claude #105 (C1): the opening line for the Coinbase-BALANCE path. Neutral and factual — it never says the money "has arrived" (the wallet has nothing yet);
    /// it says what the confirmation does. (No screen calls this yet: the amount screen is not approved, so `.openWithBalance` has no caller.)
    public static var balanceLine: String {
      T("在 Coinbase 里确认一次即可开通：会从你的 Coinbase 余额转入你选的金额（其中 0.10 USDC 放进你的网络费备用金）。",
        "Confirm once in Coinbase to activate: the amount you chose moves from your Coinbase balance into your wallet (0.10 USDC of it goes into your network-fee reserve).") }
    /// The one line of text under the row for each batch: `.funded` -> the money-has-arrived line; `.openWithBalance` -> the neutral balance line; `.migrate` -> the migrate line; nothing for a reserve top-up.
    public static func line(for b: Batch) -> String? {
      switch b {
      case .funded: return pendingLine
      case .openWithBalance: return balanceLine
      case .migrate: return migrateLine
      case .reserveTopUp: return nil
      }
    }
    /// Shown only when the phone refuses to open the confirmation (status text, same row — no new screen).
    public static var mismatch: String { T("为了安全先停下了：服务器给的内容和这台 iPhone 检查的不一样。你的钱没有任何变化。", "Paused for safety: what the server sent doesn't match what this iPhone checked. Your money is unchanged.") }
    public static var unavailable: String { T("暂时没法开通，请稍后再试。你的钱没有任何变化。", "Can't activate right now, please try again later. Your money is unchanged.") }
  }
}
