import MudrixCore
import SwiftUI

@MainActor
func openRoom(_ roomId: String, notifier: MessageNotifier) {
    notifier.roomToOpen = roomId
}

struct MembersView: View {
    let roomId: String

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var members: [Member] = []
    @State private var nonMembers: [Member] = []
    @State private var nonMemberProfiles: [String: MemberDirectory.Profile] = [:]
    @State private var loaded = false
    @State private var search = ""
    @State private var selected: String?
    @State private var showInvite = false
    @State private var canInvite = false
    @State private var canKick = false
    @State private var knockers: [MemberEntry] = []
    @State private var knockError: String?
    @State private var banned: [MemberEntry] = []
    @StateObject private var roleManager = SpaceRoleManager()
    @ObservedObject private var roleTags = RoleTagStore.shared

    private struct Group: Identifiable {
        let id: String
        let title: LocalizedStringKey
        let members: [Member]
        /// A role tag's heading, in place of `title`
        var role: MemberRole?
    }

    private var groups: [Group] {
        let filtered = matching(members)
        let joined = filtered.filter { !$0.isInvite }
        func role(_ member: Member) -> Int {
            member.level >= 100 ? 0 : member.level >= 50 ? 1 : 2
        }
        let sorted = { (list: [Member]) in
            list.sorted { ($0.displayName ?? $0.userId).localizedCaseInsensitiveCompare($1.displayName ?? $1.userId) == .orderedAscending }
        }
        let invited = Group(id: "invited", title: "room.members.invited", members: sorted(filtered.filter(\.isInvite)))
        // A room with role tags groups people by its tags, highest first
        if let tags = roleTags.named(in: roomId) {
            let byRole = Dictionary(grouping: joined) { tags.role(of: $0.userId) }
            let tagged = byRole.keys.sorted { ($0.level ?? .max) > ($1.level ?? .max) }.map { role in
                Group(id: "role-\(role.level.map(String.init) ?? "founder")-\(role.exact)", title: "",
                      members: sorted(byRole[role] ?? []), role: role)
            }
            return (tagged + [invited]).filter { !$0.members.isEmpty }
        }
        return [
            Group(id: "admins", title: "room.members.admins", members: sorted(joined.filter { role($0) == 0 })),
            Group(id: "mods", title: "room.members.moderators", members: sorted(joined.filter { role($0) == 1 })),
            Group(id: "members", title: "common.members", members: sorted(joined.filter { role($0) == 2 })),
            invited,
        ].filter { !$0.members.isEmpty }
    }

    private func matching(_ list: [Member]) -> [Member] {
        guard !search.isEmpty else { return list }
        return list.filter {
            ($0.displayName ?? "").localizedCaseInsensitiveContains(search) || $0.userId.localizedCaseInsensitiveContains(search)
        }
    }

    private var nonMemberMatches: [Member] {
        // Leaving a room drops the name from its member list
        let named = nonMembers.map { member in
            var member = member
            member.displayName = member.displayName ?? nonMemberProfiles[member.userId]?.name
            member.avatarUrl = member.avatarUrl ?? nonMemberProfiles[member.userId]?.avatarUrl
            return member
        }
        return matching(named).sorted {
            if $0.level != $1.level { return $0.level > $1.level }
            return ($0.displayName ?? $0.userId).localizedCaseInsensitiveCompare($1.displayName ?? $1.userId) == .orderedAscending
        }
    }

    /// The banned people the search matches, by name; only loaded for people who may ban
    private var bannedMatches: [MemberEntry] {
        let filtered = search.isEmpty ? banned : banned.filter {
            ($0.displayName ?? "").localizedCaseInsensitiveContains(search) || $0.userId.localizedCaseInsensitiveContains(search)
        }
        return filtered.sorted {
            ($0.displayName ?? $0.userId).localizedCaseInsensitiveCompare($1.displayName ?? $1.userId) == .orderedAscending
        }
    }

    var body: some View {
        ThemedList {
            if canInvite {
                Button { showInvite = true } label: {
                    Label(String(localized: "room.members.invite"), image: "ph-user-plus-regular").foregroundStyle(theme.control)
                }
            }
            if !knockers.isEmpty {
                Section {
                    ForEach(knockers, id: \.userId) { knocker in
                        HStack(spacing: WZ.Space.space5) {
                            AvatarView(name: knocker.displayName ?? knocker.userId, url: knocker.avatarUrl, id: knocker.userId, size: WZ.SizeAvatar.md)
                            Text(knocker.displayName ?? knocker.userId)
                                .font(.wizard(WZ.FontSize.lg, .medium))
                                .foregroundStyle(theme.textPrimary)
                                .lineLimit(1)
                            Spacer(minLength: 0)
                            if RoomModeration.answersKnock(accept: false, canInvite: canInvite, canKick: canKick) {
                                Button { Task { await answer(knocker, accept: false) } } label: {
                                    Image("ph-x-circle-regular")
                                        .font(.system(size: WZ.SizeIcon.md))
                                        .foregroundStyle(theme.danger)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(String(localized: "room.members.reject"))
                            }
                            if RoomModeration.answersKnock(accept: true, canInvite: canInvite, canKick: canKick) {
                                Button { Task { await answer(knocker, accept: true) } } label: {
                                    Image("ph-check-bold")
                                        .font(.system(size: WZ.SizeIcon.md))
                                        .foregroundStyle(theme.accent)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(String(localized: "common.accept"))
                            }
                        }
                    }
                    if let knockError {
                        Text(knockError).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                    }
                } header: {
                    (Text("room.members.pending") + Text("  \(knockers.count)").foregroundStyle(theme.textMuted.opacity(0.7))).settingsFootnote()
                }
            }
            ForEach(groups) { group in
                Section {
                    ForEach(group.members, id: \.userId) { member in
                        Button { selected = member.userId } label: { MemberRow(member: member) }
                            .buttonStyle(.plain)
                            .memberRolesMenu(roleManager, spaceId: roomId, member: member)
                    }
                } header: {
                    if let role = group.role {
                        HStack(spacing: WZ.Space.space2) {
                            RoleIconView(icon: role.icon, size: WZ.FontSize.sm)
                            Text(verbatim: role.label) + Text("  \(group.members.count)").foregroundStyle(theme.textMuted.opacity(0.7))
                        }
                    } else {
                        Text(group.title) + Text("  \(group.members.count)").foregroundStyle(theme.textMuted.opacity(0.7))
                    }
                }
            }
            if !nonMemberMatches.isEmpty {
                Section {
                    ForEach(nonMemberMatches, id: \.userId) { member in
                        Button { selected = member.userId } label: {
                            EntryRow(entry: MemberEntry(userId: member.userId, displayName: member.displayName, avatarUrl: member.avatarUrl,
                                                        reason: roleTags.named(in: roomId)?.role(of: member.userId).label ?? RoleMenu.defaultName(for: member.level)))
                        }
                        .buttonStyle(.plain)
                    }
                } header: {
                    (Text("room.members.nonMembers") + Text("  \(nonMemberMatches.count)").foregroundStyle(theme.textMuted.opacity(0.7))).settingsFootnote()
                }
            }
            if !bannedMatches.isEmpty {
                Section {
                    ForEach(bannedMatches, id: \.userId) { entry in
                        Button { selected = entry.userId } label: { EntryRow(entry: entry) }
                            .buttonStyle(.plain)
                    }
                } header: {
                    (Text("room.members.banned") + Text("  \(bannedMatches.count)").foregroundStyle(theme.textMuted.opacity(0.7))).settingsFootnote()
                }
            }
        }
        .overlay { if !loaded { ProgressView().tint(theme.accent) } }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: String(localized: "room.settings.members.searchMembers"))
        .navigationTitle(String(localized: "common.members"))
        .navigationBarTitleDisplayMode(.inline)
        .roomRoles(for: roomId)
        .spaceRoleManager(roleManager, spaceId: roomId)
        .task { await load() }
        .sheet(item: Binding(get: { selected.map(IdentifiedString.init) }, set: { selected = $0?.id })) { item in
            UserProfileSheet(userId: item.id, roomId: roomId) { Task { await load() } }
        }
        .task(id: nonMembers.map(\.userId)) {
            await withTaskGroup(of: (String, MemberDirectory.Profile).self) { group in
                for member in nonMembers where member.displayName == nil && nonMemberProfiles[member.userId] == nil {
                    let userId = member.userId
                    group.addTask { (userId, await session.memberProfile(userId, in: nil)) }
                }
                for await (userId, profile) in group { nonMemberProfiles[userId] = profile }
            }
        }
        .sheet(isPresented: $showInvite) {
            UserPickerView(mode: .invite(roomId)) { Task { await load() } }
        }
    }

    private func load() async {
        guard let client = session.client else { return }
        MemberDirectory.shared.forget(roomId: roomId)
        members = (try? await client.members(roomId: roomId)) ?? []
        let permissions = (try? await client.roomDetails(roomId: roomId))?.permissions
        canInvite = permissions?.invite ?? false
        canKick = permissions?.kick ?? false
        knockers = RoomModeration.showsKnocks(canInvite: canInvite, canKick: canKick)
            ? ((try? await client.membersInState(roomId: roomId, membership: "knock")) ?? [])
            : []
        banned = permissions?.ban == true
            ? ((try? await client.membersInState(roomId: roomId, membership: "ban")) ?? [])
            : []
        nonMembers = permissions?.changePermissions == true ? (try? await client.roleHoldersOutside(roomId: roomId)) ?? [] : []
        loaded = true
    }

    private func answer(_ knocker: MemberEntry, accept: Bool) async {
        guard let client = session.client else { return }
        do {
            if accept {
                try await client.acceptKnock(roomId: roomId, userId: knocker.userId)
            } else {
                try await client.rejectKnock(roomId: roomId, userId: knocker.userId)
            }
            knockError = nil
            await load()
        } catch {
            knockError = accept ? error.localizedDescription
                : L10n.format("room.members.rejectFailed", error.localizedDescription)
        }
    }
}

struct IdentifiedString: Identifiable, Hashable { let id: String }

/// Someone in the members list who is not in the room, with their role or the ban reason under the name
private struct EntryRow: View {
    let entry: MemberEntry
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space5) {
            AvatarView(name: entry.displayName ?? entry.userId, url: entry.avatarUrl, id: entry.userId, size: WZ.SizeAvatar.md)
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(entry.displayName ?? entry.userId)
                    .font(.wizard(WZ.FontSize.lg, .medium))
                    .foregroundStyle(theme.textPrimary)
                if let reason = entry.reason, !reason.isEmpty {
                    Text(verbatim: reason).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                } else if entry.displayName != nil {
                    Text(entry.userId).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                }
            }
            .lineLimit(1)
            Spacer()
        }
        .contentShape(Rectangle())
    }
}

/// A person in the members list. With `worn`, a preview of your own row: it draws those cosmetics, and no role.
struct MemberRow: View {
    let member: Member
    var worn: ExtendedProfile? = nil
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @Environment(\.roomRoles) private var roomRoles
    @State private var presence: Presence?
    @State private var statusMode: StatusMode?
    @State private var activityLine: ProfileActivityText.MemberLine?
    @State private var fetchedStatus: String?

    /// Your own status from the session, anyone else's from their cached profile
    private var status: String? {
        guard member.userId == session.userId else { return fetchedStatus }
        guard let own = session.customStatus, !own.text.isEmpty else { return nil }
        if let expiresAt = own.expiresAt, Double(expiresAt) / 1000 <= Date.now.timeIntervalSince1970 { return nil }
        return own.text
    }

    var body: some View {
        HStack(spacing: WZ.Space.space5) {
            CosmeticAvatar(userId: member.userId, name: member.displayName ?? member.userId,
                           url: member.avatarUrl, size: WZ.SizeAvatar.md,
                           presence: presence, presenceRingColor: theme.groupedRow,
                           dot: StatusFields.dot(presence, mode: statusMode), worn: worn)
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                CosmeticName(userId: member.userId, worn: worn) {
                    Text(member.displayName ?? member.userId)
                        .font(.wizard(WZ.FontSize.lg, .medium))
                        .foregroundStyle(roomRoles.color(of: member.userId) ?? theme.textPrimary)
                }
                if let line = activityLine {
                    HStack(spacing: WZ.Space.space2) {
                        Image(line.isMusic ? "ph-music-note-regular" : "ph-game-controller-regular")
                            .font(.system(size: WZ.SizeIcon.xs))
                        Text(verbatim: line.text).lineLimit(1)
                        if line.more > 0 { Text(verbatim: "+\(line.more)").foregroundStyle(theme.textMuted) }
                    }
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.accent)
                    .accessibilityElement(children: .combine)
                } else if let status {
                    Text(verbatim: status).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                } else if member.displayName != nil {
                    Text(member.userId).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                }
            }
            .lineLimit(1)
            Spacer()
            if worn == nil {
                if let role = member.isInvite ? nil : roomRoles.tagRole(of: member.userId) {
                    RoleTagBadge(role: role)
                } else {
                    RoleBadge(level: member.level)
                }
            }
        }
        .contentShape(Rectangle())
        .task(id: "\(member.userId)|\(prefs.showPresenceDots)") {
            guard prefs.showPresenceDots, let client = session.client else {
                presence = nil
                statusMode = nil
                return
            }
            if let cached = PresenceCache.shared.cached(member.userId) {
                presence = cached
            } else {
                presence = await session.presence(of: member.userId)
            }
            statusMode = await StatusFields.read(client: client, userId: member.userId)
        }
        .task(id: member.userId) {
            guard let client = session.client else { return }
            let profile = await CosmeticCache.shared.profile(member.userId, client: client)
            activityLine = ProfileActivityText.memberLine(ProfileFields.live(profile?.activities ?? []))
            fetchedStatus = member.isInvite ? nil : profile.flatMap { ProfileFields.liveStatus($0) }
        }
    }
}

/// The member's role, tinted in its colour as on the web
struct RoleBadge: View {
    let level: Int64
    @Environment(\.theme) private var theme

    private var role: (text: LocalizedStringKey, color: Color) {
        switch level {
        case .max: ("room.members.founder", theme.roleFounder)
        case 100...: ("room.members.admin", theme.roleAdmin)
        case 50..<100: ("room.members.moderator", theme.roleModerator)
        default: ("room.members.member", theme.roleMember)
        }
    }

    var body: some View {
        Text(role.text)
            .font(.wizard(WZ.FontSize.xs, .semibold))
            .foregroundStyle(role.color)
            .padding(.horizontal, WZ.Space.space3)
            .padding(.vertical, WZ.Space.space1)
            .background(role.color.opacity(0.15), in: Capsule())
            // Opaque below the tint, to read over any nameplate
            .background(theme.bgSecondary, in: Capsule())
    }
}

struct UserProfileSheet: View {
    let userId: String
    var roomId: String?
    var onChange: (() -> Void)?
    /// Shown on your own profile, to open Settings from it
    var onOpenSettings: (() -> Void)?
    /// Presented full screen rather than as a sheet: it keeps a navigation bar with Done, a sheet closes by swipe
    var fullScreen = false

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var notifier: MessageNotifier
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var roleTags = RoleTagStore.shared
    @Environment(\.theme) private var theme
    @State private var name: String?
    @State private var avatarUrl: String?
    @State private var statusText: String?
    @State private var extended = ExtendedProfile()
    /// Whether the extended-profile request answered (or failed), so the Activity tab can tell
    /// loading, no activity and unavailable apart instead of showing a blank page (#408)
    @State private var extendedLoaded = false
    @State private var extendedFailed = false
    @State private var software: HomeserverSoftware?
    @State private var rights = RoleRights(ownLevel: 0, canEditLevels: false)
    @State private var level: Int64 = 0
    @State private var isMember = false
    @State private var isNonMember = false
    @State private var canInvite = false
    @State private var canKick = false
    @State private var canBan = false
    @State private var ban: MemberEntry?
    @State private var canUnban = false
    @State private var canRemoveMessages = false
    @State private var messagesToRemove: [String] = []
    @State private var confirm: Action?
    @State private var reason = ""
    @State private var busy = false
    @State private var error: String?
    @State private var tab: ProfileTab = .details
    @State private var mutual: MutualRooms?
    /// Nil until the core has answered: the button then says neither "open" nor "start"
    @State private var hasChat: Bool?

    enum Action: Identifiable { case kick, ban, unban, ignore, report; var id: Self { self } }

    /// The parts of a profile the sheet shows, as the web's full profile and Android's profile card split them
    enum ProfileTab: String, CaseIterable, Hashable {
        case details, activity, mutual

        var titleKey: String {
            switch self {
            case .details: return "profile.tabs.details"
            case .activity: return "profile.tabs.activity"
            case .mutual: return "profile.tabs.mutualRooms"
            }
        }
    }

    /// The Details / Activity / Mutual Rooms strip under the header
    private var profileTabs: some View {
        HStack(spacing: WZ.Space.space1) {
            ForEach(ProfileTab.allCases, id: \.self) { option in tabButton(option) }
        }
        .padding(WZ.Space.space1)
        .background(theme.fill, in: Capsule())
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: WZ.Space.space2, leading: WZ.Space.space6,
                                  bottom: WZ.Space.space3, trailing: WZ.Space.space6))
    }

    /// One tab; the Mutual Rooms one carries the same count as the header line (rooms plus spaces)
    private func tabButton(_ option: ProfileTab) -> some View {
        let isActive = tab == option
        let count = option == .mutual ? (mutual?.total ?? 0) : 0
        return Button {
            tab = option
        } label: {
            HStack(spacing: WZ.Space.space3) {
                Text(String(localized: String.LocalizationValue(option.titleKey)))
                    .font(.wizard(WZ.FontSize.sm, isActive ? .semibold : .regular))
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

    /// The line under the name: how many rooms and spaces are shared, or that there are none; nothing while unknown
    private var mutualLine: String? {
        guard let mutual else { return nil }
        return mutual.isEmpty
            ? String(localized: "profile.mutualEmpty")
            : L10n.plural("profile.mutualRooms", count: mutual.total, mutual.total)
    }

    private func pillLabel(_ title: String) -> some View {
        Text(title)
            .font(.wizard(WZ.FontSize.md, .semibold))
            .foregroundStyle(theme.textPrimary)
            .frame(maxWidth: .infinity)
            .frame(height: WZ.Space.space10)
            .background(theme.bgTertiary, in: Capsule())
            .contentShape(Capsule())
    }

    /// The "..." button over the banner: copying the ID and the link, then the moderation actions
    private var profileMenu: some View {
        Menu {
            Button { UIPasteboard.general.string = userId } label: {
                Label(menu: String(localized: "profile.copyId"), icon: "ph-copy-regular")
            }
            Button { UIPasteboard.general.string = "https://matrix.to/#/\(userId)" } label: {
                Label(menu: String(localized: "common.copyLink"), icon: "ph-link-simple-regular")
            }
            if !isMe {
                Divider()
                if canRemoveMessages {
                    Button(role: .destructive) { Task { await prepareRemoval() } } label: {
                        Label(menu: String(localized: "profile.removeMessages"), icon: "ph-eraser-regular", destructive: true)
                    }
                    .disabled(busy)
                }
                if canKick {
                    Button(role: .destructive) { confirm = .kick } label: {
                        Label(menu: String(localized: "room.members.kick"), icon: "ph-user-minus-regular", destructive: true)
                    }
                }
                if canBan {
                    Button(role: .destructive) { confirm = .ban } label: {
                        Label(menu: String(localized: "room.members.ban"), icon: "ph-prohibit-regular", destructive: true)
                    }
                }
                Button(role: .destructive) { confirm = .ignore } label: {
                    Label(menu: String(localized: "profile.ignoreUser"), icon: "ph-eye-slash-regular", destructive: true)
                }
                Button(role: .destructive) { confirm = .report } label: {
                    Label(menu: String(localized: "settings.account.reportUser"), icon: "ph-flag-regular", destructive: true)
                }
            }
        } label: {
            Image("ph-dots-three-bold")
                .foregroundStyle(theme.textPrimary)
                .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                .background(theme.bgPrimary.opacity(0.6), in: Circle())
                .contentShape(Circle())
                .minTouchTarget()
        }
        .accessibilityLabel(String(localized: "common.more"))
    }

    /// The role next to the handle
    @ViewBuilder
    private var roleBadge: some View {
        if isMember || isNonMember {
            if let role = roleTags.named(in: roomId)?.role(of: userId) {
                RoleTagBadge(role: role)
            } else {
                RoleBadge(level: level)
            }
        }
    }

    /// Mutual rooms and the main buttons, then the details, still on the card
    private var cardDetails: some View {
        VStack(spacing: WZ.Space.space3) {
            if let mutualLine {
                Button { tab = .mutual } label: {
                    Text(mutualLine)
                        .font(.wizard(WZ.FontSize.md, .medium))
                        .foregroundStyle(theme.accent)
                }
                .buttonStyle(.plain)
            }
            if !isMe {
                Button { Task { await message() } } label: { pillLabel(messageLabel) }
                    .buttonStyle(.plain)
                    .disabled(busy)
            }
            if isMe, let onOpenSettings {
                Button(action: onOpenSettings) { pillLabel(String(localized: "common.settings")) }
                    .buttonStyle(.plain)
            }
            ProfileAboutView(profile: extended)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, WZ.Space.space6)
        .padding(.top, WZ.Space.space3)
    }

    private var messageLabel: String {
        switch hasChat {
        case true?: String(localized: "room.openChat")
        case false?: String(localized: "room.dm.startChat")
        case nil: String(localized: "profile.message")
        }
    }

    /// The profile with cosmetic packs left out when they are switched off
    private var shown: ExtendedProfile {
        var profile = extended
        profile.avatarDecoration = CosmeticPacks.resolve(extended.avatarDecoration, showPacks: prefs.showCosmeticPacks)
        profile.profileFrame = CosmeticPacks.resolve(extended.profileFrame, showPacks: prefs.showCosmeticPacks)
        profile.profileEffect = CosmeticPacks.resolve(extended.profileEffect, showPacks: prefs.showCosmeticPacks)
        return profile
    }

    private var isMe: Bool { userId == session.userId }

    var body: some View {
        NavigationStack {
            ThemedList {
                Section {
                    ProfileCardView(userId: userId, name: name ?? userId, avatarUrl: avatarUrl, status: statusText,
                                    profile: shown, software: software,
                                    menu: { profileMenu }, handleBadge: { roleBadge }, below: { cardDetails })
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                }
                profileTabs
                switch tab {
                case .details:
                    if !isMe { ProfileNoteSection(userId: userId) }
                    if !isMe { ProfileVerificationSection(userId: userId) }
                    if let roomId, isMember || isNonMember, rights.canChange(targetLevel: level, isSelf: isMe) {
                        Section {
                            RoleMenu(roomId: roomId, userId: userId, currentLevel: level, rights: rights) {
                                Task { await load(); onChange?() }
                            }
                        }
                    }
                    if canInvite {
                        Section {
                            Button { Task { await invite() } } label: {
                                Label(String(localized: "common.invite"), image: "ph-user-plus-regular")
                            }
                            .disabled(busy)
                        }
                    }
                    if roomId != nil, let ban, canUnban {
                        Section {
                            Button { confirm = .unban } label: {
                                Label(String(localized: "room.members.unban"), image: "ph-arrow-counter-clockwise-regular")
                            }
                            .disabled(busy)
                        } header: {
                            Text("room.members.banned").settingsFootnote()
                        } footer: {
                            if let reason = ban.reason, !reason.isEmpty { Text(verbatim: reason) }
                        }
                    }
                case .activity:
                    ProfileActivityCards(profile: extended, loaded: extendedLoaded, failed: extendedFailed)
                case .mutual:
                    if !isMe {
                        MutualRoomsSection(
                            mutual: mutual,
                            onOpenRoom: { roomId in
                                dismiss()
                                openRoom(roomId, notifier: notifier)
                            },
                            onOpenSpace: { spaceId in
                                dismiss()
                                notifier.spaceToOpen = spaceId
                            })
                    }
                }
                if let error {
                    Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                }
            }
            .contentMargins(.top, 0, for: .scrollContent)
            .tint(theme.control)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(fullScreen ? .visible : .hidden, for: .navigationBar)
            .toolbar {
                if fullScreen {
                    ToolbarItem(placement: .confirmationAction) { Button(String(localized: "common.done")) { dismiss() } }
                }
            }
            .alert(alertTitle, isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }),
                   presenting: confirm) { action in
                if action != .ignore && action != .unban { TextField(String(localized: "common.reasonOptional"), text: $reason) }
                Button(actionTitle(action), role: action == .unban ? nil : .destructive) { Task { await perform(action) } }
                Button(String(localized: "common.cancel"), role: .cancel) {}
            } message: { action in
                if action == .report { Text(String(localized: "settings.account.reportUserDesc")) }
                if action == .unban { Text(L10n.format("room.members.unbanConfirmMessage", "\(name ?? userId)")) }
            }
            .alert(L10n.format("profile.removeMessagesConfirmTitle", "\(name ?? userId)"),
                   isPresented: Binding(get: { !messagesToRemove.isEmpty }, set: { if !$0 { messagesToRemove = [] } })) {
                Button(L10n.plural("profile.removeMessagesConfirmButton", count: messagesToRemove.count, messagesToRemove.count),
                       role: .destructive) {
                    let ids = messagesToRemove
                    Task { await removeMessages(ids) }
                }
                Button(String(localized: "common.cancel"), role: .cancel) {}
            } message: {
                Text(L10n.plural("profile.removeMessagesConfirmBody", count: messagesToRemove.count,
                                 messagesToRemove.count, "\(name ?? userId)"))
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task { await load() }
        .task(id: userId) { await loadMutual() }
        .task(id: userId) { await loadHasChat() }
        .task(id: "\(userId)|\(prefs.showHomeserverSoftware)") { await loadSoftware() }
    }

    private func loadMutual() async {
        mutual = nil
        guard !isMe, let client = session.client else { return }
        mutual = await MutualRoomsLookup.load(client: client, userId: userId)
    }

    private func loadHasChat() async {
        hasChat = nil
        guard !isMe, let client = session.client else { return }
        do {
            hasChat = try await client.existingDm(userId: userId) != nil
        } catch {
            // The button keeps its neutral label
        }
    }

    private func loadSoftware() async {
        software = nil
        guard prefs.showHomeserverSoftware else { return }
        software = await session.homeserverSoftware(of: userId)
    }

    private var alertTitle: String {
        let who = name ?? userId
        switch confirm {
        case .kick: return L10n.format("room.members.kickConfirm", "\(who)")
        case .ban: return L10n.format("room.members.banConfirm", "\(who)")
        case .unban: return L10n.format("room.members.unbanConfirm", "\(who)")
        case .ignore: return L10n.format("profile.ignoreUserConfirmTitle", "\(who)")
        case .report: return String(localized: "settings.account.reportUserTitle")
        case nil: return ""
        }
    }

    private func actionTitle(_ action: Action) -> LocalizedStringKey {
        switch action {
        case .kick: return "room.members.kick"
        case .ban: return "room.members.ban"
        case .unban: return "room.members.unban"
        case .ignore: return "profile.ignoreUser"
        case .report: return "timeline.reportShort"
        }
    }

    private func load() async {
        isNonMember = false
        canInvite = false
        extendedLoaded = false
        extendedFailed = false
        if let roomId, let client = session.client,
           let member = (try? await client.members(roomId: roomId))?.first(where: { $0.userId == userId }) {
            name = member.displayName
            avatarUrl = member.avatarUrl
            level = member.level
            isMember = true
            rights = await RoleRights.load(client: client, roomId: roomId)
            if !isMe, let permissions = (try? await client.roomDetails(roomId: roomId))?.permissions {
                canKick = permissions.kick && level < rights.ownLevel
                canBan = permissions.ban && level < rights.ownLevel
                canRemoveMessages = permissions.redactOthers && level < rights.ownLevel
            }
        } else if let roomId, let client = session.client, !isMe,
                  let entry = (try? await client.membersInState(roomId: roomId, membership: "ban"))?.first(where: { $0.userId == userId }) {
            // Not in the room but banned from it: people who may ban can lift it from here
            ban = entry
            name = entry.displayName
            avatarUrl = entry.avatarUrl
            canUnban = (try? await client.roomDetails(roomId: roomId))?.permissions.ban ?? false
        } else if let roomId, let client = session.client, !isMe,
                  let member = (try? await client.roleHoldersOutside(roomId: roomId))?.first(where: { $0.userId == userId }) {
            name = member.displayName
            avatarUrl = member.avatarUrl
            level = member.level
            rights = await RoleRights.load(client: client, roomId: roomId)
            isNonMember = true
            if let permissions = (try? await client.roomDetails(roomId: roomId))?.permissions {
                canInvite = permissions.invite
                canBan = permissions.ban && level < rights.ownLevel
                canRemoveMessages = permissions.redactOthers && level < rights.ownLevel
            }
        }
        // The whole profile in one request; a server without extended profiles just has nothing extra.
        // The outcome is kept either way, so the Activity tab distinguishes a failure from an
        // honest "no activity" (#408)
        var statusEmoji = ""
        if let client = session.client {
            do {
                let fields = try await client.profileFields(userId: userId)
                extended = ProfileFields.parse(fields)
                extendedLoaded = true
                statusEmoji = StatusFields.keys.lazy.compactMap { fields.object?[$0] }.first.map { StatusFields.emoji(of: $0) } ?? ""
            } catch {
                extendedFailed = true
            }
        } else {
            extendedFailed = true
        }
        if let profile = await session.profile(of: userId) {
            name = name ?? profile.displayName
            avatarUrl = avatarUrl ?? profile.avatarUrl
            let expired = profile.customStatus?.expiresAt.map { Double($0) / 1000 < Date.now.timeIntervalSince1970 } ?? false
            statusText = expired ? nil : profile.customStatus.map { StatusEmoji.join(statusEmoji, $0.text) }
        }
    }

    /// Looks up the person's recent messages and asks before removing them, or says there are none
    private func prepareRemoval() async {
        guard let roomId, let client = session.client else { return }
        let ids = (try? await client.recentUserMessages(roomId: roomId, userId: userId)) ?? []
        if ids.isEmpty {
            CopyToast.shared.show(String(localized: "profile.noMessagesToRemove"), .note)
        } else {
            messagesToRemove = ids
        }
    }

    private func removeMessages(_ ids: [String]) async {
        guard let roomId else { return }
        busy = true
        defer { busy = false }
        do {
            try await session.requireClient.redactEvents(roomId: roomId, eventIds: ids)
        } catch {
            self.error = L10n.format("profile.removeMessagesFailed", error.localizedDescription)
        }
    }

    private func invite() async {
        guard let roomId else { return }
        busy = true
        defer { busy = false }
        do {
            try await session.requireClient.invite(roomId: roomId, userId: userId)
            onChange?()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func message() async {
        busy = true
        defer { busy = false }
        do {
            let roomId = try await session.startDirectMessage(with: userId)
            dismiss()
            openRoom(roomId, notifier: notifier)
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func perform(_ action: Action) async {
        let reason = reason.isEmpty ? nil : reason
        self.reason = ""
        if action == .report {
            // Goes to the reporter's homeserver admins; the profile stays open
            do {
                try await session.requireClient.reportUser(userId: userId, reason: reason ?? "")
                CopyToast.shared.show(String(localized: "settings.account.reportUserSuccess"))
            } catch {
                self.error = L10n.format("settings.account.reportUserFailed", error.localizedDescription)
            }
            return
        }
        do {
            switch action {
            case .kick: if let roomId { try await session.requireClient.kick(roomId: roomId, userId: userId, reason: reason) }
            case .ban: if let roomId { try await session.requireClient.ban(roomId: roomId, userId: userId, reason: reason) }
            case .unban: if let roomId { try await session.requireClient.unban(roomId: roomId, userId: userId) }
            case .ignore: try await session.ignore(userId)
            case .report: break
            }
            onChange?()
            dismiss()
        } catch {
            self.error = action == .unban
                ? L10n.format("room.members.unbanFailed", error.localizedDescription)
                : error.localizedDescription
        }
    }
}

struct UserPickerView: View {
    enum Mode {
        case invite(String)
        case directMessage
        case select(title: String, exclude: [String], onSelect: ([UserResult]) -> Void)
    }

    let mode: Mode
    var onDone: (() -> Void)?

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var notifier: MessageNotifier
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var query = ""
    @State private var results: [UserResult] = []
    @State private var selected: [UserResult] = []
    @State private var members: Set<String> = []
    /// The people a tap opens an existing chat with, instead of starting one
    @State private var withChat: Set<String> = []
    @State private var searching = false
    @State private var busy = false
    @State private var error: String?

    private var isInvite: Bool {
        switch mode {
        case .invite, .select: true
        case .directMessage: false
        }
    }

    /// Yourself, anyone the caller leaves out and, when inviting, the people already in the room
    private var excluded: Set<String> {
        var ids = members
        if let own = session.userId { ids.insert(own) }
        if case .select(_, let exclude, _) = mode { ids.formUnion(exclude) }
        return ids
    }

    private var title: String {
        switch mode {
        case .invite: String(localized: "room.members.invite")
        case .directMessage: String(localized: "common.newDm")
        case .select(let title, _, _): title
        }
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespaces) }

    /// Recently invited or messaged people and direct chats, filtered by the search
    private var recent: [UserResult] {
        let all = RecentPeople.suggestions(session).filter { !excluded.contains($0.userId) }
        guard !trimmed.isEmpty else { return Array(all.prefix(RecentPeople.limit)) }
        return all.filter {
            ($0.displayName ?? "").localizedCaseInsensitiveContains(trimmed) || $0.userId.localizedCaseInsensitiveContains(trimmed)
        }
    }

    /// Directory results under the recent people, without anyone already shown there; a typed Matrix ID comes first
    private var directory: [UserResult] {
        guard !trimmed.isEmpty else { return [] }
        let shown = Set(recent.map(\.userId))
        var list = results.filter { !excluded.contains($0.userId) && !shown.contains($0.userId) }
        if trimmed.hasPrefix("@"), trimmed.contains(":"), !excluded.contains(trimmed),
           !shown.contains(trimmed), !results.contains(where: { $0.userId == trimmed }) {
            list.insert(UserResult(userId: trimmed), at: 0)
        }
        return list
    }

    private var hint: String? {
        if trimmed.isEmpty { return recent.isEmpty ? String(localized: "room.members.searchHint") : nil }
        if recent.isEmpty && directory.isEmpty && !searching { return String(localized: "room.members.noOneFound") }
        return nil
    }

    var body: some View {
        NavigationStack {
            ThemedList {
                if !selected.isEmpty {
                    Section {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: WZ.Space.space4) {
                                ForEach(selected, id: \.userId) { user in
                                    Button { toggle(user) } label: {
                                        HStack(spacing: WZ.Space.space3) {
                                            AvatarView(name: user.displayName ?? user.userId, url: user.avatarUrl, id: user.userId, size: WZ.SizeAvatar.xs)
                                            Text(user.displayName ?? user.userId).font(.wizard(WZ.FontSize.md, .medium))
                                            Image("ph-x-regular").font(.system(size: WZ.SizeIcon.xs, weight: .bold))
                                        }
                                        .foregroundStyle(theme.textPrimary)
                                        .padding(.leading, WZ.Space.space2).padding(.trailing, WZ.Space.space4).padding(.vertical, WZ.Space.space2)
                                        .background(theme.fill, in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
                if !recent.isEmpty {
                    Section(String(localized: "invite.recent")) {
                        ForEach(recent, id: \.userId) { row($0) }
                    }
                }
                if !directory.isEmpty {
                    Section {
                        ForEach(directory, id: \.userId) { row($0) }
                    } header: {
                        if !recent.isEmpty { Text(String(localized: "invite.directory")) }
                    }
                }
                if let hint {
                    Section {} footer: { Text(hint).font(.wizard(WZ.FontSize.sm)) }
                }
                if let error {
                    Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: String(localized: "room.members.searchPlaceholder"))
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .task(id: query) {
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
                searching = true
                results = await session.searchUsers(trimmed)
                searching = false
            }
            .task {
                guard case .invite(let roomId) = mode, let client = session.client else { return }
                members = Set(((try? await client.members(roomId: roomId)) ?? []).map(\.userId))
            }
            .task(id: shownIds) { await loadChats() }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "common.cancel")) { dismiss() } }
                if case .select(_, _, let onSelect) = mode {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(String(localized: "common.add")) {
                            onSelect(selected)
                            dismiss()
                        }
                        .disabled(selected.isEmpty)
                    }
                } else if isInvite {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(String(localized: "common.invite")) { Task { await invite() } }
                            .disabled(selected.isEmpty || busy)
                    }
                }
            }
            .tint(theme.control)
        }
    }

    private func row(_ user: UserResult) -> some View {
        Button { pick(user) } label: {
            HStack(spacing: WZ.Space.space5) {
                AvatarView(name: user.displayName ?? user.userId, url: user.avatarUrl, id: user.userId, size: WZ.SizeAvatar.md)
                VStack(alignment: .leading, spacing: WZ.Space.space0) {
                    Text(user.displayName ?? user.userId)
                        .font(.wizard(WZ.FontSize.lg, .medium)).foregroundStyle(theme.textPrimary)
                    if user.displayName != nil {
                        Text(user.userId).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                    }
                }
                .lineLimit(1)
                Spacer()
                if isInvite {
                    Image(selected.contains { $0.userId == user.userId } ? "ph-check-circle-fill" : "ph-circle-regular")
                        .foregroundStyle(theme.accent)
                } else if withChat.contains(user.userId) {
                    Text(String(localized: "room.openChat")).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    private var shownIds: [String] { (recent + directory).map(\.userId) }

    private func loadChats() async {
        guard !isInvite, let client = session.client else { return }
        for userId in shownIds {
            do {
                if try await client.existingDm(userId: userId) != nil {
                    withChat.insert(userId)
                } else {
                    withChat.remove(userId)
                }
            } catch {
                // Nobody by that ID, or the list changed meanwhile: leaves the row as it is
            }
        }
    }

    private func toggle(_ user: UserResult) {
        if let index = selected.firstIndex(where: { $0.userId == user.userId }) {
            selected.remove(at: index)
        } else {
            selected.append(user)
        }
    }

    private func pick(_ user: UserResult) {
        if isInvite { toggle(user); return }
        Task {
            busy = true
            defer { busy = false }
            do {
                let roomId = try await session.startDirectMessage(with: user.userId)
                RecentPeople.record([user], session: session)
                dismiss()
                openRoom(roomId, notifier: notifier)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func invite() async {
        guard case .invite(let roomId) = mode, let client = session.client else { return }
        busy = true
        defer { busy = false }
        var failed: [(userId: String, reason: String)] = []
        for user in selected {
            do {
                try await client.invite(roomId: roomId, userId: user.userId)
            } catch {
                failed.append((user.userId, error.localizedDescription))
            }
        }
        RecentPeople.record(selected.filter { user in !failed.contains { $0.userId == user.userId } }, session: session)
        onDone?()
        if failed.isEmpty {
            dismiss()
        } else {
            // Each person with the server's reason, so a mixed failure says who failed why
            error = L10n.format("invite.inviteFailed", failed.map { "\($0.userId): \($0.reason)" }.joined(separator: "\n"))
            selected.removeAll { user in !failed.contains { $0.userId == user.userId } }
        }
    }
}
