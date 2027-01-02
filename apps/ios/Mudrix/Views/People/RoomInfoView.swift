import MudrixCore
import SwiftUI

/// The parts of a room's details that the room info screen shows; shared by the first load and live updates.
struct RoomInfoFields: Equatable {
    let name: String
    let topic: String
    let topicBlocks: [RichBlock]
    let avatarUrl: String?
    let hasCustomAvatar: Bool
    let alias: String?
    let pinnedCount: Int
    let isFavourite: Bool
    let memberCount: Int
    let encrypted: Bool
    let historyReaders: HistoryReaders?
    let permissions: RoomPermissions?
    let isPublic: Bool

    init(details: RoomDetails?, room: RoomSummary, partnerAvatar: String?) {
        let custom = details?.avatarUrl
        name = details?.name ?? room.name ?? ""
        topic = details?.topic ?? ""
        topicBlocks = details?.topicBlocks ?? []
        hasCustomAvatar = custom != nil
        if let custom {
            avatarUrl = custom
        } else if room.isDirect, room.dmUserId != nil {
            avatarUrl = partnerAvatar ?? room.dmUserAvatar
        } else if details == nil {
            avatarUrl = room.avatarUrl
        } else {
            avatarUrl = nil
        }
        alias = details?.canonicalAlias
        pinnedCount = details?.pinnedEventIds.count ?? 0
        isFavourite = details?.isFavourite ?? room.isFavourite
        memberCount = details?.memberCount ?? room.memberCount
        encrypted = details?.isEncrypted ?? room.isEncrypted
        historyReaders = details?.historyReaders
        permissions = details?.permissions
        isPublic = details?.isPublic ?? false
    }
}

/// Watches room details while room info is open, dropping callbacks from an old subscription.
@MainActor
final class RoomDetailsObserver: ObservableObject {
    @Published private(set) var details: RoomDetails?
    private var subscription: Subscription?
    private var generation = FetchGeneration()

    func start(client: MudrixClient, roomId: String) {
        stop()
        let token = generation.value
        subscription = client.watchRoomDetails(roomId: roomId) { [weak self] details in
            MainActor.assumeIsolated {
                guard let self, self.generation.isCurrent(token) else { return }
                self.details = details
            }
        }
    }

    func stop() {
        generation.advance()
        subscription?.cancel()
        subscription = nil
        details = nil
    }

    deinit { subscription?.cancel() }
}

struct RoomInfoView: View {
    let room: RoomSummary
    let client: MudrixClient
    /// Gets the new room after an upgrade
    var onRoomReplaced: ((String) -> Void)?
    /// Closes the details and opens the room's chat, at a message if there is one
    var onJump: ((String?) -> Void)?
    /// Replies to a picture from the room's media; nil where you can't post
    var onMediaReply: ((ChatEntry) -> Void)?

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var notifier: MessageNotifier
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @StateObject private var detailsObserver = RoomDetailsObserver()
    @State private var name = ""
    @State private var topic = ""
    @State private var topicBlocks: [RichBlock] = []
    @State private var avatarUrl: String?
    @State private var partnerAvatar: String?
    @State private var hasCustomAvatar = false
    @State private var editing = false
    @State private var memberCount = 0
    @State private var encrypted = false
    @State private var historyReaders: HistoryReaders?
    @State private var isFavourite = false
    @State private var isArchived = false
    @State private var alias: String?
    @State private var canEditName = false
    @State private var canEditTopic = false
    @State private var canEditAvatar = false
    @State private var canInvite = false
    @State private var canPin = false
    @State private var canManageWidgets = false
    @State private var canEnableEncryption = false
    @State private var isPublic = false
    @State private var confirmEncryption = false
    @State private var bridges: [RoomBridge] = []
    @State private var pinnedCount = 0
    @State private var showInvite = false
    @State private var confirmLeave = false
    @State private var reporting = false
    @State private var reportReason = ""
    @State private var saving = false
    @State private var error: String?

    /// A reply in a thread opens the thread over the room's chat
    private func openPinned(_ entry: ChatEntry, _ jump: (String?) -> Void) {
        if let root = entry.threadRoot {
            notifier.threadToOpen = (room.id, root)
            jump(nil)
        } else {
            jump(entry.eventId)
        }
    }

    private func statusChips(_ historyReaders: HistoryReaders) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: WZ.Space.space3) { statusChipRow(historyReaders) }
            VStack(spacing: WZ.Space.space3) { statusChipRow(historyReaders) }
        }
        .padding(.vertical, WZ.Space.space3)
    }

    @ViewBuilder private func statusChipRow(_ historyReaders: HistoryReaders) -> some View {
        let lockText: LocalizedStringKey = encrypted ? "encryption.encrypted" : "encryption.notEncrypted"
        statusChip(lockText, encrypted ? "ph-lock-regular" : "ph-lock-open-regular")
        let history = historyReaders.statusChip
        statusChip(LocalizedStringKey(history.labelKey),
                   history.icon,
                   detail: LocalizedStringKey(history.detailKey))
    }

    @ViewBuilder private func statusChip(_ text: LocalizedStringKey,
                                         _ icon: String,
                                         detail: LocalizedStringKey? = nil) -> some View {
        let chip = HStack(spacing: WZ.Space.space2) {
            Image(icon)
                .font(.system(size: WZ.SizeIcon.xs))
                .accessibilityHidden(true)
            Text(text).font(.wizard(WZ.FontSize.sm, .medium))
        }
        .padding(.horizontal, WZ.Space.space5)
        .padding(.vertical, WZ.Space.space2)
        .background(theme.fill, in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(text))
        if let detail {
            chip.accessibilityHint(Text(detail))
        } else {
            chip
        }
    }

    var body: some View {
        NavigationStack {
            ThemedForm {
                Section {
                    VStack(spacing: WZ.Space.space1) {
                        AvatarView(name: room.displayName, url: avatarUrl, id: room.avatarId, size: WZ.SizeAvatar.xl, initial: !room.isDirect)
                            .padding(.bottom, WZ.Space.space3)
                        Text(name.isEmpty ? room.displayName : name)
                            .font(.wizard(WZ.FontSize.xxl, .bold))
                            .foregroundStyle(theme.textPrimary)
                            .multilineTextAlignment(.center)
                        if let alias { Text(alias).font(.wizard(WZ.FontSize.md)).foregroundStyle(theme.textMuted) }
                        if let historyReaders { statusChips(historyReaders) }
                        if !topicBlocks.isEmpty {
                            RoomTopicView(blocks: topicBlocks)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                }

                if prefs.developerMode {
                    Section {
                        CopyRow(label: "room.settings.general.id", value: room.id)
                    }
                }

                RoomMemberProfileSection(roomId: room.id, client: client) { error = $0 }

                Section {
                    Toggle(isOn: Binding(get: { encrypted }, set: { if $0 { confirmEncryption = true } })) {
                        Text(String(localized: "room.settings.general.e2ee")).foregroundStyle(theme.textPrimary)
                    }
                    .tint(theme.accent)
                    .disabled(encrypted || !canEnableEncryption || saving)
                } footer: {
                    Text(encrypted ? String(localized: "room.settings.general.encryptionEnabledNote")
                                   : String(localized: "room.settings.general.encryptionNote"))
                        .settingsFootnote()
                }

                Section {
                    NavigationLink {
                        MembersView(roomId: room.id)
                    } label: {
                        LabeledContent { Text("\(memberCount)").foregroundStyle(theme.textMuted) } label: { Label(String(localized: "common.members"), image: "ph-users-regular") }
                    }
                    NavigationLink {
                        RoomGeneralView(roomId: room.id, onUpgraded: onRoomReplaced)
                    } label: {
                        Label(String(localized: "room.settings.general.title"), image: "ph-gear-regular")
                    }
                    if let onJump {
                        NavigationLink {
                            RoomSearchView(room: room, client: client) { eventId, root in
                                if let root {
                                    notifier.replyToFocus = (root, eventId)
                                    notifier.threadToOpen = (room.id, root)
                                    onJump(nil)
                                } else {
                                    onJump(eventId)
                                }
                            }
                        } label: {
                            Label(String(localized: "search.title"), image: "ph-magnifying-glass-regular")
                        }
                    }
                    NavigationLink {
                        RoomMediaView(room: room, client: client, onReply: onMediaReply,
                                      onShowInChat: onJump.map { jump in { entry in entry.eventId.map { jump($0) } } })
                    } label: {
                        Label(String(localized: "timeline.mediaLinksAndDocs"), image: "ph-images-regular")
                    }
                    NavigationLink {
                        PinnedMessagesView(room: room, client: client, canPin: canPin,
                                           onJump: onJump.map { jump in { entry in openPinned(entry, jump) } })
                    } label: {
                        LabeledContent { Text("\(pinnedCount)").foregroundStyle(theme.textMuted) } label: { Label(String(localized: "room.header.pinnedMessages"), image: "ph-push-pin-regular") }
                    }
                    if !room.isDirect {
                        NavigationLink {
                            RolesPermissionsView(roomId: room.id)
                        } label: {
                            Label(String(localized: "room.settings.permissions.title"), image: "ph-shield-check-regular")
                        }
                        NavigationLink {
                            AuditLogView(roomId: room.id)
                        } label: {
                            Label(String(localized: "room.settings.auditLog.title"), image: "ph-clipboard-text-regular")
                        }
                        NavigationLink {
                            RoomPacksView(roomId: room.id)
                        } label: {
                            Label(String(localized: "room.settings.emojis.title"), image: "ph-smiley-regular")
                        }
                        NavigationLink {
                            RoomWidgetsView(roomId: room.id, client: client, canManage: canManageWidgets)
                        } label: {
                            Label(String(localized: "room.settings.widgets.title"), image: "ph-puzzle-piece-regular")
                        }
                        if !bridges.isEmpty {
                            NavigationLink {
                                RoomBridgesView(roomId: room.id, bridges: bridges)
                            } label: {
                                HStack {
                                    Label(String(localized: "room.settings.bridges.title"), image: "ph-plugs-connected-regular")
                                    Spacer()
                                    Text("\(bridges.count)")
                                }
                            }
                        }
                    }
                    if canInvite {
                        Button { showInvite = true } label: { Label(String(localized: "room.members.invite"), image: "ph-user-plus-regular") }
                    }
                    CopyButton(title: "room.info.copyLink", image: "ph-link-simple-regular",
                               value: "https://matrix.to/#/\(alias ?? room.id)")
                    Toggle(isOn: Binding(get: { isFavourite }, set: { value in
                        isFavourite = value
                        Task { try? await client.setFavourite(roomId: room.id, favourite: value) }
                    })) {
                        Label(String(localized: "room.favourite"), image: "ph-star-regular")
                    }
                }
                .foregroundStyle(theme.textPrimary)

                if room.isDirect || memberCount > 1 {
                    RoomDirectSection(room: room, client: client, onError: { error = $0 }, onDone: { dismiss() })
                }

                Section {
                    Button { setArchived(!isArchived) } label: {
                        Label(L10n.format(RoomMenu.archiveKey(archived: isArchived)), image: "ph-tray-regular")
                    }
                    Button(role: .destructive) { reporting = true } label: {
                        Label(String(localized: "room.report.button"), image: "ph-flag-regular")
                            .foregroundStyle(theme.danger)
                    }
                    Button(role: .destructive) { confirmLeave = true } label: {
                        Label(room.isDirect ? String(localized: "room.dm.leaveDm") : String(localized: "room.leaveRoom"),
                              image: "ph-sign-out-regular")
                            .foregroundStyle(theme.danger)
                    }
                }
                .foregroundStyle(theme.textPrimary)

                if let error {
                    Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                }
            }
            .tint(theme.control)
            .navigationTitle(room.isDirect ? String(localized: "room.info.conversation") : String(localized: "room.settingsTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if canEditName || canEditTopic || canEditAvatar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(String(localized: "common.edit")) { editing = true }
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button(String(localized: "common.done")) { dismiss() } }
            }
            .sheet(isPresented: $editing) {
                RoomEditView(roomId: room.id, displayName: room.displayName, avatarUrl: avatarUrl,
                             originalName: name, originalTopic: topic,
                             canEditName: canEditName, canEditTopic: canEditTopic, canEditAvatar: canEditAvatar,
                             resetAvatarConfirm: room.isDirect && hasCustomAvatar
                                 ? L10n.format("room.dm.resetAvatarConfirm", room.dmUserName ?? room.displayName) : nil,
                             hasOwnAvatar: hasCustomAvatar,
                             onSaved: load)
            }
            .confirmationDialog(L10n.format("room.info.leaveConfirm", "\(room.displayName)"), isPresented: $confirmLeave, titleVisibility: .visible) {
                Button(String(localized: "common.leave"), role: .destructive) {
                    Task {
                        try? await client.leave(roomId: room.id)
                        dismiss()
                    }
                }
            }
            .alert(String(localized: "room.settings.general.e2ee"), isPresented: $confirmEncryption) {
                Button(String(localized: "common.cancel"), role: .cancel) {}
                Button(String(localized: "common.confirm"), role: .destructive) {
                    Task { await enableEncryption() }
                }
            } message: {
                Text(isPublic
                     ? String(localized: "room.settings.general.encryptionPublicRoomWarning") + "\n\n" + String(localized: "room.settings.general.encryptionConfirm")
                     : String(localized: "room.settings.general.encryptionConfirm"))
            }
            .sheet(isPresented: $showInvite) {
                UserPickerView(mode: .invite(room.id)) { Task { await load() } }
            }
        }
        .alert(String(localized: "room.report.title"), isPresented: $reporting) {
            TextField(String(localized: "common.reasonOptional"), text: $reportReason)
            Button(String(localized: "room.report.button"), role: .destructive) {
                Task { await report() }
            }
            Button(String(localized: "common.cancel"), role: .cancel) { reportReason = "" }
        }
        .task { await load() }
        .onAppear { detailsObserver.start(client: client, roomId: room.id) }
        .onDisappear { detailsObserver.stop() }
        .onChange(of: detailsObserver.details) { _, details in
            if let details {
                apply(details)
                refreshPartnerAvatarIfNeeded(details)
            }
        }
    }

    /// Archives or restores the room; the core keeps it joined and restores it when a newer message comes
    private func setArchived(_ archived: Bool) {
        Task {
            do {
                try await client.setArchived(roomId: room.id, archived: archived)
                isArchived = archived
                error = nil
            } catch let failure {
                error = L10n.format(archived ? "room.archiveFailed" : "room.unarchiveFailed", failure.localizedDescription)
            }
        }
    }

    private func apply(_ info: RoomDetails?) {
        let fields = RoomInfoFields(details: info, room: room, partnerAvatar: partnerAvatar)
        name = fields.name
        topic = fields.topic
        topicBlocks = fields.topicBlocks
        avatarUrl = fields.avatarUrl
        hasCustomAvatar = fields.hasCustomAvatar
        alias = fields.alias
        pinnedCount = fields.pinnedCount
        isFavourite = fields.isFavourite
        memberCount = fields.memberCount
        encrypted = fields.encrypted
        historyReaders = fields.historyReaders
        if let permissions = fields.permissions {
            canEditName = permissions.changeName
            canEditTopic = permissions.changeTopic
            canEditAvatar = permissions.changeAvatar
            canInvite = permissions.invite
            canPin = permissions.pin
            canManageWidgets = permissions.manageWidgets
            canEnableEncryption = permissions.enableEncryption
        }
        isPublic = fields.isPublic
    }

    /// A DM's picture comes from its partner when the room has no picture of its own
    private func refreshPartnerAvatarIfNeeded(_ info: RoomDetails) {
        guard info.avatarUrl == nil, room.isDirect, let partner = room.dmUserId, partnerAvatar == nil else { return }
        Task { @MainActor in
            let avatar = await session.memberProfile(partner, in: room.id).avatarUrl
            partnerAvatar = avatar
            if !hasCustomAvatar {
                avatarUrl = avatar ?? room.dmUserAvatar
            }
        }
    }

    private func load() async {
        let info = try? await client.roomDetails(roomId: room.id)
        if info?.avatarUrl == nil, room.isDirect, let partner = room.dmUserId {
            partnerAvatar = await session.memberProfile(partner, in: room.id).avatarUrl
        }
        apply(info)
        isArchived = room.isArchived
        bridges = await RoomBridge.load(client: client, roomId: room.id)
    }

    private func enableEncryption() async {
        saving = true
        defer { saving = false }
        do {
            try await client.enableEncryption(roomId: room.id)
            encrypted = true
        } catch {
            self.error = L10n.format("room.settings.general.encryptionEnableFailed", error.localizedDescription)
        }
    }

    private func report() async {
        let reason = RoomModeration.reportReason(reportReason)
        reportReason = ""
        do {
            try await client.reportRoom(roomId: room.id, reason: reason)
            CopyToast.shared.show(String(localized: "room.report.sent"))
        } catch {
            CopyToast.shared.show(L10n.format("room.report.failed", error.localizedDescription), .error)
        }
    }
}

struct CreateRoomView: View {
    var spaceId: String?
    /// Set to create a space instead of a room; gets the new space
    var onSpaceCreated: ((String) -> Void)?
    /// Replaces Cancel with Back
    var onBack: (() -> Void)?

    enum Access: Hashable { case spaceMembers, invite, `public` }

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var notifier: MessageNotifier
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var name = ""
    @State private var topic = ""
    @State private var isVoice = false
    @State private var access: Access
    @State private var encrypted = true
    @State private var federate = true
    @State private var listStyle = RoomListStyle.matrix
    @State private var starterRooms = true
    @State private var alias = ""
    @State private var foundersVersion: String?
    @State private var founders: [UserResult] = []
    @State private var pickingFounders = false
    @State private var busy = false
    @State private var error: String?

    init(spaceId: String? = nil, onSpaceCreated: ((String) -> Void)? = nil, onBack: (() -> Void)? = nil) {
        self.spaceId = spaceId
        self.onSpaceCreated = onSpaceCreated
        self.onBack = onBack
        _access = State(initialValue: spaceId == nil ? .invite : .spaceMembers)
    }

    private var isSpace: Bool { onSpaceCreated != nil }
    private var accessOptions: [Access] { spaceId == nil ? [.invite, .public] : [.spaceMembers, .invite, .public] }

    var body: some View {
        NavigationStack {
            ThemedForm {
                Section {
                    TextField(String(localized: "common.name"), text: $name)
                    TextField(String(localized: "room.create.topicOptional"), text: $topic, axis: .vertical).lineLimit(1...3)
                }
                if !isSpace {
                Section {
                    optionRow(String(localized: "room.create.typeChat"), note: String(localized: "room.create.typeChatNote"),
                              icon: "ph-hash-straight-regular", selected: !isVoice) { isVoice = false }
                    optionRow(String(localized: "room.create.typeVoice"), note: String(localized: "room.create.typeVoiceNote"),
                              icon: "ph-speaker-high-regular", selected: isVoice) { isVoice = true }
                } header: {
                    Text(String(localized: "room.create.type")).settingsFootnote()
                }
                }
                Section {
                    ForEach(accessOptions, id: \.self) { option in
                        optionRow(label(option), note: hint(option), icon: icon(option), selected: access == option) {
                            access = option
                            encrypted = option != .public
                        }
                    }
                } header: {
                    Text(String(localized: isSpace ? "space.create.access" : "room.create.access")).settingsFootnote()
                }
                if access == .public {
                    Section {
                        HStack(spacing: WZ.Space.space1) {
                            Text("#").foregroundStyle(theme.textMuted)
                            TextField(String(localized: "room.create.addressPlaceholder"), text: $alias)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            Text(":\(server)").foregroundStyle(theme.textMuted).lineLimit(1)
                        }
                    } header: {
                        Text(String(localized: isSpace ? "space.create.roomAddress" : "room.create.roomAddress")).settingsFootnote()
                    }
                }
                if access != .public && !isSpace {
                    Section {
                        toggleRow(String(localized: "room.create.e2ee"), isOn: $encrypted)
                    } footer: {
                        Text(String(localized: "room.create.e2eeNote")).settingsFootnote()
                    }
                }
                Section {
                    toggleRow(String(localized: "room.create.federation"), isOn: $federate)
                } footer: {
                    Text(String(localized: "room.create.federationNote")).settingsFootnote()
                }
                if isSpace {
                    Section {
                        toggleRow(String(localized: "space.create.starterRooms"), isOn: $starterRooms)
                    } footer: {
                        Text(String(localized: "space.create.starterRoomsNote")).settingsFootnote()
                    }
                }
                if isSpace && spaceId == nil {
                    Section {
                        optionRow(String(localized: "settings.appearance.roomListStyleMatrix"),
                                  icon: "ph-list-bullets-regular", selected: listStyle == .matrix) { listStyle = .matrix }
                        optionRow(String(localized: "settings.appearance.roomListStyleModern"),
                                  icon: "ph-hash-straight-regular", selected: listStyle == .modern) { listStyle = .modern }
                    } header: {
                        Text(String(localized: "settings.appearance.roomListStyle")).settingsFootnote()
                    } footer: {
                        VStack(alignment: .leading, spacing: WZ.Space.space4) {
                            Text(String(localized: "settings.appearance.roomListStyleNote")).settingsFootnote()
                            if listStyle == .modern {
                                Text(String(localized: "room.settings.general.autoJoinNote")).settingsFootnote()
                            }
                        }
                    }
                }
                if foundersVersion != nil {
                    Section {
                        founderRow(name: session.displayName ?? session.userId ?? "", userId: session.userId ?? "",
                                   avatarUrl: session.avatarUrl, onRemove: nil)
                        ForEach(founders, id: \.userId) { founder in
                            founderRow(name: founder.displayName ?? founder.userId, userId: founder.userId,
                                       avatarUrl: founder.avatarUrl) {
                                founders.removeAll { $0.userId == founder.userId }
                            }
                        }
                        Button { pickingFounders = true } label: {
                            Label(String(localized: "common.add"), image: "ph-user-plus-regular")
                        }
                    } header: {
                        Text(String(localized: "room.create.founders")).settingsFootnote()
                    } footer: {
                        Text(String(localized: "room.create.foundersNote")).font(.wizard(WZ.FontSize.sm))
                    }
                }
                if let error {
                    Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                }
            }
            .tint(theme.control)
            .navigationTitle(isSpace ? String(localized: "space.create.title")
                             : spaceId == nil ? String(localized: "nav.newRoom") : String(localized: "space.newRoom"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if let onBack {
                        Button(String(localized: "common.back"), action: onBack)
                    } else {
                        Button(String(localized: "common.cancel")) { dismiss() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(String(localized: "common.create")) { Task { await create() } }
                            .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .task { foundersVersion = await session.foundersRoomVersion() }
            .sheet(isPresented: $pickingFounders) {
                UserPickerView(mode: .select(title: String(localized: "room.create.founders"),
                                             exclude: [session.userId ?? ""] + founders.map(\.userId)) { picked in
                    founders += picked.filter { new in !founders.contains { $0.userId == new.userId } }
                })
            }
        }
    }

    /// A choice with its explanation right under it, ticked when selected
    private func optionRow(_ title: String, note: String? = nil, icon: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: WZ.Space.space5) {
                Image(icon)
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textPrimary)
                    .frame(width: WZ.SizeIcon.lg)
                VStack(alignment: .leading, spacing: WZ.Space.space0) {
                    Text(title).foregroundStyle(theme.textPrimary)
                    if let note { Text(note).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted) }
                }
                Spacer(minLength: WZ.Space.space4)
                if selected {
                    Image("ph-check-bold")
                        .font(.system(size: WZ.SizeIcon.md))
                        .foregroundStyle(theme.accent)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func toggleRow(_ title: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            Text(title).foregroundStyle(theme.textPrimary)
        }
        // The form's tint is the white control colour, meant for its buttons
        .tint(theme.accent)
    }

    private func founderRow(name: String, userId: String, avatarUrl: String?, onRemove: (() -> Void)?) -> some View {
        HStack(spacing: WZ.Space.space5) {
            AvatarView(name: name, url: avatarUrl, id: userId, size: WZ.SizeAvatar.sm)
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(name).foregroundStyle(theme.textPrimary)
                Text(userId).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
            }
            .lineLimit(1)
            Spacer()
            if let onRemove {
                Button(action: onRemove) {
                    Image("ph-x-regular")
                        .font(.system(size: WZ.SizeIcon.sm))
                        .foregroundStyle(theme.textMuted)
                        .frame(width: WZ.Size.touchTarget, height: WZ.Size.touchTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "common.remove"))
            }
        }
    }

    private func label(_ option: Access) -> String {
        switch option {
        case .spaceMembers: String(localized: "room.create.accessStandard")
        case .invite: String(localized: isSpace ? "space.create.accessInvite" : "room.create.accessInvite")
        case .public: String(localized: isSpace ? "space.create.public" : "room.create.accessPublic")
        }
    }

    private func icon(_ option: Access) -> String {
        switch option {
        case .spaceMembers: "ph-users-regular"
        case .invite: "ph-lock-regular"
        case .public: "ph-globe-simple-regular"
        }
    }

    private func hint(_ option: Access) -> String {
        switch option {
        case .spaceMembers: String(localized: "room.create.accessStandardNote")
        case .invite: String(localized: "room.create.accessInviteNote")
        case .public: String(localized: isSpace ? "space.create.accessPublicNote" : "room.create.accessPublicNote")
        }
    }

    private var server: String { String((session.userId ?? "").split(separator: ":", maxSplits: 1).last ?? "") }

    private func create() async {
        busy = true
        defer { busy = false }
        do {
            let roomId = try await session.createRoom(
                name: name.trimmingCharacters(in: .whitespaces),
                topic: topic.isEmpty ? nil : topic,
                isPublic: access == .public, encrypted: encrypted, isVoice: isVoice,
                alias: alias.isEmpty ? nil : alias, spaceId: spaceId, federate: federate,
                spaceMembers: access == .spaceMembers, founders: founders.map(\.userId), roomVersion: foundersVersion,
                isSpace: isSpace, listStyle: isSpace && spaceId == nil ? listStyle : nil)
            if isSpace, starterRooms {
                do { try await session.createStarterRooms(in: roomId, federate: federate) } catch {
                    CopyToast.shared.show(L10n.format("room.create.failed", error.localizedDescription), .error)
                }
            }
            dismiss()
            if let onSpaceCreated { onSpaceCreated(roomId) } else { openRoom(roomId, notifier: notifier) }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
