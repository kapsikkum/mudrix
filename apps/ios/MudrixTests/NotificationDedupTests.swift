import XCTest
@testable import Mudrix

final class NotificationDedupTests: XCTestCase {
    func testOnlyARemotePushWithAnEventIdIsSuppressedWhileTheAppRuns() {
        XCTAssertTrue(NotificationDedup.suppressRemote(isRemote: true, hasEventId: true))
        XCTAssertFalse(NotificationDedup.suppressRemote(isRemote: true, hasEventId: false))
        XCTAssertFalse(NotificationDedup.suppressRemote(isRemote: false, hasEventId: true))
        XCTAssertFalse(NotificationDedup.suppressRemote(isRemote: false, hasEventId: false))
    }

    func testOnlyTheDeliveredPushOfTheSameEventIsRemoved() {
        let delivered = [
            NotificationDedup.Delivered(identifier: "push|$e", eventId: "$e", isRemote: true),
            NotificationDedup.Delivered(identifier: "@me:x|$e", eventId: "$e", isRemote: false),
            NotificationDedup.Delivered(identifier: "push|$other", eventId: "$other", isRemote: true),
            NotificationDedup.Delivered(identifier: "call", eventId: nil, isRemote: true),
        ]
        XCTAssertEqual(NotificationDedup.remoteDuplicates(of: delivered, eventId: "$e"), ["push|$e"])
    }

    func testNothingIsRemovedWithoutADeliveredPushForThatEvent() {
        let delivered = [NotificationDedup.Delivered(identifier: "@me:x|$e", eventId: "$e", isRemote: false)]
        XCTAssertEqual(NotificationDedup.remoteDuplicates(of: delivered, eventId: "$e"), [])
        XCTAssertEqual(NotificationDedup.remoteDuplicates(of: [], eventId: "$e"), [])
    }

    func testANotificationWithItsEventTimeIsSeenOnceTheRoomIsReadPastIt() {
        XCTAssertTrue(NotificationDedup.isSeen(latest: 1_000, sent: 1_000, delivered: 5_000))
        XCTAssertTrue(NotificationDedup.isSeen(latest: 2_000, sent: 1_000, delivered: 5_000))
        XCTAssertFalse(NotificationDedup.isSeen(latest: 999, sent: 1_000, delivered: 1_000))
    }

    func testAPushWithoutAnEventTimeIsSeenWhenTheRoomIsReadUpToAroundItsDelivery() {
        // The push for the room's latest message shows a few seconds after it was sent
        XCTAssertTrue(NotificationDedup.isSeen(latest: 100_000, sent: nil, delivered: 103_000))
        XCTAssertTrue(NotificationDedup.isSeen(latest: 100_000, sent: nil,
                                               delivered: 100_000 + NotificationDedup.deliveryGrace))
        // A room read long before the push came is still catching up with a newer message
        XCTAssertFalse(NotificationDedup.isSeen(latest: 100_000, sent: nil,
                                                delivered: 100_001 + NotificationDedup.deliveryGrace))
        // A room without any known activity keeps its notifications
        XCTAssertFalse(NotificationDedup.isSeen(latest: 0, sent: nil, delivered: 1_000))
    }

    func testTheTimestampIsReadAsTextOrAsANumber() {
        XCTAssertEqual(NotificationDedup.timestamp("1700000000000"), 1_700_000_000_000)
        XCTAssertEqual(NotificationDedup.timestamp(NSNumber(value: 1_700_000_000_000)), 1_700_000_000_000)
        XCTAssertEqual(NotificationDedup.timestamp(1_700_000_000_000), 1_700_000_000_000)
        XCTAssertNil(NotificationDedup.timestamp(nil))
        XCTAssertNil(NotificationDedup.timestamp("soon"))
    }
}
