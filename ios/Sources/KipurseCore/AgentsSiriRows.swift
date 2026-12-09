// SPDX-License-Identifier: Apache-2.0
import Foundation

/// t1429 (decision 203): AI [zh] must show at most one Siri row.
/// The server may include a synthetic `siri` record (and sometimes a leftover `oauth-siri` row named "Siri").
/// Those must not also appear in the unknown-agent "extra" list; the dedicated Siri row is driven by the server record.
public enum AgentsSiriRows {
  public static func isSiriAgent(id: String?, kind: String?) -> Bool {
    let idl = (id ?? "").lowercased(), kindl = (kind ?? "").lowercased()
    return idl == "siri" || kindl == "siri" || idl == "oauth-siri"
  }

  /// Unknown (non-card, non-Muse) agents, with every Siri record removed so it cannot be listed twice.
  public static func extraAgents<T>(_ others: [T], isKnown: (T) -> Bool, id: (T) -> String?, kind: (T) -> String?) -> [T] {
    others.filter { !isKnown($0) && !isSiriAgent(id: id($0), kind: kind($0)) }
  }

  /// Where the single Siri row belongs. `siriOn` is not used here (it only styles the connect button).
  public static func siriPlacement(serverConnected: Bool) -> SiriPlacement {
    serverConnected ? .connected : .connect
  }

  public enum SiriPlacement: Equatable { case connected, connect }

  public static func serverSiriConnected(id: String?, kind: String?, connected: Bool, revoked: Bool) -> Bool {
    !revoked && connected && isSiriAgent(id: id, kind: kind) && (id ?? "").lowercased() != "oauth-siri"
  }
}
