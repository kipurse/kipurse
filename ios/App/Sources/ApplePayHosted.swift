// SPDX-License-Identifier: Apache-2.0
import SwiftUI
import KipurseCore

/// "[zh]" (owner t1368, decision 172, carrying out decision 168; replaces the retired guest-checkout sheet): opens Coinbase's own hosted buy page in the in-app browser, the same way
/// account opening does. The user signs in to the SAME Coinbase account they opened Kipurse with (Coinbase Verified Account, t635), pays
/// with Apple Pay on Coinbase's page, and Coinbase sends the USDC on Base straight to THIS Kipurse wallet (the server sets the destination
/// from the phone session; the page cannot be pointed anywhere else). Kipurse never collects or stores an email or phone number here:
/// Coinbase checks the person on its own page. One explaining page comes first (0A#10.6: never jump away silently).
/// When the page closes, OnrampStatusSheet (AppModel.onrampPendingRef) checks arrival honestly: never "arrived" before it is verified.
struct ApplePayHostedSheet: View {
  @EnvironmentObject var m: AppModel
  @Environment(\.dismiss) private var dismiss
  enum Step: Equatable { case loading, needsVerify, ready }
  @State private var step: Step = .loading
  @State private var busy = false
  @State private var err: String?
  @StateObject private var cbv = CBVerifyModel()
  var mock: Bool {
    #if DEBUG
    return m.demo != nil && CommandLine.arguments.contains("-kpApplePayMock")
    #else
    return false
    #endif
  }
  var body: some View {
    NavigationStack {
      ScrollView { VStack(alignment: .leading, spacing: KP.Space.cardGap) {
        Label(T("通过 Coinbase 买 USDC", "Buy USDC through Coinbase"), systemImage: "arrow.down.circle").font(.title3.bold())
        switch step {
        case .loading: ProgressView().frame(maxWidth: .infinity)
        case .needsVerify:   // t635: every purchase needs the owner's Coinbase Verified Account attestation (server enforces it)
          Text(T("先完成一次 Coinbase 认证，才能在这里买 USDC。提现和暂停永远不需要认证。", "Finish a one-time Coinbase verification to buy USDC here. Withdrawing and pausing never need it.")).font(.body).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.needsVerify")
          CBVerifyGuide(v: cbv)
            .onChange(of: cbv.status) { s in if s == .verified { withAnimation { step = .ready } } }
        case .ready:
          Text(T("点「继续」后，会在 App 里打开 Coinbase 的购买页。", "Tap Continue to open Coinbase's buy page inside the app.")).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.intro")
          VStack(alignment: .leading, spacing: 8) {
            Label(T("登录 Coinbase 账号（最好用开户时的那个）。", "Sign in to Coinbase (best with the account you opened Kipurse with)."), systemImage: "person.crop.circle.badge.checkmark")
            Label(T("付款方式由 Coinbase 决定：有 Apple Pay 时可以选，否则用你 Coinbase 账户里的余额、银行账户或银行卡。", "Coinbase decides how you can pay: Apple Pay when it offers it, otherwise your Coinbase balance, bank account or card."), systemImage: "applelogo")
            Label(T("USDC 走 Base 网络，Coinbase 会发到你的 Kipurse 钱包。", "The USDC goes over Base, and Coinbase sends it to your Kipurse wallet."), systemImage: "arrow.down.circle")
            Label(T("有时币会先留在你的 Coinbase 账户里。钱不会丢：回到 App 后会提示，并告诉你怎么转进来。", "Sometimes the coins stay in your Coinbase account first. Your money is safe: back in the app we tell you and show how to move it in."), systemImage: "building.columns")
            Label(T("身份由 Coinbase 在它自己的页面验证。Kipurse 不收集、也不保存你的邮箱和手机号。", "Coinbase checks who you are on its own page. Kipurse never collects or stores your email or phone number."), systemImage: "lock.shield")
          }.font(.subheadline).fixedSize(horizontal: false, vertical: true)
          Text(T("Coinbase 会收服务费和网络费，付款页会显示到手多少 USDC。", "Coinbase charges a fee and a network fee; its page shows how much USDC you get.")).font(.footnote).foregroundStyle(.secondary)
          BigButton(busy ? T("正在打开…", "Opening…") : T("继续", "Continue"), icon: "arrow.up.right") { Task { await open() } }.disabled(busy).accessibilityIdentifier("applepay.continue")
          VStack(alignment: .leading, spacing: 4) {
            Link(T("Coinbase 用户协议", "Coinbase User Agreement"), destination: URL(string: "https://www.coinbase.com/legal/user_agreement")!)
            Link(T("Coinbase 隐私政策", "Coinbase Privacy Policy"), destination: URL(string: "https://www.coinbase.com/legal/privacy")!)
          }.font(.footnote)
        }
        if let err { Label(err, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Brand.negative).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.unavailable") }
      }.padding(20) }
      .background(Brand.canvas)
      .navigationTitle(T("买 USDC", "Buy USDC")).navigationBarTitleDisplayMode(.inline)
      .toolbar { Button(T("关闭", "Close")) { dismiss() }.accessibilityIdentifier("applepay.close") }
    }
    .task { await load() }
  }
  func load() async {
    if mock && !CBVerifyModel.testing { step = .ready; return }
    await cbv.check(); step = cbv.status == .verified ? .ready : .needsVerify
  }
  /// The server makes a one-time Coinbase session whose destination is this wallet only (POST /phone/onramp/session) with Apple Pay preselected.
  /// Not configured / refused -> say so honestly; never open a generic page whose destination we did not set.
  func open() async {
    busy = true; defer { busy = false }; err = nil
    var reply = OnrampReply.fallback(OnrampReply.coinbaseBuy)
    #if DEBUG
    if mock {
      if !CommandLine.arguments.contains("-kpApplePayOff") { reply = OnrampReply.parse(200, ["ok": true, "ref": "kp-0123456789abcdef01234567", "url": "https://pay.coinbase.com/buy/select-asset?sessionToken=demo&defaultNetwork=base&defaultAsset=USDC&defaultPaymentMethod=APPLE_PAY&partnerUserRef=kp-0123456789abcdef01234567"]) }
      switch reply {
      case .open(let u, _): m.lastLaunch = u.absoluteString; dismiss()   // demo: record what would open (hidden debug.launch), open nothing
      case .fallback: err = Self.unavailableText }
      return
    }
    #endif
    if let (c, j) = try? await MainnetSession.authedPost("phone/onramp/session", ["redirectUrl": "kipurse://deposit-done", "applePay": true]) {
      if c == 403 || j["error"] as? String == "not_verified" { step = .needsVerify; return }
      reply = OnrampReply.parse(c, j)
    }
    switch reply {
    case .open(let u, let ref):
      m.onrampBaseline = nil; m.onrampBaseline = await OnrampBaseline.read(wallet: Operator.wallet)   // t1278 (A4) / t1279 (R14): this purchase's own baseline
      let mm = m; dismiss()
      try? await Task.sleep(nanoseconds: 450_000_000)   // let this sheet finish closing before the browser sheet opens
      mm.onrampPendingRef = ref; mm.openFreePage(u) { _ in false }
    case .fallback: err = Self.unavailableText
    }
  }
  static var unavailableText: String { T("暂时不可用：现在没法打开 Coinbase 的购买页。钱没有动。请稍后再试。", "Not available right now: can't open Coinbase's buy page. No money moved. Please try again later.") }
}
