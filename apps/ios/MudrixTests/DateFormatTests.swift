import XCTest
@testable import Mudrix

/// The floating date's optional weekday and how it follows the date format setting
final class DateFormatTests: XCTestCase {
    private let date = Date(timeIntervalSince1970: 1_793_534_400) // 2026-10-31 12:00 UTC

    func testLongDateCanIncludeTheWeekday() {
        let plain = Formats.longDate(date, .long)
        let withWeekday = Formats.longDate(date, .long, weekday: true)
        XCTAssertNotEqual(withWeekday, plain)

        let dayName = DateFormatter()
        dayName.locale = .current
        dayName.timeZone = .autoupdatingCurrent
        dayName.setLocalizedDateFormatFromTemplate("EEEE")
        XCTAssertTrue(withWeekday.contains(dayName.string(from: date)))
    }

    func testNumericDateFormatStaysNumericWithWeekday() {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
        for style in [DateFormatStyle.dmy, .mdy, .ymd] {
            XCTAssertEqual(
                Formats.longDate(date, style, weekday: true),
                DisplayFormats.numericDate(year: parts.year ?? 0, month: parts.month ?? 0, day: parts.day ?? 0, style) ?? ""
            )
        }
    }
}
