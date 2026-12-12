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
  @State private var preset = 20   // t1488s: the picked preset ($5/$20/$50/$100); the typed amount is separate so clearing the field falls back to this, never to an old typed value
  @State private var custom = ""   // t1485: "other amount" field, whole dollars $5-$2,500 (ApplePayLimits.check)
  @FocusState private var customFocus: Bool
  @State private var busy = false
  @State private var err: String?
  @State private var needFaceID = false   // t1533s7623 (decision 248): no write session -> prompt; Face ID only after the confirm button
  @State private var mockSessionOK = false  // DEBUG mock: the confirm button has been tapped
  @State private var guide: ApplePaySessionGate.SignInGuide = .message   // t1534 (decision 250): what a failed Face ID sign-in leads to
  @State private var showBind = false   // t1534: pushes the in-app 「开启 Face ID 批准」 screen inside this sheet
  @State private var mockBound = false  // DEBUG mock: the phone has been "bound" (after coming back from the bind screen)
  @State private var hostedNote: String?   // 129.1: accurate text for the refusal, shown only if the hosted page itself cannot open
  @State private var showHostedFallback = false   // t1570: Coinbase refused this guest order -> the hosted purchase page opens by itself, no popup about limits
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
  func errorLabel(_ e: String) -> some View { Label(e, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Brand.negative).fixedSize(horizontal: false, vertical: true).accessibilityElement(children: .combine).accessibilityLabel(e).accessibilityIdentifier("applepay.unavailable") }
  var customCheck: ApplePayLimits.Check { ApplePayLimits.check(custom) }
  /// The amount that will be sent: a valid typed amount, otherwise the picked preset (t1488s: an emptied field never keeps the last typed number).
  var amount: Int { ApplePayLimits.effective(custom: custom, preset: preset) ?? preset }
  /// A typed amount must be valid; with the field empty the picked preset ($5/$20/$50/$100, or the default $20) is used.
  var amountOK: Bool { ApplePayLimits.effective(custom: custom, preset: preset) != nil }
  /// t1533s7623: distinguish a missing/expired write session from a real network failure. Never calls Face ID itself.
  func post(_ path: String, _ body: [String: Any]) async -> (ApplePaySessionGate.Outcome, [String: Any]) {
    #if DEBUG
    if mock { try? await Task.sleep(nanoseconds: 300_000_000); return mockPost(path, body) }   // as before 113: a short demo delay (the UI tests rely on the busy state)
    #endif
    do {
      let (c, j) = try await MainnetSession.authedPost("phone/onramp/applepay/" + path, body)
      let kind = ApplePaySessionGate.classify(httpStatus: c, error: j["error"] as? String)
      if case .needsSession = kind { MainnetSession.clear(); return (kind, [:]) }
      return (kind, j)
    } catch let err as MainnetSession.Failure {
      if case .needsSignIn = err { return (.needsSession, [:]) }
      return (.network, [:])
    } catch { return (.network, [:]) }
  }
  #if DEBUG
  func mockPost(_ path: String, _ body: [String: Any]) -> (ApplePaySessionGate.Outcome, [String: Any]) {
    if path == "embedded" {
      if CommandLine.arguments.contains("-kpApplePayNoSession"), !mockSessionOK { return (.needsSession, [:]) }
      if CommandLine.arguments.contains("-kpApplePayNetErr") { return (.network, [:]) }
      if CommandLine.arguments.contains("-kpApplePayOff") { return (.http(status: 200, error: "applepay_not_enabled"), ["ok": false, "error": "applepay_not_enabled"]) }
      let a = CommandLine.arguments
      if let i = a.firstIndex(of: "-kpApplePayErr"), a.indices.contains(i + 1) {
        let code = a[i + 1]
        let st = code == "bad_amount" ? 400 : (code == "not_verified" ? 403 : (code == "verify_unavailable" ? 503 : 429))
        return (.http(status: st, error: code), ["ok": false, "error": code, "noMoneyMoved": true])
      }
      m.lastLaunch = "https://pay.coinbase.com/v2/api-onramp/embedded?demo=1&amount=\(body["amount"] as? Int ?? -1)&useApplePaySandbox=true"
      return (.http(status: 200, error: nil), ["ok": true, "ref": "sandbox-kp-0123456789abcdef01234567", "url": "https://pay.coinbase.com/v2/api-onramp/embedded?demo=1&useApplePaySandbox=true", "sandbox": true])
    }
    if path == "status" {
      let a = CommandLine.arguments; let v = a.firstIndex(of: "-kpApplePayStatus").flatMap { a.indices.contains($0 + 1) ? a[$0 + 1] : nil } ?? "arrived"
      if v == "arrived" { return (.http(status: 200, error: nil), ["ok": true, "state": "arrived", "amount": "19.40", "txHash": "0x" + String(repeating: "cd", count: 32)]) }
      return (.http(status: 200, error: nil), ["ok": true, "state": v, "amount": "19.40"])
    }
    return (.http(status: 200, error: nil), ["ok": true])
  }
  #endif

  var body: some View {
    NavigationStack {
      ScrollViewReader { proxy in ScrollView { VStack(alignment: .leading, spacing: KP.Space.cardGap) {
        Label(T("用 Apple Pay 买 USDC", "Buy USDC with Apple Pay"), systemImage: "applelogo").font(.title3.bold())
        if step == .ready, guide == .turnOnApprovals {   // t1534: say what is missing, in plain words, above everything else (not a red error)
          VStack(alignment: .leading, spacing: 8) {
            Label(ApplePaySessionGate.guideTitle, systemImage: "iphone.badge.exclamationmark").font(.headline).foregroundStyle(Brand.caution).fixedSize(horizontal: false, vertical: true)
            Text(MainnetSession.lastUnboundNote ?? ApplePaySessionGate.guideWhy).font(.subheadline)   // t1592 (decision 315): the t1591 reason (key differs / matches but refused) when the server refused.fixedSize(horizontal: false, vertical: true)
            Text(ApplePaySessionGate.guideFee).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          }.accessibilityElement(children: .combine).accessibilityIdentifier("applepay.guide").id("applepay.guide")
        }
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
          HStack { ForEach([5, 20, 50, 100], id: \.self) { a in Button("$\(a)") { preset = a; custom = ""; customFocus = false; err = nil }.buttonStyle(.bordered).tint(preset == a && custom.isEmpty ? Brand.accent : .secondary).accessibilityIdentifier("applepay.amount.\(a)") } }
          VStack(alignment: .leading, spacing: 6) {   // t1485: other amount, inline validation
            TextField(T("其他金额（$5–$2,500）", "Other amount ($5–$2,500)"), text: $custom).keyboardType(.numberPad).focused($customFocus).font(.system(size: custom.isEmpty ? 17 : 22, weight: .semibold, design: .rounded))
              .padding(12).background(Color.secondary.opacity(0.10), in: RoundedRectangle(cornerRadius: KP.Radius.control)).accessibilityIdentifier("applepay.custom")
              .onChange(of: custom) { _ in err = nil }
            // t1488s: the amount hint now lives in the pinned bottom bar (above Continue), so the keyboard and the bar can never hide it
          }.id("applepay.customBox")   // t1488s: scrolled into view above the pinned bar so the typed digits stay visible
          VStack(alignment: .leading, spacing: 6) {   // t1485: Coinbase's dollar limits, said before paying. t1570: no purchase-count / lifetime wording anywhere
            Text(ApplePayLimits.noteTitle).font(.footnote.weight(.semibold))
            ForEach(Array(ApplePayLimits.noteLines.enumerated()), id: \.offset) { _, l in Text(l).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
          }.accessibilityElement(children: .combine).accessibilityIdentifier("applepay.limits")
          Text(T("Coinbase 会收服务费和网络费，付款页会显示到手多少 USDC。", "Coinbase charges a fee and a network fee; its page shows how much USDC you get.")).font(.footnote).foregroundStyle(.secondary)
          Text(T("点「继续」，即表示你同意 Coinbase 的访客结账条款、用户协议和隐私政策。", "By tapping Continue you agree to Coinbase's Guest Checkout Terms, User Agreement and Privacy Policy.")).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          VStack(alignment: .leading, spacing: 4) {
            Link(T("Coinbase 访客结账条款", "Coinbase Guest Checkout Terms"), destination: URL(string: "https://www.coinbase.com/legal/guest-checkout/us")!)
            Link(T("Coinbase 用户协议", "Coinbase User Agreement"), destination: URL(string: "https://www.coinbase.com/legal/user_agreement")!)
            Link(T("Coinbase 隐私政策", "Coinbase Privacy Policy"), destination: URL(string: "https://www.coinbase.com/legal/privacy")!)
          }.font(.footnote)
        case .paying(let u, let ref):
          if mock {
            #if DEBUG
            Button(T("（演示）完成 Apple Pay", "(demo) Complete Apple Pay")) { step = .status(ref) }.buttonStyle(.borderedProminent).accessibilityIdentifier("applepay.demoPay")
            Button(T("（演示）取消付款", "(demo) Cancel payment")) { err = T("已取消，没有付款。", "Canceled. Nothing was paid.") }.buttonStyle(.bordered).accessibilityIdentifier("applepay.demoCancel")
            Button(T("（演示）付款出错", "(demo) Payment error")) { err = T("银行卡被拒绝。", "Card declined.") }.buttonStyle(.bordered).accessibilityIdentifier("applepay.demoError")
            // t1485: feeds a real Coinbase-style error event through the same parser + mapper the WebView uses
            ForEach(["ERROR_CODE_GUEST_TRANSACTION_LIMIT", "ERROR_CODE_GUEST_TRANSACTION_COUNT", "ERROR_CODE_SOMETHING_NEW"], id: \.self) { c in
              Button("(demo) " + c.replacingOccurrences(of: "ERROR_CODE_", with: "")) { if let e = ApplePayOnramp.event(["eventName": "onramp_api.commit_error", "data": ["errorCode": c, "errorMessage": "Coinbase English text that must never be shown"]]) { if ApplePayLimits.usesHostedPage(widgetCode: c) { err = nil; hostedNote = ApplePayLimits.widgetText(code: c); showHostedFallback = true } else { err = ApplePayOnramp.errorText(e) } } }.buttonStyle(.bordered).accessibilityIdentifier("applepay.demo." + c)
            }
            #else
            EmptyView()
            #endif
          }
          else {
            OnrampPayWebView(url: u) { e in
              switch e {
              case .started, .done: step = .status(ref)
              case .canceled: err = T("已取消，没有付款。", "Canceled. Nothing was paid.")
              case .coded(let code, _) where ApplePayLimits.usesHostedPage(widgetCode: code): err = nil; hostedNote = ApplePayLimits.widgetText(code: code); showHostedFallback = true   // t1570
              case .error, .coded: err = ApplePayOnramp.errorText(e)   // t1485: known Coinbase codes (limits, declines) -> clear local text; never Coinbase's English text
              case .loaded: break
              }
            }.frame(minHeight: 520).clipShape(RoundedRectangle(cornerRadius: 14))
          }
        case .status(let ref): statusView.task { await poll(ref) }
        }
        if let err, step != .ready { errorLabel(err) }
      }.frame(maxWidth: .infinity, alignment: .leading).padding(20) }   // t1395 decision 179: full width even when the content is short (paying / arriving)
      .scrollDismissesKeyboard(.immediately)
      .onChange(of: customFocus) { f in if f { Task { try? await Task.sleep(nanoseconds: 350_000_000); withAnimation { proxy.scrollTo("applepay.customBox", anchor: .center) } } } }   // t1488s
      .onChange(of: custom) { _ in withAnimation { proxy.scrollTo("applepay.customBox", anchor: .center) } }   // t1488s: the hint grows the bottom bar; keep the field above it
      .onChange(of: guide) { g in if g == .turnOnApprovals { withAnimation { proxy.scrollTo("applepay.guide", anchor: .top) } } }   // t1534: the plain-words guidance is on screen, not above the fold
      }
      .safeAreaInset(edge: .bottom) {   // t1485-review: error + Continue stay on screen; the note above still scrolls. Same BigButton / error style, no new chrome.
        if step == .ready {
          VStack(alignment: .leading, spacing: 10) {
            if let h = ApplePayLimits.hint(customCheck) { Label(h, systemImage: "exclamationmark.circle.fill").font(.footnote.weight(.semibold)).foregroundStyle(Brand.negative).fixedSize(horizontal: false, vertical: true).accessibilityElement(children: .combine).accessibilityLabel(h).accessibilityIdentifier("applepay.custom.hint") }
            if let err, guide != .openSettings { errorLabel(err) }
            if guide == .turnOnApprovals {   // t1534: ONE primary button straight to the in-app screen; nothing here asks for Face ID
              Text(ApplePaySessionGate.guideBarLine).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.guide.line")
              BigButton(ApplePaySessionGate.guideButton, icon: "faceid", disabled: busy) { showBind = true }.accessibilityIdentifier("applepay.guide.bind")
            } else if guide == .openSettings {   // Face ID is off for the whole app: the only case that leads to iOS Settings
              Label(ApplePaySessionGate.settingsWhy, systemImage: "faceid").font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.settings.line")
              BigButton(ApplePaySessionGate.settingsButton, icon: "gearshape") {
                #if DEBUG
                if mock { mockBound = true; return }
                #endif
                SystemSettings.openThisApp()
              }.accessibilityIdentifier("applepay.settings.open")
              Button(ApplePaySessionGate.confirmButton) { backFromBind() }.font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity).accessibilityIdentifier("applepay.settings.retry")
            } else if needFaceID {   // t1533s7623 (decision 248): Face ID only after this explicit tap, never on open
              Text(ApplePaySessionGate.prompt).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("applepay.faceid.prompt")
              BigButton(busy ? T("正在准备…", "Preparing…") : ApplePaySessionGate.confirmButton, icon: "faceid", disabled: busy || !amountOK) { Task { await confirmAndContinue() } }.accessibilityIdentifier("applepay.faceid.confirm")
            } else {
              BigButton(busy ? T("正在准备…", "Preparing…") : T("继续", "Continue"), icon: "arrow.right", disabled: busy || !amountOK) { Task { await open() } }.accessibilityIdentifier("applepay.continue")   // t1488s: disabled: (not .disabled()) so the button visibly greys
            }
          }.padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 12).frame(maxWidth: .infinity, alignment: .leading).background(Brand.canvas)
        }
      }
      .background(Brand.canvas)
      .navigationDestination(isPresented: $showBind) { BindPhoneFlow().environmentObject(m) }   // t1534: the same screen the wallet's 「开启 Face ID 批准」 button opens (fee shown there before confirming)
      .onChange(of: showBind) { v in if !v, guide == .turnOnApprovals { backFromBind() } }
      .onChange(of: m.phoneSignerChanged) { v in if showBind, v == L("这台手机已绑定") { showBind = false } }   // bound: come back to the sheet on our own
      .navigationTitle(T("买 USDC", "Buy USDC")).navigationBarTitleDisplayMode(.inline)
      .toolbar { Button(state.isFinal ? T("完成", "Done") : T("关闭", "Close")) { dismiss() }.accessibilityIdentifier("applepay.close") }
      .sheet(isPresented: $showHostedFallback, onDismiss: { dismiss() }) { HostedTopUpSheet(autoStart: true, refusalNote: hostedNote).environmentObject(m) }   // t1570: closing the hosted page also closes this sheet
    }
    .task { await load() }
  }
  var statusView: some View {
    VStack(alignment: .leading, spacing: 10) {
      switch state {
      case .arrived(let a, let tx):
        Label(T("已到账", "Arrived") + (a.map { " +\($0) USDC" } ?? ""), systemImage: "checkmark.circle.fill").font(.title3.bold()).foregroundStyle(Brand.positive).accessibilityIdentifier("applepay.arrived")
        if let tx { DisclosureGroup(T("查看交易", "Show transaction")) { Text(tx).font(.caption.monospaced()).textSelection(.enabled) }.font(.caption) }
        // t1516 (decision 229, owner t1516 / t1518) + t1528s7575: the one opening row (same wording). Apple Pay only brought the money; the opening itself is confirmed in Coinbase (t1526).
        OpeningEntryRow(boxed: false, onNeedsVerify: { step = .needsVerify })
      case .arriving(let a):
        HStack { ProgressView(); Text(T("到账中", "Arriving") + (a.map { " +\($0) USDC" } ?? "")).font(.headline) }.accessibilityIdentifier("applepay.arriving")
      case .failed: Label(T("没有成功，钱没有到钱包。如果扣了款，Coinbase 会退回。", "It didn't go through and nothing reached your wallet. If you were charged, Coinbase refunds it."), systemImage: "xmark.octagon.fill").foregroundStyle(Brand.negative).accessibilityIdentifier("applepay.failed")
      case .wrongDestination: Label(T("警告：这笔不是发到你的 Kipurse 钱包，请立刻联系我们。", "Warning: this was not sent to your Kipurse wallet. Contact us now."), systemImage: "exclamationmark.triangle.fill").foregroundStyle(Brand.negative)
      default: HStack { ProgressView(); Text(T("正在确认到账…", "Checking arrival…")).font(.headline) }.accessibilityIdentifier("applepay.checking")
      }
    }
  }
  func load() async {
    // t1533s7623 / 0A#2: opening this sheet never requests Face ID or a write session.
    if !(mock && !CBVerifyModel.testing) { await cbv.check(); if cbv.status != .verified { step = .needsVerify; return } }
    step = .ready
  }
  /// The server places a Coinbase embedded order whose destination is this wallet only (POST /phone/onramp/applepay/embedded).
  /// Not enabled / refused / unreachable -> say so; never open any other page.
  func open() async {
    guard amountOK, amount >= ApplePayLimits.minUSD, amount <= ApplePayLimits.maxUSD else { return }   // t1485: never ask the server for an amount we know is out of range
    customFocus = false; busy = true; defer { busy = false }; err = nil
    let (od, j) = await post("embedded", ["amount": amount])
    switch od {
    case .needsSession: needFaceID = true; return   // t1533s7623: show the Face ID prompt; do not start Face ID here
    case .network: err = ServerText.connectText; return   // t1436 / decision 209: real network failure keeps the existing text
    case .http(let c, _):
      if ApplePaySessionGate.afterSession(status: c, error: j["error"] as? String) == .needsVerify { step = .needsVerify; return }
      if ApplePaySessionGate.afterSession(status: c, error: j["error"] as? String) == .verifyUnavailable { err = ServerText.message(from: j) ?? Self.unavailableText; return }
      if c != 200, ApplePayLimits.usesHostedPage(serverCode: j["error"] as? String) { err = nil; hostedNote = ApplePayLimits.serverText(code: j["error"] as? String); showHostedFallback = true; return }   // t1570: seamless, no explanation
      guard c == 200, j["ok"] as? Bool == true, let u = ApplePayOnramp.payURL(j), let ref = j["ref"] as? String else { err = ApplePayLimits.serverText(code: j["error"] as? String) ?? ServerText.message(from: j) ?? Self.unavailableText; return }   // t1485: limit codes -> our own clear text in the phone's language
      baseline = nil; if !mock { baseline = await OnrampBaseline.read(wallet: Operator.wallet) }   // t1278 (A4) / t1279 (R14): a new purchase never reuses an old baseline
      needFaceID = false
      step = .paying(u, ref)
    }
  }
  /// t1533s7623: the only place Face ID is requested from this sheet — after the user taps "[zh]".
  func confirmAndContinue() async {
    guard amountOK, needFaceID, !busy else { return }
    customFocus = false; busy = true; err = nil
    defer { busy = false }
    #if DEBUG
    if mock {
      let a = CommandLine.arguments
      if a.contains("-kpApplePayUnbound") && !mockBound { guide = .turnOnApprovals; err = nil; return }
      if a.contains("-kpApplePayFaceOff") && !mockBound { guide = .openSettings; err = ApplePaySessionGate.settingsWhy; return }
      mockSessionOK = true; needFaceID = false; busy = false; await open(); return
    }
    #endif
    do { _ = try await MainnetSession.signIn(); needFaceID = false; guide = .message }
    catch {
      // t1534: "this wallet doesn't know this phone's Face ID key" (server 403 / 409), no key here, or a changed Face ID -> guide to the in-app screen that turns approvals on
      var unbound = false
      if let f = error as? MainnetSession.Failure { switch f { case .unbound, .noKey: unbound = true; default: break } }
      guide = ApplePaySessionGate.guide(unboundOrNoKey: unbound, error: error)
      switch guide {
      case .turnOnApprovals: err = nil
      case .openSettings: err = ApplePaySessionGate.settingsWhy
      case .message: err = MainnetSession.saveErrorText(error)
      }
      return
    }
    busy = false
    await open()
  }
  /// t1534: back from the bind screen (or it finished): show the confirm button again. Face ID still only after that tap (0A#2); if the phone is still not bound the guidance returns.
  func backFromBind() {
    #if DEBUG
    if mock { mockBound = true }
    #endif
    guide = .message; err = nil; needFaceID = true
  }
  func poll(_ ref: String) async {
    for _ in 0..<180 {
      let (st, j) = await post("status", ["ref": ref]); if case .http(let c, _) = st { var s = OnrampState.parse(c, j, secondsSinceReturn: 0)
        // t1278 (A4): the server's "arrived" shows only once the phone sees it on chain (two agreeing nodes); until then "arriving"
        // t1279 (R14): tx must be mined after the purchase started and carry ~the typed $ amount (net, fees out); else balance rose by ~it
        if !mock, case .arrived(let a, let tx) = s { s = s.gated(chainConfirmed: await OnrampChainConfirm.confirmed(wallet: Operator.wallet, typed: Int64(amount) * 1_000_000, shown: a, txHash: tx, baseline: baseline)) }
        withAnimation { state = s }; if s.isFinal { baseline = nil; if case .arrived = s { Haptics.success(); await m.refresh(openingEntry: false); await OpeningEntryModel.shared.load() }; return } }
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


// t1475 / decision 217 + t1476b: the sandbox Hosted Onramp sheet was removed in 119. This file is Apple Pay Headless (embedded order) only: USDC on Base, destination = this session's wallet, no email or phone collected here. A live Hosted session may exist on the production server for a later UI; 119 has no Hosted button.
