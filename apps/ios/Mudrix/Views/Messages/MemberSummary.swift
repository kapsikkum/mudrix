import SwiftUI
import MudrixCore

enum MemberRuns {
    /// Where message text starts, so system lines and member summaries line up with it
    static func textStart(_ layout: MessageLayout) -> CGFloat {
        layout == .compact ? WZ.Space.space6 : WZ.Space.space6 + WZ.SizeAvatar.md + WZ.Space.space5
    }

    /// `entries` without the ones folded into a member summary the reader hasn't opened. The first
    /// entry of a run stays: it shows the summary line, and the run's own rows once `expanded` has it.
    static func visible(_ entries: [ChatEntry], expanded: Set<String>) -> [ChatEntry] {
        let heads = Set(entries.compactMap { entry in
            entry.memberSummary != nil && entry.memberGroup == entry.id ? entry.id : nil
        })
        guard !heads.isEmpty else { return entries }
        return entries.filter { entry in
            guard let group = entry.memberGroup else { return true }
            return group == entry.id || !heads.contains(group) || expanded.contains(group)
        }
    }
}

/// One line for a run of joins, leaves and profile changes; tapping it shows or hides the run
struct MemberRunRow: View {
    let summary: ChatEntry.MemberRunSummary
    let expanded: Bool
    let toggle: () -> Void
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    private func caret(up: Bool) -> some View {
        Text(Image("ph-caret-down-regular"))
            .font(.system(size: WZ.SizeIcon.xs, weight: .semibold))
            .rotationEffect(.degrees(up ? 180 : 0))
    }

    var body: some View {
        if expanded {
            Button(action: toggle) {
                HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space3) {
                    Text(String(localized: "common.collapse"))
                        .font(.wizard(WZ.FontSize.xs, .semibold))
                        .frame(maxWidth: .infinity, alignment: .leading)
                    caret(up: true)
                }
                .foregroundStyle(theme.textMuted)
                .padding(.leading, MemberRuns.textStart(prefs.messageLayout))
                .padding(.trailing, WZ.Space.space6)
                .padding(.vertical, WZ.Space.space2)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.top, WZ.Space.space1)
        } else {
            Button(action: toggle) {
                HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space3) {
                    InlineAvatarText(
                        users: summary.users.prefix(5).map { ($0.name ?? $0.userId, $0.avatarUrl, $0.userId) },
                        text: Text(summary.text)
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                    caret(up: false)
                }
                .foregroundStyle(theme.textMuted)
                .padding(.leading, MemberRuns.textStart(prefs.messageLayout))
                .padding(.trailing, WZ.Space.space6)
                .padding(.vertical, WZ.Space.space1)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(summary.text)
            .accessibilityHint(String(localized: "common.expand"))
            .accessibilityAddTraits(.isButton)
        }
    }
}

/// `text` after a row of overlapping avatars sized to its first line
private struct InlineAvatarText: View {
    let users: [(name: String, url: String?, id: String)]
    let text: Text
    @Environment(\.theme) private var theme

    private static let overlap = WZ.Space.space2
    private static let gap = WZ.Space.space3

    private var font: UIFont { Font.wizardUIFont(WZ.FontSize.sm) }
    private var size: CGFloat { ceil(font.lineHeight) }
    private var drop: CGFloat { (size - font.capHeight) / 2 }
    private var stackWidth: CGFloat {
        users.isEmpty ? 0 : CGFloat(users.count) * size - CGFloat(users.count - 1) * Self.overlap + Self.gap
    }

    var body: some View {
        let spacer = Text(Image(size: CGSize(width: stackWidth, height: size)) { _ in })
            .baselineOffset(-drop)
        ZStack(alignment: Alignment(horizontal: .leading, vertical: .firstTextBaseline)) {
            (users.isEmpty ? text : spacer + text)
                .font(.wizard(WZ.FontSize.sm))
                .multilineTextAlignment(.leading)
            if !users.isEmpty {
                HStack(spacing: -Self.overlap) {
                    ForEach(users, id: \.id) { user in
                        AvatarView(name: user.name, url: user.url, id: user.id, size: size)
                            .overlay(Circle().stroke(theme.bgPrimary, lineWidth: WZ.BorderWidth.thin))
                    }
                }
                .alignmentGuide(.firstTextBaseline) { $0.height - drop }
                .accessibilityHidden(true)
            }
        }
    }
}
