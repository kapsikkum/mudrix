import XCTest
@testable import Mudrix

/// When the floating date shows, and when its day changes
@MainActor
final class FloatingDateTests: XCTestCase {
    private let day = Calendar.current.startOfDay(for: Date(timeIntervalSince1970: 1_800_000_000))

    func testOnlyADragShowsIt() {
        let date = FloatingDate()
        date.reached(day)
        date.scrollEnded()
        XCTAssertNil(date.shownDay)
        date.dragStarted()
        XCTAssertEqual(date.shownDay, day)
    }

    func testAnotherMessageOfTheSameDayChangesNothing() {
        let date = FloatingDate()
        date.dragStarted()
        date.reached(day)
        date.reached(day.addingTimeInterval(3600))
        XCTAssertEqual(date.shownDay, day)
        let before = day.addingTimeInterval(-60)
        date.reached(before)
        XCTAssertEqual(date.shownDay, before)
    }

    func testItLingersAfterTheScroll() async throws {
        let date = FloatingDate(linger: .milliseconds(200))
        date.reached(day)
        date.dragStarted()
        date.scrollEnded()
        XCTAssertNotNil(date.shownDay)
        try await Task.sleep(for: .milliseconds(150))
        // A scroll of the app's own ends meanwhile, which doesn't keep it longer
        date.scrollEnded()
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertNil(date.shownDay)
    }

    func testDraggingAgainKeepsIt() async throws {
        let date = FloatingDate(linger: .milliseconds(100))
        date.reached(day)
        date.dragStarted()
        date.scrollEnded()
        date.dragStarted()
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertNotNil(date.shownDay)
    }
}
