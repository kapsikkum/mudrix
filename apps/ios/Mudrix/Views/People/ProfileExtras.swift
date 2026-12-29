import SwiftUI
import MudrixCore

extension Color {
    /// The colour a profile asks to be tinted with (`#rrggbb`), or nil
    static func accent(_ hex: String?) -> Color? {
        guard let hex, ProfileFields.normalizeHex(hex) != nil else { return nil }
        return Color(hex: hex)
    }
}

extension MatrixSession {
    /// The software a person's homeserver runs; nil when it is not known
    func homeserverSoftware(of userId: String) async -> HomeserverSoftware? {
        let server = ProfileFields.serverName(of: userId)
        guard !server.isEmpty, let client else { return nil }
        return (try? await client.homeserverSoftware(serverName: server)) ?? nil
    }
}

/// The profile picture, with a ring in the person's accent colour when they chose one
struct AccentAvatar: View {
    let userId: String
    let name: String
    let url: String?
    let accent: String?
    var decoration: CosmeticValue? = nil

    var body: some View { picture }

    @ViewBuilder
    private var picture: some View {
        if let color = Color.accent(accent) {
            AvatarView(name: name, url: url, id: userId, size: WZ.SizeAvatar.xl, decoration: decoration)
                .padding(3)
                .overlay(Circle().strokeBorder(color, lineWidth: 3))
        } else {
            AvatarView(name: name, url: url, id: userId, size: WZ.SizeAvatar.xl, decoration: decoration)
        }
    }
}

/// Local time, what they are playing and the bio, under the name
struct ProfileAboutView: View {
    let profile: ExtendedProfile

    @Environment(\.theme) private var theme
    @State private var fullBio = false

    private static let clampLines = 4
    private static let clampChars = 200

    private var activities: [ProfileActivity] { ProfileFields.live(profile.activities) }

    private var bioIsLong: Bool {
        profile.bio.filter { $0 == "\n" }.count >= Self.clampLines || profile.bio.count > Self.clampChars
    }

    var body: some View {
        VStack(spacing: WZ.Space.space3) {
            if let timezone = profile.timezone, let local = ProfileFields.localTime(timezone) {
                Text("\(local.time) \u{00B7} \(relative(local.offsetHours))")
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
            ForEach(Array(activities.enumerated()), id: \.offset) { _, activity in
                ActivityCard(activity: activity)
            }
            if !profile.bio.isEmpty {
                VStack(alignment: .leading, spacing: WZ.Space.space2) {
                    Text(profile.bio)
                        .font(.wizard(WZ.FontSize.md))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(fullBio ? nil : Self.clampLines)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if !fullBio, bioIsLong {
                        Button(String(localized: "profile.viewFullBio")) { fullBio = true }
                            .font(.wizard(WZ.FontSize.sm, .semibold))
                            .foregroundStyle(theme.accent)
                            .buttonStyle(.plain)
                    }
                }
                .padding(WZ.Space.space4)
                .background(theme.bgTertiary, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func relative(_ offset: Double) -> String {
        if offset == 0 { return String(localized: "profile.sameTime") }
        let hours = abs(offset)
        let shown = hours.truncatingRemainder(dividingBy: 1) == 0 ? "\(Int(hours))" : String(format: "%.1f", hours)
        return L10n.format(offset > 0 ? "profile.hoursAhead" : "profile.hoursBehind", shown)
    }
}

private struct ActivityCard: View {
    let activity: ProfileActivity

    @Environment(\.theme) private var theme

    private var lines: ProfileActivityText.Lines { ProfileActivityText.lines(for: activity) }

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space1) {
            Text(ProfileActivityText.text(lines.cardKey))
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .foregroundStyle(theme.textMuted)
            Text(ProfileActivityText.text(lines.titleKey, lines.titleArgs))
                .font(.wizard(WZ.FontSize.md, .medium))
                .foregroundStyle(theme.textPrimary)
            if let sinceKey = lines.sinceKey {
                Text(ProfileActivityText.text(sinceKey, lines.sinceArgs))
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(WZ.Space.space4)
        .background(theme.bgTertiary, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
    }
}

/// What a person is playing or listening to, as the cards the web shows on a profile (its Activity tab).
/// While the profile is on its way, failed, or reports nothing live, the tab says so (#408)
struct ProfileActivityCards: View {
    let profile: ExtendedProfile
    /// Whether the profile request answered (or failed); see `ProfileFields.activityState`
    var loaded = false
    var failed = false

    @Environment(\.theme) private var theme

    private var activities: [ProfileActivity] { ProfileFields.live(profile.activities) }
    private var state: ProfileFields.ActivityState {
        ProfileFields.activityState(loaded: loaded, failed: failed, liveCount: activities.count)
    }

    var body: some View {
        switch state {
        case .loading:
            Section {
                HStack(spacing: WZ.Space.space3) {
                    ProgressView().tint(theme.accent)
                    Text(String(localized: "common.loading"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
            }
        case .unavailable:
            Section {
                VStack(alignment: .leading, spacing: WZ.Space.space2) {
                    Text(String(localized: "profile.activity.unavailable"))
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.textPrimary)
                    Text(String(localized: "profile.activity.unavailableBody"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
            }
        case .empty:
            Section {
                Text(String(localized: "profile.activity.empty"))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textMuted)
            }
        case .shown:
            Section {
                ForEach(Array(activities.enumerated()), id: \.offset) { _, activity in
                    ActivityCard(activity: activity)
                        .listRowBackground(Color.clear)
                }
            }
            .listRowBackground(Color.clear)
        }
    }
}

/// "Mudrix user" and the software the person's homeserver runs
struct ProfileBadges: View {
    let isMudrixUser: Bool
    let software: HomeserverSoftware?

    @Environment(\.theme) private var theme

    var body: some View {
        if isMudrixUser || software != nil {
            HStack(spacing: WZ.Space.space3) {
                if isMudrixUser {
                    badge(String(localized: "profile.badge.mudrixUser"), glyph: "M", color: theme.accent)
                }
                if let software {
                    let known = ProfileFields.describeSoftware(software.name)
                    badge([known.label, software.version].filter { !$0.isEmpty }.joined(separator: " "),
                          glyph: known.glyph, color: Color(hex: String(format: "%06X", known.color)))
                }
            }
        }
    }

    private func badge(_ text: String, glyph: String, color: Color) -> some View {
        HStack(spacing: WZ.Space.space2) {
            Text(glyph)
                .font(.wizard(WZ.FontSize.xs, .bold))
                .foregroundStyle(Color.white)
                .frame(width: WZ.SizeIcon.md, height: WZ.SizeIcon.md)
                .background(color, in: Circle())
            Text(text)
                .font(.wizard(WZ.FontSize.sm, .medium))
                .foregroundStyle(theme.textSecondary)
                .lineLimit(1)
        }
        .padding(.horizontal, WZ.Space.space3)
        .padding(.vertical, WZ.Space.space1)
        .background(theme.bgTertiary, in: Capsule())
    }
}

/// A private note on someone, kept in account data and saved when the box loses focus
struct ProfileNoteSection: View {
    let userId: String

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @FocusState private var focused: Bool
    @State private var note = ""
    @State private var loaded = false
    @State private var saved = false

    var body: some View {
        Section {
            TextField("", text: $note,
                      prompt: Text(String(localized: "profile.notesPlaceholderTouch")).foregroundColor(theme.textMuted),
                      axis: .vertical)
                .lineLimit(1...6)
                .focused($focused)
                .onChange(of: note) { _, value in
                    if value.count > ProfileFields.maxNoteLength { note = String(value.prefix(ProfileFields.maxNoteLength)) }
                }
                .onChange(of: focused) { was, now in
                    if was, !now { Task { await save() } }
                }
        } header: {
            Text(String(localized: "profile.notes")).settingsFootnote()
        } footer: {
            if saved { Text(String(localized: "profile.notesSaved")).font(.wizard(WZ.FontSize.sm)) }
        }
        .task(id: userId) {
            loaded = false
            note = ""
            guard let client = session.client else { return }
            while !loaded, !Task.isCancelled {
                do {
                    let content = try await client.firstAccountData(ProfileFields.notesTypes)
                    if note.isEmpty { note = ProfileFields.parseNotes(content)[userId] ?? "" }
                    loaded = true
                } catch {
                    try? await Task.sleep(for: .seconds(5))
                }
            }
        }
    }

    @MainActor
    private func save() async {
        guard loaded, let client = session.client else { return }
        let id = userId
        let trimmed = String(note.prefix(ProfileFields.maxNoteLength))
        let written = try? await client.changeAccountData(ProfileFields.notesTypes) { content in
            var notes = ProfileFields.parseNotes(content)
            if trimmed == (notes[id] ?? "") { return nil }
            if trimmed.isEmpty { notes.removeValue(forKey: id) } else { notes[id] = trimmed }
            return ProfileFields.notesValue(notes)
        }
        guard written != nil else { return }
        saved = true
        try? await Task.sleep(for: .seconds(1.6))
        saved = false
    }
}
