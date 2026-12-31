import XCTest
import MudrixCore
@testable import Mudrix

final class MessageForwardTests: XCTestCase {
    func testSpacesInvitesAndReplacedRoomsAreLeftOut() {
        let rooms = [
            room("!a", name: "Alpha"),
            room("!space", name: "Space", isSpace: true),
            room("!invite", name: "Invite", isInvite: true),
            room("!old", name: "Old", isTombstoned: true),
        ]
        XCTAssertEqual(MessageForward.targets(rooms, query: "").map(\.id), ["!a"])
    }

    func testNewestActivityComesFirst() {
        let rooms = [
            room("!old", name: "Old", lastActivity: 100),
            room("!new", name: "New", lastActivity: 900),
            room("!never", name: "Never"),
        ]
        XCTAssertEqual(MessageForward.targets(rooms, query: "").map(\.id), ["!new", "!old", "!never"])
    }

    func testSearchMatchesNamesAndAddresses() {
        let rooms = [
            room("!a", name: "Engineering", alias: "#eng:example.org"),
            room("!b", name: "Design", alias: "#design:example.org"),
        ]
        XCTAssertEqual(MessageForward.targets(rooms, query: " eng ").map(\.id), ["!a"])
        XCTAssertEqual(MessageForward.targets(rooms, query: "#DESIGN").map(\.id), ["!b"])
        XCTAssertEqual(MessageForward.targets(rooms, query: "sign").map(\.id), ["!b"])
    }

    func testARoomTheUserCannotPostInIsListedButNotSentTo() {
        let rooms = [room("!open", name: "Open"), room("!news", name: "News", canPost: false)]
        XCTAssertEqual(MessageForward.targets(rooms, query: "").map(\.id), ["!open", "!news"])
        // Picked before the permission changed; a room missing from the list counts as allowed
        XCTAssertEqual(MessageForward.selection(["!open", "!news", "!unknown"], rooms: rooms), ["!open", "!unknown"])
    }

    private func room(_ id: String, name: String? = nil, alias: String? = nil, lastActivity: Int? = nil,
                      isSpace: Bool = false, isInvite: Bool = false, isTombstoned: Bool = false,
                      canPost: Bool = true) -> RoomSummary {
        RoomSummary(id: id, name: name, isDirect: false, isInvite: isInvite, isFavourite: false,
                    unreadMessages: 0, unreadMentions: 0, unreadThreads: 0, unreadNotifications: 0, markedUnread: false,
                    isVoice: false, isLowPriority: false, isArchived: false, isTombstoned: isTombstoned,
                    isEncrypted: false, canonicalAlias: alias, memberCount: 1, callParticipants: [],
                    inCall: false, inCallElsewhere: false, lastActivity: lastActivity, isSpace: isSpace,
                    isKnocked: false, isEmpty: false, canPost: canPost)
    }
}
