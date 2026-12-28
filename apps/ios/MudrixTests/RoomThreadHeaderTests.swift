import XCTest
@testable import Mudrix

final class RoomThreadHeaderTests: XCTestCase {
    func testRoomHeaderInTheRoom() {
        XCTAssertEqual(RoomThreadHeader.mode(threadRoot: nil, openThreadId: nil), .room)
    }

    func testThreadHeaderInAThread() {
        XCTAssertEqual(RoomThreadHeader.mode(threadRoot: "$root", openThreadId: nil), .thread)
    }

    /// The push has started but the thread view has not taken over the bar yet: the parent's
    /// controls must already be gone, so the thread header is the one on screen throughout
    func testThreadHeaderFromTheMomentThePushStarts() {
        XCTAssertEqual(RoomThreadHeader.mode(threadRoot: nil, openThreadId: "$root"), .thread)
    }
}
