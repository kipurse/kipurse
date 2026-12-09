// SPDX-License-Identifier: Apache-2.0
import XCTest
@testable import KipurseCore

/// KIP-49 (decision 252): the phone follows V5.5 -> v5.5s only when the old V5.5 wallet is MIGRATED OUT on chain
/// (paused on the V5.5 trust AND its spend permission revoked in the SpendPermissionManager), and the new v5.5s wallet + seat
/// pass the same checks as the V5.4 -> V5.5 move. Values = the owner's real V5.5 wallet and the predicted v5.5s wallet / seat
/// (app-vs-server-seat.json: app and server agree).
final class KIP49MoveFollowChainTests: XCTestCase {
  let owner = "0x4242b022A8296cB18B0E0b1Cb9879C518170A718"
  let v54 = "0xeF6B64EB64a7f28215b0b97d51a2008458BF0dEb"
  let v55 = "0x4494cEd7F076c523B3Da8e013E6706AC4d9D3aE6", seat55 = "0x466319B0BC5Fab2b5F0Fa85c498a606C379725f2"
  let v55s = "0xC34a7ae3db32Eab808cC5e7256c291b4a28E7539", seatS = "0xCF7A152c380063aA0FE0B850F5442CC3C6049A79"
  let vault55 = "0xEA304E4A74ABc3A4CC4EC621452c1E4896c14e27"
  let ph55 = "0xae6dcfdcea11fc3ce497d21ae6eb7b3910caa5f0aeffa214ec58898f334470ee"          // live V5.5 vault permissionHash()
  let slot55 = "0x12d42502ee84479793fc4aca1da957f0beda2c583942429eba7ecf7148191c81"        // cast index bytes32 <ph> 1
  let xh = "0x7b1581ef5b86eaabab85f3b66183c4ed96943103e1d1cca2e215d5005589b9c5"
  let yh = "0x26a7ca27eddcefa4bac75aec562dff1621390ccb5f1edd87da29a7f79da0db9f"
  var x: [UInt8] { Hex.decode(xh)! }
  var y: [UInt8] { Hex.decode(yh)! }
  let T = "0x" + String(repeating: "0", count: 63) + "1", F = "0x" + String(repeating: "0", count: 64)
  func w(_ a: String) -> String { "0x" + String(repeating: "0", count: 24) + a.lowercased().dropFirst(2) }
  var hop55: MoveFollow.Hop { MoveFollow.chain[0] }
  var hopS: MoveFollow.Hop { MoveFollow.chain[1] }

  /// Fake chain. `deployedS` = the v5.5s wallet + seat exist; `paused55` / `revoked55` = the old V5.5 wallet's end state.
  func chain(deployed55: Bool = true, deployedS: Bool = true, paused55: Bool = true, revoked55: String? = nil,
             overrides o: [String: String?] = [:]) -> (MoveFollow.Call, MoveFollow.Code, MoveFollow.Storage) {
    var m: [String: String?] = [:]
    if deployed55 {
      m[v55.lowercased() + "|" + MoveFollow.selIsOwnerAddress + MoveFollow.pad(owner)!] = T
      m[v55.lowercased() + "|" + MoveFollow.selIsOwnerAddress + MoveFollow.pad(seat55)!] = T
      m[seat55.lowercased() + "|" + MoveFollow.selWallet] = w(v55)
      m[seat55.lowercased() + "|" + MoveFollow.selX] = xh; m[seat55.lowercased() + "|" + MoveFollow.selY] = yh
      m["code|" + v55.lowercased()] = "0x6080"; m["code|" + seat55.lowercased()] = "0x6080"
    }
    if deployedS {
      m[v55s.lowercased() + "|" + MoveFollow.selIsOwnerAddress + MoveFollow.pad(owner)!] = T
      m[v55s.lowercased() + "|" + MoveFollow.selIsOwnerAddress + MoveFollow.pad(seatS)!] = T
      m[seatS.lowercased() + "|" + MoveFollow.selWallet] = w(v55s)
      m[seatS.lowercased() + "|" + MoveFollow.selX] = xh; m[seatS.lowercased() + "|" + MoveFollow.selY] = yh
      m["code|" + v55s.lowercased()] = "0x6080"; m["code|" + seatS.lowercased()] = "0x6080"
    }
    m[hop55.trust.lowercased() + "|" + MoveFollow.selPaused + MoveFollow.pad(v55)!] = paused55 ? T : F
    m[hop55.adapter.lowercased() + "|" + MoveFollow.selVaultAddress + MoveFollow.pad(v55)!] = w(vault55)
    m[vault55.lowercased() + "|" + MoveFollow.selPermissionHash] = ph55
    m["st|" + MoveFollow.spm.lowercased() + "|" + slot55] = revoked55 ?? (paused55 ? T : F)
    for (k, v) in o { m[k] = v }
    let call: MoveFollow.Call = { to, data in (m[to.lowercased() + "|" + data] ?? nil) }
    let code: MoveFollow.Code = { a in (m["code|" + a.lowercased()] ?? nil) }
    let st: MoveFollow.Storage = { a, s in (m["st|" + a.lowercased() + "|" + s.lowercased()] ?? nil) }
    return (call, code, st)
  }
  func run(_ current: String, _ c: (MoveFollow.Call, MoveFollow.Code, MoveFollow.Storage), chain: [MoveFollow.Hop] = MoveFollow.chain) async -> MoveFollow.Follow? {
    await MoveFollow.follow(current: current, owner: owner, x: x, y: y, chain: chain, call: c.0, code: c.1, storage: c.2)
  }

  func testChainAddressesAreDerivedOnThePhone() {
    XCTAssertEqual(MoveFollow.chain.map { $0.suite.name }, ["v5.5", "v5.5s"])
    XCTAssertEqual(hop55.wallet(owner: owner)?.lowercased(), v55.lowercased())
    XCTAssertEqual(hopS.wallet(owner: owner)?.lowercased(), v55s.lowercased())
    XCTAssertEqual(hopS.seat(owner: owner)?.lowercased(), seatS.lowercased())
  }
  func testRevokedSlotMatchesCastIndex() {
    XCTAssertEqual(MoveFollow.revokedSlot(permissionHash: Hex.decode(ph55)!)?.lowercased(), slot55)
  }

  // ---- V5.4 -> V5.5 stays exactly as before (no migrated-out condition on the V5.4 wallet)
  func testV54ToV55Unchanged() async {
    let f = await run(v54, chain(deployedS: false))
    XCTAssertEqual(f, MoveFollow.Follow(wallet: hop55.wallet(owner: owner)!, suite: .v55))
    let (c, k) = { let t = chain(deployedS: false); return (t.0, t.1) }()
    let old = await MoveFollow.target(current: v54, owner: owner, x: x, y: y, call: c, code: k)
    XCTAssertEqual(old?.lowercased(), f?.wallet.lowercased())
  }

  // ---- V5.5 -> v5.5s
  func testV55MigratedOutFollowsToV55S() async {
    let f = await run(v55, chain(paused55: true, revoked55: T))
    XCTAssertEqual(f?.wallet.lowercased(), v55s.lowercased()); XCTAssertEqual(f?.suite, .v55s)
  }
  func testV55PausedOnlyStays() async {
    let f = await run(v55, chain(paused55: true, revoked55: F))
    XCTAssertNil(f)   // e.g. the owner's own "stop": paused but the permission still exists -> not moved
  }
  func testV55RevokedOnlyStays() async {
    let f = await run(v55, chain(paused55: false, revoked55: T))
    XCTAssertNil(f)
  }
  func testV55MigratedOutButNewWalletNotDeployedStays() async {
    let f = await run(v55, chain(deployedS: false, paused55: true, revoked55: T))
    XCTAssertNil(f)
  }
  func testUnreadableChainNeverSwitches() async {
    let cases: [[String: String?]] = [
      [hop55.trust.lowercased() + "|" + MoveFollow.selPaused + MoveFollow.pad(v55)!: nil],
      [hop55.adapter.lowercased() + "|" + MoveFollow.selVaultAddress + MoveFollow.pad(v55)!: nil],
      [vault55.lowercased() + "|" + MoveFollow.selPermissionHash: nil],
      ["st|" + MoveFollow.spm.lowercased() + "|" + slot55: nil],
      [hop55.adapter.lowercased() + "|" + MoveFollow.selVaultAddress + MoveFollow.pad(v55)!: F],   // no vault
      [vault55.lowercased() + "|" + MoveFollow.selPermissionHash: F],                             // no permission hash
      [seatS.lowercased() + "|" + MoveFollow.selX: "0x" + String(repeating: "11", count: 32)],     // another phone's key
      [seatS.lowercased() + "|" + MoveFollow.selWallet: w(v55)],                                   // seat bound elsewhere
    ]
    for o in cases { let f = await run(v55, chain(paused55: true, revoked55: T, overrides: o)); XCTAssertNil(f, "\(o)") }
  }
  func testAlreadyOnV55SStays() async {
    let f = await run(v55s, chain(paused55: true, revoked55: T))
    XCTAssertNil(f)
  }

  // ---- generic chain: V5.4 -> V5.5 -> v5.5s in one go, and a future third hop appended to the chain
  func testV54SkipsAheadToV55SWhenV55MigratedOut() async {
    let f = await run(v54, chain(paused55: true, revoked55: T))
    XCTAssertEqual(f?.wallet.lowercased(), v55s.lowercased()); XCTAssertEqual(f?.suite, .v55s)
  }
  func testV54StopsAtV55WhenV55NotMigratedOut() async {
    let f = await run(v54, chain(paused55: false))
    XCTAssertEqual(f?.wallet.lowercased(), v55.lowercased()); XCTAssertEqual(f?.suite, .v55)
  }
  func testNeverJumpsOverAnUnconfirmedHop() async {
    // V5.5 wallet gone from chain, v5.5s present: a V5.4 phone does not jump to v5.5s
    let f = await run(v54, chain(deployed55: false, paused55: true, revoked55: T))
    XCTAssertNil(f)
  }
  func testFutureHopIsJustAppended() async {
    // a chain of three hops where the third re-uses the v5.5s addresses under another name is refused only by the suite list;
    // here: a chain [v5.5s] alone, current = v55 (predecessor) -> follows to v5.5s without a migrated-out check on v55,
    // exactly like V5.4 -> V5.5 today.
    let f = await run(v54, chain(deployedS: true), chain: [hopS])
    XCTAssertEqual(f?.wallet.lowercased(), v55s.lowercased())
  }
}
