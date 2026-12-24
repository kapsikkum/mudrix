import MudrixCore
import SwiftUI

/// How many of the latest rooms "Jump back in" lists: few, as the room list itself follows right below
private let recentRoomCount = 3

/// The rooms to jump back into: joined, not spaces, newest activity first
func recentRooms(_ rooms: [RoomSummary]) -> [RoomSummary] {
    Array(rooms
        .filter { !$0.isSpace && $0.lastActivity != nil }
        .sorted { ($0.lastActivity ?? 0) > ($1.lastActivity ?? 0) }
        .prefix(recentRoomCount))
}

/// The top of the Home list: what is left to set up, what needs catching up on, the people now playing or listening
/// to something, and the latest rooms. Rows of a `List`; the unverified-session reminder is the
/// `VerificationBanner` above it.
struct HomeWelcome: View {
    @ObservedObject var roomList: RoomListModel
    let onOpenInbox: () -> Void
    /// Opens a room through the shell's path; without it the cards are NavigationLinks
    var onOpenRoom: ((String) -> Void)?

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var showAccount = false
    @State private var friends: [FriendActivity] = []

    /// One direct-chat partner with a live activity, newest first
    struct FriendActivity: Identifiable {
        let roomId: String
        let userId: String
        let name: String
        let avatar: String?
        let activity: ProfileActivity
        var id: String { userId }
    }

    var body: some View {
        let invites = roomList.invites
        let mentions = roomList.mentionRooms
        let recent = recentRooms(roomList.joinedRooms)
        Group {
            if session.avatarUrl == nil {
                heading(String(localized: "timeline.home.setupHeading"))
                Button { showAccount = true } label: {
                    HomeCard(title: String(localized: "timeline.home.profileTitle"), subtitle: String(localized: "timeline.home.profileDesc"),
                             icon: "ph-camera-regular")
                }
                .buttonStyle(.plain)
                .welcomeRow()
            }
            if !invites.isEmpty || !mentions.isEmpty {
                heading(String(localized: "timeline.home.catchUpHeading"), action: String(localized: "timeline.home.inboxLink"),
                        onAction: onOpenInbox)
                ForEach(invites.prefix(3)) { invite in
                    Button(action: onOpenInbox) {
                        HomeCard(title: invite.displayName, subtitle: String(localized: "timeline.home.invitation"),
                                 avatar: invite.avatarUrl, avatarId: invite.avatarId, initial: !invite.isDirect)
                    }
                    .buttonStyle(.plain)
                    .welcomeRow()
                }
                ForEach(mentions.prefix(3)) { room in
                    roomLink(room.id) {
                        HomeCard(title: room.displayName, subtitle: String(localized: "inbox.youWereMentioned"),
                                 avatar: room.avatarUrl, avatarId: room.avatarId, initial: !room.isDirect, unread: roomList.mentionCount(of: room),
                                 mention: true)
                    }
                    .welcomeRow()
                }
            }
            if !friends.isEmpty {
                heading(String(localized: "timeline.home.friendsHeading"))
                ForEach(friends) { friend in
                    roomLink(friend.roomId) {
                        HomeCard(title: friend.name, subtitle: ProfileActivityText.activityLine(friend.activity),
                                 avatar: friend.avatar, avatarId: friend.userId)
                    }
                    .welcomeRow()
                }
            }
            if !recent.isEmpty {
                heading(String(localized: "timeline.home.recentHeading"))
                ForEach(recent) { room in
                    let mentions = roomList.mentionCount(of: room)
                    roomLink(room.id) {
                        HomeCard(title: room.displayName, subtitle: label(room), avatar: room.avatarUrl,
                                 avatarId: room.avatarId, initial: !room.isDirect,
                                 // Counts what the room list's dot shows: muted rooms too, but not thread replies
                                 unread: mentions > 0 ? mentions : max(room.unreadMessages, room.markedUnread ? 1 : 0),
                                 mention: mentions > 0, showsUnreadText: true)
                    }
                    .welcomeRow()
                }
            }
        }
        .task(id: roomList.joinedRooms.count) { await loadFriends() }
        .sheet(isPresented: $showAccount) {
            NavigationStack {
                ProfileSettings()
                    .navigationTitle(String(localized: "settings.profile.title"))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(String(localized: "common.done")) { showAccount = false }
                        }
                    }
            }
            .presentationDragIndicator(.visible)
        }
    }

    /// A card that opens a room: a plain button through the shell's path (no disclosure chevron in
    /// the list), or a NavigationLink when the screen has no path of its own.
    @ViewBuilder
    private func roomLink<Content: View>(_ roomId: String, @ViewBuilder content: () -> Content) -> some View {
        if let onOpenRoom {
            Button { onOpenRoom(roomId) } label: { content() }
                .buttonStyle(.plain)
        } else {
            NavigationLink(value: Route.room(roomId)) { content() }
        }
    }

    /// "Playing X" / "Listening to Y" for each direct-chat partner sharing an activity right now
    private func loadFriends() async {
        guard let client = session.client else { return }
        var seen = Set<String>()
        var rows: [FriendActivity] = []
        for room in roomList.joinedRooms where room.isDirect {
            guard let userId = room.dmUserId, !seen.contains(userId) else { continue }
            seen.insert(userId)
            guard let raw = try? await client.profileFields(userId: userId) else { continue }
            let live = ProfileFields.live(ProfileFields.parse(raw).activities)
            guard let activity = live.first else { continue }
            rows.append(FriendActivity(roomId: room.id, userId: userId, name: room.dmUserName ?? userId,
                                       avatar: room.dmUserAvatar, activity: activity))
        }
        friends = Array(rows.prefix(20))
    }

    private func label(_ room: RoomSummary) -> String {
        if room.isDirect { return String(localized: "timeline.home.dmLabel") }
        if room.isVoice { return String(localized: "timeline.home.voiceLabel") }
        return String(localized: "timeline.home.roomLabel")
    }

    private func heading(_ title: String, action: String? = nil, onAction: (() -> Void)? = nil) -> some View {
        HStack {
            Text(title).font(.wizard(WZ.FontSize.sm, .semibold)).foregroundStyle(theme.textMuted)
            Spacer()
            if let action, let onAction {
                Button(action, action: onAction)
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.accent)
                    .buttonStyle(.plain)
            }
        }
        .padding(.top, WZ.Space.space3)
        .welcomeRow()
    }
}

/// A card on Home and the empty Spaces tab: a picture or an icon, two lines and what is unread
struct HomeCard: View {
    let title: String
    let subtitle: String
    var avatar: String?
    var avatarId: String?
    var initial = false
    var icon: String?
    var unread = 0
    var mention = false
    var showsUnreadText = false
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            if let icon {
                Image(icon)
                    .font(.system(size: WZ.SizeIcon.lg))
                    .foregroundStyle(theme.accent)
                    .frame(width: WZ.SizeAvatar.sm, height: WZ.SizeAvatar.sm)
            } else {
                AvatarView(name: title, url: avatar, id: avatarId, size: WZ.SizeAvatar.sm, initial: initial)
            }
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(title)
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.textPrimary)
                Text(showsUnreadText && unread > 0 && !mention
                     ? "\(subtitle) \u{00B7} \(L10n.format("timeline.home.unreadBadge", unread))"
                     : subtitle)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
            .lineLimit(1)
            Spacer(minLength: 4)
            if mention {
                MentionBadge(count: unread)
            } else if unread > 0 {
                UnreadDot()
            }
        }
        .padding(WZ.Space.space4)
        .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
        .contentShape(Rectangle())
    }
}

private extension View {
    /// A row of the Home list that looks like a card or heading rather than a room
    func welcomeRow() -> some View {
        self
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}
