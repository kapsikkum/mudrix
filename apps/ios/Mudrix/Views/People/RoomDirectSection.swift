import MudrixCore
import SwiftUI

/// Moves the room between Rooms and Direct messages, for this user only. Asks for the person if there are several.
struct RoomDirectSection: View {
    let room: RoomSummary
    let client: MudrixClient
    let onError: (String) -> Void
    let onDone: () -> Void

    @Environment(\.theme) private var theme
    @State private var busy = false
    @State private var people: [Member] = []
    @State private var choosing = false

    var body: some View {
        Section {
            Button { Task { await convert() } } label: {
                Label(room.isDirect ? String(localized: "room.dm.convert.toRoom") : String(localized: "room.dm.convert.toDm"),
                      image: room.isDirect ? "ph-hash-straight-regular" : "ph-chat-circle-regular")
                    .foregroundStyle(theme.textPrimary)
            }
            .disabled(busy)
            .sheet(isPresented: $choosing) { picker }
        } footer: {
            Text(room.isDirect ? String(localized: "room.dm.convert.toRoomNote") : String(localized: "room.dm.convert.toDmNote"))
                .settingsFootnote()
        }
    }

    private var picker: some View {
        NavigationStack {
            ThemedList {
                Section(String(localized: "room.dm.convert.person")) {
                    ForEach(people, id: \.userId) { row($0) }
                }
            }
            .tint(theme.control)
            .navigationTitle(String(localized: "room.dm.convert.toDm"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "common.cancel")) { choosing = false } }
            }
        }
    }

    private func row(_ member: Member) -> some View {
        Button {
            choosing = false
            Task { await makeDirect(with: member.userId) }
        } label: {
            HStack(spacing: WZ.Space.space5) {
                AvatarView(name: member.displayName ?? member.userId, url: member.avatarUrl, id: member.userId, size: WZ.SizeAvatar.md)
                VStack(alignment: .leading, spacing: WZ.Space.space0) {
                    Text(member.displayName ?? member.userId)
                        .font(.wizard(WZ.FontSize.lg, .medium)).foregroundStyle(theme.textPrimary)
                    if member.displayName != nil {
                        Text(member.userId).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                    }
                }
                .lineLimit(1)
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func convert() async {
        busy = true
        defer { busy = false }
        do {
            if room.isDirect {
                try await client.convertToRoom(roomId: room.id)
                finish(String(localized: "timeline.commands.converttoroom.done"))
                return
            }
            let others = try await client.members(roomId: room.id).filter { $0.userId != client.userId }
            if others.count > 1 {
                people = others
                choosing = true
            } else {
                await makeDirect(with: others.first?.userId)
            }
        } catch {
            fail(error)
        }
    }

    private func makeDirect(with userId: String?) async {
        busy = true
        defer { busy = false }
        do {
            try await client.convertToDm(roomId: room.id, userId: userId)
            finish(String(localized: "timeline.commands.converttodm.done"))
        } catch {
            fail(error)
        }
    }

    private func finish(_ message: String) {
        CopyToast.shared.show(message)
        onDone()
    }

    private func fail(_ error: Error) {
        onError(L10n.format("room.dm.convert.failed", error.localizedDescription))
    }
}
