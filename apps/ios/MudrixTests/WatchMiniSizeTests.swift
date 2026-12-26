import XCTest
@testable import Mudrix

@MainActor
final class WatchMiniSizeTests: XCTestCase {
    func testWideSpaceKeepsTheFullSize() {
        XCTAssertEqual(WatchMiniPlayer.size(fitting: 400), CGSize(width: 356, height: 230))
        XCTAssertEqual(WatchMiniPlayer.size(fitting: 356), CGSize(width: 356, height: 230))
    }

    func testNarrowSpaceShrinksTheVideoAtItsAspect() {
        XCTAssertEqual(WatchMiniPlayer.size(fitting: 296), CGSize(width: 296, height: 196))
    }

    func testNoSpaceLeavesOnlyTheBar() {
        XCTAssertEqual(WatchMiniPlayer.size(fitting: -5), CGSize(width: 0, height: 30))
    }
}
