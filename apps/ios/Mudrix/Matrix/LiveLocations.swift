import Foundation
import MudrixCore

/// What a running live location says below its title: until when it runs, and how old its place is
struct LiveLocationStatus: Equatable {
    let until: Date
    /// It ends on another day, so the time alone would mislead
    let endsAnotherDay: Bool
    /// When its last place was sent, in milliseconds since the Unix epoch; nil while none has come yet
    let updated: Int?

    /// Nil once the share has ended
    init?(_ share: LiveLocationView, now: Date, calendar: Calendar = .current) {
        guard !share.ended else { return nil }
        until = Date(timeIntervalSince1970: TimeInterval(share.until) / 1000)
        endsAnotherDay = !calendar.isDate(until, inSameDayAs: now)
        updated = share.place?.timestamp
    }
}
