import XCTest
@testable import Mudrix

final class OAuthAppInfoTests: XCTestCase {
    @MainActor
    func testTheOAuthClientShowsASquareLogoOnTheSameSiteAsTheAppLink() {
        let app = MatrixSession.app
        XCTAssertEqual(app.name, "Mudrix")
        XCTAssertEqual(app.clientUri, "https://github.com/kapsikkum/mudrix")
        XCTAssertEqual(app.logoUri,
                       "https://github.com/kapsikkum/mudrix/raw/main/apps/desktop/src-tauri/icons/icon.png")
        XCTAssertEqual(URL(string: app.logoUri!)?.host, URL(string: app.clientUri)?.host)
    }
}
