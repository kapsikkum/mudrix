import Foundation
import SwiftUI
import MudrixCore

struct MainTabView: View {
    enum Tab: String, CaseIterable { case home, dms, spaces, me }

    @ObservedObject var roomList: RoomListModel
    @EnvironmentObject private var notifier: MessageNotifier
    @EnvironmentObject private var calls: CallManager
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.theme) private var theme

    @State private var tab: Tab = .home
    @State private var paths: [Tab: [Route]] = [:]
    @State private var profileIcon: UIImage?
    @State private var settingsPopToRoot = 0
    @State private var showCreateSpace = false
    @State private var showInbox = false
    /// The invite whose notification opened the inbox
    @State private var inboxInvite: String?
    /// The sender whose profile a tapped friend-request notification opens
    @State private var friendRequestProfile: IdentifiedString?
    @State private var linkedUser: IdentifiedString?
    @State private var showExplore = false
    @State private var showAccounts = false
    @State private var showSettings = false
    @State private var showCallServer = false
    @State private var settingsInitialPage: SettingsView.Page?
    @State private var rail = RailNavigator()
    /// A voice room you aren't in opens as a sheet to join from, instead of a page
    @State private var voiceSheet: IdentifiedString?
    /// Where the voice room's sheet asked to go, opened once the sheet is gone
    @State private var routeAfterVoiceSheet: Route?
    @State private var whatsNew: WhatsNew.Entry?
    @State private var preview: RoomPreviewRequest?
    /// Shown once the Add Space sheet has gone, since a sheet can't open over one that is closing
    @State private var pendingPreview: RoomPreviewRequest?
    /// Set on coming back to the foreground, until the room list has updated
    @State private var clearReadOnUpdate = false
    /// A share URL opened the app while the room list was still loading
    @State private var shareHandoff = false
    @State private var shareRoomId: String?
    /// The account this run of the app has started: the view is also rebuilt later, when the text size changes for example
    private static var startedUserId: String?
    @SwiftUI.Namespace private var callTransition
    @StateObject private var encryptionSetup = EncryptionSetupModel()
    @AppStorage(EncryptionSetupScreen.skippedKey) private var skippedVerificationDevice = ""

    // Split across a few computed views: one modifier chain this long makes the Swift
    // type checker give up in a release build ("unable to type-check in reasonable time").
    var body: some View {
        settingsPresentation
    }

    private var shell: some View {
        Group {
            if prefs.navigationStyle == .rail {
                ModernShell(roomList: roomList, nav: rail,
                            onOpenInbox: { showInbox = true }, onCreateSpace: { showCreateSpace = true },
                            onExplore: { showExplore = true }, onOpenCall: openCall,
                            onOpenSettings: { showSettings = true },
                            onEditProfile: {
                                settingsInitialPage = .profile
                                showSettings = true
                            },
                            onOpenPrivacy: openPrivacySettings)
            } else {
                tabView
            }
        }
        .environment(\.voiceOpener, openVoiceSheet)
        .sheet(item: $voiceSheet, onDismiss: {
            if let route = routeAfterVoiceSheet {
                routeAfterVoiceSheet = nil
                openVoiceRoute(route)
            }
        }) { item in
            VoiceRoomSheet(roomId: item.id, roomList: roomList) { routeAfterVoiceSheet = $0 }
        }
        .task(id: "\(session.avatarUrl ?? "")|\(session.displayName ?? session.userId ?? "")|\(prefs.avatarPlaceholder.rawValue)") {
            profileIcon = await AvatarImage.circular(session.avatarUrl, name: session.displayName ?? session.userId ?? "",
                                                     id: session.userId, media: session.media, theme: theme,
                                                     placeholder: prefs.avatarPlaceholder, side: WZ.SizeIcon.xl)
            // Saved for the account switcher, which can't always reach this account's server
            if let userId = session.userId {
                if let url = session.avatarUrl {
                    if let own = await session.media?.thumbnail(url) { SessionStore.saveAvatar(own, for: userId) }
                } else {
                    SessionStore.saveAvatar(nil, for: userId)
                }
            }
        }
        // Spaces that join people to their rooms (Modern spaces do unless set otherwise)
        .task(id: roomList.isLoaded) {
            guard roomList.isLoaded, let client = session.client, let userId = session.userId else { return }
            await AutoJoinRunner.shared.loop(roomList: roomList, client: client, userId: userId)
        }
        .overlay(alignment: .top) {
            if showsConnectionBanner {
                ConnectionBanner()
            }
        }
        .overlay(alignment: .top) {
            // Only the banner springs: animated on the whole shell, everything that changes in the
            // same update (rooms moving, messages arriving) would spring along
            VStack(spacing: WZ.Space.space2) {
                if let call = calls.incoming, calls.incomingCallId == nil {
                    IncomingCallBanner(call: call)
                        .padding(.top, WZ.Space.space2)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
                // A minimised call can still be one nobody else is in: shown here on every page,
                // so nobody is hung up on unannounced. The call screen has its own.
                if showsAloneNotice {
                    AloneNotice()
                        .padding(.top, WZ.Space.space2)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
            }
            .animation(.spring(duration: WZ.MotionDuration.slow), value: calls.incoming)
            .animation(.spring(duration: WZ.MotionDuration.slow), value: showsAloneNotice)
        }
        .fullScreenCover(isPresented: $calls.showCallScreen) {
            DMCallScreen().navigationTransition(.zoom(sourceID: CallAccessoryModifier.sourceID, in: callTransition))
        }
        .alert(calls.alert ?? "", isPresented: callsAlertPresented) {
            if calls.failureOffersCallServer {
                Button(String(localized: "call.setCallServer")) { showCallServer = true }
            }
            Button(String(localized: "common.ok"), role: .cancel) {}
        }
        .sheet(isPresented: $showCallServer) { CallServerSheet() }
    }

    private var showsAloneNotice: Bool { calls.aloneCounting && !calls.showCallScreen }

    private var notifications: some View {
        shell
            .onChange(of: totalUnread, initial: true) { _, count in notifier.updateBadge(count) }
            .onChange(of: readRooms, initial: true) { _, _ in notifier.clearRead(roomList.joinedRooms) }
            .onChange(of: roomList.joinedRooms) { _, rooms in roomListUpdated(rooms) }
            .onChange(of: shareRooms, initial: true) { _, _ in ShareSender.publishRooms(roomList) }
            .fullScreenCover(isPresented: encryptionSetupPresented) {
                EncryptionSetupScreen(model: encryptionSetup)
            }
            .environment(\.roomOpener, RoomOpener { id, isSpace in
                if isSpace { showSpace(id) } else { show(id) }
            })
            .roomPreviewHost($preview, roomList: roomList, onOpen: open(_:isSpace:))
            .onOpenURL { url in
                guard let scheme = url.scheme, MatrixSession.shareSchemes.contains(scheme) else { return }
                receiveShare(url)
            }
            .onChange(of: scenePhase) { _, phase in foregrounded(phase) }
            .onChange(of: roomList.isLoaded, initial: true) { _, loaded in
                guard loaded else { return }
                let handoff = shareHandoff
                let roomId = shareRoomId
                shareHandoff = false
                shareRoomId = nil
                sendShared(handoff: handoff, openRoomId: roomId)
            }
    }

    private var lastChatSaver: some View {
        notifications
            .onChange(of: openChatId) { _, id in
                if let id { prefs.saveLastChat(id, of: session.userId) }
            }
            .onChange(of: SpaceUpgrades.replaced(roomList.allSpaces)) { _, replaced in followReplaced(replaced) }
    }

    /// Joining an upgraded space's replacement leads there
    private func followReplaced(_ replaced: [String: String]) {
        for (item, routes) in paths {
            let followed = routes.map { route -> Route in
                guard case .space(let id) = route, let next = replaced[id] else { return route }
                return .space(next)
            }
            if followed != routes { paths[item] = followed }
        }
    }

    private var settingsPresentation: some View {
        lastChatSaver
            .animation(.easeOut(duration: WZ.MotionDuration.normal), value: calls.isInCall)
            .onChange(of: notifier.roomToOpen) { _, _ in openNotificationRoom() }
            .onChange(of: notifier.profileToOpen) { _, _ in openFriendRequestProfile() }
            .onChange(of: notifier.spaceToOpen) { _, _ in openNotificationSpace() }
            .onChange(of: notifier.linkToOpen, initial: true) { _, _ in openLink() }
            .onChange(of: roomList.isLoaded) { _, _ in openLink() }
            .onAppear(perform: opened)
            .onChange(of: roomList.isLoaded) { _, _ in opened() }
            .sheet(item: $whatsNew) { entry in
                WhatsNewSheet(entry: entry)
            }
            .onChange(of: roomList.isLoaded, initial: true) { _, loaded in
                if loaded, whatsNew == nil { whatsNew = WhatsNew.unseen }
            }
            .sheet(item: $friendRequestProfile) { item in
                UserProfileSheet(userId: item.id)
            }
            .sheet(item: $linkedUser) { UserProfileSheet(userId: $0.id) }
            .sheet(isPresented: $showInbox, onDismiss: { inboxInvite = nil }) {
                InboxView(roomList: roomList, onOpenRoom: { show($0) }, onOpenMessage: { roomId, eventId in
                    notifier.eventToFocus = (roomId, eventId)
                    show(roomId, chat: true)
                }, onOpenSpace: showSpace, onOpenThread: { roomId, rootId in
                    notifier.threadToOpen = (roomId, rootId)
                    show(roomId, chat: true)
                }, invite: inboxInvite)
            }
            .sheet(isPresented: $showCreateSpace, onDismiss: {
                guard let pendingPreview else { return }
                self.pendingPreview = nil
                preview = pendingPreview
            }) {
                CreateSpaceView(onDone: { spaceId in showSpace(spaceId) },
                                onPreview: { pendingPreview = RoomPreviewRequest($0) })
            }
            .sheet(isPresented: $showExplore) {
                ExploreView(roomList: roomList, onOpen: open(_:isSpace:))
            }
            // Presented here, above the Modern/Classic switch, so changing the navigation in Settings keeps it open
            .fullScreenCover(isPresented: $showSettings, onDismiss: { settingsInitialPage = nil }) {
                SettingsView(isTab: false, initialPage: settingsInitialPage)
            }
            .onChange(of: prefs.mergeHomeAndDms, initial: true) { _, merged in
                // Turning on direct messages in Home removes the DMs tab
                if merged, tab == .dms { tab = .home }
            }
            .onChange(of: prefs.navigationStyle) { _, style in
                // Settings from the You tab moves to the same cover, which then survives the switch to the Modern shell
                guard style == .rail, tab == .me else { return }
                tab = .home
                showSettings = true
            }
    }

    private var callsAlertPresented: Binding<Bool> {
        Binding(get: { calls.alert != nil && !calls.showCallScreen },
                set: { if !$0 { calls.alert = nil } })
    }

    private var encryptionSetupPresented: Binding<Bool> {
        Binding(get: {
            session.needsEncryptionSetup || encryptionSetup.recoveryKey != nil
                || (session.needsVerification && skippedVerificationDevice != (session.deviceId ?? ""))
        },
                set: { _ in })
    }

    private func roomListUpdated(_ rooms: [RoomSummary]) {
        // The first room list update after coming back: only now does it reflect what
        // arrived while the app was suspended
        guard clearReadOnUpdate else { return }
        clearReadOnUpdate = false
        notifier.clearRead(rooms)
    }

    private func foregrounded(_ phase: ScenePhase) {
        guard phase == .active else { return }
        // The rooms are still as they were before the app was suspended: clearing against
        // them would drop notifications of messages sync hasn't brought in yet
        clearReadOnUpdate = true
        sendShared()
    }

    private var tabView: some View {
        TabView(selection: Binding(get: { tab }, set: select)) {
            tabItem(.home, title: "nav.home", icon: "house", unread: homeUnread)
            // With direct messages shown in Home there is no DMs tab
            if !prefs.mergeHomeAndDms {
                tabItem(.dms, title: "nav.dms", icon: "chat-circle", unread: roomList.unreadState(of: .dms))
            }
            tabItem(.spaces, title: "nav.spaces", icon: "stack", unread: spacesUnread)
            SwiftUI.Tab(value: Tab.me) {
                tabContent(.me).tint(theme.control)
            } label: {
                Group {
                    if let profileIcon { Image(uiImage: profileIcon) } else { Image.ph("user", .fill) }
                }
                .accessibilityLabel(String(localized: "nav.you"))
            }
        }
        .tint(theme.control)
        // You is the last tab: holding it opens the account switcher
        .background(LastTabLongPress { showAccounts = true })
        .sheet(isPresented: $showAccounts) { AccountSwitchSheet() }
        .safeAreaInset(edge: .top, spacing: 0) { StreamerIndicatorBar(action: openPrivacySettings) }
        .modifier(AlwaysVisibleTabBar())
        .modifier(CallAccessoryModifier(show: showsCallBar(in: tab), namespace: callTransition, onOpen: openCall))
    }

    private func tabItem(_ item: Tab, title: LocalizedStringKey, icon: String, unread: UnreadState) -> some TabContent<Tab> {
        SwiftUI.Tab(value: item) {
            tabContent(item).tint(theme.control)
        } label: {
            Label { Text(title) } icon: { Image.ph(icon, tab == item ? .fill : .regular) }
        }
        // The tab bar only shows counts, so it shows the unread mentions (no dot)
        .badge(unread.mentions)
    }

    /// Home's rooms, and the direct messages too when Home shows them
    private var homeUnread: UnreadState {
        var state = roomList.unreadState(of: .home)
        if prefs.mergeHomeAndDms { state.add(roomList.unreadState(of: .dms)) }
        return state
    }

    /// Every space's rooms together, a room in more than one space counted once
    private var spacesUnread: UnreadState {
        let rooms = Dictionary(roomList.spaces.flatMap { roomList.rooms(for: .space($0.id)) }.map { ($0.id, $0) },
                               uniquingKeysWith: { first, _ in first })
        return rooms.values.reduce(into: UnreadState()) { $0.add(roomList.unreadState(of: $1)) }
    }

    /// The tab bar takes only an image and tints it, so the avatar is drawn round and kept in colour
    /// The avatar as a tab bar image (tab items only take images): the picture, or the same
    /// coloured fallback avatars show everywhere else
    @MainActor
    private var totalUnread: Int {
        roomList.unreadTotal
    }

    @MainActor
    private var shareRooms: [String] { roomList.joinedRooms.map { "\($0.id)|\($0.canPost)" } }

    @MainActor
    private var readRooms: [String] {
        roomList.joinedRooms.filter { $0.unreadCount == 0 && $0.mentionCount == 0 }
            .map { "\($0.id)|\($0.latestEventTs ?? $0.lastActivity ?? 0)" }
    }

    @ViewBuilder
    private func tabContent(_ item: Tab) -> some View {
        switch item {
        case .me:
            SettingsView(isTab: true, popToRoot: settingsPopToRoot)
                .safeAreaInset(edge: .bottom) { callBar(in: item) }
        default:
            NavigationStack(path: binding(for: item)) {
                Group {
                    switch item {
                    case .home:
                        RoomListScreen(roomList: roomList, selection: .home,
                                       onOpenInbox: { showInbox = true },
                                       onOpenRoom: { open($0, in: item) })
                    case .dms:
                        RoomListScreen(roomList: roomList, selection: .dms,
                                       onOpenInbox: { showInbox = true },
                                       onOpenRoom: { open($0, in: item) })
                    default: SpacesScreen(roomList: roomList, onCreateSpace: { showCreateSpace = true },
                                          onExplore: { showExplore = true })
                    }
                }
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .room(let id), .chat(let id):
                        Group {
                            if let room = roomList.room(id: id) {
                                if room.isVoice, case .room = route {
                                    VoiceRoomView(room: room, client: roomList.client) { paths[item, default: []].append(.chat(id)) }
                                } else {
                                    RoomView(room: room, client: roomList.client).roomRoles(for: room.id).id(room.id)
                                }
                            } else {
                                ProgressView().tint(theme.accent)
                                    .task { await previewIfUnknown(id, route: route, in: item) }
                            }
                        }
                        .toolbar(.hidden, for: .tabBar)
                    case .space(let id):
                        RoomListScreen(roomList: roomList, selection: .space(id),
                                       onOpenRoom: { open($0, in: item) })
                    }
                }
            }
            .safeAreaInset(edge: .bottom) { callBar(in: item) }
        }
    }

    /// The streamer mode indicator opens Settings > Privacy
    private func openPrivacySettings() {
        settingsInitialPage = .privacy
        showSettings = true
    }

    private func openCall() {
        if let room = calls.room, room.isVoice { show(room.id) } else { calls.showCallScreen = true }
    }

    @ViewBuilder
    private func callBar(in item: Tab) -> some View {
        if !CallAccessoryModifier.supported, showsCallBar(in: item) {
            VStack(spacing: WZ.Space.space2) {
                CallBar(onOpen: openCall)
                    .matchedTransitionSource(id: CallAccessoryModifier.sourceID, in: callTransition)
                    .padding(.horizontal, WZ.Space.space6)
                    .padding(.bottom, WZ.Space.space2)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
    }

    private func showsCallBar(in item: Tab) -> Bool {
        guard calls.isInCall, calls.room?.id != nil else { return false }
        switch paths[item]?.last {
        case .room?, .chat?: return false
        default: return true
        }
    }

    /// Inside chats the offline status sits above the composer instead (RoomScreen)
    private var showsConnectionBanner: Bool {
        let route: Route? = prefs.navigationStyle == .rail
            ? (rail.settledPanel == .chat ? rail.topRoute : nil)
            : paths[tab]?.last
        switch route {
        case .chat?: return false
        case .room(let id)?: return roomList.room(id: id)?.isVoice ?? true
        default: return true
        }
    }

    private func binding(for item: Tab) -> Binding<[Route]> {
        Binding(get: { paths[item] ?? [] }, set: { paths[item] = $0 })
    }

    private func select(_ item: Tab) {
        guard item == tab else { tab = item; return }
        paths[item] = []
        if item == .me { settingsPopToRoot += 1 }
    }

    private func isVoiceSheet(_ roomId: String) -> Bool {
        roomList.room(id: roomId)?.isVoice == true && !calls.isInCall(roomId: roomId)
    }

    /// A room picked in a Classic tab's list: pushed, or a voice room's sheet
    private func open(_ roomId: String, in item: Tab) {
        if isVoiceSheet(roomId) {
            voiceSheet = IdentifiedString(id: roomId)
        } else {
            paths[item, default: []].append(.room(roomId))
        }
    }

    private func openVoiceSheet(_ roomId: String) {
        if calls.isInCall(roomId: roomId) { openVoiceRoute(.room(roomId)) } else { voiceSheet = IdentifiedString(id: roomId) }
    }

    /// Opens the call or chat the voice room's sheet asked for, over what's open
    private func openVoiceRoute(_ route: Route) {
        if prefs.navigationStyle == .rail {
            rail.open(route)
        } else if tab == .me, case .chat(let id) = route {
            show(id, chat: true)
        } else if tab == .me, case .room(let id) = route {
            show(id, sheet: false)
        } else if paths[tab]?.last != route {
            paths[tab, default: []].append(route)
        }
    }

    private func show(_ roomId: String, chat: Bool = false, sheet: Bool = true) {
        if sheet, !chat, isVoiceSheet(roomId) {
            voiceSheet = IdentifiedString(id: roomId)
            return
        }
        let room = roomList.room(id: roomId)
        let route: Route = chat ? .chat(roomId) : .room(roomId)
        if prefs.navigationStyle == .rail {
            if room?.isDirect != true, let space = roomList.space(containing: roomId) {
                rail.selection = .space(space.id)
            } else {
                rail.selection = .home
            }
            rail.open(route)
            return
        }
        if room?.isDirect == true, prefs.mergeHomeAndDms {
            tab = .home
            paths[.home] = [route]
        } else if room?.isDirect == true {
            tab = .dms
            paths[.dms] = [route]
        } else if let space = roomList.space(containing: roomId) {
            tab = .spaces
            paths[.spaces] = [.space(space.id), route]
        } else {
            tab = .home
            paths[.home] = [route]
        }
    }

    private func open(_ id: String, isSpace: Bool) {
        if isSpace { showSpace(id) } else { show(id) }
    }

    /// A room that never turns up in the list (one this account isn't in) goes back and shows its preview instead
    private func previewIfUnknown(_ id: String, route: Route, in item: Tab) async {
        try? await Task.sleep(for: .seconds(8))
        guard !Task.isCancelled, roomList.isLoaded, roomList.room(id: id) == nil,
              let index = paths[item]?.lastIndex(of: route) else { return }
        paths[item]?.removeSubrange(index...)
        preview = RoomPreviewRequest(id)
    }

    private func showSpace(_ spaceId: String) {
        if prefs.navigationStyle == .rail {
            rail.selection = .space(spaceId)
            rail.showList()
            return
        }
        tab = .spaces
        paths[.spaces] = [.space(spaceId)]
    }

    /// The view appeared or its rooms loaded: what a notification asked for, or else the last chat
    private func opened() {
        openLastChat()
        openNotificationRoom()
        openFriendRequestProfile()
    }

    private var openChatId: String? {
        let path = prefs.navigationStyle == .rail ? rail.topRoute.map { [$0] } ?? [] : paths[tab] ?? []
        return LastChat.shown(path) { roomList.room(id: $0)?.isVoice == true }
    }

    /// The chat that was open last, once per start and only when the setting asks for it and nothing else opened the app
    private func openLastChat() {
        guard roomList.isLoaded, let userId = session.userId, Self.startedUserId != userId else { return }
        Self.startedUserId = userId
        guard prefs.openLastChat, notifier.roomToOpen == nil, notifier.profileToOpen == nil, notifier.accountToOpen == nil,
              notifier.linkToOpen == nil,
              rail.topRoute == nil, tab == .home, paths[.home, default: []].isEmpty,
              let id = LastChat.toOpen(prefs.lastChat(of: userId), joined: roomList.joinedRooms) else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { show(id, chat: true) }
    }

    private func receiveShare(_ url: URL) {
        Self.startedUserId = session.userId
        let roomId = URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "room" })?.value
        if roomList.isLoaded {
            sendShared(handoff: true, openRoomId: roomId)
        } else {
            shareHandoff = true
            shareRoomId = roomId
        }
    }

    private func sendShared(handoff: Bool = false, openRoomId: String? = nil) {
        Task {
            await ShareSender.sendPending(roomList: roomList, notifier: notifier, prefs: prefs,
                                          uploadLimit: session.uploadLimit, handoff: handoff,
                                          openRoomId: openRoomId)
        }
    }

    private func openNotificationRoom() {
        guard let roomId = notifier.roomToOpen, notifier.accountToOpen == nil, roomList.isLoaded else { return }
        notifier.roomToOpen = nil
        showCreateSpace = false; showExplore = false; preview = nil
        let invite = notifier.inviteToOpen
        notifier.inviteToOpen = false
        let chat = notifier.opensChat
        notifier.opensChat = false
        // An invite opens the inbox, on its invites, with its preview, where it can be accepted or declined
        if invite || roomList.invites.contains(where: { $0.id == roomId }) {
            notifier.threadToOpen = nil
            notifier.eventToFocus = nil
            inboxInvite = roomId
            showInbox = true
            return
        }
        showInbox = false
        show(roomId, chat: chat || notifier.eventToFocus?.roomId == roomId || notifier.threadToOpen?.roomId == roomId)
    }

    /// A tapped friend-request notification: the sender's profile, never the hidden friendship room.
    /// Waits like a room tap for its account to be the open one and the room list to have loaded.
    private func openFriendRequestProfile() {
        guard let sender = notifier.profileToOpen, notifier.accountToOpen == nil, roomList.isLoaded else { return }
        notifier.profileToOpen = nil
        friendRequestProfile = IdentifiedString(id: sender)
    }

    private func openNotificationSpace() {
        guard let spaceId = notifier.spaceToOpen else { return }
        notifier.spaceToOpen = nil
        Self.startedUserId = session.userId
        showInbox = false; showCreateSpace = false; showExplore = false; preview = nil
        showSpace(spaceId)
    }

    private func openLink() {
        guard let link = notifier.linkToOpen, notifier.accountToOpen == nil, roomList.isLoaded else { return }
        notifier.linkToOpen = nil
        Self.startedUserId = session.userId
        let covered = showCreateSpace || showExplore || showInbox || preview != nil || voiceSheet != nil || linkedUser != nil
        showCreateSpace = false; showExplore = false; showInbox = false; preview = nil; voiceSheet = nil; linkedUser = nil
        Task {
            // A sheet can't appear while another one is still sliding away
            if covered { try? await Task.sleep(for: .milliseconds(600)) }
            if let userId = RoomLinks.userId(link) {
                linkedUser = IdentifiedString(id: userId)
            } else {
                RoomLinks.open(link, roomList: roomList, opener: RoomOpener(open: open(_:isSpace:)),
                               preview: RoomPreviewAction { preview = $0 }) { notifier.eventToFocus = ($0, $1) }
            }
        }
    }
}

private struct CallAccessoryModifier: ViewModifier {
    static let sourceID = "call"

    let show: Bool
    let namespace: SwiftUI.Namespace.ID
    let onOpen: () -> Void

    static var supported: Bool {
        if #available(iOS 26.1, *) { return true }
        return false
    }

    func body(content: Content) -> some View {
        if #available(iOS 26.1, *) {
            content.tabViewBottomAccessory(isEnabled: show) {
                CallAccessory(onOpen: onOpen).matchedTransitionSource(id: Self.sourceID, in: namespace)
            }
        } else {
            content
        }
    }
}

/// The tab bar stays put while scrolling: minimizing it on scroll down shrank it to the selected
/// tab alone, so in Classic Settings every other tab (and its tap target) disappeared until the
/// selected tab was tapped to expand it again
private struct AlwaysVisibleTabBar: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.tabBarMinimizeBehavior(.never)
        } else {
            content
        }
    }
}
