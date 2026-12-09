// SPDX-License-Identifier: Apache-2.0
import SwiftUI
import LocalAuthentication
import KipurseCore

/// decision 286 (owner-approved t1574s7960 "[zh]"): after Face ID moved to a new phone, the new phone re-confirms the
/// trusts the old phone signed. Reads need this phone's session (opening the App never shows Face ID: no session -> nothing is fetched).
@MainActor final class KeyChangeStore: ObservableObject {
  static let shared = KeyChangeStore()
  @Published var status: KeyChange.Status = .none
  @Published var list: KeyChange.List?
  func refresh() async {
    #if DEBUG
    if let d = Self.demoList() { status = d.status; list = d; return }
    #endif
    guard !DemoGuard.active, MainnetSession.load() != nil else { return }
    guard let (c, j) = try? await KeyChangeAPI.get("phone/keychange/status"), c == 200, let s = KeyChange.Status(rawValue: (j["status"] as? String) ?? "") else { return }
    status = s
    if KeyChange.needsReconfirm(s) { list = await Self.fetchAll() } else { list = nil }
  }
  /// decision 287: every page first (offset/limit), then sign. The list must not shift between pages (same listId, same total, no duplicate ids,
  /// count == total); otherwise nothing is shown or signed.
  static func fetchAll() async -> KeyChange.List? {
    var first: KeyChange.List?; var all: [KeyChange.Item] = []; var seen = Set<String>(); var off = 0
    while true {
      guard let (c, j) = try? await KeyChangeAPI.get("phone/keychange/items", query: ["offset": String(off), "limit": String(KeyChange.pageSize)]), c == 200 else { return nil }
      let p = KeyChange.list(j)
      if let f = first { guard p.listId == f.listId, p.total == f.total, p.changeId == f.changeId else { return nil } } else { first = p }
      for it in p.items { guard seen.insert(it.id).inserted else { return nil }; all.append(it) }
      off += KeyChange.pageSize
      if off >= p.total || p.items.isEmpty { break }
      if off > KeyChange.hardCap + KeyChange.pageSize { return nil }
    }
    guard var f = first, all.count == f.total else { return nil }
    f.items = all; return f
  }
  #if DEBUG
  /// UI tests only (-kpKeyChange awaiting|late|notdone): sample trusts, no network, no signing.
  static func demoList() -> KeyChange.List? {
    guard let i = CommandLine.arguments.firstIndex(of: "-kpKeyChange"), i + 1 < CommandLine.arguments.count else { return nil }
    let s: KeyChange.Status = ["late": .resign_late, "notdone": .not_completed][CommandLine.arguments[i + 1]] ?? .awaiting_resign
    let exp = String(Int(Date().timeIntervalSince1970) + 86_400 * 41), exp2 = String(Int(Date().timeIntervalSince1970) + 86_400 * 88)
    func it(_ id: String, _ k: Int, _ n: String, _ p: [String], _ sg: [String], _ a: String, _ b: String, _ e: String) -> KeyChange.Item {
      KeyChange.Item(id: id, kind: k, name: n, merchant: Hex.encode(Keccak.hash(Array(n.utf8))), payees: p, signers: sg, single: a, daily: b, expiry: e, deadline: e, nonce: "0x01", epoch: "0", ownerIndex: "1", phoneDigest: "0x00") }
    if CommandLine.arguments[i + 1] == "many" {   // decision 287: 500 trusts + 1 over the limit (the 2001 -> 2000 case, scaled for the screen)
      let now = Int(Date().timeIntervalSince1970)
      let many = (0..<500).map { n -> KeyChange.Item in
        let p = "0x" + String(format: "%040x", 0x5000 + n)
        return it("k6:demo\(n)", 6, String(format: "shop-%03d.example", n), [p], [], String(1_000_000 * (1 + (n * 7) % 50)), "50000000", String(now + 86_400 * (5 + (n * 13) % 300))) }
      return KeyChange.List(items: many, status: .awaiting_resign, wallet: "", adapter: "", skippedCount: 0, overLimit: 1, total: 500, changeId: "0xdemo")
    }
    let items = s == .not_completed ? [] : [it("k6:demo1", 6, "Corner Coffee", ["0x8a3F0c21b4E6d7A9c5B1e2F3a4D5c6B7e8F9A0b1"], [], "5000000", "20000000", exp),
                                            it("k5:demo2", 5, "bookshop.example", [], ["0x1c2D3e4F5a6B7c8D9e0F1a2B3c4D5e6F7a8B9c0D"], "10000000", "30000000", exp2)]
    return KeyChange.List(items: items, status: s, wallet: "", adapter: "", skippedCount: s == .resign_late ? 1 : 0)
  }
  #endif
}

enum KeyChangeAPI {
  static func get(_ path: String, query: [String: String] = [:]) async throws -> (Int, [String: Any]) {
    guard let tok = MainnetSession.load() else { throw MainnetSession.Failure.needsSignIn }
    var u = URLComponents(url: Mainnet.server.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
    if !query.isEmpty { u.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) } }
    var r = URLRequest(url: u.url!); r.setValue(Loc.code, forHTTPHeaderField: "x-kp-lang"); r.timeoutInterval = 20
    r.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
    let (d, resp) = try await URLSession.shared.data(for: r)
    return ((resp as? HTTPURLResponse)?.statusCode ?? 0, ((try? JSONSerialization.jsonObject(with: d)) as? [String: Any]) ?? [:])
  }
}

/// Home: one calm card while a key change needs the owner (or just finished without completing). Hidden otherwise.
struct KeyChangeHomeCard: View {
  @ObservedObject var store = KeyChangeStore.shared
  var body: some View {
    Group {
      if KeyChange.needsReconfirm(store.status), let l = store.list, !l.items.isEmpty {
        NavigationLink { ReconfirmTrustsView() } label: { KPNotice(tint: store.status == .resign_late ? .orange : Brand.accent) {
          VStack(alignment: .leading, spacing: KP.Space.xxs) {
            Label(KeyChange.cardLine(store.status, n: l.items.count, zh: Loc.isChinese) ?? "", systemImage: "checkmark.shield.fill").font(KP.Typo.cardTitle).foregroundStyle(store.status == .resign_late ? .orange : Brand.accent).fixedSize(horizontal: false, vertical: true)
            Text(KeyChange.cardDetail(store.status, zh: Loc.isChinese) ?? "").font(KP.Typo.body).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          }
        } }.buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityIdentifier("keychange.card")
      } else if KeyChange.showsNotCompleted(store.status), let msg = KeyChange.message(.not_completed, zh: Loc.isChinese) {
        KPNotice(tint: .orange) { Label(msg, systemImage: "exclamationmark.circle").font(KP.Typo.body).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
          .accessibilityElement(children: .combine).accessibilityIdentifier("keychange.notCompleted")
      } else { Color.clear.frame(height: 0) }
    }.task { await store.refresh() }
  }
}

/// "[zh]": all kept by default; untick to drop. ONE Face ID signs every kept trust (one LAContext, several Secure Enclave signatures).
struct ReconfirmTrustsView: View {
  @ObservedObject var store = KeyChangeStore.shared
  @State private var kept: Set<String> = []
  @State private var seeded = false
  @State private var busy = false
  @State private var state: String?
  @State private var done = false
  @State private var query = ""
  @State private var sort: Sort = .name
  @State private var askNone = false
  @FocusState private var searching: Bool
  enum Sort: String, CaseIterable { case name, expiry, limit }
  var items: [KeyChange.Item] { store.list?.items ?? [] }
  /// What the list shows (search + sort). Signing always uses `items` + `kept`, never this filtered view.
  var shown: [KeyChange.Item] { KeyChange.filterSort(items, query: query, by: sort.rawValue) }
  var body: some View {
    ScrollViewReader { proxy in
    ScrollView {
      VStack(alignment: .leading, spacing: KP.Space.m) {
        Text(KeyChange.title(kept.count, zh: Loc.isChinese)).font(.title2.bold()).accessibilityIdentifier("keychange.title")
        if let msg = store.status == .awaiting_resign ? KeyChange.pausedLine(zh: Loc.isChinese) : KeyChange.cardDetail(store.status, zh: Loc.isChinese), !done {
          KPNotice(tint: store.status == .resign_late ? .orange : Brand.accent) { Text(msg).font(KP.Typo.body).fixedSize(horizontal: false, vertical: true) }.accessibilityIdentifier("keychange.message")
        }
        Text(KeyChange.intro(zh: Loc.isChinese)).font(KP.Typo.body).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        if let n = store.list?.overLimit, n > 0 {   // decision 287: never silent
          Label(KeyChange.overLimitLine(n, zh: Loc.isChinese), systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange)
            .fixedSize(horizontal: false, vertical: true).accessibilityElement(children: .combine).accessibilityIdentifier("keychange.overLimit")
        }
        if items.count > 1 { tools.id("keychange.tools") }
        LazyVStack(alignment: .leading, spacing: KP.Space.m) { ForEach(Array(shown.enumerated()), id: \.element.id) { i, it in row(it, i) } }
        if shown.isEmpty, !query.isEmpty { Text(T("没有找到。", "No match.")).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("keychange.noMatch") }
        if let n = store.list?.skippedCount, n > 0 {
          Text(T("另有 \(n) 个已取消或已到期的信任，不会恢复。", "\(n) more were cancelled or have ended. They are not brought back.")).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("keychange.skipped")
        }
        if let state { Text(state).font(KP.Typo.body).foregroundStyle(done ? Brand.accent : .secondary).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(done ? "keychange.done" : "keychange.state") }
      }.padding(.horizontal, KP.Space.page).padding(.top, KP.Space.m).padding(.bottom, KP.Space.m)
    }
    .scrollEdgeEffectStyle(.hard, for: .top)   // Claude #164: scrolled text stops at the bar under the floating back button, never behind it
    .scrollDismissesKeyboard(.interactively)
    .onChange(of: searching) { _, on in if on { withAnimation { proxy.scrollTo("keychange.tools", anchor: .top) } } }   // the field and its matches sit right above the keyboard
    .safeAreaInset(edge: .bottom) {   // Claude #164: pinned above the floating tab bar, same as the top-up page (t1485-review)
      if !done && !searching {   // decision 287: while typing a search the button steps aside so the matches stay visible
        VStack(alignment: .leading, spacing: 10) {
          Text(T("只用一次 Face ID。上限、收款方和到期日都不变。", "One Face ID. Limits, payees and end dates stay the same.")).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("keychange.faceIDLine")
          Button { Task { await confirm() } } label: {
            Text(kept.isEmpty ? T("不保留任何信任", "Keep none") : KeyChange.title(kept.count, zh: Loc.isChinese)).frame(maxWidth: .infinity)
          }.buttonStyle(.borderedProminent).controlSize(.large).disabled(busy || items.isEmpty).accessibilityIdentifier("keychange.confirm")
        }.padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 12).frame(maxWidth: .infinity, alignment: .leading).background(Brand.canvas)
      }
    }
    .background(Brand.canvas.ignoresSafeArea())
    .navigationBarTitleDisplayMode(.inline)
    .alert(KeyChange.selectNoneConfirm(zh: Loc.isChinese), isPresented: $askNone) {   // a real second confirmation with an explicit Cancel (iOS 26 shows a dialog as a popover without one)
      Button(T("一个都不保留", "Keep none"), role: .destructive) { kept = [] }.accessibilityIdentifier("keychange.none.confirm")
      Button(T("取消", "Cancel"), role: .cancel) {}
    }
    }
    .task { await store.refresh(); seed() }
    .onChange(of: items.map(\.id)) { _, _ in seed() }
  }
  /// decision 287: select all / select none (none asks once more), search, sort.
  @ViewBuilder var tools: some View {
    VStack(alignment: .leading, spacing: KP.Space.s) {
      HStack(spacing: KP.Space.s) {
        Button(T("全选", "Select all")) { kept = Set(items.map(\.id)) }.buttonStyle(.bordered).disabled(busy || done || kept.count == items.count).accessibilityIdentifier("keychange.all")
        Button(T("全不选", "Select none")) { askNone = true }.buttonStyle(.bordered).disabled(busy || done || kept.isEmpty).accessibilityIdentifier("keychange.none")
        Spacer(minLength: 0)
        Picker(T("排序", "Sort"), selection: $sort) {
          Text(T("按名字", "By name")).tag(Sort.name); Text(T("按到期", "By end date")).tag(Sort.expiry); Text(T("按上限", "By limit")).tag(Sort.limit)
        }.pickerStyle(.menu).fixedSize().accessibilityIdentifier("keychange.sort")
      }
      HStack { Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        TextField(T("搜索名字或地址", "Search name or address"), text: $query).textInputAutocapitalization(.never).autocorrectionDisabled().focused($searching).submitLabel(.search).onSubmit { searching = false }.accessibilityIdentifier("keychange.search")
      }.padding(KP.Space.s).background(RoundedRectangle(cornerRadius: KP.Radius.card, style: .continuous).fill(Color.secondary.opacity(0.08)))
    }
  }
  func seed() { guard !seeded, !items.isEmpty else { return }; kept = Set(items.map(\.id)); seeded = true }   // default: all kept
  @ViewBuilder func row(_ it: KeyChange.Item, _ i: Int) -> some View {
    let on = Binding(get: { kept.contains(it.id) }, set: { if $0 { kept.insert(it.id) } else { kept.remove(it.id) } })
    Toggle(isOn: on) {
      VStack(alignment: .leading, spacing: 3) {
        Text(it.name).font(KP.Typo.cardTitle)
        Text(KeyChange.kindLine(it, zh: Loc.isChinese)).font(.footnote).foregroundStyle(.secondary)
        Text(KeyChange.limits(it, zh: Loc.isChinese)).font(.footnote)
        Text(KeyChange.ends(it, zh: Loc.isChinese)).font(.footnote).foregroundStyle(.secondary)
        if it.kind == 6, let p = it.payees.first { Text(AddressDisplay.payee(p)).font(.caption.monospaced()).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        if it.kind == 5 { ForEach(it.signers, id: \.self) { sg in Text(T("下单身份 ", "Order signer ") + AddressDisplay.short(sg)).font(.caption.monospaced()).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) } }   // Claude #163: who the shop's orders come from, in full
      }
    }.toggleStyle(.switch).disabled(busy || done).padding(KP.Space.s)
      .background(RoundedRectangle(cornerRadius: KP.Radius.card, style: .continuous).fill(Color.secondary.opacity(0.08)))
      .accessibilityIdentifier("keychange.item.\(i)")
  }
  func confirm() async {
    guard let l = store.list else { return }; busy = true; defer { busy = false }
    let keep = items.filter { kept.contains($0.id) }, dropped = items.filter { !kept.contains($0.id) }.map(\.id)
    #if DEBUG
    if DemoGuard.active || KeyChangeStore.demoList() != nil { done = true; state = KeyChange.doneText(kept: keep.count, dropped: dropped.count, notCarried: 0, overLimit: l.overLimit, zh: Loc.isChinese); return }
    #endif
    // every digest is rebuilt on the phone from the shown fields; any mismatch -> nothing is signed
    var ds: [(KeyChange.Item, [UInt8])] = []
    for it in keep {
      guard let d = KeyChange.checkedDigest(it, wallet: PhoneTrust.mainnetWallet, adapter: KipurseSuite.active.adapter, serverWallet: l.wallet, serverAdapter: l.adapter) else { state = KeyChange.refusedText(zh: Loc.isChinese); return }
      ds.append((it, d))
    }
    // Claude #163: the phone checks the chain itself (two nodes agreed): new key live on the seat, old key really set there, epochs, old signatures
    if !ds.isEmpty {
      state = T("正在核对链上记录…", "Checking the chain…")
      guard let (px, py) = PhoneKey.cachedXY(), await KeyChange.chainCheck(l, kept: ds, wallet: PhoneTrust.mainnetWallet, trust: KipurseSuite.active.trust, phoneX: px, phoneY: py)
      else { state = KeyChange.chainUnreadable(zh: Loc.isChinese); return }
    }
    var sigs: [(id: String, r: [UInt8], s: [UInt8])] = []
    if !ds.isEmpty {
      let ctx = LAContext(); ctx.localizedCancelTitle = T("取消", "Cancel"); ctx.touchIDAuthenticationAllowableReuseDuration = 0; defer { ctx.invalidate() }
      await FaceIDUnlock.ensure()
      guard (try? await ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: KeyChange.title(ds.count, zh: Loc.isChinese))) == true,
            let k = PhoneKey.existing(context: ctx) else { state = T("已取消。", "Canceled."); return }
      do { for (it, d) in ds { let (r, s) = try PhoneKey.sign(d, key: k, reusesUnlock: true); sigs.append((id: it.id, r: r, s: s)) } }
      catch { state = error.localizedDescription; return }
    }
    // decision 287: batches of 100 with the same changeId; a failed batch is re-sent (idempotent by id). The server applies nothing until all are in.
    let batches = KeyChange.batches(sigs: sigs, dropped: dropped, size: KeyChange.resignBatch)
    var last: [String: Any] = [:]
    for (n, b) in batches.enumerated() {
      state = batches.count > 1 ? T("正在确认… \(n + 1)/\(batches.count)", "Confirming… \(n + 1)/\(batches.count)") : T("正在确认…", "Confirming…")
      var sent = false
      for _ in 0..<3 {
        do {
          let (c, j) = try await MainnetSession.authedPost("phone/keychange/resign", KeyChange.resignBody(sigs: b.sigs, dropped: b.dropped, changeId: l.changeId))
          if c == 200, (j["ok"] as? Bool) == true { last = j; sent = true; break }
          if c == 400 || c == 409 { state = c == 400 ? KeyChange.refusedText(zh: Loc.isChinese) : (ServerText.message(from: j) ?? T("没有完成，请稍后再试。", "Not finished. Please try again later.")); return }
        } catch { state = MainnetSession.saveErrorText(error) }
        try? await Task.sleep(nanoseconds: 1_500_000_000)
      }
      guard sent else { state = state ?? T("没有完成，请稍后再试。", "Not finished. Please try again later."); return }   // resumable: tapping again re-sends (idempotent)
    }
    guard (last["complete"] as? Bool) == true || (last["status"] as? String) == "done" else { state = T("没有完成，请稍后再试。", "Not finished. Please try again later."); return }
    Haptics.success(); done = true
    state = KeyChange.doneText(kept: (last["kept"] as? NSNumber)?.intValue ?? sigs.count, dropped: (last["dropped"] as? NSNumber)?.intValue ?? dropped.count,
                               notCarried: (last["notCarried"] as? NSNumber)?.intValue ?? 0, overLimit: (last["overLimit"] as? NSNumber)?.intValue ?? l.overLimit, zh: Loc.isChinese)
    await store.refresh()
  }
}
