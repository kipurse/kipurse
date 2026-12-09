// SPDX-License-Identifier: Apache-2.0
import UIKit

/// t1534 (decision 250): the only way the Apple Pay sheet leaves the app is the iOS Settings page of THIS app, and only when Face ID is off for it (LAError -6).
/// Kept out of ApplePayTopUp.swift on purpose: that file is guarded to contain no outside-URL opening (T1384ApplePayDirectTests).
enum SystemSettings {
  @MainActor static func openThisApp() {
    if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
  }
}
