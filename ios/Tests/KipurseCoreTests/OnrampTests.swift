import XCTest
@testable import KipurseCore

final class OnrampTests: XCTestCase {
  let ref = "kp-0123456789abcdef01234567"
  func testStatusEveryBranch() {
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "arrived", "amount": "4.88", "txHash": "0xab"], secondsSinceReturn: 5), .arrived(amount: "4.88", txHash: "0xab"))
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "arriving", "amount": "4.88"], secondsSinceReturn: 5), .arriving(amount: "4.88"))
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "failed"], secondsSinceReturn: 5), .failed)
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "wrong_destination"], secondsSinceReturn: 5), .wrongDestination)
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "not_found"], secondsSinceReturn: 30), .checking)
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "not_found"], secondsSinceReturn: 95), .notSeen)
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "not_found", "maybeInCoinbaseAccount": true], secondsSinceReturn: 1), .notSeen)
    XCTAssertEqual(OnrampState.parse(500, nil, secondsSinceReturn: 999), .checking, "server down never claims anything")
    XCTAssertTrue(OnrampState.arrived(amount: nil, txHash: nil).isFinal); XCTAssertFalse(OnrampState.notSeen.isFinal)
  }
  func testApplePayHelpers() {
    XCTAssertNotNil(ApplePayOnramp.payURL(["url": "https://pay.coinbase.com/v2/api-onramp/apple-pay?x=1"])); XCTAssertNil(ApplePayOnramp.payURL(["url": "https://evil.example/x"])); XCTAssertNil(ApplePayOnramp.payURL(["url": "http://pay.coinbase.com/x"]))
    // t1401 A2
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "https://pay.coinbase.com/v2/api-onramp/embedded")))
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "https://www.coinbase.com/")))
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "https://coinbase.com")))
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "about:blank")))
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "about:srcdoc")))
    for bad in ["https://evil.example/x", "http://pay.coinbase.com/x", "https://coinbase.com.evil.example/x", "https://www.apple.com/", "https://apple-pay-gateway.apple.com/", "javascript:alert(1)", "about:evil", "data:text/html,x"] {
      XCTAssertFalse(ApplePayOnramp.allowsNavigation(URL(string: bad)), bad)
    }
    XCTAssertTrue(ApplePayOnramp.allowsMessageOrigin(scheme: "https", host: "pay.coinbase.com", port: 443))
    XCTAssertTrue(ApplePayOnramp.allowsMessageOrigin(scheme: "https", host: "pay.coinbase.com", port: 0))
    XCTAssertFalse(ApplePayOnramp.allowsMessageOrigin(scheme: "http", host: "pay.coinbase.com", port: 80))
    XCTAssertFalse(ApplePayOnramp.allowsMessageOrigin(scheme: "https", host: "evil.example", port: 443))
    XCTAssertFalse(ApplePayOnramp.allowsMessageOrigin(scheme: "https", host: "coinbase.com.evil.example", port: 443))
    XCTAssertFalse(ApplePayOnramp.allowsMessageOrigin(scheme: "https", host: "www.apple.com", port: 443))
    // t1402 A2: subframes may leave coinbase.com; main frame still may not
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "https://apple-pay-gateway.apple.com/x"), isMainFrame: false))
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "https://evil.example/x"), isMainFrame: false))
    XCTAssertFalse(ApplePayOnramp.allowsNavigation(URL(string: "https://apple-pay-gateway.apple.com/x"), isMainFrame: true))
    XCTAssertFalse(ApplePayOnramp.allowsNavigation(URL(string: "https://evil.example/x"), isMainFrame: true))
    XCTAssertTrue(ApplePayOnramp.allowsNavigation(URL(string: "https://pay.coinbase.com/x"), isMainFrame: true))
    XCTAssertEqual(ApplePayOnramp.event(#"{"eventName":"onramp_api.commit_success"}"#), .started)
    XCTAssertEqual(ApplePayOnramp.event(["eventName": "onramp_api.polling_success"]), .done)
    XCTAssertEqual(ApplePayOnramp.event(["eventName": "onramp_api.cancel"]), .canceled)
    XCTAssertEqual(ApplePayOnramp.event(["eventName": "onramp_api.commit_error", "data": ["errorMessage": "Card declined"]]), .error("Card declined"))
    XCTAssertNil(ApplePayOnramp.event("garbage"))
    XCTAssertEqual(OnrampState.parse(200, ["ok": true, "state": "awaiting_payment"], secondsSinceReturn: 999), .checking, "unpaid order never becomes in-Coinbase")
  }
}
