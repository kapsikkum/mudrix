import XCTest
import MudrixCore
@testable import Mudrix

final class LastChatTests: XCTestCase {
    // From JSON, so a new field on RoomSummary doesn't need a change here
    private func room(_ id: String, archived: Bool = false) throws -> RoomSummary {
        try JSONDecoder().decode(RoomSummary.self, from: Data("""
        {"id": "\(id)", "isDirect": false, "isInvite": false, "isFavourite": false,
         "unreadMessages": 0, "unreadMentions": 0, "unreadThreads": 0, "unreadNotifications": 0,
         "markedUnread": false, "isVoice": false, "isLowPriority": false, "isArchived": \(archived),
         "isTombstoned": false, "isEncrypted": false, "memberCount": 2, "callParticipants": [],
         "inCall": false, "inCallElsewhere": false, "isSpace": false, "isKnocked": false,
         "isEmpty": false, "canPost": true}
        """.utf8))
    }

    private func shown(_ path: [Route]) -> String? {
        LastChat.shown(path) { $0 == "voice" }
    }

    func testTheOpenChatIsTheOneToComeBackTo() {
        XCTAssertEqual(shown([.room("a")]), "a")
        XCTAssertEqual(shown([.space("s"), .room("a")]), "a")
        XCTAssertEqual(shown([.room("a"), .chat("b")]), "b")
    }

    func testAListOrAVoiceRoomsCallPageIsNotAChat() {
        XCTAssertNil(shown([]))
        XCTAssertNil(shown([.space("s")]))
        XCTAssertNil(shown([.room("voice")]))
        XCTAssertEqual(shown([.room("voice"), .chat("voice")]), "voice")
    }

    func testARoomThatWasLeftOrArchivedIsSkipped() throws {
        let joined = try [room("a"), room("old", archived: true)]
        XCTAssertEqual(LastChat.toOpen("a", joined: joined), "a")
        XCTAssertNil(LastChat.toOpen("old", joined: joined))
        XCTAssertNil(LastChat.toOpen("left", joined: joined))
        XCTAssertNil(LastChat.toOpen(nil, joined: joined))
    }
}
