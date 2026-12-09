// SPDX-License-Identifier: Apache-2.0
import Foundation

/// t1515 (decision 225 / #228, V5.6): owner operations (withdraw, pause / resume, limits, phone key, submitter rotation) are paid by the
/// USER's own USDC through the Circle Paymaster. This file is the phone's half of the rule "phone and server use ONE formula" (0A#10):
///  - the fee formula (`prefund`, same as the gateway's `prefundUsdc` / `quoteFee`: Circle's prefund incl. its 10%, no Kipurse markup);
///  - the EIP-712 digest of what the owner signs (same as KipurseOwnerRelayV1.digest), so the phone verifies locally that the server's
///    request says exactly what the screen says before anything is signed (Coinbase's popup only shows a hash for some flows);
///  - the honest text (DESIGN.md §5, text only; no layout, no new colours).
/// Nothing here sends anything or touches the UI. Wiring into the existing screens is a separate step that needs the owner's OK where it
/// changes layout (0A#4). Fixtures: gw test/fixtures/t1515-relay-digests.json and the fee vectors in OwnerOpsT1515Tests.
public enum OwnerOps {
  public static let capWithdraw: UInt64 = 250_000, capOther: UInt64 = 50_000, keep: UInt64 = 50_000, maxGasPerOp: UInt64 = 300_000
  public static let dailyN: UInt64 = 6, circleFeeBps: UInt64 = 1000, maxDeadlineSeconds: UInt64 = 15 * 60
  public enum Kind: UInt8 { case withdraw = 1, setPaused, registerPermission, setPhoneKey, setSubmitter }
  public static func cap(_ k: Kind) -> UInt64 { k == .withdraw ? capWithdraw : capOther }

  // MARK: fee (same arithmetic as gw paymaster.mjs prefundUsdc: ceil(ceil(gas*maxFee*price/1e18) * (10000+bps) / 10000))
  static func mulDivCeil(_ a: UInt64, _ b: UInt64, _ d: UInt64) -> UInt64? {
    let (hi, lo) = a.multipliedFullWidth(by: b); if hi >= d { return nil }
    let (q, r) = d.dividingFullWidth((hi, lo)); return r > 0 ? q + 1 : q
  }
  /// totalGas = callGasLimit + verificationGasLimit + preVerificationGas + paymasterVerificationGasLimit + paymasterPostOpGasLimit.
  /// maxFeePerGas in wei; usdcPerEth in USDC atomic units per 1 ETH. nil = overflow (treated as "refuse").
  public static func prefund(totalGas: UInt64, maxFeePerGas: UInt64, usdcPerEth: UInt64, feeBps: UInt64 = circleFeeBps) -> UInt64? {
    let (wei, o1) = totalGas.multipliedReportingOverflow(by: maxFeePerGas); if o1 { return nil }
    guard let base = mulDivCeil(wei, usdcPerEth, 1_000_000_000_000_000_000) else { return nil }
    let (m, o2) = base.multipliedReportingOverflow(by: 10_000 + feeBps); if o2 { return nil }
    let (s, o3) = m.addingReportingOverflow(9_999); if o3 { return nil }
    return s / 10_000
  }
  /// What the owner receives. all: wallet balance - fee + whatever the gas account holds at execution. nil = refuse.
  public static func withdrawReceive(all: Bool, amount: UInt64, fee: UInt64, walletBalance: UInt64, opsBalance: UInt64 = 0) -> UInt64? {
    if all { return walletBalance > fee ? walletBalance - fee + opsBalance : nil }
    return amount > 0 && amount <= walletBalance && fee <= walletBalance - amount ? amount : nil
  }
  /// t1520 (Claude #94): a deposit ALWAYS goes to the wallet (the gas account's address is never shown as a deposit address: money sent there by anyone but
  /// the owner's home account is not credited). When the reserve cannot pay the next prefund, the user refills it with a verified top-up batch (gw
  /// prepareReserveTopUp, from the Coinbase balance or the wallet). This is gateway depositRoute's needsReserveTopUp.
  public static func needsReserveTopUp(opsBalance: UInt64, prefund: UInt64) -> Bool { prefund > 0 && opsBalance < prefund }

  // MARK: EIP-712 digest (KipurseOwnerRelayV1: domain name "KipurseOwnerRelay", version "1")
  static func w(_ v: UInt64) -> [UInt8] { BatchVerify.word(withUnsafeBytes(of: v.bigEndian) { Array($0) }) }
  static func wAddr(_ a: String) -> [UInt8]? { guard let b = Hex.decode(a), b.count == 20 else { return nil }; return BatchVerify.word(b) }
  static func wHex32(_ h: String) -> [UInt8]? { guard let b = Hex.decode(h), b.count == 32 else { return nil }; return b }
  static let wMax = [UInt8](repeating: 0xff, count: 32)
  static func k(_ s: String) -> [UInt8] { Keccak.hash(Array(s.utf8)) }
  public enum Op {
    case withdraw(to: String, amount: UInt64?)             // amount nil = everything (uint256 max)
    case setPaused(Bool)
    case registerPermission(permissionHash: String, revokeHash: String?)
    /// t1521 (Claude #101): the relay calls seat.setKey(x, y) on the user's KeySeatV2; x = y = 0 clears the key. 0x-hex P-256 coordinates.
    case setPhoneKey(seat: String, x: String, y: String)
    case setSubmitter(String)
    public var kind: Kind { switch self { case .withdraw: return .withdraw; case .setPaused: return .setPaused; case .registerPermission: return .registerPermission
      case .setPhoneKey: return .setPhoneKey; case .setSubmitter: return .setSubmitter } }
  }
  /// The digest the relay checks (nil on malformed input). Same bytes as `KipurseOwnerRelayV1.digest` (forge fixture in the tests).
  public static func digest(chainId: UInt64, relay: String, wallet: String, op: Op, fee: UInt64, nonce: UInt64, deadline: UInt64) -> String? {
    guard let rl = wAddr(relay), let wl = wAddr(wallet) else { return nil }
    let tail = w(fee) + w(nonce) + w(deadline)
    var th: String, body: [UInt8]
    switch op {
    case .withdraw(let to, let amount):
      guard let t = wAddr(to) else { return nil }
      th = "Withdraw(address wallet,address to,uint256 amount,uint256 fee,uint256 nonce,uint256 deadline)"; body = wl + t + (amount.map(w) ?? wMax) + tail
    case .setPaused(let p):
      th = "SetPaused(address wallet,bool paused,uint256 fee,uint256 nonce,uint256 deadline)"; body = wl + w(p ? 1 : 0) + tail
    case .registerPermission(let ph, let rh):
      let b: [UInt8]? = rh == nil ? [UInt8](repeating: 0, count: 32) : wHex32(rh!)
      guard let a = wHex32(ph), let b = b else { return nil }
      th = "RegisterPermission(address wallet,bytes32 permissionHash,bytes32 revokeHash,uint256 fee,uint256 nonce,uint256 deadline)"; body = wl + a + b + tail
    case .setPhoneKey(let seat, let x, let y):
      guard let sl = wAddr(seat), let xb = Hex.decode(x), let yb = Hex.decode(y), xb.count <= 32, yb.count <= 32 else { return nil }
      // both zero (clear) or both non-zero (set): a half-zero key is never signed
      guard xb.contains(where: { $0 != 0 }) == yb.contains(where: { $0 != 0 }) else { return nil }
      th = "SetPhoneKey(address wallet,address seat,uint256 x,uint256 y,uint256 fee,uint256 nonce,uint256 deadline)"; body = wl + sl + BatchVerify.word(xb) + BatchVerify.word(yb) + tail
    case .setSubmitter(let s):
      guard let sb = wAddr(s), sb.contains(where: { $0 != 0 }) else { return nil }
      th = "SetSubmitter(address wallet,address submitter,uint256 fee,uint256 nonce,uint256 deadline)"; body = wl + sb + tail
    }
    let domain = Keccak.hash(k("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)") + k("KipurseOwnerRelay") + k("1") + w(chainId) + rl)
    return Hex.encode(Keccak.hash([0x19, 0x01] + domain + Keccak.hash(k(th) + body)))
  }

  // MARK: the check the phone runs before it asks the owner to confirm anything
  public struct Request {
    public var chainId: UInt64, relay: String, wallet: String, op: Op, fee: UInt64, nonce: UInt64, deadline: UInt64, serverDigest: String
    public var totalGas: UInt64, maxFeePerGas: UInt64, usdcPerEth: UInt64, home: String
    public init(chainId: UInt64, relay: String, wallet: String, op: Op, fee: UInt64, nonce: UInt64, deadline: UInt64, serverDigest: String,
                totalGas: UInt64, maxFeePerGas: UInt64, usdcPerEth: UInt64, home: String) {
      self.chainId = chainId; self.relay = relay; self.wallet = wallet; self.op = op; self.fee = fee; self.nonce = nonce; self.deadline = deadline
      self.serverDigest = serverDigest; self.totalGas = totalGas; self.maxFeePerGas = maxFeePerGas; self.usdcPerEth = usdcPerEth; self.home = home }
  }
  /// nil = OK; otherwise a short reason (nothing is signed or sent). `home` is the owner's own Base Account; `now` is unix seconds.
  public static func problem(_ r: Request, now: UInt64) -> String? {
    if r.fee > cap(r.op.kind) { return T("网络费超过上限，已停止。没有扣钱。", "The network fee is over the cap. Stopped; nothing was charged.") }
    guard let q = prefund(totalGas: r.totalGas, maxFeePerGas: r.maxFeePerGas, usdcPerEth: r.usdcPerEth), q == r.fee else {
      return T("网络费和报价不一致，已停止。没有扣钱。", "The network fee doesn't match the quote. Stopped; nothing was charged.") }
    if case .withdraw(let to, _) = r.op, to.lowercased() != r.home.lowercased() {
      return T("收款地址不是你自己的 Coinbase 钱包，已停止。没有扣钱。", "The destination isn't your own Coinbase wallet. Stopped; nothing was charged.") }
    // t1521: the seat the relay will call must be THIS owner's own key seat (CREATE2 of cbswFactory, his Base Account, SPM, V5.5 trust), computed on the phone
    if case .setPhoneKey(let seat, _, _) = r.op, seat.lowercased() != KipurseV55.seat(owner: r.home)?.lowercased() {
      return T("这把钥匙不是放在你自己的钥匙座里，已停止。没有扣钱。", "That key isn't going into your own key seat. Stopped; nothing was charged.") }
    if r.deadline < now || r.deadline > now + maxDeadlineSeconds {
      return T("确认的有效时间不对，已停止。没有扣钱。", "The confirmation's valid time is wrong. Stopped; nothing was charged.") }
    guard let d = digest(chainId: r.chainId, relay: r.relay, wallet: r.wallet, op: r.op, fee: r.fee, nonce: r.nonce, deadline: r.deadline), d.lowercased() == r.serverDigest.lowercased() else {
      return T("要确认的内容和屏幕上写的不一致，已停止。没有扣钱。", "What you'd confirm doesn't match what's on screen. Stopped; nothing was charged.") }
    return nil
  }

  // MARK: honest text (DESIGN.md §5; text only)
  /// "0.006" style: rounded UP to 0.001 so the screen never shows less than the real fee (minimum 0.001).
  public static func approx(_ atomic: UInt64) -> String { let m = max(1, (atomic + 999) / 1000); return String(format: "%d.%03d", m / 1000, m % 1000) }
  public enum Text {
    public static var feeTitle: String { T("网络费（你自己付）", "Network fee (paid by you)") }
    public static func feeValue(_ fee: UInt64) -> String { T("约 \(approx(fee)) USDC，从启付钱包扣", "about \(approx(fee)) USDC, from your Kipurse wallet") }
    public static var receiveTitle: String { T("预计到账", "You receive") }
    public static func receiveValue(all: Bool, receive: UInt64) -> String {
      all ? T("至少约 \(approx(receive)) USDC（余额 − 网络费，另加网络费备用金里剩下的）", "at least about \(approx(receive)) USDC (balance − network fee, plus what is left in your network-fee reserve)") : T("\(approx(receive)) USDC", "\(approx(receive)) USDC") }
    public static var footnote: String {
      T("网络费由你用启付钱包里的 USDC 支付，在这次确认里先扣，然后才转出。启付不垫付、不加价，提现也不收服务费。这里显示的是预留的上限（含 USDC 支付服务 Circle 收取的 10%）；实际用不完，剩下的留在你自己的网络费备用金里，下次接着用；选「全部提现」时会一并转给你。",
        "You pay the network fee with USDC from your Kipurse wallet. It's taken first in this same confirmation, before the transfer. Kipurse doesn't front it or mark it up, and there's no service fee for withdrawing. The amount shown is a ceiling that is set aside (it includes the 10% charged by the USDC payment service, Circle); what isn't used stays in your own network-fee reserve for next time, and \"withdraw everything\" sends it to you as well.") }
    public static func notEnough(balance: UInt64, fee: UInt64) -> String {
      T("启付钱包有 \(approx(balance)) USDC，不够付这次网络费（约 \(approx(fee)) USDC）。没有扣钱。先充值再试。",
        "Your Kipurse wallet has \(approx(balance)) USDC — not enough for this network fee (about \(approx(fee)) USDC). Nothing was charged. Add money, then try again.") }
    public static func allTooSmall(fee: UInt64) -> String {
      T("余额太少：扣掉网络费（约 \(approx(fee)) USDC）后到账是 0，所以这次没有提现，钱没有动。",
        "Balance too small: after the network fee (about \(approx(fee)) USDC) you'd receive 0, so nothing was withdrawn and your money didn't move.") }
    public static func limitsLine(fee: UInt64) -> String {
      T("这次修改的网络费：约 \(approx(fee)) USDC，你自己付，从启付钱包扣。启付不垫付。",
        "Network fee for this change: about \(approx(fee)) USDC, paid by you from your Kipurse wallet. Kipurse doesn't front it.") }
    public static func resumeLine(fee: UInt64) -> String {
      T("解除链上暂停要付网络费约 \(approx(fee)) USDC，你自己付，从启付钱包扣（不超过 0.05 USDC）。启付不垫付。",
        "Lifting the on-chain pause costs a network fee of about \(approx(fee)) USDC, paid by you from your Kipurse wallet (at most 0.05 USDC). Kipurse doesn't front it.") }
    public static var coinbaseStep: String {
      T("在 Coinbase 里确认。确认本身不花钱；网络费由你的启付钱包付。", "Confirm in Coinbase. Confirming is free; the network fee is paid from your Kipurse wallet.") }
    /// M-2 (t1520): shown when the network-fee reserve cannot pay the next operation (after "withdraw everything"). Deposits still go to the wallet.
    public static func reserveTopUp(prefund: UInt64) -> String {
      T("网络费备用金不够下一次操作（约 \(approx(prefund)) USDC）。先补一次备用金再继续；这是你自己的钱，不是费用。充值仍然直接进你的钱包。",
        "Your network-fee reserve can't cover the next operation (about \(approx(prefund)) USDC). Top it up once and then continue; it's your own money, not a fee. Deposits still go straight to your wallet.") }
    public static var dailyLimit: String {
      T("每天最多 6 笔这类操作（按 UTC 计，每天 UTC 0 点重置）。今天用完了，明天再试，钱没有动。",
        "At most 6 of these operations per day (counted in UTC, resetting at 00:00 UTC). You've used today's; try again later. Your money didn't move.") }
  }
}
