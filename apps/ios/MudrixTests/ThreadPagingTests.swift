import XCTest
@testable import Mudrix

/// Newest-first loads ahead page by page, up to a cap
final class ThreadPagingTests: XCTestCase {
    func testActivityOrderLeavesPagingToScrolling() {
        XCTAssertFalse(ThreadPaging.wantsMore(sort: .activity, next: "c1", pages: 1, failed: false, count: 30))
    }

    func testNewestFirstLoadsAheadUpToTheCap() {
        XCTAssertTrue(ThreadPaging.wantsMore(sort: .newest, next: "c1", pages: 1, failed: false, count: 30))
        XCTAssertTrue(ThreadPaging.wantsMore(sort: .newest, next: "c9", pages: ThreadPaging.newestPageCap - 1, failed: false, count: 270))
        XCTAssertFalse(ThreadPaging.wantsMore(sort: .newest, next: "c10", pages: ThreadPaging.newestPageCap, failed: false, count: 300))
    }

    func testLoadingAheadStopsAtTheLastPageOnAFailureAndBeforeTheFirstPage() {
        XCTAssertFalse(ThreadPaging.wantsMore(sort: .newest, next: nil, pages: 3, failed: false, count: 90))
        XCTAssertFalse(ThreadPaging.wantsMore(sort: .newest, next: "c1", pages: 1, failed: true, count: 30))
        XCTAssertFalse(ThreadPaging.wantsMore(sort: .newest, next: nil, pages: 0, failed: false, count: 0))
    }

    func testAnEmptyListWithMorePagesBehindItKeepsLoading() {
        XCTAssertTrue(ThreadPaging.wantsMore(sort: .activity, next: "c1", pages: 1, failed: false, count: 0))
        XCTAssertFalse(ThreadPaging.wantsMore(sort: .activity, next: "c2", pages: 2, failed: false, count: 1))
    }
}
