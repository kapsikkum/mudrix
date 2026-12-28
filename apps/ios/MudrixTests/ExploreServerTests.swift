import XCTest
@testable import Mudrix

/// Explore's server validation and slow-load rule (#408), matching Android's `ExploreServerTest`
final class ExploreServerTests: XCTestCase {
    func testAServerAsTypedIsReducedToItsName() {
        XCTAssertEqual(ExploreServer.normalize("matrix.org"), "matrix.org")
        XCTAssertEqual(ExploreServer.normalize(" https://Matrix.ORG "), "matrix.org")
        XCTAssertEqual(ExploreServer.normalize("https://Example.org:8448/path"), "example.org:8448")
        XCTAssertEqual(ExploreServer.normalize("http://10.0.2.2:6167"), "10.0.2.2:6167")
        XCTAssertEqual(ExploreServer.normalize("localhost"), "localhost")
        XCTAssertEqual(ExploreServer.normalize("[::1]:8448"), "[::1]:8448")
    }

    func testAnythingElseIsNotAServer() {
        for bad in ["", "   ", "matrix", "matrix.", "matrix.o", "127.0.0", "300.1.1.1",
                    "ftp://example.org", "exa mple.org", "user@example.org", "example.org:70000",
                    "example.org:0", "example.org:", "-bad.example.org", "bad-.example.org",
                    "example..org", "exam_ple.org", "::1"] {
            XCTAssertNil(ExploreServer.normalize(bad), bad)
        }
    }

    func testAWaitOnlyCountsAsLongWhenItHasProducedNothing() {
        XCTAssertFalse(ExploreServer.isTakingLong(loading: false, hasRooms: false, elapsedMs: 60_000))
        XCTAssertFalse(ExploreServer.isTakingLong(loading: true, hasRooms: true, elapsedMs: 60_000))
        XCTAssertFalse(ExploreServer.isTakingLong(loading: true, hasRooms: false, elapsedMs: 1_000))
        XCTAssertTrue(ExploreServer.isTakingLong(loading: true, hasRooms: false, elapsedMs: ExploreServer.takingLongMs))
        XCTAssertTrue(ExploreServer.isTakingLong(loading: true, hasRooms: false, elapsedMs: 60_000))
    }
}
