import SwiftUI
import MudrixCore

/// "Forward message": picks rooms or chats and sends the message there, with an optional message of
/// your own (the sheet of Android's `ui/room/ForwardSheet.kt`).
struct ForwardSheet: View {
    let client: MudrixClient
    let fromRoomId: String
    let eventId: String
    /// What is being forwarded, shown above the message field
    var preview = ""

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var query = ""
    @State private var picked: [String] = []
    @State private var message = ""
    @State private var sending = false

    private var targets: [RoomSummary] {
        MessageForward.targets(session.roomList?.joinedRooms ?? [], query: query)
    }

    private var selected: [String] {
        MessageForward.selection(picked, rooms: session.roomList?.joinedRooms ?? [])
    }

    var body: some View {
        NavigationStack {
            ThemedList {
                if targets.isEmpty {
                    Text(String(localized: "search.switcher.noResults"))
                        .font(.wizard(WZ.FontSize.md))
                        .foregroundStyle(theme.textMuted)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, WZ.Space.space8)
                }
                ForEach(targets) { room in
                    Button { toggle(room.id) } label: {
                        HStack(spacing: WZ.Space.space5) {
                            AvatarView(name: room.displayName, url: room.avatarUrl, id: room.avatarId, size: WZ.SizeAvatar.md,
                                       initial: !room.isDirect)
                                .opacity(room.canPost ? 1 : WZ.Opacity.disabled)
                            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                                Text(room.displayName)
                                    .font(.wizard(WZ.FontSize.lg, .medium))
                                    .foregroundStyle(room.canPost ? theme.textPrimary : theme.textMuted)
                                    .lineLimit(1)
                                if !room.canPost {
                                    Text(String(localized: "timeline.cannotPost"))
                                        .font(.wizard(WZ.FontSize.sm))
                                        .foregroundStyle(theme.textMuted)
                                }
                            }
                            Spacer(minLength: 0)
                            Image(selected.contains(room.id) ? "ph-check-circle-fill" : "ph-circle-regular")
                                .font(.system(size: WZ.SizeIcon.md))
                                .foregroundStyle(selected.contains(room.id) ? theme.accent : theme.textMuted)
                                .opacity(room.canPost ? 1 : WZ.Opacity.disabled)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(sending || !room.canPost)
                    .accessibilityAddTraits(selected.contains(room.id) ? .isSelected : [])
                    .accessibilityHint(String(localized: "timeline.forwardHint"))
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: String(localized: "timeline.forwardSearchPlaceholder"))
            .safeAreaInset(edge: .bottom, spacing: WZ.Space.space0) { composer }
            .navigationTitle(String(localized: "timeline.forwardPickerTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "common.cancel")) { dismiss() }
                }
            }
            .tint(theme.control)
        }
        .presentationDetents([.large])
    }

    /// What is forwarded, the optional message and the send button
    private var composer: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space4) {
            if !preview.isEmpty {
                HStack(spacing: WZ.Space.space4) {
                    Capsule().fill(theme.accent).frame(width: WZ.Space.space1)
                    VStack(alignment: .leading, spacing: WZ.Space.space0) {
                        ForwardedLabel()
                        Text(preview)
                            .font(.wizard(WZ.FontSize.sm))
                            .foregroundStyle(theme.textPrimary)
                            .lineLimit(1)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: WZ.Space.space4) {
                TextField(String(localized: "timeline.forwardMessagePlaceholder"), text: $message, axis: .vertical)
                    .font(.wizard(WZ.FontSize.md))
                    .lineLimit(1...4)
                    .padding(.horizontal, WZ.Space.space5)
                    .padding(.vertical, WZ.Space.space4)
                    .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
                    .disabled(sending)
                Button {
                    Task { await send() }
                } label: {
                    if sending {
                        ProgressView()
                    } else {
                        Text(String(localized: "common.send")).font(.wizard(WZ.FontSize.md, .semibold))
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(theme.accent)
                // Really disabled, not just untappable: dimmed by the style and announced as such
                .disabled(selected.isEmpty || sending)
            }
        }
        .padding(WZ.Space.space6)
        .background(.bar)
    }

    private func toggle(_ roomId: String) {
        if let index = picked.firstIndex(of: roomId) {
            picked.remove(at: index)
        } else {
            picked.append(roomId)
        }
    }

    private func send() async {
        guard !sending, !selected.isEmpty else { return }
        sending = true
        defer { sending = false }
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        let rooms = selected
        do {
            for roomId in rooms {
                try await client.forwardEvent(fromRoomId: fromRoomId, eventId: eventId, toRoomId: roomId,
                                              message: text.isEmpty ? nil : text)
            }
            let names = rooms.map { id in session.roomList?.joinedRooms.first { $0.id == id }?.displayName ?? id }
            CopyToast.shared.show(L10n.format("timeline.forwarded", names.joined(separator: ", ")))
            dismiss()
        } catch {
            CopyToast.shared.show(L10n.format("timeline.forwardFailed", error.localizedDescription), .error)
        }
    }
}

/// "Forwarded", above a forwarded message
struct ForwardedLabel: View {
    var scale: CGFloat = 1
    @Environment(\.theme) private var theme

    var body: some View {
        Label {
            Text(String(localized: "timeline.forwardedLabel")).italic()
        } icon: {
            Image("ph-arrow-bend-up-right-regular")
        }
        .labelStyle(.titleAndIcon)
        .font(.wizard(WZ.FontSize.sm * scale))
        .foregroundStyle(theme.textMuted)
    }
}
