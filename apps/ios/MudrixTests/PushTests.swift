import XCTest
@testable import Mudrix

final class PushTests: XCTestCase {
    func testModeDefaultsToKeepAlive() {
        XCTAssertEqual(PushMode.parse(nil), .keepalive)
        XCTAssertEqual(PushMode.parse(""), .keepalive)
        XCTAssertEqual(PushMode.parse("nonsense"), .keepalive)
    }

    func testModeReadsItsName() {
        XCTAssertEqual(PushMode.parse("apns"), .apns)
        XCTAssertEqual(PushMode.parse(" APNS "), .apns)
        XCTAssertEqual(PushMode.parse("keepalive"), .keepalive)
    }

    func testPayloadAtTheTopLevel() {
        let payload = PushPayload.parse(["room_id": "!r:x", "event_id": "$e", "unread": "3"])
        XCTAssertEqual(payload, PushPayload(roomId: "!r:x", eventId: "$e", unread: 3))
    }

    func testPayloadInsideNotification() {
        let payload = PushPayload.parse(["notification": ["room_id": "!r:x", "event_id": "$e", "counts": ["unread": 0]]])
        XCTAssertEqual(payload, PushPayload(roomId: "!r:x", eventId: "$e", unread: 0))
    }

    func testPayloadWithoutIdsIsNotANotification() {
        XCTAssertNil(PushPayload.parse(["aps": ["content-available": 1]]))
        XCTAssertNil(PushPayload.parse([:]))
    }

    func testPushkeyIsLowercaseHex() {
        XCTAssertEqual(PushPayload.pushkey(from: Data([0x00, 0xAB, 0x0F, 0xFF])), "00ab0fff")
    }

    func testPayloadCarriesTheAccountId() {
        // The pusher's default payload puts `user_id` at the top level, next to `notification`
        let payload = PushPayload.parse(["user_id": "@b:x", "notification": ["room_id": "!r:x", "event_id": "$e", "counts": ["unread": 0]]])
        XCTAssertEqual(payload?.userId, "@b:x")
        XCTAssertEqual(payload?.unread, 0)
    }

    /// An `unread=0` push clears the account it belongs to, not whichever account is active:
    /// B's push while A is active clears B's delivered notifications and leaves A's alone
    func testAllReadClearsThePushAccountNotTheActiveOne() {
        let payload = PushPayload(roomId: nil, eventId: nil, unread: 0, userId: "@b:x")
        XCTAssertEqual(Push.allReadAccount(payload: payload, activeUserId: "@a:x"), "@b:x")
    }

    func testAllReadWithoutAnAccountInThePushClearsTheActiveOne() {
        let payload = PushPayload(roomId: nil, eventId: nil, unread: 0, userId: nil)
        XCTAssertEqual(Push.allReadAccount(payload: payload, activeUserId: "@a:x"), "@a:x")
        XCTAssertNil(Push.allReadAccount(payload: payload, activeUserId: nil))
    }

    func testUnreadPushClearsNothing() {
        let payload = PushPayload(roomId: "!r:x", eventId: "$e", unread: 3, userId: "@b:x")
        XCTAssertNil(Push.allReadAccount(payload: payload, activeUserId: "@a:x"))
        XCTAssertNil(Push.allReadAccount(payload: PushPayload(roomId: nil, eventId: nil, unread: nil, userId: "@b:x"),
                                          activeUserId: "@a:x"))
    }

    /// Sygnal's `event_id_only` payload calls it `unread_count`, next to the ids
    func testUnreadCountFromTheGateway() {
        XCTAssertEqual(PushPayload.parse(["room_id": "!r:x", "event_id": "$e", "unread_count": 3])?.unread, 3)
        XCTAssertEqual(PushPayload.parse(["unread_count": 0])?.unread, 0)
    }
}
