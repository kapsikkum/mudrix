import MapKit
import MudrixCore
import SwiftUI

/// Until when the share runs and how old its place is, kept current while it shows
private struct LiveLocationStatusText: View {
    let share: LiveLocationView
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            if let status = LiveLocationStatus(share, now: context.date) {
                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                    Text(L10n.format("timeline.liveLocation.until", untilText(status)))
                    Text(placeText(status, now: context.date))
                }
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
            }
        }
    }

    private func untilText(_ status: LiveLocationStatus) -> String {
        status.endsAnotherDay
            ? Formats.abbreviatedDateTime(status.until, prefs.dateFormat, prefs.timeFormat)
            : Formats.time(status.until, prefs.timeFormat)
    }

    private func placeText(_ status: LiveLocationStatus, now: Date) -> String {
        guard let updated = status.updated else { return String(localized: "timeline.liveLocation.waiting") }
        return L10n.format("timeline.liveLocation.updated", Formats.threadAge(updated, prefs.dateFormat, now: now))
    }
}

private struct StopSharingButton: View {
    let stop: () async -> Void
    @State private var stopping = false
    @Environment(\.theme) private var theme

    var body: some View {
        Button {
            stopping = true
            Task {
                await stop()
                stopping = false
            }
        } label: {
            Text(String(localized: "timeline.liveLocation.stop"))
                .font(.wizard(WZ.FontSize.md, .medium))
                .foregroundStyle(stopping ? theme.textMuted : theme.danger)
                .frame(minHeight: WZ.Space.space10)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(stopping)
    }
}

/// Opens the last place on a map when tapped, once there is one
private struct LivePlaceButton<Content: View>: View {
    let place: LivePlace?
    @ViewBuilder let content: () -> Content
    @Environment(\.theme) private var theme

    var body: some View {
        if let place {
            Button {
                openInMaps(CLLocationCoordinate2D(latitude: place.latitude, longitude: place.longitude),
                           name: String(localized: "timeline.liveLocation.title"))
            } label: {
                HStack(spacing: WZ.Space.space3) {
                    content()
                    Image("ph-arrow-square-out-regular").foregroundStyle(theme.textMuted)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            content()
        }
    }
}

/// The message of someone sharing where they are for a while
struct LiveLocationMessageView: View {
    let share: LiveLocationView
    /// Nil where messages are only shown, as in the list of pinned ones
    let stop: (() async -> Void)?
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space2) {
            LivePlaceButton(place: share.place) {
                HStack(alignment: .top, spacing: WZ.Space.space3) {
                    Image("ph-map-pin-fill").foregroundStyle(share.ended ? theme.textMuted : theme.accent)
                    VStack(alignment: .leading, spacing: WZ.Space.space1) {
                        Text(share.ended ? String(localized: "timeline.liveLocation.ended")
                            : String(localized: "timeline.liveLocation.title"))
                            .font(.wizard(WZ.FontSize.md, .medium))
                            .foregroundStyle(share.ended ? theme.textMuted : theme.textPrimary)
                        LiveLocationStatusText(share: share)
                    }
                    Spacer(minLength: WZ.Space.space0)
                }
            }
            if share.isOwn, !share.ended, let stop { StopSharingButton(stop: stop) }
        }
        .padding(WZ.Space.space4)
        .frame(width: WZ.Size.sidebar)
        .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
    }
}

/// Who shares where they are in the room now: their messages may be far up
struct LiveLocationBar: View {
    let shares: [LiveLocationView]
    let stop: () async -> Void
    @Environment(\.theme) private var theme

    /// More people than this scroll, so that the chat keeps its room
    private static let shownAtOnce = 3

    var body: some View {
        if !shares.isEmpty {
            VStack(spacing: WZ.Space.space0) {
                if shares.count > Self.shownAtOnce {
                    ScrollView { rows }.frame(height: 190)
                } else {
                    rows
                }
                Divider().overlay(theme.border)
            }
            .background(theme.bgTertiary)
        }
    }

    private var rows: some View {
        VStack(spacing: WZ.Space.space0) {
            ForEach(shares, id: \.eventId) { share in
                HStack(spacing: WZ.Space.space4) {
                    LivePlaceButton(place: share.place) {
                        HStack(spacing: WZ.Space.space3) {
                            Image("ph-map-pin-fill")
                                .foregroundStyle(theme.accent)
                                .accessibilityLabel(String(localized: "timeline.liveLocation.title"))
                            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                                Text(share.isOwn ? String(localized: "nav.you") : share.userName ?? share.userId)
                                    .font(.wizard(WZ.FontSize.md, .semibold))
                                    .foregroundStyle(theme.textPrimary)
                                    .lineLimit(1)
                                LiveLocationStatusText(share: share)
                            }
                            Spacer(minLength: WZ.Space.space0)
                        }
                    }
                    if share.isOwn { StopSharingButton(stop: stop) }
                }
                .padding(.horizontal, WZ.Space.space5)
                .padding(.vertical, WZ.Space.space3)
            }
        }
    }
}
