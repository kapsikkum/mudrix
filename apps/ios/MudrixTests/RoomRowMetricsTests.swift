import XCTest
@testable import Mudrix

/// The chat list row's standard height at each density (#416), matching Android's `RoomRowMetricsTest`
final class RoomRowMetricsTests: XCTestCase {
    func testTheDefaultRowIs56ptBeforeTheInterRowGap() {
        XCTAssertEqual(RoomRowMetrics.avatarSize(.default), 44)
        XCTAssertEqual(RoomRowMetrics.rowPadding(.default), 6)
        XCTAssertEqual(RoomRowMetrics.minHeight(.default), 56)
    }

    func testEveryDensityKeepsItsAvatarPlusPaddingHeight() {
        XCTAssertEqual(RoomRowMetrics.minHeight(.compact), 44)
        XCTAssertEqual(RoomRowMetrics.minHeight(.spacious), 76)
        for density in Density.allCases {
            XCTAssertEqual(RoomRowMetrics.minHeight(density),
                           RoomRowMetrics.avatarSize(density) + RoomRowMetrics.rowPadding(density) * 2)
            // Never below a comfortable tap target, at any density
            XCTAssertGreaterThanOrEqual(RoomRowMetrics.minHeight(density), 44)
        }
    }

    func testDenserRowsAreShorter() {
        XCTAssertLessThan(RoomRowMetrics.minHeight(.compact), RoomRowMetrics.minHeight(.default))
        XCTAssertLessThan(RoomRowMetrics.minHeight(.default), RoomRowMetrics.minHeight(.spacious))
    }
}
