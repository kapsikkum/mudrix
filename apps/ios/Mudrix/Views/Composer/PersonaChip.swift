import SwiftUI
import MudrixCore

/// Who the next message goes out as (a persona or yourself), and a menu to pick this room's persona
struct PersonaChip: View {
    let client: MudrixClient
    let roomId: String
    let text: String

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @StateObject private var store = PersonaStore()
    @State private var room: RoomPersona?
    @State private var draft: DraftPersona?

    private var personas: [SavedPersona] { store.catalog?.personas ?? [] }

    var body: some View {
        Group {
            if personas.isEmpty {
                Color.clear.frame(height: 0)
            } else {
                Menu {
                    let fallback = personas.first { $0.id == store.catalog?.defaultId }?.displayName
                        ?? String(localized: "composer.persona.yourself")
                    choice(L10n.format("composer.persona.followDefault", fallback), id: nil)
                    choice(String(localized: "composer.persona.yourself"), id: "")
                    Divider()
                    ForEach(personas, id: \.id) { choice($0.displayName ?? $0.id, id: $0.id) }
                } label: {
                    label
                }
                .accessibilityLabel(String(localized: "composer.persona.choose"))
            }
        }
        .onAppear { store.start(client: client) }
        .task(id: "\(roomId)|\(store.catalog?.hashValue ?? 0)") {
            room = try? await client.roomPersona(roomId: roomId)
        }
        .task(id: "\(roomId)|\(text)|\(room?.roomDefault ?? "-")|\(store.catalog?.hashValue ?? 0)") {
            draft = try? await client.draftPersona(roomId: roomId, text: text)
        }
    }

    private var label: some View {
        HStack(spacing: WZ.Space.space3) {
            if let persona = draft?.persona {
                AvatarView(name: persona.displayName ?? "?", url: persona.avatarUrl, id: persona.id, size: WZ.SizeAvatar.xs)
                Text(sendingAs(persona))
            } else {
                AvatarView(name: session.displayName ?? session.userId ?? "", url: session.avatarUrl, id: session.userId, size: WZ.SizeAvatar.xs)
                Text(String(localized: "composer.persona.sendingAsYourself"))
            }
            if draft?.triggered == true {
                Text(String(localized: "composer.persona.byTrigger")).foregroundStyle(theme.textMuted.opacity(0.7))
            }
            Spacer(minLength: WZ.Space.space0)
            Image("ph-caret-up-down-regular").font(.system(size: WZ.SizeIcon.sm))
        }
        .font(.wizard(WZ.FontSize.sm))
        .foregroundStyle(theme.textMuted)
        .lineLimit(1)
        .padding(.horizontal, WZ.Space.space5)
        .padding(.top, WZ.Space.space4)
        .padding(.bottom, WZ.Space.space1)
        .contentShape(Rectangle())
    }

    /// "Sending as <name>X</name>" with the name in bold and its colour
    private func sendingAs(_ persona: SavedPersona) -> AttributedString {
        let name = persona.displayName ?? persona.id
        let parts = L10n.format("composer.persona.sendingAs", name).components(separatedBy: "<name>")
        guard parts.count > 1 else { return AttributedString(parts[0]) }
        let rest = parts.dropFirst().joined(separator: "<name>")
        let named = rest.components(separatedBy: "</name>")
        var styled = AttributedString(named[0])
        styled.font = .wizard(WZ.FontSize.sm, .semibold)
        styled.foregroundColor = theme.nameColor(persona.id, colored: prefs.colorUsernames)
        return AttributedString(parts[0]) + styled + AttributedString(named.dropFirst().joined(separator: "</name>"))
    }

    private func choice(_ title: String, id: String?) -> some View {
        Button {
            Task { room = try? await client.setRoomPersona(roomId: roomId, id: id) }
        } label: {
            if room?.roomDefault == id {
                Label(title, systemImage: "checkmark")
            } else {
                Text(title)
            }
        }
    }
}
