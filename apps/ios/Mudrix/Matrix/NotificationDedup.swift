import Foundation

/// Which notification iOS should show when a push and the app's own local notification are about
/// the same event.
enum NotificationDedup {
    struct Delivered: Equatable {
        var identifier: String
        var eventId: String?
        var isRemote: Bool
    }

    /// The app is on screen and syncing: its own notification for the event is the one to show
    static func suppressRemote(isRemote: Bool, hasEventId: Bool) -> Bool {
        isRemote && hasEventId
    }

    /// The local notification about an event replaces the generic push iOS already delivered for it
    static func remoteDuplicates(of delivered: [Delivered], eventId: String) -> [String] {
        delivered.filter { $0.isRemote && $0.eventId == eventId }.map(\.identifier)
    }

    /// Whether a notification in a room that is read now, whose latest event is at `latest`, is
    /// about a message already seen. `sent` is the event's own time (`ts`) when the notification
    /// carries it. Without it there is only the time iOS showed it (`delivered`), always a little
    /// after its event, and the room's summary may not have caught up with that event yet (e.g. a
    /// reply that came just after the room was read, while the app was suspended): so the room has
    /// to show activity strictly after the delivery before such a push counts as seen. Opening the
    /// room or marking it read in the app drops its notifications regardless. All in milliseconds.
    static func isSeen(latest: Int, sent: Int?, delivered: Int) -> Bool {
        if let sent { return latest >= sent }
        return latest > 0 && latest > delivered
    }

    /// The `ts` of a notification's userInfo: a string as the app writes it, or a number
    static func timestamp(_ value: Any?) -> Int? {
        if let text = value as? String { return Int(text) }
        if let number = value as? Int { return number }
        if let number = value as? NSNumber { return number.intValue }
        return nil
    }
}
