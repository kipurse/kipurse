// SPDX-License-Identifier: Apache-2.0
import SwiftUI
import WebKit
import KipurseCore

/// "[zh]" (owner t1384, decision 175; replaces the 112 guest-checkout sheet and the first 113 hosted-page draft).
/// RULE: every top-up starts inside Kipurse and the USDC lands directly in THIS Kipurse wallet on Base; nothing may stay in a Coinbase account.
/// HOW: Coinbase Headless Onramp, EMBEDDED order (guest checkout). Coinbase's own Apple Pay page runs inside this app (WKWebView); Coinbase asks for and
/// verifies the person's email / phone on its own page (Kipurse never sees or stores them), buys the USDC and SENDS it to destinationAddress = this wallet
/// (the server sets that address from the phone session; a failed send refunds the card). There is no Coinbase sign-in, so there is no Coinbase account to hold coins.
/// Not enabled / refused -> "not available, no money moved"; there is no fallback to any page that could leave coins in Coinbase.
/// "Arrived" shows only after the phone itself confirms the USDC on chain (OnrampChainConfirm).
struct ApplePayTopUpSheet: View {
  @EnvironmentObject var m: AppModel
  @Environment(\.dismiss) private var dismiss
  enum Step: Equatable { case loading, needsVerify, ready, paying(URL, String), status(String) }
  @State private var step: Step = .loading
  @State private var amount = 20
  @State private var busy = false
  @State private var err: String?
  @State private var state: OnrampState = .checking
  @State private var baseline: OnrampBaseline?   // t1278 (A4) / t1279 (R14): this wallet's USDC + chain head (two nodes) before paying
  @StateObject private var cbv = CBVerifyModel()
  var mock: Bool {
    #if DEBUG
    return m.demo != nil && CommandLine.arguments.contains("-kpApplePayMock")
    #else
    return false
    #endif
  }
  func post(_ path: String, _ body: [String: Any]) async -> (Int, [String: Any])? {
    #if DEBUG
    if mock {
      try? await Task.sleep(nanoseconds: 300_000_000)
      switch path {
      case "embedded":
        if CommandLine.arguments.contains("-kpApplePayOff") { return (200, ["ok": false, "error": "applepay_not_enabled"]) }
        m.lastLaunch = "https://pay.coinbase.com/v2/api-onramp/embedded?demo=1&useApplePaySandbox=true"   // demo: record what would load (hidden debug.launch)
        return (200, ["ok": true, "ref": "sandbox-kp-0123456789abcdef01234567", "url": "https://pay.coinbase.com/v2/api-onramp/embedded?demo=1&useApplePaySandbox=true", "sandbox": true])
      case "status":   // demo: -kpApplePayStatus arrived|arriving|failed|wrong_destination lets the screenshot / UI tests show every end state
        let a = CommandLine.arguments; let v = a.firstIndex(of: "-kpApplePayStatus").flatMap { a.indices.contains($0 + 1) ? a[$0 + 1] : nil } ?? "arrived"
        if v == "arrived" { return (200, ["ok": true, "state": "arrived", "amount": "19.40", "txHash": "0x" + String(repeating: "cd", count: 32)]) }
        return (200, ["ok": true, "state": v, "amount": "19.40"])
      default: return (200, ["ok": true])
      }
    }
    #endif
    return try? await MainnetSession.authedPost("phone/onramp/applepay/" + path, body)
  }
  var body: some View {
    NavigationStack {
      ScrollView { VStack(alignment: .leading, spacing: KP.Space.cardGap) {
        Label(T("用 Apple Pay 买 USDC", "Buy USDC with Apple Pay"), systemImage: "applelogo").font(.title3.bold())
        switch step {
        case .loading: ProgressView().frame(maxWidth: .infinity)
        case .needsVerify:   // t635: every purchase needs the owner's Coinbase Verified Account attestation (server enforces it)
          Text(T("先完成一次 Coinbase 认证，就能用 Apple Pay 买。提现和暂停永远不需要认证。", "Finish a one-time Coinbase verification to buy with Apple Pay. Withdrawing and pausing never need it.")).font(.body).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.needsVerify")
          CBVerifyGuide(v: cbv)
            .onChange(of: cbv.status) { s in if s == .verified { withAnimation { step = .ready } } }
        case .ready:   // 0A#10.6: say what happens next before anything opens
          Text(T("点「继续」后，会在 App 里打开 Apple Pay 付款页。", "Tap Continue to open the Apple Pay page inside the app.")).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.intro")
          VStack(alignment: .leading, spacing: 8) {
            Label(T("付款页由 Coinbase 提供。Coinbase 会在它自己的页面验证你的邮箱和手机号，Kipurse 看不到、也不保存。", "The payment page is Coinbase's. Coinbase checks your email and phone on its own page; Kipurse never sees or stores them."), systemImage: "lock.shield")
            Label(T("USDC 走 Base 网络，由 Coinbase 直接发到你的 Kipurse 钱包，不会留在 Coinbase 账户里。", "The USDC goes over Base and Coinbase sends it straight to your Kipurse wallet. It never stays in a Coinbase account."), systemImage: "arrow.down.circle")
            Label(T("发不到钱包时，Coinbase 会把钱退回你的卡。", "If it can't be sent to your wallet, Coinbase refunds your card."), systemImage: "arrow.uturn.backward.circle")
          }.font(.subheadline).fixedSize(horizontal: false, vertical: true)
          HStack { ForEach([5, 20, 50, 100], id: \.self) { a in Button("$\(a)") { amount = a }.buttonStyle(.bordered).tint(amount == a ? Brand.accent : .secondary).accessibilityIdentifier("applepay.amount.\(a)") } }
          Text(T("Coinbase 会收服务费和网络费，付款页会显示到手多少 USDC。", "Coinbase charges a fee and a network fee; its page shows how much USDC you get.")).font(.footnote).foregroundStyle(.secondary)
          Text(T("点「继续」，即表示你同意 Coinbase 的访客结账条款、用户协议和隐私政策。", "By tapping Continue you agree to Coinbase's Guest Checkout Terms, User Agreement and Privacy Policy.")).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          BigButton(busy ? T("正在准备…", "Preparing…") : T("继续", "Continue"), icon: "arrow.right") { Task { await open() } }.disabled(busy).accessibilityIdentifier("applepay.continue")
          VStack(alignment: .leading, spacing: 4) {
            Link(T("Coinbase 访客结账条款", "Coinbase Guest Checkout Terms"), destination: URL(string: "https://www.coinbase.com/legal/guest-checkout/us")!)
            Link(T("Coinbase 用户协议", "Coinbase User Agreement"), destination: URL(string: "https://www.coinbase.com/legal/user_agreement")!)
            Link(T("Coinbase 隐私政策", "Coinbase Privacy Policy"), destination: URL(string: "https://www.coinbase.com/legal/privacy")!)
          }.font(.footnote)
        case .paying(let u, let ref):
          if mock {
            Button(T("（演示）完成 Apple Pay", "(demo) Complete Apple Pay")) { step = .status(ref) }.buttonStyle(.borderedProminent).accessibilityIdentifier("applepay.demoPay")
            #if DEBUG
            Button(T("（演示）取消付款", "(demo) Cancel payment")) { err = T("已取消，没有付款。", "Canceled. Nothing was paid.") }.buttonStyle(.bordered).accessibilityIdentifier("applepay.demoCancel")
            Button(T("（演示）付款出错", "(demo) Payment error")) { err = T("银行卡被拒绝。", "Card declined.") }.buttonStyle(.bordered).accessibilityIdentifier("applepay.demoError")
            #endif
          }
          else {
            OnrampPayWebView(url: u) { e in
              switch e {
              case .started, .done: step = .status(ref)
              case .canceled: err = T("已取消，没有付款。", "Canceled. Nothing was paid.")
              case .error(let s): err = s
              case .loaded: break
              }
            }.frame(minHeight: 520).clipShape(RoundedRectangle(cornerRadius: 14))
          }
        case .status(let ref): statusView.task { await poll(ref) }
        }
        if let err { Label(err, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Brand.negative).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.unavailable") }
      }.frame(maxWidth: .infinity, alignment: .leading).padding(20) }   // t1395 decision 179: full width even when the content is short (paying / arriving)
      .background(Brand.canvas)
      .navigationTitle(T("买 USDC", "Buy USDC")).navigationBarTitleDisplayMode(.inline)
      .toolbar { Button(state.isFinal ? T("完成", "Done") : T("关闭", "Close")) { dismiss() }.accessibilityIdentifier("applepay.close") }
    }
    .task { await load() }
  }
  var statusView: some View {
    VStack(alignment: .leading, spacing: 10) {
      switch state {
      case .arrived(let a, let tx):
        Label(T("已到账", "Arrived") + (a.map { " +\($0) USDC" } ?? ""), systemImage: "checkmark.circle.fill").font(.title3.bold()).foregroundStyle(Brand.positive).accessibilityIdentifier("applepay.arrived")
        if let tx { DisclosureGroup(T("查看交易", "Show transaction")) { Text(tx).font(.caption.monospaced()).textSelection(.enabled) }.font(.caption) }
      case .arriving(let a):
        HStack { ProgressView(); Text(T("到账中", "Arriving") + (a.map { " +\($0) USDC" } ?? "")).font(.headline) }.accessibilityIdentifier("applepay.arriving")
      case .failed: Label(T("没有成功，钱没有到钱包。如果扣了款，Coinbase 会退回。", "It didn't go through and nothing reached your wallet. If you were charged, Coinbase refunds it."), systemImage: "xmark.octagon.fill").foregroundStyle(Brand.negative).accessibilityIdentifier("applepay.failed")
      case .wrongDestination: Label(T("警告：这笔不是发到你的 Kipurse 钱包，请立刻联系我们。", "Warning: this was not sent to your Kipurse wallet. Contact us now."), systemImage: "exclamationmark.triangle.fill").foregroundStyle(Brand.negative)
      default: HStack { ProgressView(); Text(T("正在确认到账…", "Checking arrival…")).font(.headline) }.accessibilityIdentifier("applepay.checking")
      }
    }
  }
  func load() async {
    if !(mock && !CBVerifyModel.testing) { await cbv.check(); if cbv.status != .verified { step = .needsVerify; return } }
    step = .ready
  }
  /// The server places a Coinbase embedded order whose destination is this wallet only (POST /phone/onramp/applepay/embedded).
  /// Not enabled / refused / unreachable -> say so; never open any other page.
  func open() async {
    busy = true; defer { busy = false }; err = nil
    let od = await post("embedded", ["amount": amount]); if od?.0 == 403 || od?.1["error"] as? String == "not_verified" { step = .needsVerify; return }
    if od?.0 == 503, od?.1["error"] as? String == "verify_unavailable" { err = Self.unavailableText; return }
    guard let (c, j) = od, c == 200, j["ok"] as? Bool == true, let u = ApplePayOnramp.payURL(j), let ref = j["ref"] as? String else { err = Self.unavailableText; return }
    baseline = nil; if !mock { baseline = await OnrampBaseline.read(wallet: Operator.wallet) }   // t1278 (A4) / t1279 (R14): a new purchase never reuses an old baseline
    step = .paying(u, ref)
  }
  func poll(_ ref: String) async {
    for _ in 0..<180 {
      if let (c, j) = await post("status", ["ref": ref]) { var s = OnrampState.parse(c, j, secondsSinceReturn: 0)
        // t1278 (A4): the server's "arrived" shows only once the phone sees it on chain (two agreeing nodes); until then "arriving"
        // t1279 (R14): tx must be mined after the purchase started and carry ~the typed $ amount (net, fees out); else balance rose by ~it
        if !mock, case .arrived(let a, let tx) = s { s = s.gated(chainConfirmed: await OnrampChainConfirm.confirmed(wallet: Operator.wallet, typed: Int64(amount) * 1_000_000, shown: a, txHash: tx, baseline: baseline)) }
        withAnimation { state = s }; if s.isFinal { baseline = nil; if case .arrived = s { Haptics.success(); await m.refresh() }; return } }
      try? await Task.sleep(nanoseconds: 4_000_000_000); if Task.isCancelled { return }
    }
  }
  static var unavailableText: String { T("暂时不可用：现在没法用 Apple Pay 直接买（Coinbase 还没开通或拒绝了）。钱没有动。请稍后再试。", "Not available right now: Apple Pay buying isn't open yet or Coinbase declined. No money moved. Please try again later.") }
}

/// Coinbase's Apple Pay page in a WKWebView; events arrive on window.webkit.messageHandlers.cbOnramp.
struct OnrampPayWebView: UIViewRepresentable {
  let url: URL
  let onEvent: (ApplePayOnramp.Event) -> Void
  func makeCoordinator() -> Coord { Coord(onEvent) }
  func makeUIView(context: Context) -> WKWebView {
    let cfg = WKWebViewConfiguration(); cfg.userContentController.add(context.coordinator, name: "cbOnramp")
    let w = WKWebView(frame: .zero, configuration: cfg); w.isOpaque = false; w.navigationDelegate = context.coordinator
    w.load(URLRequest(url: url)); return w
  }
  func updateUIView(_ v: WKWebView, context: Context) {}
  static func dismantleUIView(_ v: WKWebView, coordinator: Coord) { v.configuration.userContentController.removeScriptMessageHandler(forName: "cbOnramp") }
  final class Coord: NSObject, WKScriptMessageHandler, WKNavigationDelegate {  // t1401 A2
    let onEvent: (ApplePayOnramp.Event) -> Void
    init(_ f: @escaping (ApplePayOnramp.Event) -> Void) { onEvent = f }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
      // t1402 A2: enforce the allowlist only for the main frame (or a new-window request with no targetFrame). Subframes pass through.
      let main = navigationAction.targetFrame?.isMainFrame ?? true
      decisionHandler(ApplePayOnramp.allowsNavigation(navigationAction.request.url, isMainFrame: main) ? .allow : .cancel)
    }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
      let o = m.frameInfo.securityOrigin
      guard m.name == "cbOnramp", ApplePayOnramp.allowsMessageOrigin(scheme: o.protocol, host: o.host, port: o.port), let e = ApplePayOnramp.event(m.body) else { return }
      DispatchQueue.main.async { self.onEvent(e) }
    }
  }
}
