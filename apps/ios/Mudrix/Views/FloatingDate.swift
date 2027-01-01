import SwiftUI

/// The day of the messages at the top, shown while you scroll. A class of its own, so scrolling redraws
/// only the date and never the chat.
@MainActor @Observable
final class FloatingDate {
    private var day: Date?
    private var isScrolling = false
    @ObservationIgnored private var hiding: Task<Void, Never>?
    @ObservationIgnored private let linger: Duration

    init(linger: Duration = .seconds(1)) {
        self.linger = linger
    }

    /// Nil while it is hidden
    var shownDay: Date? { isScrolling ? day : nil }

    /// A message sent on `date` is now the topmost one
    func reached(_ date: Date) {
        if let day, Calendar.current.isDate(day, inSameDayAs: date) { return }
        day = date
    }

    func dragStarted() {
        hiding?.cancel()
        hiding = nil
        if !isScrolling { isScrolling = true }
    }

    /// The drag and its fling are over. Scrolls the app makes itself end here too, and must not keep the date.
    func scrollEnded() {
        guard isScrolling, hiding == nil else { return }
        hiding = Task { [linger] in
            try? await Task.sleep(for: linger)
            guard !Task.isCancelled else { return }
            isScrolling = false
            hiding = nil
        }
    }
}

/// Reports a row once it lies across `line`, the bottom of the floating date: what the date hides doesn't count
struct ReachesFloatingDate: ViewModifier {
    let date: Date
    let line: CGFloat
    let floatingDate: FloatingDate

    func body(content: Content) -> some View {
        content.onGeometryChange(for: Bool.self) { [line] geometry in
            let frame = geometry.frame(in: .global)
            return frame.minY <= line && line < frame.maxY
        } action: { reaches in
            if reaches { floatingDate.reached(date) }
        }
    }
}

/// Hidden from VoiceOver: the chat's own date lines already tell the day
struct FloatingDatePill: View {
    let floatingDate: FloatingDate
    @Binding var bottom: CGFloat
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    var body: some View {
        // Holds the place, so what the date will cover is known before it shows
        Text(verbatim: " ")
            .font(.wizard(WZ.FontSize.sm, .semibold))
            .padding(.vertical, WZ.Space.space2)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { bottom = $0 }
            .overlay {
                if let day = floatingDate.shownDay {
                    Text(verbatim: Formats.day(day, prefs.dateFormat, weekday: true))
                        .font(.wizard(WZ.FontSize.sm, .semibold))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(1)
                        .padding(.horizontal, WZ.Space.space5)
                        .padding(.vertical, WZ.Space.space2)
                        .floatingGlass(in: Capsule())
                        .padding(.horizontal, WZ.Space.space6)
                        .transition(.opacity)
                }
            }
            .animation(.easeOut(duration: WZ.MotionDuration.normal), value: floatingDate.shownDay == nil)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
