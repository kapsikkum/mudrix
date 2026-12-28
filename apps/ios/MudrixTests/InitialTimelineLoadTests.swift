import XCTest
@testable import Mudrix

final class InitialTimelineLoadTests: XCTestCase {
    func testSlowOnlyWhileStillWaitingForAnything() {
        XCTAssertEqual(InitialTimelineLoad.slowIfStillWaiting(current: .loading, hasItems: false, reachedStart: false), .slow)
        XCTAssertEqual(InitialTimelineLoad.slowIfStillWaiting(current: .loading, hasItems: true, reachedStart: false), .loading)
        XCTAssertEqual(InitialTimelineLoad.slowIfStillWaiting(current: .loading, hasItems: false, reachedStart: true), .loading)
        XCTAssertEqual(InitialTimelineLoad.slowIfStillWaiting(current: .ready, hasItems: false, reachedStart: false), .ready)
        XCTAssertEqual(InitialTimelineLoad.slowIfStillWaiting(current: .failed("x"), hasItems: false, reachedStart: false), .failed("x"))
    }

    func testAnyDeliveryOrTheStartMakesItReady() {
        XCTAssertEqual(InitialTimelineLoad.readyIfDelivered(current: .loading, hasItems: true, reachedStart: false), .ready)
        XCTAssertEqual(InitialTimelineLoad.readyIfDelivered(current: .slow, hasItems: true, reachedStart: false), .ready)
        XCTAssertEqual(InitialTimelineLoad.readyIfDelivered(current: .slow, hasItems: false, reachedStart: true), .ready)
        XCTAssertEqual(InitialTimelineLoad.readyIfDelivered(current: .slow, hasItems: false, reachedStart: false), .slow)
        XCTAssertEqual(InitialTimelineLoad.readyIfDelivered(current: .failed("x"), hasItems: true, reachedStart: true), .failed("x"))
    }

    func testRetryOnlyAfterFailure() {
        XCTAssertTrue(InitialTimelineLoad.failed("x").canRetry)
        XCTAssertFalse(InitialTimelineLoad.loading.canRetry)
        XCTAssertFalse(InitialTimelineLoad.slow.canRetry)
        XCTAssertFalse(InitialTimelineLoad.ready.canRetry)
        XCTAssertEqual(InitialTimelineLoad.retrying(current: .failed("x")), .loading)
        XCTAssertNil(InitialTimelineLoad.retrying(current: .loading))
        XCTAssertNil(InitialTimelineLoad.retrying(current: .slow))
        XCTAssertNil(InitialTimelineLoad.retrying(current: .ready))
    }
}
