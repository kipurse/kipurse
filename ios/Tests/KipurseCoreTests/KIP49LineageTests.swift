// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// decision 266 (owner t1558): [zh] across a wallet move.
final class KIP49LineageTests: XCTestCase {
  let old = "0x4494ced7f076c523b3da8e013e6706ac4d9d3ae6"
  let oldV = "0xea304e4a74abc3a4cc4ec621452c1e4896c14e27"
  let new = "0xc34a7ae3db32eab808cc5e7256c291b4a28e7539"
  let newV = "0x4c12f2c2e7d50c9420cf58e823a012b700cacd1b"
  let prev = "0xef6b64eb64a7f28215b0b97d51a2008458bf0deb"
  let merchant = "0x6c973e00000000000000000000000000000071c9"
  let owner = "0x4242b022a8296cb18b0e0b1cb9879c518170a718"

  func tr(_ tx: String, _ li: Int64, _ block: Int64, _ from: String, _ to: String, _ amt: Int64) -> ChainLedger.Transfer {
    ChainLedger.Transfer(tx: tx, t: 1_790_000_000 + block % 1000, from: from, to: to, amount: amt, block: block, li: li)
  }

  func testOldHistoryKeptLabelledAndMoveIsOneRow() {
    let ts = [
      tr("0xaa", 1, 60956411, prev, old, 7_921_551),            // earlier move into old wallet (prev not in lineage) -> deposit
      tr("0xbb", 2, 61006087, old, merchant, 200_200),          // AI payment
      tr("0xcc", 3, 62809636, old, owner, 990_002),             // withdrawal to owner
      tr("0x1b", 4, 66024376, oldV, old, 136_623),
      tr("0x1b", 5, 66024376, old, new, 6_857_974),
      tr("0x1b", 6, 66024376, new, newV, 150_000),
    ]
    let rows = LineageLedger.rows(transfers: ts, lineage: [old, new], vaults: [oldV, newV], owner: owner)
    let kinds = rows.map { ($0["kind"]?.string ?? "") }
    XCTAssertEqual(rows.filter { $0["kind"]?.string == "move" }.count, 1, "\(kinds)")
    XCTAssertEqual(rows.first { $0["kind"]?.string == "move" }?["moved"]?.atomic, 6_857_974)
    let olds = rows.filter { ($0["block"]?.atomic ?? 0) < 66024376 }
    XCTAssertEqual(olds.count, 3)
    XCTAssertTrue(olds.allSatisfy { $0["oldWallet"]?.bool == true })
    // decision 268: same formula as the server (ledger.mjs classify): a wallet -> address transfer that did not go through the fee vault is
    // "[zh]" (kind withdraw); an AI payment is one paid from the fee vault. The old expectation (payment) was the App's own wording.
    XCTAssertTrue(rows.contains { $0["tx"]?.string == "0xbb" && $0["kind"]?.string == "withdraw" && ($0["zh"]?.string ?? "").hasPrefix("转出到 ") }, "\(rows)")
    let ids = rows.map { ($0["tx"]?.string ?? "") + "|" + ($0["account"]?.string ?? "") }
    XCTAssertEqual(Set(ids).count, ids.count)
  }

  func testMergeReplacesPlainChainDepositOfMoveAndKeepsServerRows() {
    let lineageRows: [JSONValue] = [.object(["tx": .string("0x1b"), "t": .string("1790000000"), "account": .string("wallet"), "kind": .string("move"), "delta": .string("0"), "moved": .string("6857974"), "zh": .string("钱包搬家")])]
    let existing: [JSONValue] = [
      .object(["tx": .string("0x1b"), "t": .string("1790000000"), "account": .string("wallet"), "kind": .string("deposit"), "delta": .string("6707974"), "zh": .string("充值"), "src": .string("chain"), "balance": .string("6707974")]),
      .object(["tx": .string("0xdd"), "t": .string("1790000000"), "account": .string("wallet"), "kind": .string("payment"), "delta": .string("-1000"), "zh": .string("AI 付款"), "balance": .string("1")]),
    ]
    let m = LineageLedger.merge(existing: existing, lineage: lineageRows, endingBalance: 6_707_974)
    XCTAssertEqual(m.filter { $0["tx"]?.string == "0x1b" }.count, 1)
    XCTAssertEqual(m.first { $0["tx"]?.string == "0x1b" }?["kind"]?.string, "move")
    XCTAssertTrue(m.contains { $0["tx"]?.string == "0xdd" })
    let move = LedgerRow(m.first { $0["tx"]?.string == "0x1b" }!)
    XCTAssertNotNil(move)
    XCTAssertEqual(move?.moved, 6_857_974)
  }

  func testLifeLedgerFallbackFromRecords() {
    let ledger: [JSONValue] = [
      .object(["tx": .string("0xbb"), "t": .string("1790000000"), "account": .string("wallet"), "kind": .string("payment"), "delta": .string("-200200"), "zh": .string("AI 付款 0.2002 给 0x6c97…71c9"), "oldWallet": .bool(true)]),
      .object(["tx": .string("0xaa"), "t": .string("1790000001"), "account": .string("wallet"), "kind": .string("deposit"), "delta": .string("5"), "zh": .string("充值")]),
    ]
    let p = LedgerLifeRows.payments(ledger)
    XCTAssertEqual(p.count, 1)
    XCTAssertEqual(p[0]["amount"]?.atomic, 200_200)
    XCTAssertEqual(p[0]["oldWallet"]?.bool, true)
  }
}
