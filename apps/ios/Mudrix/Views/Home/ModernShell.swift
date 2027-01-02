import SwiftUI
import MudrixCore

/// Where the Modern rail's selection is kept on this device, so a relaunch returns to it
enum RailSelectionStore {
    private static let key = "spaceRail.selected"

    static func load() -> String? {
        UserDefaults.standard.string(forKey: key)
    }

    static func save(_ selection: SidebarSelection) {
        if case .space(let id) = selection {
            UserDefaults.standard.set(id, forKey: key)
        } else {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }
}

/// The Modern shell: a rail of Direct messages and the spaces beside the room list, with your card floating over the bottom.
/// An open room is a card over all of it, which slides in from the right and can be dragged back.
struct ModernShell: View {
    @ObservedObject var roomList: RoomListModel
    let nav: RailNavigator
    let onOpenInbox: () -> Void
    let onCreateSpace: () -> Void
    let onExplore: () -> Void
    let onOpenCall: () -> Void
    let onOpenSettings: () -> Void
    let onEditProfile: () -> Void
    /// Opens Settings > Privacy, from the streamer mode indicator
    var onOpenPrivacy: () -> Void = {}

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var calls: CallManager
    @Environment(\.theme) private var theme
    @Environment(\.roomPreview) private var roomPreview
    @Environment(\.voiceOpener) private var voiceOpener
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @State private var dockHeight: CGFloat = 0
    @State private var showOwnProfile = false
    @State private var settingsAfterProfile = false
    @State private var keyboardShown = false
    @State private var restored = false

    private var reduceMotion: Bool { prefs.reducesMotion(systemSetting: systemReduceMotion) }

    private var railSpaces: [RailSpace] {
        roomList.spaces.map { RailSpace(id: $0.id, name: $0.name, avatarUrl: $0.avatarUrl) }
    }

    private var railSlots: [RailSlot] {
        let rooms = roomList.joinedRooms.filter { !$0.isSpace }.map { room in
            RailRoom(spaceIds: Set(roomList.spaces.map(\.id).filter { roomList.spaceRooms[$0]?.contains(room.id) == true }),
                     unread: roomList.unreadState(of: room).unread, mentions: roomList.mentionCount(of: room))
        }
        return SpaceRail.slots(spaces: railSpaces, rooms: rooms)
    }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                navigationPane
                    .accessibilityHidden(nav.settledPanel == .chat)
                if let room = nav.room {
                    roomPane(room)
                        .modifier(RailCard(nav: nav, width: geo.size.width))
                }
            }
            .gesture(RailPanGesture(
                canBegin: { nav.panel == .chat && nav.path.isEmpty },
                onBegin: dismissKeyboard,
                onChange: { nav.dragged(to: $0) },
                onEnd: { nav.endDrag(velocity: $0, width: geo.size.width) }
            ))
        }
        .background(theme.bgPrimary.ignoresSafeArea())
        .fullScreenCover(isPresented: $showOwnProfile, onDismiss: {
            guard settingsAfterProfile else { return }
            settingsAfterProfile = false
            onOpenSettings()
        }) {
            if let userId = session.userId {
                ModernOwnProfile(userId: userId, onOpenSettings: {
                    settingsAfterProfile = true
                    showOwnProfile = false
                })
            }
        }
        // Rows changing under a moving card drop frames, so the list catches up when it stops
        .onAppear { nav.onSliding = { [weak roomList] in roomList?.holdUpdates($0) } }
        .onDisappear {
            nav.onSliding = nil
            roomList.holdUpdates(false)
        }
        .onChange(of: nav.selection) { _, next in RailSelectionStore.save(next) }
        .onChange(of: roomList.isLoaded, initial: true) { _, _ in syncRailWithSpaces() }
        .onChange(of: roomList.spaces.map(\.id)) { _, _ in syncRailWithSpaces() }
        .onChange(of: SpaceUpgrades.replaced(roomList.spaces)) { _, _ in syncRailWithSpaces() }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            withAnimation(reduceMotion ? nil : .easeOut(duration: WZ.MotionDuration.fast)) { keyboardShown = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            withAnimation(reduceMotion ? nil : .easeOut(duration: WZ.MotionDuration.fast)) { keyboardShown = false }
        }
    }

    private var navigationPane: some View {
        HStack(spacing: WZ.Space.space0) {
            ModernRail(spaces: roomList.spaces, slots: railSlots, selection: nav.selection, bottomInset: dockHeight,
                       onSelect: choose, onCreateSpace: onCreateSpace, onExplore: onExplore,
                       onMove: { id, index in try await roomList.client.moveSpace(spaceId: id, index: index) })
                .overlay(alignment: .trailing) {
                    Rectangle().fill(theme.border).frame(width: WZ.BorderWidth.thin).ignoresSafeArea()
                }
                .zIndex(1)
            ZStack {
                NavigationStack { paneRoot }
                    .id(nav.selection)
                    .transition(.opacity)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .overlay(alignment: .bottom) { dock }
    }

    private func roomPane(_ room: Route) -> some View {
        NavigationStack(path: Binding(get: { nav.path }, set: { nav.path = $0 })) {
            destination(for: room)
                .navigationDestination(for: Route.self) { route in
                    destination(for: route).environment(\.railRoom, nil)
                }
        }
        .id(room)
        .environment(\.railRoom, RailRoomActions(showList: closeRoom, ready: { nav.roomReady() }))
        .accessibilityAction(.escape, closeRoom)
    }

    @ViewBuilder
    private var paneRoot: some View {
        if case .space(let id) = nav.selection {
            RoomListScreen(roomList: roomList, selection: .space(id), onOpenRoom: openRoom)
                .contentMargins(.bottom, dockHeight, for: .scrollContent)
        } else {
            RoomListScreen(roomList: roomList, selection: nav.selection, onOpenInbox: onOpenInbox,
                           onOpenRoom: openRoom, modernHeader: true)
                .contentMargins(.bottom, dockHeight, for: .scrollContent)
        }
    }

    private func openRoom(_ roomId: String) {
        if roomList.room(id: roomId)?.isVoice == true, let voiceOpener {
            voiceOpener(roomId)
        } else {
            nav.open(.room(roomId))
        }
    }

    /// A room that never turns up in the list (one this account isn't in) goes back and shows its preview instead
    private func previewIfUnknown(_ id: String, route: Route) async {
        try? await Task.sleep(for: .seconds(8))
        guard !Task.isCancelled, roomList.isLoaded, roomList.room(id: id) == nil, nav.topRoute == route else { return }
        if let index = nav.path.lastIndex(of: route) {
            nav.path.removeSubrange(index...)
        } else {
            closeRoom()
        }
        roomPreview(RoomPreviewRequest(id))
    }

    private func closeRoom() {
        dismissKeyboard()
        nav.showList()
    }

    private func dismissKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    @ViewBuilder
    private func destination(for route: Route) -> some View {
        switch route {
        case .room(let id), .chat(let id):
            if let room = roomList.room(id: id) {
                if room.isVoice, case .room = route {
                    VoiceRoomView(room: room, client: roomList.client) { nav.path.append(.chat(id)) }
                } else {
                    RoomView(room: room, client: roomList.client).roomRoles(for: room.id).id(room.id)
                }
            } else {
                ProgressView().tint(theme.accent)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(theme.bgSecondary.ignoresSafeArea())
                    .task { await previewIfUnknown(id, route: route) }
            }
        case .space(let id):
            RoomListScreen(roomList: roomList, selection: .space(id), onOpenRoom: openRoom)
        }
    }

    private var dock: some View {
        VStack(spacing: WZ.Space.space2) {
            if calls.isInCall, calls.room != nil {
                CallBar(onOpen: onOpenCall)
                    .padding(.horizontal, WZ.Space.space6)
            }
            if !keyboardShown {
                ModernUserCard(onProfile: { showOwnProfile = true },
                               onEditProfile: onEditProfile,
                               onSettings: onOpenSettings,
                               onPrivacy: onOpenPrivacy)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { dockHeight = $0 }
        .frame(maxWidth: .infinity)
        .background {
            HStack(spacing: WZ.Space.space0) {
                BottomFade(color: theme.bgSecondary).frame(width: ModernRail.width)
                BottomFade(color: theme.bgPrimary)
            }
        }
    }

    private func choose(_ next: SidebarSelection) {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: WZ.MotionDuration.fast)) {
            nav.selection = next
        }
    }

    private func syncRailWithSpaces() {
        guard roomList.isLoaded else { return }
        let ids = roomList.spaces.map(\.id)
        let replaced = SpaceUpgrades.replaced(roomList.spaces)
        // Joining an upgraded space's replacement leads there
        if case .space(let id) = nav.selection, let next = replaced[id], ids.contains(next) {
            nav.selection = .space(next)
        }
        if case .space(let id) = nav.selection, !ids.contains(id) {
            nav.selection = .home
        }
        guard !restored, !ids.isEmpty else { return }
        restored = true
        let last = RailSelectionStore.load()
        guard nav.selection == .home, nav.room == nil,
              let saved = SpaceRail.selected(last.flatMap { replaced[$0] } ?? last, in: railSpaces) else { return }
        nav.selection = .space(saved.id)
    }
}

/// The rail: Direct messages above a divider, then each top-level space, then the add and explore menu
private struct ModernRail: View {
    static let width: CGFloat = 72

    let spaces: [SpaceSummary]
    let slots: [RailSlot]
    let selection: SidebarSelection
    let bottomInset: CGFloat
    let onSelect: (SidebarSelection) -> Void
    let onCreateSpace: () -> Void
    let onExplore: () -> Void
    /// Saves a dragged space's new place in the rail
    let onMove: (String, Int) async throws -> Void

    @Environment(\.theme) private var theme
    /// The order a drag asked for, shown until the saved order comes back (or the spaces change)
    @State private var railOrder: [String]?
    @State private var dragging: String?
    @State private var dragStart = 0
    @State private var dragTranslation: CGFloat = 0
    @State private var suppressTap = false
    @GestureState private var gestureActive = false
    private let pitch: CGFloat = 56 + WZ.Space.space2

    private var orderedSpaces: [SpaceSummary] {
        guard let railOrder else { return spaces }
        let byId = Dictionary(spaces.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return railOrder.compactMap { byId[$0] }
    }

    var body: some View {
        VStack(spacing: WZ.Space.space0) {
            directMessages
            Rectangle()
                .fill(theme.border)
                .frame(height: WZ.BorderWidth.thin)
                .padding(.horizontal, WZ.Space.space6)
            ScrollView {
                LazyVStack(spacing: WZ.Space.space2) {
                    ForEach(Array(orderedSpaces.enumerated()), id: \.element.id) { index, space in
                        let lifted = dragging == space.id
                        spaceItem(space)
                            .scaleEffect(lifted ? 1.08 : 1)
                            .shadow(color: .black.opacity(lifted ? 0.35 : 0), radius: WZ.Space.space4, y: WZ.Space.space2)
                            .offset(y: lifted ? dragTranslation - CGFloat(index - dragStart) * pitch : 0)
                            .zIndex(lifted ? 1 : 0)
                            .animation(.easeOut(duration: WZ.MotionDuration.fast), value: lifted)
                            .simultaneousGesture(railDrag(space.id, index: index))
                    }
                    RailAddButton(onCreateSpace: onCreateSpace, onExplore: onExplore)
                }
                .padding(.vertical, WZ.Space.space2)
                .coordinateSpace(.named("modernRail"))
            }
            .contentMargins(.bottom, bottomInset, for: .scrollContent)
            .scrollDisabled(dragging != nil)
            .onChange(of: spaces.map(\.id)) { _, ids in
                guard dragging == nil, let order = railOrder else { return }
                if order == ids || Set(order) != Set(ids) { railOrder = nil }
            }
            .onChange(of: gestureActive) { _, active in
                if !active { endDrag() }
            }
        }
        .frame(width: Self.width)
        .frame(maxHeight: .infinity)
        .background(theme.bgSecondary.ignoresSafeArea())
    }

    private var directMessages: some View {
        let first = slots.first
        let selected = selection == .home
        return RailSlotView(label: String(localized: "room.dm.directMessages"), selected: selected,
                            unread: first?.unread == true, mentions: first?.mentions ?? 0,
                            action: { onSelect(.home) }) {
            Icon("chat-circle", selected ? .fill : .regular, size: WZ.SizeIcon.lg)
                .foregroundStyle(selected ? theme.textOnAccent : theme.textMuted)
                .frame(width: 44, height: 44)
                .background(selected ? theme.accent : theme.fill,
                            in: RoundedRectangle(cornerRadius: selected ? 8 : 16, style: .continuous))
        }
        .padding(.top, WZ.Space.space4)
    }

    private func spaceItem(_ space: SpaceSummary) -> some View {
        let slot = slots.first { $0.space?.id == space.id }
        let selected = selection == .space(space.id)
        let unread = slot?.unread == true
        let mentions = slot?.mentions ?? 0
        return RailSlotView(label: railLabel(space.name, unread: unread, mentions: mentions), selected: selected,
                            unread: unread, mentions: mentions, action: { if !suppressTap { onSelect(.space(space.id)) } }) {
            AvatarView(name: space.name, url: space.avatarUrl, id: space.id, size: 44, cornerRadius: selected ? 8 : 16, initial: true)
        }
    }

    /// Hold a space, then drag it up or down the rail; letting go saves its new place
    private func railDrag(_ id: String, index: Int) -> some Gesture {
        LongPressGesture(minimumDuration: 0.3)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("modernRail")))
            .updating($gestureActive) { value, active, _ in
                if case .second(true, _) = value { active = true }
            }
            .onChanged { value in
                guard case .second(true, let drag) = value else { return }
                if dragging == nil {
                    suppressTap = true
                    railOrder = orderedSpaces.map(\.id)
                    dragging = id
                    dragStart = index
                    dragTranslation = 0
                }
                guard dragging == id, let drag, var ids = railOrder, let current = ids.firstIndex(of: id) else { return }
                dragTranslation = drag.translation.height
                let target = min(max(dragStart + Int((dragTranslation / pitch).rounded()), 0), ids.count - 1)
                if target != current {
                    ids.move(fromOffsets: IndexSet(integer: current), toOffset: target > current ? target + 1 : target)
                    withAnimation(.easeOut(duration: WZ.MotionDuration.fast)) { railOrder = ids }
                }
            }
            .onEnded { _ in endDrag() }
    }

    private func endDrag() {
        guard let id = dragging else { return }
        dragging = nil
        dragTranslation = 0
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { suppressTap = false }
        guard let ids = railOrder, let to = ids.firstIndex(of: id), to != dragStart else {
            railOrder = nil
            return
        }
        Task {
            do {
                try await onMove(id, to)
            } catch {
                railOrder = nil
            }
        }
    }

    private func railLabel(_ name: String, unread: Bool, mentions: Int) -> String {
        if mentions == 1 {
            return name + ". " + String(localized: "inbox.youWereMentioned")
        }
        if mentions > 1 {
            return name + ". " + L10n.format("inbox.youWereMentionedTimes", mentions)
        }
        if unread {
            return name + ". " + String(localized: "timeline.unreadMessages")
        }
        return name
    }
}

/// One rail item: its icon in a 72 by 56 slot, the selection bar or unread dash on its left edge, and the mention badge
private struct RailSlotView<Content: View>: View {
    let label: String
    let selected: Bool
    let unread: Bool
    let mentions: Int
    let action: () -> Void
    @ViewBuilder let content: () -> Content

    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: action) {
            content()
                .overlay(alignment: .bottomTrailing) {
                    if let text = SpaceRail.badge(mentions) {
                        Text(text)
                            .font(.wizard(WZ.FontSize.xs, .bold))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                            .padding(.horizontal, WZ.Space.space2)
                            .frame(minWidth: 18, minHeight: 18)
                            .background(theme.danger, in: Capsule())
                            .overlay(Capsule().stroke(theme.bgSecondary, lineWidth: WZ.BorderWidth.thick))
                            .offset(x: WZ.Space.space1, y: WZ.Space.space1)
                    }
                }
                .frame(width: 72, height: 56)
                .overlay(alignment: .leading) { indicator }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder
    private var indicator: some View {
        if selected {
            UnevenRoundedRectangle(topLeadingRadius: 0, bottomLeadingRadius: 0, bottomTrailingRadius: 2, topTrailingRadius: 2)
                .fill(theme.accent)
                .frame(width: 4, height: 32)
        } else if unread {
            UnevenRoundedRectangle(topLeadingRadius: 0, bottomLeadingRadius: 0, bottomTrailingRadius: 2, topTrailingRadius: 2)
                .fill(theme.textPrimary)
                .frame(width: 4, height: 7)
        }
    }
}

/// The add and explore menu at the foot of the rail
private struct RailAddButton: View {
    let onCreateSpace: () -> Void
    let onExplore: () -> Void

    @Environment(\.theme) private var theme

    var body: some View {
        Menu {
            Button { onCreateSpace() } label: {
                Label(menu: String(localized: "space.addSpace"), icon: "ph-plus-circle-regular")
            }
            Button { onExplore() } label: {
                Label(menu: String(localized: "explore.title"), icon: "ph-compass-regular")
            }
        } label: {
            Icon("plus", .bold, size: WZ.SizeIcon.md)
                .foregroundStyle(theme.textMuted)
                .frame(width: 44, height: 44)
                .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
        }
        .accessibilityLabel(String(localized: "space.addSpace"))
        .padding(.vertical, WZ.Space.space3)
    }
}

/// Your card floating over the bottom: tapping your avatar opens the presence menu, tapping your name opens your profile
/// (holding it also offers switching accounts), and the cog opens Settings
private struct ModernUserCard: View {
    let onProfile: () -> Void
    let onEditProfile: () -> Void
    let onSettings: () -> Void
    let onPrivacy: () -> Void

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    /// The account's own custom-status mode, kept in `StatusModeStore` so an edit follows at once
    @ObservedObject private var statusStore = StatusModeStore.shared
    @State private var showAccounts = false

    private var name: String { session.displayName ?? session.userId ?? "" }

    private var ownPresence: Presence {
        prefs.presenceChoice.presence(shared: prefs.showPresence)
    }

    private var status: String {
        if let custom = session.customStatus, custom.expiresAt.map({ Double($0) / 1000 > Date.now.timeIntervalSince1970 }) ?? true {
            return custom.text
        }
        switch ownPresence {
        case .online: return String(localized: "presence.online")
        case .unavailable: return String(localized: "presence.away")
        case .offline: return String(localized: "presence.offline")
        }
    }

    private var menuChoice: Binding<PresenceChoice> {
        Binding(
            get: { prefs.showPresence ? prefs.presenceChoice : .invisible },
            set: { next in
                if next != .invisible && !prefs.showPresence {
                    prefs.showPresence = true
                }
                prefs.presenceChoice = next
            }
        )
    }

    var body: some View {
        HStack(spacing: WZ.Space.space3) {
            Menu {
                presenceMenuItems
            } label: {
                CosmeticAvatar(userId: session.userId ?? "", name: name, url: session.avatarUrl,
                               size: WZ.SizeAvatar.md, presence: ownPresence, presenceRingColor: theme.bgTertiary,
                               dot: StatusFields.dot(ownPresence, mode: statusStore.own))
                    .frame(minWidth: WZ.Size.touchTarget, minHeight: WZ.Size.touchTarget)
                    .contentShape(Circle())
            }
            .accessibilityLabel(String(localized: "presence.changeStatus"))
            Button(action: onProfile) {
                VStack(alignment: .leading, spacing: WZ.Space.space0) {
                    Text(name)
                        .font(.wizard(WZ.FontSize.md, .bold))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(1)
                    Text(status)
                        .font(.wizard(WZ.FontSize.xs))
                        .foregroundStyle(theme.textMuted)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, WZ.Space.space1)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .contextMenu {
                presenceMenuItems
                Divider()
                Button { showAccounts = true } label: {
                    Label(menu: String(localized: "settings.accounts.switch"), icon: "ph-users-regular")
                }
            }
            StreamerIndicatorButton(action: onPrivacy)
            Button(action: onSettings) {
                Icon("gear", size: WZ.SizeIcon.md)
                    .foregroundStyle(theme.textMuted)
                    .frame(width: WZ.Space.space11, height: WZ.Space.space11)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "common.settings"))
        }
        .padding(.horizontal, WZ.Space.space3)
        .padding(.vertical, WZ.Space.space2)
        .background(theme.bgTertiary, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .shadow(color: WZ.Shadow.md.color, radius: WZ.Shadow.md.blur / 2, x: WZ.Shadow.md.x, y: WZ.Shadow.md.y)
        .padding(.horizontal, WZ.Space.space4)
        .padding(.bottom, WZ.Space.space4)
        .task(id: session.userId) {
            guard let client = session.client else { return }
            await statusStore.load(client: client)
        }
        .sheet(isPresented: $showAccounts) { AccountSwitchSheet() }
    }

    @ViewBuilder
    private var presenceMenuItems: some View {
        Picker(String(localized: "presence.changeStatus"), selection: menuChoice) {
            Text(String(localized: "presence.auto")).tag(PresenceChoice.auto)
            Text(String(localized: "presence.online")).tag(PresenceChoice.online)
            Text(String(localized: "presence.away")).tag(PresenceChoice.away)
            Text(String(localized: "presence.invisible")).tag(PresenceChoice.invisible)
        }
        .pickerStyle(.inline)
        Divider()
        Button(action: onEditProfile) {
            Label(menu: String(localized: "presence.editProfile"), icon: "ph-user-regular")
        }
    }
}

/// Your profile full screen, with Settings one tap away
private struct ModernOwnProfile: View {
    let userId: String
    let onOpenSettings: () -> Void

    var body: some View {
        UserProfileSheet(userId: userId, onOpenSettings: onOpenSettings, fullScreen: true)
    }
}
