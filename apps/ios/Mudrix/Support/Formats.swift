import Foundation

/// A thread row's age, with the boundaries of the web's `ThreadListPanel`
enum TimeAgo: Equatable {
    case now
    case minutes(Int)
    case hours(Int)
    case days(Int)
    /// A week old or more: the row shows the date instead
    case old
}

/// How a room row's time is written: the clock time, "Yesterday", the weekday or a short date
enum RecentDay {
    case today, yesterday, thisWeek, older
}

/// The numeric date forms of the date format setting; the same as `formatNumericDate` of the web's `util/format.ts`
enum DisplayFormats {
    /// Under a minute is "now", then minutes, hours and days; a week or more is a date. A timestamp in the
    /// future (a clock that is off) counts as now.
    static func timeAgo(timestamp: Int, now: Int) -> TimeAgo {
        let diff = max(0, now - timestamp)
        let minutes = diff / 60_000
        let hours = diff / 3_600_000
        let days = diff / 86_400_000
        if minutes < 1 { return .now }
        if minutes < 60 { return .minutes(minutes) }
        if hours < 24 { return .hours(hours) }
        if days < 7 { return .days(days) }
        return .old
    }

    /// Counted in calendar days, not in steps of 24 hours. A weekday only names the six days before today, as the
    /// seventh has today's name. A sender's clock that is ahead can put a message on tomorrow, which counts as today.
    static func recentDay(_ date: Date, now: Date, calendar: Calendar = .current) -> RecentDay {
        // From noon to noon, as a day whose clocks change at midnight starts at 01:00
        func noon(_ date: Date) -> DateComponents {
            var parts = calendar.dateComponents([.era, .year, .month, .day], from: date)
            parts.hour = 12
            return parts
        }
        let days = calendar.dateComponents([.day], from: noon(date), to: noon(now)).day ?? 0
        switch days {
        case -1...0: return .today
        case 1: return .yesterday
        case 2...6: return .thisWeek
        default: return .older
        }
    }

    /// `07/03/2026`, `03/07/2026` or `2026-03-07`; nil for the localised long form
    static func numericDate(year: Int, month: Int, day: Int, _ style: DateFormatStyle) -> String? {
        let dd = twoDigits(day)
        let mm = twoDigits(month)
        switch style {
        case .long: return nil
        case .dmy: return "\(dd)/\(mm)/\(year)"
        case .mdy: return "\(mm)/\(dd)/\(year)"
        case .ymd: return "\(year)-\(mm)-\(dd)"
        }
    }

    private static func twoDigits(_ value: Int) -> String {
        value < 10 ? "0\(value)" : "\(value)"
    }

    /// Whether a message is only emoji (and spaces), which are then shown larger. Like the web
    /// (`isRenderedEmojiOnly`), every character has to be drawn as an emoji by default.
    static func isOnlyEmoji(_ text: String) -> Bool {
        var hasContent = false
        for scalar in text.unicodeScalars {
            if scalar.properties.isWhitespace { continue }
            if !scalar.properties.isEmojiPresentation { return false }
            hasContent = true
        }
        return hasContent
    }
}

/// Times and dates as the time and date format settings say (the device's own by default)
enum Formats {
    private static let lock = NSLock()
    private static var formatters: [String: DateFormatter] = [:]

    /// Every row asks for its time while it is drawn; building a formatter each time shows up in scrolling
    private static func formatter(template: String) -> DateFormatter {
        let key = template + "|" + Locale.current.identifier
        lock.lock()
        defer { lock.unlock() }
        if let found = formatters[key] { return found }
        let made = DateFormatter()
        made.locale = Locale.current
        made.timeZone = TimeZone.autoupdatingCurrent
        made.setLocalizedDateFormatFromTemplate(template)
        formatters[key] = made
        return made
    }

    /// "14:05" or "2:05 PM"
    static func time(_ date: Date, _ format: TimeFormat) -> String {
        switch format {
        case .auto: return date.formatted(date: .omitted, time: .shortened)
        case .h12: return formatter(template: "hm").string(from: date)
        case .h24: return formatter(template: "Hm").string(from: date)
        }
    }

    private static func numericText(_ date: Date, _ style: DateFormatStyle) -> String? {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return DisplayFormats.numericDate(year: parts.year ?? 0, month: parts.month ?? 0, day: parts.day ?? 0, style)
    }

    /// A thread row's age: `3m ago`, `5h ago`, `2d ago`, and the date of the date setting once it is a week old
    static func threadAge(_ milliseconds: Int, _ style: DateFormatStyle, now: Date = Date()) -> String {
        let nowMs = Int(now.timeIntervalSince1970 * 1000)
        switch DisplayFormats.timeAgo(timestamp: milliseconds, now: nowMs) {
        case .now: return L10n.format("time.justNow")
        case let .minutes(value): return L10n.plural("time.minutesAgo", count: value, value)
        case let .hours(value): return L10n.plural("time.hoursAgo", count: value, value)
        case let .days(value): return L10n.plural("time.daysAgo", count: value, value)
        case .old: return abbreviatedDate(Date(timeIntervalSince1970: Double(milliseconds) / 1000), style)
        }
    }

    /// When a room's latest message was sent: the time today, "Yesterday", the weekday within a week, else the date
    static func recent(_ date: Date, _ day: RecentDay, _ style: DateFormatStyle, _ timeFormat: TimeFormat) -> String {
        switch day {
        case .today: return time(date, timeFormat)
        case .yesterday: return String(localized: "timeline.dateYesterday")
        case .thisWeek: return formatter(template: "EEEE").string(from: date)
        case .older: return numericText(date, style) ?? formatter(template: "yyMMdd").string(from: date)
        }
    }

    static func abbreviatedDate(_ date: Date, _ style: DateFormatStyle) -> String {
        numericText(date, style) ?? date.formatted(date: .abbreviated, time: .omitted)
    }

    static func abbreviatedDateTime(_ date: Date, _ style: DateFormatStyle, _ timeFormat: TimeFormat) -> String {
        if let text = numericText(date, style) {
            return text + " " + time(date, timeFormat)
        }
        // A long date still follows the time format setting, as numeric dates do
        return date.formatted(date: .abbreviated, time: .omitted) + " " + time(date, timeFormat)
    }

    /// "October 31, 2026"
    static func longDate(_ date: Date, _ style: DateFormatStyle) -> String {
        numericText(date, style) ?? formatter(template: "MMMMdy").string(from: date)
    }
}
