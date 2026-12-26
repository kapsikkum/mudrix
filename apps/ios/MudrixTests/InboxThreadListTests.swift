import XCTest
import MudrixCore
@testable import Mudrix

/// The Inbox threads tab: every thread asked for once, All / My applied here
final class InboxThreadListTests: XCTestCase {
    private func thread(_ root: String, participated: Bool, latest: Int?, rootTs: Int) -> ThreadInfo {
        ThreadInfo(rootEventId: root, sender: "@a:example.org", body: root, timestamp: rootTs,
                   replies: 1, latestTimestamp: latest, participated: participated)
    }

    private func item(_ thread: ThreadInfo) -> InboxThread {
        InboxThread(room: room("!room"), thread: thread)
    }

    private func room(_ id: String, lastActivity: Int? = nil, isSpace: Bool = false) -> RoomSummary {
        RoomSummary(id: id, name: id, isDirect: false, isInvite: false, isFavourite: false,
                    unreadMessages: 0, unreadMentions: 0, unreadThreads: 0, unreadNotifications: 0, markedUnread: false,
                    isVoice: false, isLowPriority: false, isArchived: false, isTombstoned: false,
                    isEncrypted: false, memberCount: 1, callParticipants: [], inCall: false,
                    inCallElsewhere: false, lastActivity: lastActivity, isSpace: isSpace,
                    isKnocked: false, isEmpty: false)
    }

    private var threads: [InboxThread] {
        [
            item(thread("a", participated: true, latest: 300, rootTs: 100)),
            item(thread("b", participated: false, latest: 500, rootTs: 400)),
            item(thread("c", participated: true, latest: nil, rootTs: 200)),
        ]
    }

    func testAllShowsEveryThreadNewestFirst() {
        XCTAssertEqual(InboxThreadList.visible(threads, mine: false).map(\.thread.rootEventId), ["b", "a", "c"])
    }

    func testMyKeepsOnlyThreadsYouTookPartIn() {
        XCTAssertEqual(InboxThreadList.visible(threads, mine: true).map(\.thread.rootEventId), ["a", "c"])
    }

    func testTheCapAppliesPerFilterNotBeforeIt() {
        var items = (0..<60).map { item(thread("mine\($0)", participated: true, latest: 1000 + $0, rootTs: 1000 + $0)) }
        items += (0..<5).map { item(thread("other\($0)", participated: false, latest: 2000 + $0, rootTs: 2000 + $0)) }

        let all = InboxThreadList.visible(items, mine: false)
        XCTAssertEqual(all.count, 50)
        XCTAssertEqual(all.first?.thread.rootEventId, "other4")
        XCTAssertEqual(all.last?.thread.rootEventId, "mine15")

        // The five newer threads the user never touched must not push their own out of My
        let mine = InboxThreadList.visible(items, mine: true)
        XCTAssertEqual(mine.count, 50)
        XCTAssertEqual(mine.first?.thread.rootEventId, "mine59")
        XCTAssertEqual(mine.last?.thread.rootEventId, "mine10")
        XCTAssertTrue(mine.contains { $0.thread.rootEventId == "mine14" })
    }

    func testRoomsAreTheBusiestPlusUnreadThreadRooms() {
        var rooms = [room("!space", lastActivity: 9999, isSpace: true)]
        rooms += (0..<30).map { room("!r\($0)", lastActivity: 3000 - $0) }

        let asked = InboxThreadList.rooms(rooms, threadRoomIds: ["!space", "!r0", "!r29"])
        XCTAssertEqual(asked.map(\.id), (0..<25).map { "!r\($0)" } + ["!r29"])
        XCTAssertEqual(Set(asked.map(\.id)).count, asked.count)
    }

    func testEachFilterHasItsOwnEmptyText() {
        XCTAssertEqual(InboxThreadList.emptyKey(mine: false), "timeline.threadListEmpty")
        XCTAssertEqual(InboxThreadList.emptyKey(mine: true), "timeline.threadListEmptyMy")
    }
}
