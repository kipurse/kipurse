// SPDX-License-Identifier: Apache-2.0
import SwiftUI
import WebKit
import KipurseCore

/// decision 273 (owner t1567 "[zh]"): the MAIN top-up entry. Coinbase-hosted Onramp purchase page inside the app (WKWebView, Coinbase https only).
/// The user signs in to their own Coinbase account on Coinbase's page; USDC on Base goes to destinationAddress = this user's current Kipurse wallet
/// (the server binds it in POST /platform/v2/onramp/sessions; the app never sends an address). Kipurse collects no email / phone and sponsors nothing.
/// The existing headless Apple Pay stays below it as a secondary option. t1570: no purchase-count / limit wording anywhere; a guest-ineligible Apple Pay refusal opens this page by itself (autoStart).
enum HostedTopUpCopy {
  static var title: String { T("用 Coinbase 账户购买", "Buy with your Coinbase account") }
  static var subtitle: String { T("在 Coinbase 购买页登录你自己的 Coinbase 账户，USDC 直接进你的启付钱包", "Sign in to your own Coinbase account on the Coinbase purchase page; the USDC goes straight into your Kipurse wallet") }
  static var methods: String { T("可用的付款方式由 Coinbase 决定，以其购买页显示为准。", "Coinbase decides which payment methods are available; its purchase page shows them.") }
  static var direct: String { T("买到的 USDC 走 Base 网络，由 Coinbase 直接发到你的启付钱包。", "The USDC you buy goes over Base, and Coinbase sends it straight to your Kipurse wallet.") }
  static var privacy: String { T("登录和验证都在 Coinbase 自己的页面完成，启付不收集你的邮箱或手机号。", "Sign-in and verification happen on Coinbase's own page; Kipurse does not collect your email or phone number.") }
  static var closed: String { T("暂时不可用：Coinbase 购买页现在打不开，钱没有动。请稍后再试。", "Not available right now: the Coinbase purchase page can't be opened. No money moved. Please try again later.") }
}

struct HostedTopUpSheet: View {
  @EnvironmentObject var m: AppModel
  @Environment(\.dismiss) private var dismiss
  /// t1570: opened as the automatic fallback from Apple Pay: skip the intro and go straight to the purchase page.
  let autoStart: Bool
  /// 129.1: the accurate refusal text for the code that sent us here; shown only if this page itself cannot open.
  let refusalNote: String?
  init(autoStart: Bool = false, refusalNote: String? = nil) { self.autoStart = autoStart; self.refusalNote = refusalNote }
  enum Step: Equatable { case intro, loading, page(URL, String), demoPage(String), checking(String) }
  @State private var step: Step = .intro
  @State private var err: String?
  @State private var baseline: OnrampBaseline?
  @State private var state: OnrampState = .checking

  @ViewBuilder private func demoPageView(_ ref: String) -> some View {
    #if DEBUG
    VStack(spacing: 14) {
      Text(T("（演示）这里会显示 Coinbase 购买页", "(demo) The Coinbase purchase page would show here")).font(.headline).accessibilityIdentifier("hosted.demoPage")
      Button(T("（演示）完成购买", "(demo) Finish purchase")) { step = .checking(ref) }.buttonStyle(.borderedProminent).accessibilityIdentifier("hosted.demoDone")
    }.padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
    #else
    EmptyView()
    #endif
  }

  var body: some View {
    NavigationStack {
      Group {
        if case .page(let u, let ref) = step {
          HostedWebView(url: u, onDone: { step = .checking(ref) })
        } else if case .demoPage(let ref) = step {
          demoPageView(ref)   // DEBUG-only stand-in; Release compiles it to nothing (the (demo) strings are not in a Release build)
        } else {
          ScrollView { VStack(alignment: .leading, spacing: 14) {
            switch step {
            case .checking:
              statusBlock
            default:
              Label(HostedTopUpCopy.title, systemImage: "c.circle.fill").font(.title3.bold()).accessibilityIdentifier("hosted.title")
              VStack(alignment: .leading, spacing: 8) {
                Label(HostedTopUpCopy.methods, systemImage: "creditcard")
                Label(HostedTopUpCopy.direct, systemImage: "arrow.down.circle")
                Label(HostedTopUpCopy.privacy, systemImage: "lock.shield")
              }.font(.subheadline).fixedSize(horizontal: false, vertical: true)
              if let err { Label(err, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Brand.negative).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("hosted.error") }
              BigButton(step == .loading ? T("正在准备…", "Preparing…") : T("打开 Coinbase 购买页", "Open the Coinbase purchase page"), icon: "arrow.up.right.square", disabled: step == .loading) { Task { await open() } }
                .accessibilityIdentifier("hosted.open")
            }
          }.frame(maxWidth: .infinity, alignment: .leading).padding(20) }   // t1570: full width on every step (the checking page no longer shows grey side bars)
        }
      }
      .background(Brand.canvas)
      .navigationTitle(HostedTopUpCopy.title).navigationBarTitleDisplayMode(.inline)
      .toolbar { Button(T("关闭", "Close")) { dismiss() }.accessibilityIdentifier("hosted.close") }
    }
    .task { if autoStart, step == .intro { await open() } }   // t1570: automatic fallback from Apple Pay
  }

  var statusBlock: some View {
    VStack(alignment: .leading, spacing: 10) {
      switch state {
      case .arrived(let a, _):
        Label(T("已到账", "Arrived") + (a.map { " +\($0) USDC" } ?? ""), systemImage: "checkmark.circle.fill").font(.title3.bold()).foregroundStyle(Brand.positive).accessibilityIdentifier("hosted.arrived")
      case .failed:
        Label(T("这笔购买没有成功，钱没有到钱包。请在 Coinbase 里查看订单。", "This purchase did not go through and nothing reached your wallet. Check the order in Coinbase."), systemImage: "xmark.octagon.fill").foregroundStyle(Brand.negative)
      case .wrongDestination:
        Label(T("警告：Coinbase 显示这笔发到了别的地址，不是你的启付钱包。请立刻联系我们。", "Warning: Coinbase shows this was sent to a different address, not your Kipurse wallet. Contact us now."), systemImage: "exclamationmark.triangle.fill").foregroundStyle(Brand.negative)
      case .notSeen:
        Label(T("没有在你的启付钱包里看到这笔，钱没有入账。", "We did not see this in your Kipurse wallet. Nothing was added."), systemImage: "info.circle.fill")
      default:
        HStack(spacing: 10) { ProgressView(); Text(T("正在确认这笔购买有没有到你的启付钱包…", "Checking whether this purchase reached your Kipurse wallet…")).font(.headline).fixedSize(horizontal: false, vertical: true) }.accessibilityIdentifier("hosted.checking")
      }
    }
    .task { if case .checking(let ref) = step { await poll(ref) } }
  }

  /// Server creates the hosted session (phone session + Coinbase Verified gate); destination is the tenant wallet, never sent by the app.
  func open() async {
    err = nil; step = .loading
    #if DEBUG
    if m.demo != nil {
      baseline = nil
      step = .demoPage("kp-" + String(repeating: "0", count: 24)); return   // demo never loads a real Coinbase page
    }
    #endif
    do {
      let (c, j) = try await MainnetSession.authedPost("phone/onramp/session", [:])
      guard c == 200, j["ok"] as? Bool == true, let s = j["url"] as? String, let u = URL(string: s), u.scheme == "https", ApplePayOnramp.allowedPayHost(u.host),
            let ref = j["ref"] as? String, OnrampState.validRef(ref) else {
        err = (autoStart ? refusalNote : nil) ?? HostedTopUpCopy.closed; step = .intro; return
      }
      baseline = await OnrampBaseline.read(wallet: Operator.wallet)
      step = .page(u, ref)
    } catch {
      err = T("现在连不上启付服务器，购买页没有打开，钱没有动。请稍后再试。", "Can't reach the Kipurse server right now; the purchase page was not opened and no money moved. Please try again later."); step = .intro
    }
  }

  /// Same rule as the Apple Pay sheet: the server's "arrived" shows only once the phone sees it on chain (two agreeing nodes).
  func poll(_ ref: String) async {
    for _ in 0..<180 {
      let r = try? await MainnetSession.authedPost("phone/onramp/status", ["ref": ref])
      var s = OnrampState.parse(r?.0, r?.1, secondsSinceReturn: 0)
      if case .arrived(let a, let tx) = s { s = s.gated(chainConfirmed: await OnrampChainConfirm.confirmed(wallet: Operator.wallet, typed: nil, shown: a, txHash: tx, baseline: baseline)) }
      withAnimation { state = s }
      if s.isFinal { baseline = nil; if case .arrived = s { Haptics.success(); await m.refresh(openingEntry: false) }; return }
      try? await Task.sleep(nanoseconds: 4_000_000_000); if Task.isCancelled { return }
    }
  }
}

/// Coinbase-hosted purchase page. Main-frame navigation only to Coinbase https; the redirect back (kipurse://deposit-done) closes the page and starts checking.
struct HostedWebView: UIViewRepresentable {
  let url: URL
  let onDone: () -> Void
  func makeCoordinator() -> Coord { Coord(onDone) }
  func makeUIView(context: Context) -> WKWebView {
    let w = WKWebView(frame: .zero); w.navigationDelegate = context.coordinator; w.load(URLRequest(url: url)); return w
  }
  func updateUIView(_ v: WKWebView, context: Context) {}
  final class Coord: NSObject, WKNavigationDelegate {
    let onDone: () -> Void
    init(_ f: @escaping () -> Void) { onDone = f }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
      let u = navigationAction.request.url
      if let u, u.scheme?.lowercased() == "kipurse" { decisionHandler(.cancel); DispatchQueue.main.async { self.onDone() }; return }
      let main = navigationAction.targetFrame?.isMainFrame ?? true
      decisionHandler(ApplePayOnramp.allowsNavigation(u, isMainFrame: main) ? .allow : .cancel)
    }
  }
}
