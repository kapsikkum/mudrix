import MudrixCore
import SwiftUI

/// "This room has been upgraded": a way into the room that replaced it, joining it first when needed
/// (Android's `ui/room/TombstoneBanner.kt`)
struct TombstoneBanner: View {
    let roomId: String
    let replacementRoomId: String

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var notifier: MessageNotifier
    @Environment(\.theme) private var theme
    @State private var joining = false

    private var inReplacement: Bool { session.roomList?.isJoined(replacementRoomId) == true }

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            Text(String(localized: "timeline.roomUpgraded"))
                .font(.wizard(WZ.FontSize.md))
                .foregroundStyle(theme.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { await open() }
            } label: {
                Text(inReplacement ? String(localized: "timeline.viewNewRoom")
                     : joining ? String(localized: "explore.joining") : String(localized: "common.join"))
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.accent)
                    .padding(.horizontal, WZ.Space.space4)
                    .padding(.vertical, WZ.Space.space3)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(joining)
        }
        .padding(.leading, WZ.Space.space6)
        .padding(.trailing, WZ.Space.space3)
        .padding(.vertical, WZ.Space.space2)
        .background(theme.fill, in: Capsule())
        .padding(.horizontal, WZ.Space.space5)
    }

    private func open() async {
        if inReplacement {
            openRoom(replacementRoomId, notifier: notifier)
            return
        }
        guard let client = session.client else { return }
        joining = true
        defer { joining = false }
        do {
            openRoom(try await client.joinUpgradedRoom(roomId: roomId), notifier: notifier)
        } catch {
            CopyToast.shared.show(error.localizedDescription, .error)
        }
    }
}
