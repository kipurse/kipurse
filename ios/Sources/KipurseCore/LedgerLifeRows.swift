// SPDX-License-Identifier: Apache-2.0
import Foundation

/// decision 266 (owner t1559): [zh] (chain ledger rows, kind payment), used when the server's AI payment list
/// is not on this phone. Shape = the server `purchases` row shape, so the same Tx / row views render them.
public enum LedgerLifeRows {
  public static func payments(_ ledger: [JSONValue]) -> [JSONValue] {
    ledger.compactMap { r -> JSONValue? in
      guard (r["account"]?.string ?? "wallet") == "wallet", r["kind"]?.string == "payment",
            let d = r["delta"]?.atomic, d < 0, let tx = r["tx"]?.string else { return nil }
      let paid = r["detail"]?["paid"]?.atomic ?? -d
      var o: [String: JSONValue] = ["purchaseKey": .string("chain:" + tx.lowercased()), "state": .string("paid"), "amount": .string(String(paid)),
                                    "agent": .string("AI"), "txHash": .string(tx)]
      if let t = r["t"]?.atomic { o["createdAt"] = .string(String(t)) }
      if let m = r["zh"]?.string, let rgx = try? NSRegularExpression(pattern: "给 (\\S+)$"),
         let hit = rgx.firstMatch(in: m, range: NSRange(m.startIndex..., in: m)), let rr = Range(hit.range(at: 1), in: m) { o["payee"] = .string(String(m[rr])) }
      if let ow = r["oldWallet"]?.bool, ow { o["oldWallet"] = .bool(true) }
      return .object(o)
    }.sorted { ($0["createdAt"]?.atomic ?? 0) > ($1["createdAt"]?.atomic ?? 0) }
  }
}
