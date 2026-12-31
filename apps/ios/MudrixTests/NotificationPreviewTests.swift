import XCTest
@testable import Mudrix

final class NotificationPreviewTests: XCTestCase {
    private let strings = NotificationPreview.Strings(title: "Mudrix", newMessage: "New message",
                                                      hidden: "New message")
    private let rooms = ["!r:x": NotificationPreview.Room(name: "Design", isDirect: false),
                         "!dm:y": NotificationPreview.Room(name: "Alice", isDirect: true),
                         "!news:x": NotificationPreview.Room(name: "News", isDirect: false, canPost: false)]

    func testPayloadCarriesTheAccountAndTheIds() {
        let payload = PushPayload.parse(["room_id": "!r:x", "event_id": "$e", "user_id": "@me:x"])
        XCTAssertEqual(payload, PushPayload(roomId: "!r:x", eventId: "$e", unread: nil, userId: "@me:x"))
    }

    func testFallbackUsesTheRoomName() {
        let preview = NotificationPreviewBuilder.fallback(
            payload: PushPayload(roomId: "!r:x", eventId: "$e"),
            alertTitle: "Mudrix", alertBody: "New message", rooms: rooms, strings: strings)
        XCTAssertEqual(preview.title, "Design")
        XCTAssertEqual(preview.body, "New message")
        XCTAssertEqual(preview.threadIdentifier, "!r:x")
        XCTAssertEqual(preview.categoryIdentifier, "message")
        XCTAssertEqual(preview.userInfo["roomId"], "!r:x")
        XCTAssertEqual(preview.userInfo["room_id"], "!r:x")
        XCTAssertEqual(preview.userInfo["eventId"], "$e")
        XCTAssertEqual(preview.userInfo["event_id"], "$e")
        XCTAssertEqual(preview.userInfo["priority"], "0")
    }

    func testFallbackKeepsTheGatewayTextForAnUnknownRoom() {
        let preview = NotificationPreviewBuilder.fallback(
            payload: PushPayload(roomId: "!new:z", eventId: "$e"),
            alertTitle: "Mudrix", alertBody: "New message", rooms: rooms, strings: strings)
        XCTAssertEqual(preview.title, "Mudrix")
        XCTAssertEqual(preview.body, "New message")
    }

    func testFallbackWithoutAnyTextUsesTheLocalizedOnes() {
        let preview = NotificationPreviewBuilder.fallback(
            payload: nil, alertTitle: " ", alertBody: "", rooms: [:], strings: strings)
        XCTAssertEqual(preview.title, "Mudrix")
        XCTAssertEqual(preview.body, "New message")
        XCTAssertNil(preview.roomId)
        XCTAssertNil(preview.threadIdentifier)
    }

    func testHiddenContentKeepsTheGatewayTextOut() {
        let preview = NotificationPreviewBuilder.fallback(
            payload: PushPayload(roomId: "!r:x", eventId: "$e"), alertTitle: "Mudrix",
            alertBody: "Alice: the secret", rooms: rooms, hideContent: true, strings: strings)
        XCTAssertEqual(preview.title, "Design")
        XCTAssertEqual(preview.body, "New message")
    }

    func testDirectRoomIsPrioritised() {
        let preview = NotificationPreviewBuilder.fallback(
            payload: PushPayload(roomId: "!dm:y", eventId: "$e"), alertTitle: nil, alertBody: nil,
            rooms: rooms, strings: strings)
        XCTAssertTrue(preview.priority)
        XCTAssertEqual(preview.userInfo["priority"], "1")
        XCTAssertEqual(preview.title, "Alice")
    }

    func testMessageShowsTheRoomAndTheSender() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: "@me:x", sender: "@alice:x", senderName: "Alice",
            roomName: "Design", body: "Hello", isDirect: false, highlight: false, strings: strings)
        XCTAssertEqual(preview.title, "Design")
        XCTAssertEqual(preview.body, "Alice: Hello")
        XCTAssertEqual(preview.threadIdentifier, "!r:x")
        XCTAssertFalse(preview.priority)
        XCTAssertEqual(preview.userId, "@me:x")
    }

    func testMessageInADirectChatShowsTheSenderAsTheTitle() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!dm:y", eventId: "$e", userId: nil, sender: "@alice:x", senderName: "Alice",
            roomName: nil, body: "Hello", isDirect: true, highlight: false, strings: strings)
        XCTAssertEqual(preview.title, "Alice")
        XCTAssertEqual(preview.body, "Hello")
        XCTAssertTrue(preview.priority)
    }

    func testMessageWithoutTextOrWithHiddenContentFallsBack() {
        let spoiler = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: nil,
            roomName: "Design", body: "", isDirect: false, highlight: true, strings: strings)
        XCTAssertEqual(spoiler.body, "New message")
        XCTAssertEqual(spoiler.title, "Design")
        XCTAssertTrue(spoiler.priority)

        let hidden = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: nil,
            roomName: "Design", body: "Hello", isDirect: false, highlight: false,
            hideContent: true, strings: strings)
        XCTAssertEqual(hidden.body, "New message")
    }

    func testInviteGoesWithoutTheSendersName() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: "Alice",
            roomName: "Design", body: "Alice invited you", isDirect: false, highlight: false,
            isInvite: true, strings: strings)
        XCTAssertEqual(preview.title, "Design")
        XCTAssertEqual(preview.body, "Alice invited you")
    }

    func testFriendRequestGoesWithoutTheSendersNameAndCarriesNoMessageActions() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!friend:x", eventId: "$e", userId: "@me:x", sender: "@alice:x", senderName: "Alice",
            roomName: "Design", body: "Alice sent you a friend request", isDirect: false, highlight: false,
            isFriendRequest: true, strings: strings)
        // Titled by the sender, not the hidden room; the text already names her, so no prefix
        XCTAssertEqual(preview.title, "Alice")
        XCTAssertEqual(preview.body, "Alice sent you a friend request")
        // No reply/mark-read category, unlike an ordinary message's
        XCTAssertNil(preview.categoryIdentifier)
        // A tap routes to the sender's profile, carrying her id with the room's
        XCTAssertTrue(preview.isFriendRequest)
        XCTAssertEqual(preview.friendRequestSender, "@alice:x")
        XCTAssertEqual(preview.userInfo["friendRequest"], "1")
        XCTAssertEqual(preview.userInfo["friendRequestSender"], "@alice:x")
        XCTAssertNil(preview.userInfo["invite"])
    }

    func testFriendRequestWithoutADisplayNameFallsBackToTheSenderId() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!friend:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: nil,
            roomName: "Design", body: "sent you a friend request", isDirect: false, highlight: false,
            isFriendRequest: true, strings: strings)
        XCTAssertEqual(preview.title, "@alice:x")
        XCTAssertEqual(preview.userInfo["friendRequestSender"], "@alice:x")
    }

    func testInviteCarriesNoMessageActionsEither() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: "Alice",
            roomName: "Design", body: "Alice invited you", isDirect: false, highlight: false,
            isInvite: true, strings: strings)
        XCTAssertNil(preview.categoryIdentifier)
        XCTAssertEqual(preview.userInfo["invite"], "1")
    }

    func testOrdinaryMessageKeepsTheReplyAndMarkReadCategory() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: "Alice",
            roomName: "Design", body: "Hello", isDirect: false, highlight: false, strings: strings)
        XCTAssertEqual(preview.categoryIdentifier, "message")
        XCTAssertNil(preview.userInfo["friendRequest"])
        XCTAssertNil(preview.userInfo["invite"])
    }

    func testARoomTheUserCannotPostInKeepsOnlyMarkRead() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!news:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: "Alice",
            roomName: "News", body: "Hello", isDirect: false, highlight: false, canPost: false, strings: strings)
        XCTAssertEqual(preview.categoryIdentifier, "messageReadOnly")
        let fallback = NotificationPreviewBuilder.fallback(
            payload: PushPayload(roomId: "!news:x", eventId: "$e"), alertTitle: nil, alertBody: nil,
            rooms: rooms, strings: strings)
        XCTAssertEqual(fallback.categoryIdentifier, "messageReadOnly")
    }

    func testSenderWithoutADisplayNameIsTheUserId() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!dm:y", eventId: "$e", userId: nil, sender: "@alice:x", senderName: "",
            roomName: nil, body: "Hello", isDirect: true, highlight: false, strings: strings)
        XCTAssertEqual(preview.title, "@alice:x")
    }

    func testThreadReplyCarriesItsThreadForTheTap() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: nil, sender: "@alice:x", senderName: "Alice",
            roomName: "Design", body: "Hello", isDirect: false, highlight: false, threadId: "$root",
            strings: strings)
        XCTAssertEqual(preview.userInfo["threadId"], "$root")
        XCTAssertEqual(preview.threadIdentifier, "!r:x")
    }

    func testMessageCarriesItsSendTimeForClearingOnceRead() {
        let preview = NotificationPreviewBuilder.message(
            roomId: "!r:x", eventId: "$e", userId: "@me:x", sender: "@alice:x", senderName: "Alice",
            roomName: "Design", body: "Hello", isDirect: false, highlight: false,
            ts: 1_700_000_000_000, strings: strings)
        XCTAssertEqual(preview.ts, 1_700_000_000_000)
        XCTAssertEqual(preview.userInfo["ts"], "1700000000000")
    }

    func testFallbackHasNoSendTime() {
        let preview = NotificationPreviewBuilder.fallback(
            payload: PushPayload(roomId: "!r:x", eventId: "$e"),
            alertTitle: "Mudrix", alertBody: "New message", rooms: rooms, strings: strings)
        XCTAssertNil(preview.ts)
        XCTAssertNil(preview.userInfo["ts"])
    }
}
