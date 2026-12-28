import MudrixCore
import XCTest
@testable import Mudrix

/// Link previews and QR approval from untrusted data: only public https destinations are opened or fetched
final class LinkPreviewSecurityTests: XCTestCase {
    private func preview(_ url: String) -> UrlPreview { UrlPreview(url: url, title: "Example") }

    func testPublicHttpsCheckNeedsNoAllowList() {
        XCTAssertTrue(IntegrationNetwork.isPublicHttpsURL("https://example.org/x"))
        XCTAssertTrue(IntegrationNetwork.isPublicHttpsURL("https://example.org:443/x"))
        XCTAssertTrue(IntegrationNetwork.isPublicHttpsURL("https://sub.example.co.uk/x?y=1"))
        XCTAssertTrue(IntegrationNetwork.isPublicHttpsURL(URL(string: "https://example.org")!))
        let bad = [
            "http://example.org/x", "intent://example.org/x", "intent:foo", "javascript:alert(1)", "tel:+123",
            "https://127.0.0.1/x", "https://192.168.0.1/x", "https://8.8.8.8/x", "https://[::1]/x",
            "https://localhost/x", "https://printer.local/x", "https://example.internal/x",
            "https://user@example.org/x", "https://user:pw@example.org/x", "https://example.org:8443/x",
            "https://example.org./x", "https://singlelabel/x",
        ]
        XCTAssertEqual(bad.filter { IntegrationNetwork.isPublicHttpsURL($0) }, [])
    }

    func testQrApprovalOnlyOpensHttpsWithAHostAndNoCredentials() {
        XCTAssertNotNil(QrApproval.safeURL("https://auth.example.org/approve?code=1"))
        XCTAssertNotNil(QrApproval.safeURL("  https://auth.example.org/approve  "))
        for url in [
            "http://auth.example.org/approve", "intent://auth.example.org/approve#Intent;scheme=https;end",
            "intent:foo", "javascript:alert(1)", "data:text/html,hi", "tel:+123", "//auth.example.org/approve",
            "https://user@auth.example.org/approve", "https://user:pw@auth.example.org/approve",
            "https:///approve", "", "not a url",
        ] {
            XCTAssertNil(QrApproval.safeURL(url), "safe wanted refused: \(url)")
        }
    }

    func testPreviewDataRejectsUnsafeDestinations() {
        let good = URL(string: "https://example.org")!
        XCTAssertNotNil(LinkPreviewData(preview("https://example.org"), url: good))
        for url in ["intent:foo", "tel:+123", "http://example.org", "https://127.0.0.1/admin",
                    "https://localhost/", "https://user:pw@example.org/", "https://example.org:8443/"] {
            XCTAssertNil(LinkPreviewData(preview(url), url: URL(string: url)!), "card wanted refused: \(url)")
            XCTAssertNil(LinkPreviewData(preview("https://example.org"), url: URL(string: url)!),
                         "card wanted refused: \(url)")
        }
    }

    func testPickDropsAttachedPreviewsWithUnsafeDestinations() {
        let good = URL(string: "https://example.org")!
        XCTAssertNil(LinkPreviewPick.pick(.all, canFetch: false, attached: [preview("intent:foo")], firstURL: good))
        XCTAssertNil(LinkPreviewPick.pick(.all, canFetch: true, attached: [preview("intent:foo")], firstURL: good))
        guard let pick = LinkPreviewPick.pick(.all, canFetch: false,
                                              attached: [preview("https://example.org")], firstURL: good),
              case .attached(_) = pick else { return XCTFail("expected an attached pick") }
    }

    func testPickOnlyFetchesPublicHttps() {
        XCTAssertNil(LinkPreviewPick.pick(.unencrypted, canFetch: true, attached: nil,
                                          firstURL: URL(string: "http://example.org")!))
        XCTAssertNil(LinkPreviewPick.pick(.unencrypted, canFetch: true, attached: nil,
                                          firstURL: URL(string: "https://127.0.0.1/")!))
        XCTAssertNil(LinkPreviewPick.pick(.unencrypted, canFetch: true, attached: nil,
                                          firstURL: URL(string: "https://user:pw@example.org/")!))
        guard let pick = LinkPreviewPick.pick(.unencrypted, canFetch: true, attached: nil,
                                              firstURL: URL(string: "https://example.org")!),
              case .fetch(_) = pick else { return XCTFail("expected a fetch pick") }
    }
}
