// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// KIP-49 decision 265: a NEW opening built by the gateway with KIPURSE_KEY_SEAT=1 (v5.5s, Safe-administered) must pass the phone's own
/// opening check (MainnetViews: suite = KipurseSuite.forVault(vault, wallet); BatchVerify.setup; UsdcGas.split). Fixture captured from the
/// real gateway prepare on a post-move Base mainnet fork (test/kip49-keyseat/new-opening-v55s-fork.e2e.mjs). Test only; no App change.
final class KIP49V55SOpeningTests: XCTestCase {
  static func file(_ n: String) -> URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(n) }
  func dec(_ x: Any?) -> String { (x as? String) ?? (x as? NSNumber)?.stringValue ?? "" }

  func testV55SNewOpeningAcceptedByInstalledAppLogic() throws {
    let f = try XCTUnwrap((try? JSONSerialization.jsonObject(with: Data(contentsOf: Self.file("kip49-v55s-opening.json.txt")))) as? [String: Any])
    let calls = (f["calls"] as! [[String: Any]]).map { $0.compactMapValues { $0 as? String } }, ch = f["choice"] as! [String: Any]
    let owner = f["owner"] as! String, w = f["wallet"] as! String, vault = f["vault"] as! String
    let x = BatchVerify.word(Hex.decode(f["x"] as! String)!), y = BatchVerify.word(Hex.decode(f["y"] as! String)!)
    let choice = RequestVerify.Choice(single: dec(ch["single"]), daily: dec(ch["daily"]), term: dec(ch["term"]), days: ch["days"] as? Int)
    let now = Date(timeIntervalSince1970: (f["now"] as! NSNumber).doubleValue + 60)
    let su = try XCTUnwrap(KipurseSuite.forVault(vault, wallet: w), "phone recognises the v5.5s vault")
    XCTAssertEqual(su, .v55s)
    let rep = BatchVerify.setup(calls: calls, wallet: w, owner: owner, x: x, y: y, choice: choice, newWallet: true, vault: vault, suite: su, now: now)
    XCTAssertTrue(rep.ok, rep.problems.joined(separator: "; "))
    let ugs = UsdcGas.split(calls, wallet: w, vault: vault)
    XCTAssertTrue(ugs.problems.isEmpty, ugs.problems.joined(separator: "; "))
    XCTAssertEqual(ugs.vaultSeed, 150_000, "0.15 USDC fee reserve into the phone-computed v5.5s vault")
    XCTAssertGreaterThan(ugs.feeRepaid, 0, "opening fee paid in USDC in the same confirmation")
    // a wrong phone key or the V5.5 (non-Safe) suite is refused
    var other = x; other[31] ^= 1
    XCTAssertFalse(BatchVerify.setup(calls: calls, wallet: w, owner: owner, x: other, y: y, choice: choice, newWallet: true, vault: vault, suite: su, now: now).ok)
    XCTAssertFalse(BatchVerify.setup(calls: calls, wallet: w, owner: owner, x: x, y: y, choice: choice, newWallet: true, vault: vault, suite: .v55, now: now).ok)
  }
}
