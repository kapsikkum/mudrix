import XCTest
@testable import Mudrix

@MainActor
final class RailNavigatorTests: XCTestCase {
    func testAReleasedCardGoesToTheNearerSide() {
        XCTAssertEqual(RailNavigator.target(offset: 100, velocity: 0, width: 400), .chat)
        XCTAssertEqual(RailNavigator.target(offset: 300, velocity: 0, width: 400), .list)
    }

    func testAFlickDecidesOverTheDistance() {
        XCTAssertEqual(RailNavigator.target(offset: 40, velocity: 1500, width: 400), .list)
        XCTAssertEqual(RailNavigator.target(offset: 300, velocity: -1500, width: 400), .chat)
    }

    func testTheSpringKeepsTheFingersSpeedWithinReason() {
        XCTAssertEqual(RailNavigator.springVelocity(600, distance: 300), 2)
        XCTAssertEqual(RailNavigator.springVelocity(-600, distance: 300), 0)
        XCTAssertEqual(RailNavigator.springVelocity(9000, distance: 10), 12)
        XCTAssertEqual(RailNavigator.springVelocity(600, distance: 0), 0)
    }

    func testTheCardWaitsOffScreenUntilTheRoomIsReady() {
        let nav = RailNavigator()
        XCTAssertEqual(nav.offset(width: 400), 400)
        nav.open(.room("!a"))
        XCTAssertEqual(nav.topRoute, .room("!a"))
        XCTAssertEqual(nav.offset(width: 400), 400)
        nav.roomReady()
        XCTAssertEqual(nav.panel, .chat)
        XCTAssertEqual(nav.offset(width: 400), 0)
    }

    func testDraggingStaysOnScreen() {
        let nav = RailNavigator()
        nav.open(.room("!a"))
        nav.roomReady()
        nav.dragged(to: 120)
        XCTAssertEqual(nav.offset(width: 400), 120)
        nav.dragged(to: -50)
        XCTAssertEqual(nav.offset(width: 400), 0)
        nav.dragged(to: 300)
        nav.endDrag(velocity: 0, width: 400)
        XCTAssertEqual(nav.panel, .list)
        XCTAssertEqual(nav.offset(width: 400), 400)
    }

    func testOpeningAnotherRoomDropsWhatWasPushedOverTheFirst() {
        let nav = RailNavigator()
        nav.open(.room("!a"))
        nav.path = [.chat("!a")]
        nav.open(.room("!b"))
        XCTAssertEqual(nav.path, [])
        XCTAssertEqual(nav.topRoute, .room("!b"))
    }
}
