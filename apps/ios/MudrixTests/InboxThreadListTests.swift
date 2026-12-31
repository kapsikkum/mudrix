import XCTest
import MudrixCore
@testable import Mudrix

/// The Inbox threads tab: both first pages asked for once, All / My pick between them
final class InboxThreadListTests: XCTestCase {
    private func thread(_ root: String, participated: Bool, latest: Int?, rootTs: Int) -> ThreadInfo {
        ThreadInfo(rootEventId: root, sender: "@a:example.org", body: root, title: root, preview: "", timestamp: rootTs,
                   replies: 1, latestTimestamp: latest, participated: participated, redacted: false)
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
                    isKnocked: false, isEmpty: false, canPost: true)
    }

    private var loaded: InboxThreadList.Loaded {
        InboxThreadList.Loaded(
            all: [
                item(thread("a", participated: true, latest: 300, rootTs: 100)),
                item(thread("b", participated: false, latest: 500, rootTs: 400)),
                item(thread("c", participated: true, latest: nil, rootTs: 200)),
            ],
            my: [
                item(thread("a", participated: true, latest: 300, rootTs: 100)),
                item(thread("c", participated: true, latest: nil, rootTs: 200)),
            ])
    }

    func testAllShowsItsPageNewestFirst() {
        XCTAssertEqual(InboxThreadList.visible(loaded, mine: false).map(\.thread.rootEventId), ["b", "a", "c"])
    }

    func testMyShowsTheParticipatedPage() {
        XCTAssertEqual(InboxThreadList.visible(loaded, mine: true).map(\.thread.rootEventId), ["a", "c"])
    }

    func testMyKeepsThreadsTheAllPageMisses() {
        // A busy room: its overall first page is thirty threads the user never touched,
        // so filtering that page locally would show an empty My in a room with history.
        // The participated page still starts with their newest, older ones included, and
        // is shown as returned, as this tab showed it before the filter existed.
        let busyAll = (0..<30).map { item(thread("busy\($0)", participated: false, latest: 2000 + $0, rootTs: 2000 + $0)) }
        let pages = InboxThreadList.Loaded(
            all: busyAll,
            my: [
                item(thread("oldMine", participated: true, latest: 100, rootTs: 90)),
                item(thread("legacy", participated: false, latest: 50, rootTs: 40)),
            ])

        let mine = InboxThreadList.visible(pages, mine: true).map(\.thread.rootEventId)
        XCTAssertEqual(mine, ["oldMine", "legacy"])
        // My page threads must not leak into All, which stays a true overall first page
        XCTAssertFalse(InboxThreadList.visible(pages, mine: false).contains { $0.thread.rootEventId == "oldMine" })
    }

    func testRequestsAskForBothPagesOfEachRoom() {
        let jobs = InboxThreadList.requests(rooms: [room("!a"), room("!b")])
        XCTAssertEqual(jobs.map { $0.room.id }, ["!a", "!a", "!b", "!b"])
        XCTAssertEqual(jobs.map { $0.mine }, [false, true, false, true])
    }

    func testTheCapAppliesPerFilter() {
        let mineItems = (0..<60).map { item(thread("mine\($0)", participated: true, latest: 1000 + $0, rootTs: 1000 + $0)) }
        let allItems = mineItems + (0..<5).map { item(thread("other\($0)", participated: false, latest: 2000 + $0, rootTs: 2000 + $0)) }
        let pages = InboxThreadList.Loaded(all: allItems, my: mineItems)

        let all = InboxThreadList.visible(pages, mine: false)
        XCTAssertEqual(all.count, 50)
        XCTAssertEqual(all.first?.thread.rootEventId, "other4")
        XCTAssertEqual(all.last?.thread.rootEventId, "mine15")

        // The five newer threads the user never touched must not push their own out of My
        let mine = InboxThreadList.visible(pages, mine: true)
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
