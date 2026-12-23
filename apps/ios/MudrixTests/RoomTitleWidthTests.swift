import XCTest
@testable import Mudrix

@MainActor
final class RoomTitleWidthTests: XCTestCase {
    func testTheTitleAndTheButtonsFitTheBar() {
        for bar in [375, 390, 402, 440] as [CGFloat] {
            let title = RoomTitle.maxWidth(barWidth: bar, buttons: 3, buttonWidth: 52)
            XCTAssertLessThanOrEqual(title + WZ.Size.touchTarget + 52 * 3 + WZ.Space.space6 * 2, bar)
            XCTAssertGreaterThanOrEqual(title, 120)
        }
    }

    func testAWideBarStopsAtTheSidebarWidth() {
        XCTAssertEqual(RoomTitle.maxWidth(barWidth: 1024, buttons: 3, buttonWidth: 52), WZ.Size.sidebar)
    }

    func testAnUnmeasuredBarStillLeavesRoomForAName() {
        XCTAssertGreaterThanOrEqual(RoomTitle.maxWidth(barWidth: 0, buttons: 3), WZ.Size.touchTarget * 2)
    }
}
