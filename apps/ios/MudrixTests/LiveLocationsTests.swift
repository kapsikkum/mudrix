import XCTest
import MudrixCore
@testable import Mudrix

final class LiveLocationsTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_798_808_400) // 2027-01-01 13:00 UTC

    private func share(until: Date, ended: Bool = false, place: LivePlace? = nil) -> LiveLocationView {
        LiveLocationView(eventId: "$share", userId: "@ash:example.org", userName: "Ash", isOwn: false,
                         startedAt: milliseconds(now) - 60_000, until: milliseconds(until), ended: ended, place: place)
    }

    private func milliseconds(_ date: Date) -> Int { Int(date.timeIntervalSince1970 * 1000) }

    private func calendar(_ zone: String) throws -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: zone))
        return calendar
    }

    private func entry(_ kind: ChatEntry.Kind) -> ChatEntry {
        ChatEntry(id: "1", kind: kind, sender: "@ash:example.org", senderName: "Ash", senderAvatarUrl: nil,
                  isOwn: false, timestamp: now, isSending: false, isEdited: false, eventId: "$share")
    }

    func testARunningShareSaysWhenItEndsAndWhenItsPlaceWasSent() throws {
        let until = now.addingTimeInterval(60)
        let waiting = try XCTUnwrap(LiveLocationStatus(share(until: until), now: now, calendar: calendar("UTC")))
        XCTAssertEqual(waiting.until, until)
        XCTAssertFalse(waiting.endsAnotherDay)
        XCTAssertNil(waiting.updated)
        let place = LivePlace(latitude: 1, longitude: 2, timestamp: 5)
        XCTAssertEqual(LiveLocationStatus(share(until: until, place: place), now: now)?.updated, 5)
    }

    func testAShareThatEndsAfterMidnightHereNeedsItsDate() throws {
        // 23:30 UTC is already the next day in Berlin
        let late = share(until: now.addingTimeInterval(10.5 * 3600))
        XCTAssertEqual(try LiveLocationStatus(late, now: now, calendar: calendar("Europe/Berlin"))?.endsAnotherDay, true)
        XCTAssertEqual(try LiveLocationStatus(late, now: now, calendar: calendar("UTC"))?.endsAnotherDay, false)
    }

    func testAShareThatIsOverSaysNothingMore() {
        XCTAssertNil(LiveLocationStatus(share(until: now, ended: true), now: now))
    }

    func testALiveLocationCantBeRepliedToOrForwarded() {
        let live = entry(.liveLocation(share(until: now)))
        XCTAssertFalse(live.canBeRepliedTo)
        XCTAssertFalse(live.canBeForwarded)
        XCTAssertTrue(live.allowsActions)
        let text = entry(.message(body: "hi", isEmote: false, isNotice: false))
        XCTAssertTrue(text.canBeRepliedTo)
        XCTAssertTrue(text.canBeForwarded)
        XCTAssertFalse(entry(.redacted).canBeForwarded)
    }
}
