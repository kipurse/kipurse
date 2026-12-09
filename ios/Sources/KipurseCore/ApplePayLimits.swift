// SPDX-License-Identifier: Apache-2.0
import Foundation

/// t1485 (owner: "show the limit so users don't find out by asking us"): what the Apple Pay (Coinbase Guest Checkout) sheet shows about Coinbase's limits.
/// HONESTY: no number here is invented. Per order $5-$2,500 is the product range the gateway enforces (same constants as gateway COINBASE_GUEST_MIN_USD / _MAX_USD).
/// New users start at $500 per rolling 7 days and Coinbase may raise it up to $2,500; Coinbase's per-user limit endpoint needs a verified phone number, so we never claim to know a person's real limit.
/// Every text is T(zh, en): one language per screen, never mixed.
public enum ApplePayLimits {
  public static let minUSD = 5
  public static let maxUSD = 2500
  /// Same one-line label as the deposit page's button (MainnetViews).
  static var moveIn: String { T("从 Coinbase 钱包转入", "Move in from Coinbase Wallet") }

  // MARK: amount field
  public enum Check: Equatable { case empty, ok(Int), invalid, tooLow, tooHigh }
  /// Whole dollars only (the chain check after paying compares against the typed whole-dollar amount). "$", "," and spaces are ignored.
  public static func check(_ text: String) -> Check {
    let t = text.filter { !" $,".contains($0) }
    if t.isEmpty { return .empty }
    guard t.count <= 7, t.allSatisfy({ $0 >= "0" && $0 <= "9" }), let n = Int(t) else { return .invalid }
    if n < minUSD { return .tooLow }
    if n > maxUSD { return .tooHigh }
    return .ok(n)
  }
  /// t1488s: the amount the sheet will send. A valid typed amount wins; an EMPTY field falls back to the picked preset (never to an earlier typed number);
  /// anything typed but invalid (too low / too high / not whole dollars) is nil, and the sheet's Continue stays disabled.
  public static func effective(custom: String, preset: Int) -> Int? {
    switch check(custom) {
    case .empty: return (minUSD...maxUSD).contains(preset) ? preset : nil
    case .ok(let n): return n
    case .invalid, .tooLow, .tooHigh: return nil
    }
  }
  /// Inline hint under the field (nil when fine or empty).
  public static func hint(_ c: Check) -> String? {
    switch c {
    case .empty, .ok: return nil
    case .invalid: return T("请输入整数美元，例如 75。", "Enter whole dollars, like 75.")
    case .tooLow: return T("每笔最少 $5。", "The minimum per order is $5.")
    case .tooHigh: return T("每笔最多 $2,500。", "The maximum per order is $2,500.")
    }
  }

  // MARK: note shown before paying
  public static var noteTitle: String { T("Coinbase 的购买额度", "Coinbase buying limits") }
  /// t1570 (owner: no purchase-count limit talk anywhere): the count / lifetime wording is gone. A direct Apple Pay refusal for guest reasons opens the hosted purchase page instead (usesHostedPage).
  public static var noteLines: [String] {
    [T("每笔 $5–$2,500。", "Each order: $5–$2,500."),
     T("新用户一般从每滚动 7 天 $500 起，Coinbase 可能把额度提高到最多 $2,500。", "New users usually start at $500 per rolling 7 days; Coinbase may raise it up to $2,500."),
     T("超过额度时 Coinbase 会拒绝，钱不会动；也可以用「\(moveIn)」。", "If you go over a limit, Coinbase declines it and no money moves. You can also use \"\(moveIn)\".")]
  }

  // MARK: automatic fallback to the Coinbase hosted purchase page (t1570)
  /// Gateway error codes (POST .../embedded) that mean Coinbase will not complete this guest Apple Pay order: the app opens the hosted purchase page
  /// right away, with no explanatory popup. Claude #154 / t1570 follow-up: coinbase_guest_transaction_limit is included (no 7-day red text). 129.1 (Claude #161): the daily dollar-limit codes open it too; their accurate text (dailyText) is shown only if the hosted page cannot open.
  public static func usesHostedPage(serverCode code: String?) -> Bool {
    ["coinbase_guest_transaction_limit", "coinbase_guest_transaction_count", "coinbase_guest_daily_transaction_count", "coinbase_guest_permission_denied", "coinbase_limits_upgrade_blocked", "coinbase_daily_transaction_limit_exceeded", "coinbase_daily_amount_limit_exceeded"].contains((code ?? "").trimmingCharacters(in: .whitespaces).lowercased())
  }
  /// Same for the Coinbase pay-page errorCode (postMessage).
  public static func usesHostedPage(widgetCode code: String?) -> Bool {
    ["ERROR_CODE_GUEST_TRANSACTION_LIMIT", "ERROR_CODE_GUEST_TRANSACTION_COUNT", "ERROR_CODE_GUEST_DAILY_TRANSACTION_COUNT", "ERROR_CODE_DAILY_TRANSACTION_COUNT", "ERROR_CODE_GUEST_PERMISSION_DENIED", "ERROR_CODE_LIMITS_UPGRADE_BLOCKED", "ERROR_CODE_GUEST_DAILY_TRANSACTION_LIMIT"].contains((code ?? "").trimmingCharacters(in: .whitespaces).uppercased())   // #157: weekly amount-limit widget code also opens the hosted page
  }

  // MARK: errors
  /// Text for a gateway error code from POST .../embedded. nil = not a limit-type code (the caller falls back to the server's own localized message).
  public static func serverText(code: String?) -> String? {
    switch (code ?? "").trimmingCharacters(in: .whitespaces) {
    case "coinbase_guest_transaction_limit", "coinbase_guest_transaction_count": return guestUnavailableText   // only shown if the hosted-page fallback itself cannot open; never mentions 7 days or a count
    case "coinbase_daily_transaction_limit_exceeded", "coinbase_daily_amount_limit_exceeded", "coinbase_guest_daily_transaction_count": return dailyText
    case "bad_amount": return T("金额要在 $5 到 $2,500 之间，钱没有动。", "The amount must be between $5 and $2,500. No money moved.")
    default: return nil
    }
  }
  /// Text for a Coinbase pay-page errorCode (postMessage, official names from
  /// https://docs.cdp.coinbase.com/onramp/headless-onramp/overview `onramp_api.commit_error` / load / polling tables).
  /// Unofficial aliases kept so an older event spelling still maps. nil = unknown code.
  public static func widgetText(code: String?) -> String? {
    switch (code ?? "").trimmingCharacters(in: .whitespaces).uppercased() {
    case "ERROR_CODE_GUEST_TRANSACTION_LIMIT": return weeklyText
    case "ERROR_CODE_GUEST_TRANSACTION_COUNT": return guestUnavailableText
    case "ERROR_CODE_GUEST_DAILY_TRANSACTION_COUNT", "ERROR_CODE_DAILY_TRANSACTION_COUNT", "ERROR_CODE_GUEST_DAILY_TRANSACTION_LIMIT": return dailyText   // last two: unofficial aliases
    case "ERROR_CODE_GUEST_CARD_SOFT_DECLINED", "ERROR_CODE_CARD_SOFT_DECLINED":   // alias: pre-docs typo without GUEST_
      return T("银行拒绝了这张卡，没有加到钱包。请换一张借记卡再试，或用「\(moveIn)」。", "Your bank declined this card, so nothing was added to your wallet. Try another debit card, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_CARD_PREPAID_DECLINED", "ERROR_CODE_CARD_PREPAID_DECLINED":   // alias: pre-docs typo without GUEST_
      return T("Coinbase 不接受预付卡，没有加到钱包。请换一张借记卡，或用「\(moveIn)」。", "Coinbase doesn't accept prepaid cards, so nothing was added to your wallet. Try a debit card, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_CARD_HARD_DECLINED":
      return T("发卡银行拒绝了这次付款，没有加到钱包。请换一张卡，或用「\(moveIn)」。", "The card's bank declined this payment, so nothing was added to your wallet. Try another card, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_CARD_INSUFFICIENT_BALANCE":
      return T("这张卡余额不够，没有加到钱包。请换一张卡，或用「\(moveIn)」。", "This card doesn't have enough money, so nothing was added to your wallet. Try another card, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_INVALID_CARD":
      return T("卡或账单地址无效，没有加到钱包。请检查后再试，或用「\(moveIn)」。", "The card or billing address isn't valid, so nothing was added to your wallet. Check and try again, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_CARD_RISK_DECLINED":
      return T("Coinbase 没有接受这次付款，没有加到钱包。请换一张卡，或用「\(moveIn)」。", "Coinbase didn't accept this payment, so nothing was added to your wallet. Try another card, or use \"\(moveIn)\".")
    case "ERROR_CODE_INVALID_BILLING_ZIP", "ERROR_CODE_INVALID_BILLING_ADDRESS", "ERROR_CODE_INVALID_BILLING_NAME", "ERROR_CODE_GUEST_TRANSACTION_AVS_VALIDATION_FAILED":
      return T("账单地址或持卡人姓名核对没通过，没有加到钱包。请在付款页核对后再试，或用「\(moveIn)」。", "The billing address or cardholder name didn't check out, so nothing was added to your wallet. Check it on the payment page and try again, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_REGION_MISMATCH", "ERROR_CODE_GUEST_REGION_FORBIDDEN":
      return T("Coinbase 在你所在的地区不能这样买，没有加到钱包。请用「\(moveIn)」。", "Coinbase can't sell this way where you are, so nothing was added to your wallet. Use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_PERMISSION_DENIED":
      return T("这项购买现在没有开通，没有加到钱包。请用「\(moveIn)」。", "This purchase isn't open right now, so nothing was added to your wallet. Use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_APPLE_PAY_NOT_SETUP":
      return T("这台设备还没设置好 Apple Pay，没有加到钱包。请先在系统里设置 Apple Pay 再试，或用「\(moveIn)」。", "Apple Pay isn't set up on this device, so nothing was added to your wallet. Set up Apple Pay, then try again, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_APPLE_PAY_NOT_SUPPORTED":
      return T("这台设备不能用 Apple Pay，没有加到钱包。请用「\(moveIn)」。", "This device can't use Apple Pay, so nothing was added to your wallet. Use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_TRANSACTION_BUY_FAILED":
      return T("Coinbase 没能完成这次购买，卡没有扣款。请稍后再试，或用「\(moveIn)」。", "Coinbase couldn't complete this purchase. Your card was not charged. Try again later, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_TRANSACTION_SEND_FAILED":
      return T("币没能发到钱包。如果扣了款，Coinbase 会退回。可以稍后再试，或用「\(moveIn)」。", "The USDC couldn't be sent to your wallet. If you were charged, Coinbase refunds it. Try again later, or use \"\(moveIn)\".")
    case "ERROR_CODE_GUEST_TRANSACTION_TRANSACTION_FAILED", "ERROR_CODE_INTERNAL", "ERROR_CODE_INIT", "ERROR_CODE_INVALID_REQUEST", "ERROR_CODE_GUEST_APPLE_PAY_MERCHANT_VALIDATION_TIMEOUT", "ERROR_CODE_GUEST_APPLE_PAY_MERCHANT_VALIDATION_FAILED", "ERROR_CODE_NETWORK_NOT_TRADEABLE", "ERROR_CODE_LIMITS_UPGRADE_BLOCKED":
      return genericWidgetText
    default: return nil
    }
  }
  /// Any pay-page error we have no code for: one calm local sentence, never Coinbase's English text. Does not claim "no money moved" because we cannot know.
  public static var genericWidgetText: String {
    T("Coinbase 付款页没有完成这次购买。如果你被扣了款，Coinbase 会退回。可以稍后再试，或用「\(moveIn)」。", "Coinbase's payment page didn't complete this purchase. If you were charged, Coinbase refunds it. Try again later, or use \"\(moveIn)\".")
  }
  static var weeklyText: String { T("超过了 Coinbase 现在给你的购买额度，钱没有动。请改小金额或等额度恢复（按滚动 7 天计算），或用「\(moveIn)」。", "Over your Coinbase buying limit right now. No money moved. Try a smaller amount or wait (rolling 7 days), or use \"\(moveIn)\".") }
  /// Shown only if the hosted purchase page could not be opened as the automatic fallback. No limit talk.
  static var guestUnavailableText: String { T("现在不能直接用 Apple Pay 买，钱没有动。请用 Coinbase 账户购买，或用「\(moveIn)」。", "Buying directly with Apple Pay isn't available right now. No money moved. Buy with your Coinbase account, or use \"\(moveIn)\".") }
  static var dailyText: String { T("你今天在 Coinbase 的购买已达上限，钱没有动。请明天再试，或用「\(moveIn)」。", "You reached your Coinbase daily buying limit. No money moved. Try again tomorrow, or use \"\(moveIn)\".") }
}
