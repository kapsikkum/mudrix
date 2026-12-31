import XCTest
import MudrixCore
@testable import Mudrix

final class NotificationTextTests: XCTestCase {
    private func notification(kind: NotificationKind, senderName: String?) -> MudrixCore.Notification {
        MudrixCore.Notification(
            roomId: "!friend:x", eventId: "$e", sender: "@alice:x", senderName: senderName,
            body: "the core body", spoiler: false, encrypted: false, highlight: false,
            sound: false, isDirect: false, ts: 1_700_000_000_000, kind: kind, canPost: true)
    }

    func testFriendRequestNamesTheSenderNotTheBody() {
        let text = NotificationText.text(of: notification(kind: .friendRequest, senderName: "Alice"))
        // The localized friend-request wording ("Alice sent you a friend request"), never the body
        XCTAssertTrue(text.contains("Alice"), text)
        XCTAssertFalse(text.contains("the core body"), text)
    }

    func testFriendRequestFallsBackToTheSenderIdWithoutADisplayName() {
        let text = NotificationText.text(of: notification(kind: .friendRequest, senderName: nil))
        XCTAssertTrue(text.contains("@alice:x"), text)
        XCTAssertFalse(text.contains("the core body"), text)
    }

    func testInviteStillNamesTheSender() {
        let text = NotificationText.text(of: notification(kind: .invite, senderName: "Alice"))
        XCTAssertTrue(text.contains("Alice"), text)
        XCTAssertFalse(text.contains("the core body"), text)
    }
}
