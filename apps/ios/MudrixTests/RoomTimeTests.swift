import XCTest
@testable import Mudrix

/// How the room list writes the time of a room's latest message; the same cases as Android's `RecentDayTest`
final class RoomTimeTests: XCTestCase {
    private func day(_ time: String, _ today: String, zone: String = "UTC") throws -> RecentDay {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: zone))
        let parts = today.split(separator: "-").compactMap { Int($0) }
        let noon = DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)
        return DisplayFormats.recentDay(try Date(time, strategy: .iso8601), now: try XCTUnwrap(calendar.date(from: noon)), calendar: calendar)
    }

    func testDaysAreCalendarDaysNotSteps() throws {
        XCTAssertEqual(try day("2026-12-31T23:59:00Z", "2027-01-01"), .yesterday)
        XCTAssertEqual(try day("2027-01-01T00:00:00Z", "2027-01-01"), .today)
        XCTAssertEqual(try day("2026-12-31T00:00:00Z", "2027-01-01"), .yesterday)
    }

    func testTheWeekdayNamesTheSixDaysBefore() throws {
        XCTAssertEqual(try day("2026-12-30T23:59:59Z", "2027-01-01"), .thisWeek)
        XCTAssertEqual(try day("2026-12-26T00:00:00Z", "2027-01-01"), .thisWeek)
        // Another Friday
        XCTAssertEqual(try day("2026-12-25T23:59:59Z", "2027-01-01"), .older)
        XCTAssertEqual(try day("2025-01-01T12:00:00Z", "2027-01-01"), .older)
    }

    func testAClockThatIsAheadCountsAsToday() throws {
        XCTAssertEqual(try day("2027-01-01T23:00:00Z", "2027-01-01"), .today)
        XCTAssertEqual(try day("2027-01-02T00:05:00Z", "2027-01-01"), .today)
        XCTAssertEqual(try day("2027-01-03T00:00:00Z", "2027-01-01"), .older)
    }

    func testTheTimeZoneDecidesTheDay() throws {
        let time = "2026-12-31T20:00:00Z"
        XCTAssertEqual(try day(time, "2027-01-01", zone: "Europe/London"), .yesterday)
        XCTAssertEqual(try day(time, "2027-01-01", zone: "Australia/Brisbane"), .today)
    }

    func testADayWithAClockChangeIsStillOneDay() throws {
        // 23 and 25 hours long
        XCTAssertEqual(try day("2026-03-28T23:00:00Z", "2026-03-30", zone: "Europe/Berlin"), .yesterday)
        XCTAssertEqual(try day("2026-03-28T22:59:00Z", "2026-03-30", zone: "Europe/Berlin"), .thisWeek)
        XCTAssertEqual(try day("2026-10-24T22:00:00Z", "2026-10-26", zone: "Europe/Berlin"), .yesterday)
        XCTAssertEqual(try day("2026-10-24T21:59:00Z", "2026-10-26", zone: "Europe/Berlin"), .thisWeek)
    }

    func testADayWithoutAMidnightIsStillOneDay() throws {
        // Cairo's clocks go from 00:00 to 01:00 on 24 April
        XCTAssertEqual(try day("2026-04-24T10:00:00Z", "2026-04-25", zone: "Africa/Cairo"), .yesterday)
        XCTAssertEqual(try day("2026-04-24T10:00:00Z", "2026-05-01", zone: "Africa/Cairo"), .older)
        XCTAssertEqual(try day("2026-04-24T10:00:00Z", "2026-04-23", zone: "Africa/Cairo"), .today)
    }

    func testEachDayHasItsText() throws {
        let date = try Date("2026-12-09T12:00:00Z", strategy: .iso8601)
        XCTAssertEqual(Formats.recent(date, .older, .ymd, .h24), "2026-12-09")
        XCTAssertEqual(Formats.recent(date, .today, .long, .h24), Formats.time(date, .h24))
        XCTAssertNotEqual(Formats.recent(date, .thisWeek, .long, .h24), Formats.recent(date, .older, .long, .h24))
    }
}
