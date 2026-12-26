import XCTest
import MudrixCore
@testable import Mudrix

final class ThreadListTests: XCTestCase {
    private func thread(_ root: String, participated: Bool, latest: Int?, rootTs: Int) -> ThreadInfo {
        ThreadInfo(rootEventId: root, sender: "@a:example.org", body: root, timestamp: rootTs, replies: 1,
                   latestTimestamp: latest, participated: participated)
    }

    private var all: [ThreadInfo] {
        [
            thread("a", participated: true, latest: 300, rootTs: 100),
            thread("b", participated: false, latest: 500, rootTs: 400),
            thread("c", participated: true, latest: nil, rootTs: 200),
        ]
    }

    func testAllShowsEveryThreadNewestFirst() {
        XCTAssertEqual(ThreadList.visible(all, .all).map(\.rootEventId), ["b", "a", "c"])
    }

    func testMyKeepsOnlyThreadsYouWroteIn() {
        XCTAssertEqual(ThreadList.visible(all, .my).map(\.rootEventId), ["a", "c"])
    }

    func testAThreadWithNoReplyYetSortsByItsRoot() {
        let sorted = ThreadList.visible([
            thread("old", participated: true, latest: nil, rootTs: 10),
            thread("new", participated: true, latest: nil, rootTs: 20),
        ], .all)
        XCTAssertEqual(sorted.map(\.rootEventId), ["new", "old"])
    }

    func testEachFilterHasItsOwnLabels() {
        XCTAssertEqual(ThreadList.titleKey(.all), "timeline.threadsAll")
        XCTAssertEqual(ThreadList.titleKey(.my), "timeline.threadsMy")
        XCTAssertEqual(ThreadList.emptyKey(.all), "timeline.threadListEmpty")
        XCTAssertEqual(ThreadList.emptyKey(.my), "timeline.threadListEmptyMy")
        XCTAssertEqual(ThreadFilter.allCases, [.all, .my])
    }
}
