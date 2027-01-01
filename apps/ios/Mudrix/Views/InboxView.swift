import MudrixCore
import SwiftUI

struct InboxView: View {
    @ObservedObject var roomList: RoomListModel
    let onOpenRoom: (String) -> Void
    let onOpenMessage: (String, String) -> Void
    let onOpenSpace: (String) -> Void
    let onOpenThread: (String, String) -> Void
    /// An invite to show the preview of, on the invites tab, when the inbox opens from its notification
    var invite: String?

    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss

    private enum Tab { case invites, mentions, threads, saved }

    @State private var tab = Tab.invites
    @State private var busyId: String?
    @State private var acceptingId: String?
    @State private var errorMessage: String?
    @State private var preview: RoomPreviewRequest?
    @State private var inviters: [String: String] = [:]
    @State private var inviterIds: [String: String] = [:]
    @State private var blocking: RoomSummary?
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @State private var mentions: [(room: RoomSummary, mention: UnreadMention)] = []
    @ObservedObject private var saved = SavedMessages.shared

    var body: some View {
        NavigationStack {
            ThemedForm {
                Section {
                    tabs
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                if let errorMessage {
                    Text(errorMessage)
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.error)
                        .listRowBackground(Color.clear)
                }
                switch tab {
                case .invites:
                    if roomList.invites.isEmpty {
                        empty(String(localized: "inbox.emptyInvites"), icon: "ph-tray-regular")
                    } else {
                        Section {
                            ForEach(roomList.invites) { invite in inviteRow(invite) }
                        }
                    }
                case .mentions:
                    if roomList.mentionRooms.isEmpty {
                        empty(String(localized: "inbox.emptyMentions"), icon: "ph-bell-regular")
                    } else {
                        Section {
                            if visibleMentions.isEmpty {
                                ForEach(roomList.mentionRooms) { room in mentionRow(room) }
                            } else {
                                ForEach(visibleMentions, id: \.mention.eventId) { item in mentionRow(item.room, item.mention) }
                            }
                        }
                        Section {
                            Button {
                                Task { await roomList.markAsRead(roomList.mentionRooms) }
                            } label: {
                                Label(String(localized: "common.markAllRead"), image: "ph-check-circle-fill")
                                    .foregroundStyle(theme.control)
                            }
                        }
                    }
                case .threads:
                    Section {
                        InboxThreadsList(roomList: roomList) { roomId, rootId in
                            onOpenThread(roomId, rootId)
                            dismiss()
                        }
                    }
                case .saved:
                    Section {
                        InboxSavedList(roomList: roomList) { roomId, eventId in
                            onOpenMessage(roomId, eventId)
                            dismiss()
                        }
                    }
                }
            }
            .navigationTitle(String(localized: "inbox.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "common.done")) { dismiss() }
                }
            }
            .tint(theme.control)
        }
        .onChange(of: invite, initial: true) { _, invite in
            guard let invite else { return }
            tab = .invites
            preview = RoomPreviewRequest(invite)
        }
        .roomPreviewHost($preview, roomList: roomList) { id, isSpace in
            if isSpace { onOpenSpace(id) } else { onOpenRoom(id) }
            dismiss()
        }
        .presentationDetents([.medium, .large])
        .task { await roomList.refreshNotifications() }
        .task(id: roomList.mentionRooms.map { "\($0.id)|\(roomList.mentionCount(of: $0))|\($0.lastActivity ?? 0)" }) {
            await loadMentions()
        }
        .alert(L10n.format("invite.declineAndBlockTitle", blockName),
               isPresented: Binding(get: { blocking != nil }, set: { if !$0 { blocking = nil } }),
               presenting: blocking) { invite in
            Button(String(localized: "invite.declineAndBlock"), role: .destructive) {
                Task { await declineAndBlock(invite) }
            }
            Button(String(localized: "common.cancel"), role: .cancel) {}
        } message: { _ in
            Text(blockMessage)
        }
    }

    /// Equal parts, the active one raised, each with its count
    private var tabs: some View {
        HStack(spacing: WZ.Space.space1) {
            tabButton(String(localized: "inbox.tabInvites"), count: roomList.invites.count, tab: .invites)
            tabButton(String(localized: "inbox.tabMentions"), count: visibleMentions.isEmpty ? roomList.mentionRooms.count : visibleMentions.count,
                      tab: .mentions)
            tabButton(String(localized: "inbox.tabThreads"), count: 0, tab: .threads)
            tabButton(String(localized: "inbox.tabSaved"), count: saved.items.count, tab: .saved)
        }
        .padding(WZ.Space.space1)
        .background(theme.fill, in: Capsule())
    }

    private func tabButton(_ title: String, count: Int, tab: Tab) -> some View {
        let isActive = self.tab == tab
        return Button {
            self.tab = tab
        } label: {
            HStack(spacing: WZ.Space.space3) {
                Text(title)
                    .font(.wizard(WZ.FontSize.md, isActive ? .semibold : .regular))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                if count > 0 {
                    Text(count > 99 ? "99+" : "\(count)")
                        .font(.wizard(WZ.FontSize.xs, .bold))
                        .foregroundStyle(theme.textOnAccent)
                        .padding(.horizontal, WZ.Space.space3)
                        .background(isActive ? theme.accent : theme.textMuted, in: Capsule())
                }
            }
            .foregroundStyle(isActive ? theme.textPrimary : theme.textMuted)
            .frame(maxWidth: .infinity)
            .frame(height: WZ.Space.space10)
            .background(isActive ? theme.bgTertiary : .clear, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private func empty(_ text: String, icon: String) -> some View {
        VStack(spacing: WZ.Space.space4) {
            Image(icon)
                .font(.system(size: WZ.SizeIcon.xl))
                .foregroundStyle(theme.textMuted)
            Text(text)
                .font(.wizard(WZ.FontSize.md))
                .foregroundStyle(theme.textMuted)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, WZ.Space.space10)
        .listRowBackground(Color.clear)
    }

    /// The room's avatar with the same type badge the room list shows (a direct chat shows the other person's decoration)
    @ViewBuilder
    private func avatar(_ room: RoomSummary, hideAvatar: Bool = false) -> some View {
        let base = Group {
            if hideAvatar {
                AvatarView(name: room.displayName, url: nil, id: room.avatarId, size: WZ.SizeAvatar.md,
                           cornerRadius: room.isSpace ? WZ.Radius.md : nil, initial: !room.isDirect)
            } else {
                CosmeticAvatar(userId: room.dmUserId ?? "", name: room.displayName, url: room.avatarUrl, size: WZ.SizeAvatar.md,
                               cornerRadius: room.isSpace ? WZ.Radius.md : nil, initial: !room.isDirect, colorId: room.avatarId)
            }
        }
        base.typeBadge(room.isDirect ? nil : room.isSpace ? "stack" : room.isVoice ? "speaker-high" : "hash-straight",
                       room.isVoice ? .regular : .bold)
    }

    private func roundButton(_ icon: String, label: String, background: Color, foreground: Color,
                             loading: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Group {
                if loading {
                    ProgressView().tint(foreground)
                } else {
                    Image(icon)
                        .font(.system(size: WZ.SizeIcon.sm, weight: .bold))
                        .foregroundStyle(foreground)
                }
            }
            .frame(width: WZ.Space.space10, height: WZ.Space.space10)
            .background(background, in: Circle())
            .minTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private func inviteRow(_ invite: RoomSummary) -> some View {
        HStack(spacing: WZ.Space.space5) {
            avatar(invite, hideAvatar: !prefs.inviteAvatars)
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(invite.displayName)
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.textPrimary)
                if let inviter = inviters[invite.id] {
                    Text(L10n.format("inbox.invitedBy", inviter))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
            }
            .lineLimit(1)
            Spacer(minLength: WZ.Space.space4)
            if inviterIds[invite.id] != nil {
                roundButton("ph-prohibit-regular", label: String(localized: "invite.declineAndBlock"),
                            background: theme.fill, foreground: theme.danger) { blocking = invite }
                    .opacity(acceptingId == invite.id ? 0.4 : 1)
            }
            roundButton("ph-x-bold", label: String(localized: "common.decline"), background: theme.fill,
                        foreground: theme.textPrimary) { Task { await decline(invite) } }
                .opacity(acceptingId == invite.id ? 0.4 : 1)
            roundButton("ph-check-bold", label: String(localized: "common.accept"), background: theme.accent,
                        foreground: theme.textOnAccent, loading: acceptingId == invite.id) { Task { await accept(invite) } }
        }
        .contentShape(Rectangle())
        .onTapGesture { preview = RoomPreviewRequest(invite.id) }
        .task(id: invite.id) {
            if let info = try? await session.client?.inviteInfo(roomId: invite.id) {
                inviters[invite.id] = info.inviterName ?? info.inviterId
                inviterIds[invite.id] = info.inviterId
            }
        }
        .allowsHitTesting(busyId != invite.id)
        .opacity(busyId == invite.id && acceptingId != invite.id ? 0.5 : 1)
    }

    /// Read rooms leave the list at once, before the messages are asked for again
    private var visibleMentions: [(room: RoomSummary, mention: UnreadMention)] {
        let ids = Set(roomList.mentionRooms.map(\.id))
        return mentions.filter { ids.contains($0.room.id) }
    }

    private func loadMentions() async {
        guard let client = session.client else { return }
        var found: [(room: RoomSummary, mention: UnreadMention)] = []
        for room in roomList.mentionRooms {
            // At least the badge count (the room's own or the server's, whichever is higher),
            // so a room with more than 15 mentions shows them all
            let limit = max(15, roomList.mentionCount(of: room))
            guard let unread = try? await client.unreadMentions(roomId: room.id, limit: limit) else { continue }
            found += unread.map { (room: room, mention: $0) }
        }
        mentions = Array(found.sorted { $0.mention.timestamp > $1.mention.timestamp }.prefix(50))
    }

    private func mentionText(_ mention: UnreadMention?, count: Int) -> String {
        if let mention {
            return L10n.format("inbox.mentionedYou", mention.persona?.displayName ?? mention.senderName ?? mention.sender)
        }
        return count == 1 ? String(localized: "inbox.youWereMentioned") : L10n.format("inbox.youWereMentionedTimes", count)
    }

    /// A message that mentions you, or the room with its count when the messages can't be loaded
    private func mentionRow(_ room: RoomSummary, _ mention: UnreadMention? = nil) -> some View {
        let count = roomList.mentionCount(of: room)
        return HStack(spacing: WZ.Space.space5) {
            avatar(room)
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(room.displayName)
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.textPrimary)
                Text(mentionText(mention, count: count))
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
            .lineLimit(1)
            Spacer(minLength: WZ.Space.space4)
            if let mention {
                Text(verbatim: Formats.threadAge(mention.timestamp, prefs.dateFormat))
                    .font(.wizard(WZ.FontSize.xs))
                    .foregroundStyle(theme.textMuted)
            } else {
                MentionBadge(count: count)
            }
            roundButton("ph-check-bold", label: String(localized: "common.markRead"), background: theme.fill,
                        foreground: theme.textPrimary) { Task { await roomList.markAsRead([room]) } }
        }
        .contentShape(Rectangle())
        .onTapGesture {
            if let mention {
                if let root = mention.threadRoot { onOpenThread(room.id, root) } else { onOpenMessage(room.id, mention.eventId) }
            } else {
                onOpenRoom(room.id)
            }
            dismiss()
        }
        .swipeActions(edge: .trailing) {
            Button { Task { await roomList.markAsRead([room]) } } label: {
                Label(String(localized: "common.markRead"), image: "ph-envelope-open-regular")
            }
            .tint(theme.textMuted)
        }
    }

    private func accept(_ invite: RoomSummary) async {
        busyId = invite.id
        acceptingId = invite.id
        errorMessage = nil
        defer {
            busyId = nil
            acceptingId = nil
        }
        do {
            try await roomList.accept(invite)
            if roomList.spaces.contains(where: { $0.id == invite.id }) { onOpenSpace(invite.id) } else { onOpenRoom(invite.id) }
            dismiss()
        } catch {
            errorMessage = L10n.format("inbox.failedToAcceptInvite", "\(error)")
        }
    }

    private func decline(_ invite: RoomSummary) async {
        busyId = invite.id
        errorMessage = nil
        defer { busyId = nil }
        do {
            try await roomList.decline(invite)
        } catch {
            errorMessage = L10n.format("inbox.failedToDeclineInvite", "\(error)")
        }
    }

    private var blockName: String {
        guard let invite = blocking else { return "" }
        return inviters[invite.id] ?? inviterIds[invite.id] ?? invite.id
    }

    private var blockMessage: String {
        guard let invite = blocking else { return "" }
        return L10n.format("invite.declineAndBlockBody", blockName, inviterIds[invite.id] ?? "")
    }

    private func declineAndBlock(_ invite: RoomSummary) async {
        guard let inviter = inviterIds[invite.id] else { return }
        busyId = invite.id
        errorMessage = nil
        defer { busyId = nil }
        do {
            try await roomList.decline(invite)
            try await session.ignore(inviter)
        } catch {
            errorMessage = L10n.format("invite.declineAndBlockFailed", "\(error)")
        }
    }
}
