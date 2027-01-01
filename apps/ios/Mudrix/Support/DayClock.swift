import Foundation
import Observation
import UIKit

/// The moment the room times count their days from, kept once for all rows. It moves on at midnight and when
/// the time zone or the device's clock format changes, which redraws the times.
@MainActor @Observable
final class DayClock {
    static let shared = DayClock()

    private(set) var now = Date()

    private init() {
        let changes: [Notification.Name] = [
            .NSCalendarDayChanged, .NSSystemTimeZoneDidChange,
            // Also sent when the 24-hour switch changes
            NSLocale.currentLocaleDidChangeNotification,
            UIApplication.significantTimeChangeNotification, UIApplication.willEnterForegroundNotification,
        ]
        for name in changes {
            _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.now = Date() }
            }
        }
    }
}
