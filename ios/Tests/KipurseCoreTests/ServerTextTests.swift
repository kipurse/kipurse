import XCTest
@testable import KipurseCore

final class ServerTextTests: XCTestCase {
  override func tearDown() { Loc.override = nil }
  func testKnownCodesFollowLanguage() {
    Loc.override = "zh"; XCTAssertEqual(ServerText.text(code: "not_owner"), "这个确认不是来自钱包主人的账户，什么都没改。")
    Loc.override = "en"; XCTAssertEqual(ServerText.text(code: "not_owner"), "That signature isn't from this wallet's owner. Nothing changed.")
  }
  func testNoMixedLanguageAndNoRawDetail() {
    for lang in ["zh", "en"] { Loc.override = lang
      for (c, _) in ServerText.map {
        let t = ServerText.text(code: c)
        let cjk = t.range(of: #"\p{Han}"#, options: .regularExpression) != nil
        XCTAssertEqual(cjk, lang == "zh", "\(lang) \(c): \(t)")
      }
      let u = ServerText.text(code: "signature is not from the wallet owner", status: 401)
      XCTAssertFalse(u.contains("signature is not"), "raw server text never shown")
      XCTAssertEqual(u.range(of: #"\p{Han}"#, options: .regularExpression) != nil, lang == "zh")
    }
  }
  func testUnknownCodeKeepsShortReference() {
    Loc.override = "en"; XCTAssertTrue(ServerText.text(code: "weird_code", status: 500).hasSuffix(" (weird_code)"))
    Loc.override = "zh"; XCTAssertTrue(ServerText.text(code: nil, status: 503).hasSuffix("（503）"))
  }

  func testLocalizedMessagePreferred() {
    Loc.override = "zh"
    let j: [String: Any] = ["ok": false, "error": "bad_email", "message": "沙盒评审请使用 @sandbox.test 邮箱。"]
    XCTAssertEqual(ServerText.error(j, status: 400).localizedDescription, "沙盒评审请使用 @sandbox.test 邮箱。")
    Loc.override = "en"
    let msg = "This is the sandbox review server. It cannot open a mainnet wallet or move real funds. Use email sign-in (@sandbox.test) for review."
    let e: [String: Any] = ["ok": false, "error": "sandbox_no_mainnet", "message": msg]
    XCTAssertEqual(ServerText.error(e, status: 403).localizedDescription, msg)
  }

  func testEmptyMessageFallsBackToCode() {
    Loc.override = "zh"
    let j: [String: Any] = ["ok": false, "error": "rate_limited", "message": "  "]
    XCTAssertEqual(ServerText.error(j, status: 429).localizedDescription, "操作太频繁了，请等一分钟再试。")
  }

  func testHttpFailureNonJSONIsGenericConnect() {
    Loc.override = "zh"
    let html = Data("<html>nope</html>".utf8)
    XCTAssertEqual(ServerText.httpFailure(data: html, status: 502).localizedDescription, "暂时连不上，请稍后再试。")
    Loc.override = "en"
    XCTAssertEqual(ServerText.connectFailure().localizedDescription, "Can't connect right now. Please try again.")
    let json = try! JSONSerialization.data(withJSONObject: ["error": "bad_code", "message": "Wrong code. The sandbox code is 000000."])
    XCTAssertEqual(ServerText.httpFailure(data: json, status: 400).localizedDescription, "Wrong code. The sandbox code is 000000.")
  }

  func testTransportFailureRecognizesConnectFailureAndURLError() {
    Loc.override = "zh"
    let wrapped = ServerText.connectFailure(status: 0)
    XCTAssertTrue(ServerText.isConnectFailure(wrapped))
    XCTAssertTrue(ServerText.isTransportFailure(wrapped))
    XCTAssertEqual(wrapped.localizedDescription, "暂时连不上，请稍后再试。")
    XCTAssertTrue(ServerText.isTransportFailure(URLError(.timedOut)))
    XCTAssertTrue(ServerText.isTransportFailure(URLError(.notConnectedToInternet)))
    XCTAssertFalse(ServerText.isTransportFailure(URLError(.cancelled)))
    let http = ServerText.error(["error": "bad_email", "message": "沙盒评审请使用 @sandbox.test 邮箱。"], status: 400)
    XCTAssertFalse(ServerText.isConnectFailure(http))
    XCTAssertFalse(ServerText.isTransportFailure(http))
  }

  /// t1507 (Claude L-2): cancels never look like "can't connect"; a non-JSON 4xx is the server answering (no banner); no answer / non-JSON 5xx still is.
  func testT1507CancelAndHTTPStatusAreNotTransport() {
    Loc.override = "zh"
    XCTAssertTrue(ServerText.isCancel(URLError(.cancelled)))
    XCTAssertTrue(ServerText.isCancel(CancellationError()))
    let wrappedCancel = ServerText.connectFailure(underlying: URLError(.cancelled))
    XCTAssertTrue(ServerText.isCancel(wrappedCancel))
    XCTAssertFalse(ServerText.isTransportFailure(wrappedCancel))
    let wrappedTimeout = ServerText.connectFailure(underlying: URLError(.timedOut))
    XCTAssertFalse(ServerText.isCancel(wrappedTimeout))
    XCTAssertTrue(ServerText.isTransportFailure(wrappedTimeout))
    XCTAssertEqual((wrappedTimeout.userInfo[NSUnderlyingErrorKey] as? NSError)?.code, NSURLErrorTimedOut)
    let html = Data("<html>nope</html>".utf8)
    XCTAssertFalse(ServerText.isTransportFailure(ServerText.httpFailure(data: html, status: 403)))
    XCTAssertFalse(ServerText.isTransportFailure(ServerText.httpFailure(data: html, status: 404)))
    XCTAssertTrue(ServerText.isTransportFailure(ServerText.httpFailure(data: html, status: 502)))
    XCTAssertTrue(ServerText.isTransportFailure(ServerText.httpFailure(data: html, status: 530)))
    XCTAssertEqual(ServerText.httpFailure(data: html, status: 404).localizedDescription, "暂时连不上，请稍后再试。")
    XCTAssertFalse(ServerText.isCancel(ServerText.connectFailure()))
  }
}
