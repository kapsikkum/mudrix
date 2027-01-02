import MudrixCore
import Observation
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// One image of a room pack change's preview strip
private struct RoomPackPreviewImage: View {
    let url: String
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                theme.bgTertiary
            }
        }
        .frame(width: WZ.Space.space8, height: WZ.Space.space8)
        .clipShape(RoundedRectangle(cornerRadius: MudrixTheme.radiusSm))
        .task(id: url) { image = await mediaLoader?.thumbnail(url, size: 144) }
    }
}

/// Which header a chat shows, decided from the route alone. While a thread is being pushed the
/// parent view already counts as the thread header, so its Call, Search and More controls leave
/// with the tap that starts the push instead of lingering over the arriving thread
enum RoomThreadHeader {
    enum Mode: Equatable {
        case room
        case thread
    }

    static func mode(threadRoot: String?, openThreadId: String?) -> Mode {
        threadRoot != nil || openThreadId != nil ? .thread : .room
    }
}

struct RoomView: View {
    let room: RoomSummary
    let threadRoot: String?
    @StateObject private var timeline: TimelineModel
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var notifier: MessageNotifier
    @Environment(\.theme) private var theme

    init(room: RoomSummary, client: MudrixClient, threadRoot: String? = nil) {
        self.room = room
        self.threadRoot = threadRoot
        _timeline = StateObject(wrappedValue: TimelineModel(
            client: client, roomId: room.id, threadRoot: threadRoot, opensAtUnread: threadRoot == nil,
            laidOutByCore: true
        ))
    }

    @State private var openThread: IdentifiedString?
    @State private var threadUnreads: [String: ThreadUnread] = [:]
    @State private var showThreads = false
    @State private var showJumpToDate = false
    @State private var showMembers = false
    @State private var showSearch = false

    @State private var backAnchorVisible = false
    @State private var isAtBottom = true
    @State private var farFromBottom = false
    @State private var newWhileAway = 0
    @State private var userScrolledAway = false
    /// Hidden until it has scrolled to the first unread message, so the bottom doesn't flash first
    @State private var opening = true
    @State private var loadingNewer = false
    @State private var isUserScrolling = false
    @State private var dragStartGap: CGFloat?
    @State private var keyboardMoving = false
    @State private var fillsScreen = true
    @State private var loadingOlder = false
    /// The "keep loading while the chat is too short" loop, kept so leaving the room stops it
    @State private var loadOlderTask: Task<Void, Never>?
    /// Set once the chat has been scrolled to the newest message after opening. Until then
    /// the top placeholder can look "visible" during the first layout and must not load history.
    @State private var positioned = false
    @State private var stickToBottomForKeyboard = false
    @State private var composerTop: CGFloat = .infinity
    /// Follows the docked emoji picker while it is dragged, so the newest message moves with the composer
    @State private var pickerLift = PickerLift()
    @State private var floatingDate = FloatingDate()
    @State private var listBottom: CGFloat = 0
    /// Space under the newest message: the list runs under the composer, down to the bottom of
    /// the window or the top of the keyboard. Both ends are measured, because dragging the
    /// keyboard away moves them without sending any keyboard notification.
    private var visualBottomMargin: CGFloat {
        guard composerTop.isFinite, composerTop > 0 else { return 0 }
        return max(listBottom - composerTop, 0)
    }

    /// Space above the oldest message: the list starts at the top of the window, so it's
    /// where the navigation bar ends.
    @State private var visualTopMargin: CGFloat = 0
    @State private var replyTo: ChatEntry?
    @State private var editing: ChatEntry?
    @State private var reactingTo: ChatEntry?
    /// The message whose reaction details are open (a long press on one of its reactions)
    @State private var reactionDetails: IdentifiedString?
    /// The details sheet's "add reaction" opens the emoji picker once that sheet is gone
    @State private var addAfterReactionDetails: ChatEntry?
    @State private var menuTarget: MessageMenuTarget?
    @State private var remindTarget: ChatEntry?
    @State private var afterMenu: (() -> Void)?
    @StateObject private var reactionPacks = PacksStore()
    @State private var showInfo = false
    @State private var showMedia = false
    @State private var barWidth: CGFloat = 0
    @State private var canPin = false
    @State private var canRedactOthers = false
    @State private var canPost = true
    @State private var canReact = true
    @State private var canRedactOwn = true
    @State private var reporting: ChatEntry?
    @State private var deleting: ChatEntry?
    /// The room that replaced this one, once it has been upgraded
    @State private var replacementRoom: String?
    @State private var reportReason = ""
    @State private var forwarding: ChatEntry?
    @State private var sourceText: IdentifiedString?
    @State private var editHistoryFor: IdentifiedString?
    @State private var selectingText: IdentifiedString?
    @State private var linkPreviews: LinkPreviewLoader?
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.roomOpener) private var roomOpener
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.roomPreview) private var roomPreview
    @Environment(\.railRoom) private var railRoom
    @EnvironmentObject private var calls: CallManager
    @State private var profileUserId: String?
    @State private var highlightedId: String?
    /// The reader chose to see every unreadable message instead of folded rows
    @State private var undecryptableExpanded = false
    @State private var unreadEventId: String?
    @State private var lastReadId: String?
    /// Seen or passed the line above the first unread message, so its bar has nothing left to offer
    @State private var unreadSeen = false
    @State private var unreadRead = false
    /// Opened and scrolled into place
    @State private var settled = false
    /// False while another page is pushed over the chat, which keeps it alive underneath
    @State private var isTopPage = false
    @State private var lineOnScreen = false
    @State private var callBarHeight: CGFloat = 0
    @State private var jumping = false
    /// The quoted message a thread is asked to show
    @State private var threadJump: String?
    @Environment(\.dismiss) private var dismiss
    /// Runs of member events the reader opened (by the run's first entry)
    @State private var expandedMemberGroups: Set<String> = []
    @State private var audioPlaybacks = AudioPlaybacks()

    private static let bottomId = "timeline-bottom"
    private static let unreadLineStays: Duration = .seconds(5)

    /// Changes when a thread or the room's unread counts change, so the thread unreads are read again
    private var threadSignature: [String] {
        timeline.entries.compactMap { entry in
            entry.thread.map { "\(entry.id)|\($0.replies)|\($0.latestEventId ?? "")" }
        } + [openThread?.id ?? "", showThreads ? "list" : "",
             "\(room.unreadMessages)|\(room.unreadMentions)|\(room.unreadThreads)"]
    }

    private func loadThreadUnreads() async {
        guard threadRoot == nil,
              let unreads = try? await timeline.client.threadUnreads(roomId: room.id) else { return }
        threadUnreads = Dictionary(unreads.map { ($0.rootEventId, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private func markThreadRead(_ root: String) {
        Task {
            let thread = try? await timeline.client.timelineOf(roomId: room.id, kind: .thread(.init(rootEventId: root)))
            try? await thread?.markAsRead(_private: !prefs.sendReadReceipts)
            await loadThreadUnreads()
        }
    }

    private var showsJumpButton: Bool {
        !isAtBottom && (!timeline.isLive || (userScrolledAway && (farFromBottom || newWhileAway > 0)))
    }

    /// The thread header from the moment the push starts (and the room header from the moment the
    /// pop starts), never the parent's controls over the thread while it is still arriving
    private var headerMode: RoomThreadHeader.Mode {
        RoomThreadHeader.mode(threadRoot: threadRoot, openThreadId: openThread?.id)
    }

    var body: some View {
        GeometryReader { outer in
            ScrollViewReader { proxy in
                timelineScroll(proxy, width: outer.size.width)
                    .environment(\.mediaViewerActions, viewerActions)
                    .environment(\.mediaTimeline, timeline)
                    .audioPlaybacks(audioPlaybacks)
                    .onReceive(timeline.$entries) { audioPlaybacks.stopDeleted(in: $0) }
                    // Flipped (newest first, at the visual bottom), so history and images
                    // loading in above can't move what you're reading. Safe areas are flipped
                    // too, so they're applied by hand: the composer at the visual bottom, the
                    // navigation bar at the visual top.
                    // Measured on screen (the keyboard moves the composer, not the list).
                    .modifier(PickerLiftMargin(lift: pickerLift, margin: visualBottomMargin))
                    .contentMargins(.bottom, visualTopMargin + 8, for: .scrollContent)
                    .contentMargins(.bottom, visualTopMargin, for: .scrollIndicators)
                    .hidingScrollEdgeEffects()
                    // The list ignores the safe areas inside the flip, and gets the whole window
                    // outside it: SwiftUI mirrors the keyboard's area around the list, so in the
                    // space left by a tall composer it would land in the wrong place and change
                    // the gap above the composer as the composer grows (#420, after 38a9a9ffc)
                    .ignoresSafeArea(edges: .vertical)
                    .flippedVertically()
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { listBottom = $0 }
                    .fillingWindow()
                    .opacity(positioned && opening ? 0 : 1)
                    .overlay(alignment: .top) {
                        Color.clear
                            .frame(height: WZ.Space.space0)
                            .background(theme.bgSecondary.ignoresSafeArea(.container, edges: .top))
                            .allowsHitTesting(false)
                    }

                    .overlay(alignment: .top) { unreadBar(proxy) }
                    .overlay(alignment: .center) {
                        if timeline.entries.isEmpty && timeline.initialLoad != .ready {
                            InitialTimelineNotice(state: timeline.initialLoad) {
                                Task { await timeline.retryInitialLoad() }
                            }
                            .padding(.horizontal, WZ.Space.space7)
                        }
                    }
                    .overlay(alignment: .bottomTrailing) {
                        ZStack {
                            if showsJumpButton {
                                JumpToNewestButton(newCount: newWhileAway) {
                                    newWhileAway = 0
                                    userScrolledAway = false
                                    Task { await timeline.goLive() }
                                    withAnimation(.easeOut(duration: WZ.MotionDuration.slow)) { scrollToNewest(proxy) }
                                }
                                .transition(.scale(scale: 0.6).combined(with: .opacity))
                            }
                        }
                        .animation(.spring(duration: WZ.MotionDuration.slow), value: showsJumpButton)
                        .padding(.trailing, WZ.Space.space5)
                        .padding(.bottom, WZ.Space.space4)
                    }
                    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                        keyboardMoving = true
                        stickToBottomForKeyboard = isAtBottom || !userScrolledAway
                    }
                    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                        keyboardMoving = true
                    }
                    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
                        keyboardMoving = false
                    }
                    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                        keyboardMoving = false
                        guard stickToBottomForKeyboard else { return }
                        withAnimation(.easeOut(duration: WZ.MotionDuration.normal)) { scrollToNewest(proxy) }
                    }
                    // The composer grew or shrank (more lines, a reply, attachments): the newest
                    // message stays right above it
                    .onChange(of: visualBottomMargin) { _, _ in
                        guard !userScrolledAway, !isUserScrolling else { return }
                        scrollToNewest(proxy)
                    }
                    .onChange(of: notifier.threadToOpen?.rootId, initial: true) { _, _ in
                        guard threadRoot == nil, let target = notifier.threadToOpen, target.roomId == room.id else { return }
                        notifier.threadToOpen = nil
                        openThread = IdentifiedString(id: target.rootId)
                    }
                    .onChange(of: notifier.eventToFocus?.eventId, initial: true) { _, _ in
                        guard threadRoot == nil, let focus = notifier.eventToFocus, focus.roomId == room.id else { return }
                        notifier.eventToFocus = nil
                        jumping = true
                        Task {
                            await jump(to: focus.eventId, proxy)
                            jumping = false
                            if isAtBottom, !timeline.isLive { loadNewer() }
                        }
                    }
                    // A task, so leaving the thread while it loads also ends the jump
                    .task(id: threadJump) {
                        guard let eventId = threadJump else { return }
                        await timeline.start()
                        let isOutside = await timeline.isOutsideThread(eventId: eventId)
                        guard !Task.isCancelled else { return }
                        if isOutside {
                            dismiss()
                            notifier.eventToFocus = (room.id, eventId)
                        } else {
                            await jump(to: eventId, proxy)
                        }
                        if !Task.isCancelled { threadJump = nil }
                    }
                    .onChange(of: timeline.entries.isEmpty, initial: true) { _, isEmpty in
                        guard !isEmpty, !positioned else { return }
                        positioned = true
                        Task {
                            await openAtFirstUnread(proxy)
                            railRoom?.ready()
                        }
                    }
                    .onChange(of: timeline.entries.last?.id) { previousId, lastId in
                        guard lastId != nil, positioned else { return }
                        // Newer pages load below while opened at the first unread: stay where you are
                        if !timeline.isLive {
                            if let previousId { proxy.scrollTo(previousId, anchor: .top) }
                            return
                        }
                        announceNewest()
                        // Unless you scrolled up to read, follow new messages (the list can keep
                        // the previous one in place, leaving the new one just below). Your own
                        // always brings you back down.
                        if !userScrolledAway || timeline.entries.last?.isOwn == true {
                            newWhileAway = 0
                            withAnimation(.easeOut(duration: WZ.MotionDuration.normal)) { scrollToNewest(proxy) }
                        } else {
                            newWhileAway += 1
                        }
                    }
            }
        }
        .onGeometryChange(for: CGFloat.self) { max($0.frame(in: .global).minY, 0) } action: { visualTopMargin = $0 }
        .safeAreaInset(edge: .bottom, spacing: WZ.Space.space0) {
            VStack(spacing: WZ.Space.space2) {
                if threadRoot != nil, timeline.reachedStart, timeline.entries.filter(\.isContent).count <= 1 {
                    Text(String(localized: "timeline.threadEmpty"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                        .frame(maxWidth: .infinity)
                }
                if threadRoot == nil, calls.isInCall {
                    CallBar {
                        if let callRoom = calls.room, callRoom.isVoice { roomOpener.open(callRoom.id, false) } else { calls.showCallScreen = true }
                    }
                    .padding(.horizontal, WZ.Space.space4)
                }
                if threadRoot == nil, let replacementRoom {
                    TombstoneBanner(roomId: room.id, replacementRoomId: replacementRoom)
                }
                IdentityWarning(roomId: room.id, client: timeline.client, encrypted: room.isEncrypted)
                if session.connectionLost {
                    OfflineStatus()
                } else if prefs.typingIndicators && !timeline.typingNames.isEmpty {
                    TypingIndicator(names: timeline.typingNames, ids: timeline.typingIds)
                }
                if canPost {
                    ComposerView(timeline: timeline, room: room, replyTo: $replyTo, editing: $editing, threadRoot: threadRoot) { typing in
                        if prefs.typingIndicators { timeline.setTyping(typing) }
                    }
                    .environment(pickerLift)
                    // The composer's own 8pt inset plus this 8 gives it the same 16pt gutter as the
                    // message rows and the call/typing bars above it.
                    .padding(.horizontal, WZ.Space.space4)
                } else {
                    Text(String(localized: "timeline.cannotPost"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, WZ.Space.space6)
                        .padding(.vertical, WZ.Space.space4)
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { composerTop = $0 }
            // Messages scroll on behind the composer; without the fade their text shows around it
            .background { BottomFade(color: theme.bgSecondary) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { barWidth = $0 }
        .background(ChatBackgroundView().ignoresSafeArea())
        // Swapping the message layout (or its size and density) changes every row's height and
        // width. Animating those frames is what leaves ghosted, duplicated text behind, so the
        // swap is a clean cut: opacity and small transforms stay the only animated properties.
        .animation(nil, value: prefs.messageLayout)
        .animation(nil, value: prefs.chatScale)
        .animation(nil, value: prefs.chatSpacing)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(threadRoot == nil)
        .toolbarBackground(theme.bgSecondary, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                if headerMode == .thread {
                    ThreadTitle(room: room, width: RoomTitle.maxWidth(barWidth: barWidth, buttons: 1))
                        .padding(.horizontal, WZ.Space.space2)
                } else {
                    HStack(spacing: WZ.Space.space2) {
                        RoomBackButton(roomId: room.id)
                        RoomChatTitle(room: room, partnerId: dmPartnerId, maxWidth: RoomTitle.maxWidth(barWidth: barWidth, buttons: 3),
                                      onTap: {
                                          if let partnerId = dmPartnerId { profileUserId = partnerId } else { showInfo = true }
                                      })
                    }
                }
            }
            .glassBackgroundHidden()
            if headerMode == .room {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Menu {
                        Button { startCall(video: false) } label: {
                            Label(menu: String(localized: "timeline.voiceCall"), icon: "ph-phone-regular")
                        }
                        Button { startCall(video: true) } label: {
                            Label(menu: String(localized: "timeline.videoCall"), icon: "ph-video-camera-regular")
                        }
                    } label: {
                        Image("ph-phone-regular").foregroundStyle(theme.textPrimary)
                    }
                    .disabled(calls.isInCall(roomId: room.id))
                    .accessibilityLabel(String(localized: "call.startCall"))
                    Button { showSearch = true } label: {
                        Image("ph-magnifying-glass-regular").foregroundStyle(theme.textPrimary)
                    }
                    .accessibilityLabel(String(localized: "common.search"))
                    Menu {
                        if room.isDirect {
                            Button { showInfo = true } label: {
                                Label(String(localized: "common.settings"), image: "ph-gear-regular")
                            }
                        }
                        Button { showMembers = true } label: {
                            Label(String(localized: "common.members"), image: "ph-users-regular")
                        }
                        Button { showThreads = true } label: {
                            Label(String(localized: "timeline.threads"), image: "ph-chat-dots-regular")
                        }
                        Button { showJumpToDate = true } label: {
                            Label(String(localized: "room.jumpToDate.title"), image: "ph-calendar-blank-regular")
                        }
                        Button { showMedia = true } label: {
                            Label(String(localized: "timeline.mediaLinksAndDocs"), image: "ph-images-regular")
                        }
                    } label: {
                        Image("ph-dots-three-bold").foregroundStyle(theme.textPrimary)
                            .overlay(alignment: .topTrailing) {
                                // The threads it opens have unread replies
                                if !threadUnreads.isEmpty {
                                    UnreadDot(mention: threadUnreads.values.contains { $0.mentions > 0 })
                                        .offset(x: WZ.Space.space2, y: -WZ.Space.space4)
                                }
                            }
                    }
                    .accessibilityLabel(String(localized: "common.more"))
                }
                .glassBackgroundHidden()
            }
        }
        .environment(\.threadUnreads, threadUnreads)
        .task(id: threadSignature) {
            await loadThreadUnreads()
        }
        .navigationDestination(item: $openThread) { root in
            RoomView(room: room, client: timeline.client, threadRoot: root.id)
        }
        .sheet(isPresented: $showJumpToDate) {
            JumpToDateSheet(client: timeline.client, roomId: room.id) { eventId in notifier.eventToFocus = (room.id, eventId) }
                .presentationDetents([.large])
        }
        .sheet(isPresented: $showMembers) {
            NavigationStack { MembersView(roomId: room.id) }
        }
        .sheet(isPresented: $showSearch) {
            NavigationStack {
                RoomSearchView(room: room, client: timeline.client) { eventId, root in
                    showSearch = false
                    if let root {
                        notifier.replyToFocus = (root, eventId)
                        openThread = IdentifiedString(id: root)
                    } else {
                        notifier.eventToFocus = (room.id, eventId)
                    }
                }
            }
        }
        .sheet(isPresented: $showThreads) {
            ThreadListView(room: room, client: timeline.client, unreads: threadUnreads, onMarkRead: markThreadRead) { root in
                showThreads = false
                openThread = IdentifiedString(id: root)
            }
        }
        .overlay(alignment: .top) {
            if threadRoot == nil, !calls.isInCall(roomId: room.id),
               room.inCallElsewhere || room.callParticipants.contains(where: { $0 != session.userId }) {
                JoinCallBar(room: room).padding(.top, WZ.Space.space3)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { callBarHeight = $0 }
                    .onDisappear { callBarHeight = 0 }
            }
        }
        .safeAreaInset(edge: .top, spacing: WZ.Space.space0) {
            LiveLocationBar(shares: timeline.liveLocations) { await timeline.stopLiveLocation() }
        }
        .sheet(isPresented: $showInfo, onDismiss: { Task { await timeline.loadPinned() } }) {
            RoomInfoView(room: room, client: timeline.client, onRoomReplaced: { newRoom in
                showInfo = false
                openRoom(newRoom, notifier: notifier)
            }, onJump: { eventId in
                showInfo = false
                notifier.eventToFocus = eventId.map { (room.id, $0) }
            }, onMediaReply: canPost ? mediaReply : nil)
        }
        .sheet(isPresented: $showMedia) {
            NavigationStack {
                RoomMediaView(room: room, client: timeline.client, onReply: canPost ? mediaReply : nil,
                              onShowInChat: threadRoot == nil ? mediaShowInChat : nil)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { Button(String(localized: "common.done")) { showMedia = false } }
                    }
            }
        }
        .confirmationDialog(String(localized: "timeline.remind.title"),
                            isPresented: Binding(get: { remindTarget != nil }, set: { if !$0 { remindTarget = nil } }),
                            titleVisibility: .visible) {
            ForEach(ReminderPreset.allCases, id: \.self) { preset in
                Button(L10n.format(preset.labelKey)) { remind(at: preset) }
            }
            Button(String(localized: "common.cancel"), role: .cancel) {}
        }
        .sheet(item: $sourceText) { source in SourceView(json: source.id) }
        .sheet(item: $forwarding) { entry in
            if let eventId = entry.eventId {
                ForwardSheet(client: timeline.client, fromRoomId: room.id, eventId: eventId, preview: entry.summary)
            }
        }
        .sheet(item: $editHistoryFor) { target in EditHistorySheet(client: timeline.client, roomId: room.id, eventId: target.id) }
        .sheet(item: $selectingText) { text in SelectTextView(text: text.id) }
        .alert(String(localized: "timeline.deleteMessage"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })) {
            Button(String(localized: "common.delete"), role: .destructive) {
                guard let entry = deleting else { return }
                Task { await timeline.redact(entry) }
            }
            Button(String(localized: "common.cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: "timeline.deleteMessageConfirm"))
        }
        .alert(String(localized: "timeline.reportMessage"), isPresented: Binding(get: { reporting != nil }, set: { if !$0 { reporting = nil } })) {
            TextField(String(localized: "common.reasonOptional"), text: $reportReason)
            Button(String(localized: "timeline.reportShort"), role: .destructive) {
                guard let entry = reporting else { return }
                let reason = reportReason.isEmpty ? nil : reportReason
                reportReason = ""
                Task {
                    if await timeline.reportMessage(entry, reason: reason) {
                        CopyToast.shared.show(String(localized: "timeline.reported"))
                    }
                }
            }
            Button(String(localized: "common.cancel"), role: .cancel) { reportReason = "" }
        } message: {
            Text(String(localized: "timeline.yourHomeserverSAdmins"))
        }
        .task {
            let details = try? await timeline.client.roomDetails(roomId: room.id)
            if details?.isEncrypted == false {
                linkPreviews = LinkPreviewLoader(client: timeline.client)
            }
            if let permissions = details?.permissions {
                canPin = permissions.pin
                canRedactOthers = permissions.redactOthers
                canPost = permissions.sendMessages
                canReact = permissions.react
                canRedactOwn = permissions.redactOwn
            }
        }
        .sheet(item: Binding(get: { profileUserId.map(IdentifiedString.init) }, set: { profileUserId = $0?.id })) { item in
            UserProfileSheet(userId: item.id, roomId: room.id)
        }
        .onChange(of: prefs.groupImages, initial: true) { _, group in timeline.groupImages = group }
        .onChange(of: prefs.hideMembershipEvents, initial: true) { _, hide in timeline.hideMembershipEvents = hide }
        .onChange(of: prefs.hideProfileEvents, initial: true) { _, hide in timeline.hideProfileEvents = hide }
        .onChange(of: prefs.developerMode, initial: true) { _, show in timeline.showStateEvents = show }
        .task {
            timeline.media = session.media
            await timeline.start()
        }
        .task(id: "\(room.id)|\(room.isTombstoned)") {
            guard room.isTombstoned else { replacementRoom = nil; return }
            replacementRoom = (try? await timeline.client.localRoomSettings(roomId: room.id))?.tombstone?.replacementRoom
        }
        .fullScreenCover(item: $menuTarget, onDismiss: {
            afterMenu?()
            afterMenu = nil
        }) { target in
            MessageMenuOverlay(target: target, actions: actions, isPrivateRoom: room.isDirect) { then in
                afterMenu = then
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { menuTarget = nil }
            }
            .presentationBackground(.clear)
        }
        .sheet(item: $reactionDetails, onDismiss: {
            if let entry = addAfterReactionDetails {
                addAfterReactionDetails = nil
                reactingTo = entry
            }
        }) { item in
            // Follows the live entry, so the sheet updates as reactions come and go
            if let entry = timeline.entries.first(where: { $0.id == item.id }), !entry.reactions.isEmpty {
                ReactionDetailsSheet(
                    reactions: entry.reactions,
                    roomId: room.id,
                    canReact: canReact && entry.itemKey != nil,
                    onToggle: { key in Task { await timeline.toggleReaction(key, on: entry) } },
                    onAdd: {
                        addAfterReactionDetails = entry
                        reactionDetails = nil
                    }
                )
            } else {
                Color.clear.onAppear { reactionDetails = nil }
            }
        }
        .sheet(item: $reactingTo) { entry in
            MediaPicker(tab: .emoji, store: reactionPacks, onEmoji: { emoji, image in
                Task { await timeline.toggleReaction(image?.url ?? emoji, on: entry) }
            }, onSticker: { _ in }, onGif: { _ in }, emojiOnly: true)
            .task { await reactionPacks.load(session: session, roomId: room.id) }
        }
        .onAppear {
            isTopPage = true
            notifier.clear(roomId: room.id)
            if threadRoot == nil { notifier.activeRoomId = room.id }
            // Opening a thread, from the inbox or anywhere, marks it seen
            if let threadRoot { ThreadLastSeen.shared.markSeen(threadRoot) }
            if let focus = notifier.replyToFocus, focus.rootId == threadRoot {
                notifier.replyToFocus = nil
                threadJump = focus.eventId
            }
        }
        .onDisappear {
            isTopPage = false
            if threadRoot == nil, notifier.activeRoomId == room.id { notifier.activeRoomId = nil }
            timeline.setTyping(false)
            // Nothing keeps paging or timing out in the background for a room that was left
            loadOlderTask?.cancel()
            loadOlderTask = nil
            loadingOlder = false
            timeline.stopBackgroundRetries()
        }
    }

    private func remind(at preset: ReminderPreset) {
        guard let eventId = remindTarget?.eventId else { return }
        let at = Reminders.time(preset)
        Task {
            do {
                try await Reminders.shared.add(client: timeline.client, roomId: room.id, eventId: eventId, at: at)
                let time = Formats.time(Date(timeIntervalSince1970: Double(at) / 1000), prefs.timeFormat)
                CopyToast.shared.show(L10n.format("timeline.remind.set", time))
            } catch {
                CopyToast.shared.show(L10n.format("timeline.remind.failed", error.localizedDescription), .error)
            }
        }
    }

    /// The other person in a DM; the header opens their profile instead of the room info
    private var dmPartnerId: String? { room.isDirect ? room.dmUserId : nil }

    private func startCall(video: Bool) {
        calls.showCallScreen = true
        guard !calls.isInCall(roomId: room.id) else { return }
        Task { await calls.join(room, session: session, intent: video ? "video" : "audio", ring: true) }
    }

    private func mediaReply(_ entry: ChatEntry) {
        showMedia = false
        showInfo = false
        replyTo = entry
        editing = nil
    }

    private func mediaShowInChat(_ entry: ChatEntry) {
        showMedia = false
        showInfo = false
        entry.eventId.map { notifier.eventToFocus = (room.id, $0) }
    }

    /// What a picture opened from the timeline offers: reply, react and forward, its place in the chat and the room's media
    private var viewerActions: MediaViewerActions {
        MediaViewerActions(
            reply: canPost ? { replyTo = $0; editing = nil } : nil,
            react: canReact ? { key, entry in Task { await timeline.toggleReaction(key, on: entry) } } : nil,
            moreReactions: canReact ? { reactingTo = $0 } : nil,
            forward: { entry in if entry.eventId != nil { forwarding = entry } },
            showInChat: threadRoot == nil ? { entry in entry.eventId.map { notifier.eventToFocus = (room.id, $0) } } : nil,
            openAllMedia: { showMedia = true }
        )
    }

    private var actions: MessageActions {
        MessageActions(
            reply: { replyTo = $0; editing = nil },
            react: { key, entry in Task { await timeline.toggleReaction(key, on: entry) } },
            moreReactions: { reactingTo = $0 },
            showReactions: { reactionDetails = IdentifiedString(id: $0.id) },
            edit: { editing = $0; replyTo = nil },
            delete: { deleting = $0 },
            vote: { answer, entry in Task { await timeline.vote(answer, in: entry) } },
            endPoll: { entry in Task { await timeline.endPoll(entry) } },
            stopLiveLocation: { await timeline.stopLiveLocation() },
            roomId: room.id,
            openProfile: { profileUserId = $0 },
            jump: { if threadRoot == nil { notifier.eventToFocus = (room.id, $0) } else { threadJump = $0 } },
            openRoomLink: { link in
                Task { @MainActor in
                    RoomLinks.open(link, roomList: session.roomList, opener: roomOpener, preview: roomPreview,
                                   currentRoomId: room.id) { notifier.eventToFocus = ($0, $1) }
                }
            },
            roomName: { [roomList = session.roomList] link, text in
                MainActor.assumeIsolated { RoomLinks.knownName(link, text: text, roomList: roomList) }
            },
            pinnedIds: timeline.pinnedIds,
            canPin: canPin,
            canRedactOthers: canRedactOthers,
            canPost: canPost,
            canReact: canReact,
            canRedactOwn: canRedactOwn,
            togglePin: { entry in Task { await timeline.togglePin(entry) } },
            report: { reporting = $0 },
            viewSource: { entry in Task { sourceText = await timeline.source(of: entry).map(IdentifiedString.init) } },
            forward: { forwarding = $0 },
            editHistory: { editHistoryFor = $0.eventId.map(IdentifiedString.init) },
            selectText: { selectingText = IdentifiedString(id: $0.copyableText ?? $0.summary) },
            openThread: threadRoot != nil ? nil : { entry in
                guard menuTarget == nil else { return }
                openThread = entry.eventId.map(IdentifiedString.init)
            },
            linkPreviews: linkPreviews,
            retry: { timeline.retrySending() },
            remind: { remindTarget = $0 },
            openMenu: { entry, frame, drag, link in
                // The menu fades in by itself; the cover's own slide-up would fight it
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { menuTarget = MessageMenuTarget(entry: entry, frame: frame, drag: drag, link: link) }
            }
        )
    }

    private func timelineScroll(_ proxy: ScrollViewProxy, width: CGFloat) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: WZ.Space.space0) {
                Color.clear
                    .frame(height: WZ.Space.space0)
                    .id(Self.bottomId)
                ForEach(UploadItem.grouping(timeline.uploads).reversed()) { item in
                    switch item {
                    case .single(let upload):
                        UploadingRow(upload: upload, layout: prefs.messageLayout).flippedVertically()
                    case .gallery(_, let uploads):
                        UploadingGallery(uploads: uploads, layout: prefs.messageLayout).flippedVertically()
                    }
                }
                ForEach(TimelineItem.folding(shownEntries, expanded: undecryptableExpanded).reversed()) { item in
                    switch item {
                    case .single(let entry, let collapsible):
                        VStack(spacing: WZ.Space.space0) {
                            if let unreadEventId, entry.shows(unreadEventId) {
                                NewMessagesDivider {
                                    self.unreadEventId = nil
                                    unreadSeen = true
                                }
                                .onGeometryChange(for: Bool.self) { geometry in
                                    let frame = geometry.frame(in: .global)
                                    return frame.minY >= visualTopMargin && frame.maxY <= composerTop
                                } action: { lineOnScreen = $0 }
                            }
                            let summary = entry.memberGroup == entry.id ? entry.memberSummary : nil
                            let expanded = summary == nil || expandedMemberGroups.contains(entry.id)
                            if let summary {
                                MemberRunRow(summary: summary, expanded: expanded) {
                                    withAnimation(.easeOut(duration: WZ.MotionDuration.normal)) {
                                        if expanded {
                                            expandedMemberGroups.remove(entry.id)
                                        } else {
                                            expandedMemberGroups.insert(entry.id)
                                        }
                                    }
                                }
                            }
                            if expanded {
                                TimelineRow(entry: entry, actions: actions, isPrivateRoom: room.isDirect,
                                            availableWidth: width)
                                    .equatable()
                                    .background(highlightedId == entry.id ? theme.accent.opacity(0.18) : .clear)
                            }
                            if collapsible {
                                UndecryptableCollapseRow { withAnimation { undecryptableExpanded = false } }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                            .modifier(PassingFloatingDate(entry: entry, floatingDate: floatingDate, top: visualTopMargin))
                            .flippedVertically()
                            .modifier(MessageContextMenu(entry: entry, actions: actions))
                            .id(entry.id)
                    case .fold(let entries):
                        UndecryptableFoldRow(entries: entries) { withAnimation { undecryptableExpanded = true } }
                            .flippedVertically()
                            .id(item.id)
                    }
                }
                Group {
                    if timeline.reachedStart && threadRoot != nil {
                        EmptyView()
                    } else if timeline.reachedStart {
                        TimelineStart(room: room)
                    } else if timeline.historyPaused {
                        UndecryptableHistoryNotice(loading: timeline.isPaginating) {
                            Task { await timeline.paginateBackwards(manual: true) }
                        }
                    } else if timeline.entries.isEmpty && timeline.initialLoad != .ready {
                        // Nothing has arrived yet: the centered initial-load notice (loading, slow
                        // or failed, with Retry) says which, instead of skeleton rows alone
                        EmptyView()
                    } else {
                        // Skeleton rows that load the next page of history only once they
                        // actually scroll into view.
                        TimelinePlaceholder()
                    }
                }
                .flippedVertically()
            }
            .scrollTargetLayout()
        }
        .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.01) { visible in
            let visible = Set(visible)
            if let top = timeline.entries.first(where: { visible.contains($0.id) }) {
                floatingDate.show(top.timestamp)
            }
        }
        // Read the real scroll position: lazily built rows that leave the screen stop
        // reporting their own geometry, so they can't tell us what's visible.
        .onScrollGeometryChange(for: ScrollEdges.self) { geometry in
            ScrollEdges(geometry)
        } action: { _, edges in
            isAtBottom = edges.atBottom
            if edges.farFromBottom != farFromBottom {
                farFromBottom = edges.farFromBottom
            }
            if edges.atBottom || (!isUserScrolling && edges.bottomGap < 150) {
                newWhileAway = 0
                userScrolledAway = false
            } else if isUserScrolling, !keyboardMoving, let start = dragStartGap,
                      edges.bottomGap - start > 150 {
                userScrolledAway = true
            }
            backAnchorVisible = edges.nearTop
            fillsScreen = edges.fillsScreen
            if edges.atBottom, !timeline.isLive { loadNewer() }
            // Load history only while you're scrolling up to it (or the chat is too short
            // to scroll), one page at a time, so it never runs away on its own.
            if edges.nearTop && (isUserScrolling || !edges.fillsScreen) { loadOlder() }
        }
        .scrollDismissesKeyboard(.interactively)
        .onScrollPhaseChange { _, phase, context in
            isUserScrolling = phase == .interacting || phase == .decelerating
            if phase == .interacting, dragStartGap == nil {
                dragStartGap = ScrollEdges(context.geometry).bottomGap
            } else if phase == .idle {
                dragStartGap = nil
            }
            if phase == .interacting, fillsScreen {
                floatingDate.scrollingStarted()
            } else if !isUserScrolling {
                floatingDate.scrollingEnded()
            }
            if phase == .interacting, backAnchorVisible { loadOlder() }
        }
    }

    /// The core opens the room at the first unread message (or at the bottom when there is none)
    private func openAtFirstUnread(_ proxy: ScrollViewProxy) async {
        defer {
            opening = false
            Task {
                try? await Task.sleep(for: .milliseconds(150))
                settled = true
            }
        }
        guard threadRoot == nil else { return }
        unreadEventId = timeline.unreadStart?.eventId
        guard !jumping, let id = timeline.openAt, timeline.entries.contains(where: { $0.id == id }) else { return }
        userScrolledAway = true
        // The second time, the row is laid out with its line above it
        for _ in 0..<2 {
            try? await Task.sleep(for: .milliseconds(80))
            proxy.scrollTo(visibleId(id), anchor: .bottom)
        }
    }

    private func jumpToUnread(_ proxy: ScrollViewProxy) async {
        jumping = true
        defer { jumping = false }
        guard let entry = await timeline.showUnread() else {
            CopyToast.shared.show(String(localized: "timeline.messageNotFound"), .note)
            return
        }
        unreadEventId = entry.eventId
        userScrolledAway = true
        try? await Task.sleep(for: .milliseconds(100))
        withAnimation(.easeOut(duration: WZ.MotionDuration.slow)) { proxy.scrollTo(entry.id, anchor: .bottom) }
        try? await Task.sleep(for: .seconds(WZ.MotionDuration.slow))
        unreadSeen = true
    }

    private func unreadBar(_ proxy: ScrollViewProxy) -> some View {
        VStack(spacing: WZ.Space.space0) {
            if showsUnreadBar, let start = timeline.unreadStart {
                UnreadBar(start: start) {
                    Task { await jumpToUnread(proxy) }
                } onDismiss: {
                    unreadSeen = true
                    Task { await session.roomList?.markAsRead([room]) }
                }
                .padding(.top, callBarHeight + WZ.Space.space3)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
            // Three bars at once would be too much
            if !showsUnreadBar || callBarHeight == 0 {
                FloatingDatePill(floatingDate: floatingDate)
                    .padding(.top, WZ.Space.space3 + (showsUnreadBar ? 0 : callBarHeight))
            }
        }
        .animation(.easeOut(duration: WZ.MotionDuration.normal), value: showsUnreadBar)
        .onChange(of: readUpTo) { _, latest in
            guard latest != nil else { return }
            unreadRead = true
            lastReadId = timeline.entries.last(where: { $0.eventId != nil })?.eventId
            Task { await timeline.markAsRead(sendReceipts: prefs.sendReadReceipts) }
        }
        .onChange(of: timeline.entries.last?.id) { _, _ in moveUnreadLine() }
        .onChange(of: settled && lineOnScreen) { _, seen in
            if seen { unreadSeen = true }
        }
        // Once read, the line above the first unread message only stays for a moment more
        .task(id: unreadRead && unreadSeen ? unreadEventId : nil) {
            guard unreadRead, unreadSeen, unreadEventId != nil else { return }
            try? await Task.sleep(for: Self.unreadLineStays)
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: WZ.MotionDuration.normal)) { unreadEventId = nil }
        }
    }

    private var showsUnreadBar: Bool {
        settled && !jumping && !unreadSeen && !lineOnScreen && timeline.unreadStart != nil
    }

    /// The newest message while it's on screen, which is when the room counts as read
    private var readUpTo: String? {
        guard settled, !jumping, isShown, isAtBottom, timeline.isLive else { return nil }
        return timeline.entries.last?.id
    }

    /// Nothing is over the chat, and the app isn't just syncing in the background with the room open
    private var isShown: Bool {
        guard scenePhase == .active, isTopPage, openThread == nil, timeline.pagesOver == 0 else { return false }
        return !(calls.showCallScreen || showInfo || showMedia || showSearch || showThreads || showMembers || showJumpToDate)
    }

    /// The first message that arrived while you weren't reading gets the line
    private func moveUnreadLine() {
        guard threadRoot == nil, settled, !isShown || userScrolledAway || !timeline.isLive,
              let lastReadId, let read = timeline.entries.lastIndex(where: { $0.shows(lastReadId) }),
              let first = timeline.entries[(read + 1)...].first(where: { $0.isContent && !$0.isOwn && $0.eventId != nil })
        else { return }
        self.lastReadId = nil
        unreadRead = false
        unreadSeen = false
        unreadEventId = first.eventId
    }

    /// The entries that are rows: those folded into a member summary nobody opened are left out
    private var shownEntries: [ChatEntry] {
        MemberRuns.visible(timeline.entries, expanded: expandedMemberGroups)
    }

    /// The row that shows `id`: its run's summary line while the run is folded
    private func visibleId(_ id: String) -> String {
        guard let group = timeline.entries.first(where: { $0.id == id })?.memberGroup,
              !expandedMemberGroups.contains(group),
              timeline.entries.contains(where: { $0.id == group && $0.memberSummary != nil }) else { return id }
        return group
    }

    /// Loads newer messages while the room shows the ones around the read marker
    private func loadNewer() {
        guard positioned, !opening, !jumping, !loadingNewer else { return }
        loadingNewer = true
        Task {
            _ = await timeline.paginateForwards()
            loadingNewer = false
        }
    }

    private func jump(to eventId: String, _ proxy: ScrollViewProxy) async {
        await timeline.start()
        for _ in 0..<100 where !settled {
            try? await Task.sleep(for: .milliseconds(50))
        }
        if notifier.opensAtMessage(room.id) || timeline.entry(eventId: eventId) == nil { await timeline.goLive() }
        guard await timeline.show(eventId: eventId),
              let entry = timeline.entries.first(where: { $0.eventId == eventId || $0.galleryItems.contains { $0.eventId == eventId } })
        else {
            CopyToast.shared.show(String(localized: "timeline.messageNotFound"), .note)
            return
        }
        if let start = timeline.unreadStart?.timestamp, entry.timestamp < Date(timeIntervalSince1970: TimeInterval(start) / 1000) {
            unreadSeen = true
        }
        userScrolledAway = true
        // A target inside a folded run only exists as a row once the run is shown
        if case .undecryptable = entry.kind { undecryptableExpanded = true }
        if let group = entry.memberGroup { expandedMemberGroups.insert(group) }
        try? await Task.sleep(for: .milliseconds(100))
        withAnimation(.easeOut(duration: WZ.MotionDuration.slow)) { proxy.scrollTo(entry.id, anchor: .center) }
        withAnimation { highlightedId = entry.id }
        try? await Task.sleep(for: .seconds(2))
        withAnimation(.easeOut(duration: 0.6)) { highlightedId = nil }
    }

    private func scrollToNewest(_ proxy: ScrollViewProxy) {
        proxy.scrollTo(Self.bottomId, anchor: .top)
    }

    /// Tells VoiceOver about a new message from someone else, as the web's live region does
    private func announceNewest() {
        guard let entry = timeline.entries.last, case .message(let body, _, _) = entry.kind,
              Announcer.shouldAnnounce(isOwn: entry.isOwn, isNewestChanged: true,
                                       voiceOverRunning: UIAccessibility.isVoiceOverRunning) else { return }
        Announcer.say(Announcer.messageLine(sender: entry.senderName, text: body))
    }

    /// Loads older messages. They're added at the far
    /// end of the flipped list, so nothing on screen moves. Keeps going only while the chat
    /// is too short to fill the screen.
    private func loadOlder() {
        guard !loadingOlder, !timeline.reachedStart else { return }
        loadingOlder = true
        loadOlderTask = Task {
            defer { loadingOlder = false; loadOlderTask = nil }
            repeat {
                await timeline.paginateBackwards()
                try? await Task.sleep(for: .milliseconds(80))
            } while !fillsScreen && !timeline.reachedStart && !timeline.historyPaused && !Task.isCancelled
        }
    }
}

/// The day of the messages at the top, shown while you scroll
@MainActor @Observable
private final class FloatingDate {
    private var day: Date?
    private var isScrolling = false
    private var passingDays: [String: Date] = [:]
    @ObservationIgnored var bottom: CGFloat = 0
    @ObservationIgnored private var hiding: Task<Void, Never>?

    var shownDay: Date? { isScrolling ? passingDays.values.max() ?? day : nil }

    func show(_ date: Date) {
        if let day, Calendar.current.isDate(day, inSameDayAs: date) { return }
        day = date
    }

    func setPassing(_ divider: ChatEntry, _ passes: Bool) {
        guard passes != (passingDays[divider.id] != nil) else { return }
        passingDays[divider.id] = passes ? divider.timestamp : nil
    }

    func scrollingStarted() {
        hiding?.cancel()
        if !isScrolling { isScrolling = true }
    }

    func scrollingEnded() {
        guard isScrolling else { return }
        hiding?.cancel()
        hiding = Task {
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled { isScrolling = false }
        }
    }
}

/// While the chat's own date line passes the floating date, both show the same day
private struct PassingFloatingDate: ViewModifier {
    let entry: ChatEntry
    let floatingDate: FloatingDate
    let top: CGFloat

    func body(content: Content) -> some View {
        if case .dateDivider = entry.kind {
            content
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
                    floatingDate.setPassing(entry, frame.maxY > top && frame.minY < floatingDate.bottom)
                }
                .onDisappear { floatingDate.setPassing(entry, false) }
        } else {
            content
        }
    }
}

private struct FloatingDatePill: View {
    let floatingDate: FloatingDate
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    var body: some View {
        Text(verbatim: " ")
            .font(.wizard(WZ.FontSize.sm, .semibold))
            .padding(.vertical, WZ.Space.space2)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { floatingDate.bottom = $0 }
            .overlay {
                if let day = floatingDate.shownDay {
                    Text(TimelineRow.dateText(day, prefs.dateFormat, weekday: true))
                        .font(.wizard(WZ.FontSize.sm, .semibold))
                        .foregroundStyle(theme.textPrimary)
                        .padding(.horizontal, WZ.Space.space5)
                        .padding(.vertical, WZ.Space.space2)
                        .floatingGlass(in: Capsule())
                        .fixedSize()
                        .transition(.opacity)
                }
            }
            .animation(.easeOut(duration: WZ.MotionDuration.normal), value: floatingDate.shownDay)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct ScrollEdges: Equatable {
    let nearTop: Bool
    let atBottom: Bool
    let farFromBottom: Bool
    let fillsScreen: Bool
    let bottomGap: CGFloat

    init(_ geometry: ScrollGeometry) {
        let bottomGap = geometry.contentOffset.y + geometry.contentInsets.top
        let topGap = geometry.contentSize.height + geometry.contentInsets.bottom
            - (geometry.contentOffset.y + geometry.containerSize.height)
        // Three screens ahead, so a fling doesn't run into the end of what is loaded
        nearTop = topGap < geometry.containerSize.height * 3
        self.bottomGap = bottomGap
        atBottom = bottomGap < 80
        farFromBottom = bottomGap > geometry.containerSize.height
        fillsScreen = geometry.contentSize.height + geometry.contentInsets.top + geometry.contentInsets.bottom
            > geometry.containerSize.height + 240
    }
}

private struct UploadingRow: View {
    let upload: PendingUpload
    /// Where the message will be: on the right in the bubble layout, else past the avatars
    let layout: MessageLayout
    @Environment(\.theme) private var theme

    private var isBubble: Bool { layout == .classic }

    private var size: CGSize {
        guard let preview = upload.preview else { return CGSize(width: 260, height: 72) }
        let scale = min(260 / max(preview.size.width, 1), 320 / max(preview.size.height, 1), 1)
        return CGSize(width: max(preview.size.width * scale, 60), height: max(preview.size.height * scale, 60))
    }

    var body: some View {
        HStack(alignment: .top, spacing: WZ.Space.space5) {
            if isBubble {
                Spacer(minLength: 0)
            } else if layout != .compact {
                Color.clear.frame(width: WZ.SizeAvatar.md, height: WZ.Space.space0)
            }
            VStack(alignment: isBubble ? .trailing : .leading, spacing: WZ.Space.space2) {
                ZStack {
                    if let preview = upload.preview {
                        Image(uiImage: preview).resizable().aspectRatio(contentMode: .fill)
                    } else {
                        theme.fill
                    }
                    if upload.error != nil {
                        Circle().fill(theme.overlay)
                            .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                            .overlay {
                                Image("ph-warning-circle-regular")
                                    .font(.system(size: WZ.SizeIcon.lg))
                                    .foregroundStyle(theme.danger)
                            }
                    } else {
                        UploadProgressRing(progress: upload.progress, cancel: upload.cancel)
                        if upload.compressing { CompressingOverlay(upload: upload) }
                    }
                }
                .frame(width: size.width, height: size.height)
                .clipShape(RoundedRectangle(cornerRadius: isBubble ? WZ.Radius.xl : WZ.Radius.lg, style: .continuous))
                if let error = upload.error {
                    HStack(spacing: WZ.Space.space3) {
                        Text(error)
                            .font(.wizard(WZ.FontSize.xs))
                            .foregroundStyle(theme.danger)
                            .lineLimit(2)
                        if let retry = upload.retry {
                            Button(String(localized: "common.retry"), action: retry)
                                .font(.wizard(WZ.FontSize.xs, .semibold))
                                .foregroundStyle(theme.accent)
                                .buttonStyle(.plain)
                        }
                        if let cancel = upload.cancel {
                            Button(String(localized: "composer.cancelUpload"), action: cancel)
                                .font(.wizard(WZ.FontSize.xs))
                                .foregroundStyle(theme.textMuted)
                                .buttonStyle(.plain)
                        }
                    }
                }
            }
            if !isBubble { Spacer(minLength: 0) }
        }
        .padding(.trailing, isBubble ? WZ.Space.space6 : 0)
        .padding(.horizontal, WZ.Space.space6)
        .padding(.vertical, WZ.Space.space1)
        .modifier(UploadAccessibility(upload: upload))
    }
}

/// Reads a file on its way as one element, with its cancel button as an action
private struct UploadAccessibility: ViewModifier {
    let upload: PendingUpload

    func body(content: Content) -> some View {
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(upload.error ?? L10n.format("timeline.uploading", upload.filename))
            .accessibilityValue(upload.error == nil ? (upload.progress.map { "\(Int($0 * 100))%" } ?? "") : "")
            .accessibilityActions {
                if let retry = upload.retry {
                    Button(String(localized: "common.retry"), action: retry)
                }
                if let cancel = upload.cancel {
                    Button(String(localized: "composer.cancelUpload"), action: cancel)
                }
            }
    }
}

/// A gallery on its way, arranged like the message it becomes
private struct UploadingGallery: View {
    let uploads: [PendingUpload]
    let layout: MessageLayout
    @Environment(\.theme) private var theme

    private var isBubble: Bool { layout == .classic }

    var body: some View {
        HStack(alignment: .top, spacing: WZ.Space.space5) {
            if isBubble {
                Spacer(minLength: 0)
            } else if layout != .compact {
                Color.clear.frame(width: WZ.SizeAvatar.md, height: WZ.Space.space0)
            }
            // Nine tiles at most, as many as the message has with its "+N"
            GalleryLayout(ids: uploads.prefix(9).map(\.id.uuidString), gap: isBubble ? WZ.Space.space1 : WZ.Space.space2) { index in
                let upload = uploads[index]
                ZStack {
                    theme.fill.overlay {
                        // What sticks out of the tile must not take the taps on the next one's cancel button
                        if let preview = upload.preview {
                            Image(uiImage: preview).resizable().scaledToFill().allowsHitTesting(false)
                        }
                    }
                    if upload.error != nil {
                        VStack(spacing: WZ.Space.space2) {
                            Image("ph-warning-circle-regular")
                                .font(.system(size: WZ.SizeIcon.lg))
                                .foregroundStyle(theme.danger)
                            HStack(spacing: WZ.Space.space2) {
                                if let retry = upload.retry {
                                    Button(String(localized: "common.retry"), action: retry)
                                        .font(.wizard(WZ.FontSize.xs, .semibold))
                                        .foregroundStyle(theme.textOnAccent)
                                        .padding(.horizontal, WZ.Space.space3)
                                        .padding(.vertical, WZ.Space.space1)
                                        .background(theme.overlay, in: Capsule())
                                        .buttonStyle(.plain)
                                }
                                if let cancel = upload.cancel {
                                    Button(action: cancel) {
                                        Image("ph-x-regular")
                                            .font(.system(size: WZ.SizeIcon.sm, weight: .bold))
                                            .foregroundStyle(theme.textOnAccent)
                                            .padding(WZ.Space.space2)
                                            .background(theme.overlay, in: Circle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(String(localized: "composer.cancelUpload"))
                                }
                            }
                        }
                    } else {
                        UploadProgressRing(progress: upload.progress, cancel: upload.cancel)
                        if upload.compressing { CompressingOverlay(upload: upload) }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: isBubble ? 0 : WZ.Radius.md, style: .continuous))
                .modifier(UploadAccessibility(upload: upload))
            }
            .frame(maxWidth: GalleryGridView.maxWidth)
            .clipShape(RoundedRectangle(cornerRadius: isBubble ? WZ.Radius.xl : WZ.Radius.lg, style: .continuous))
            if !isBubble { Spacer(minLength: 0) }
        }
        .padding(.horizontal, WZ.Space.space6)
        .padding(.vertical, WZ.Space.space1)
    }
}

/// "Compressing 42%" over a video that is being shrunk before it is sent
private struct CompressingOverlay: View {
    let upload: PendingUpload
    @Environment(\.theme) private var theme

    private var text: String {
        let percent = String(Int((upload.progress ?? 0) * 100))
        return NSLocalizedString("composer.compressing", comment: "").replacingOccurrences(of: "%1$@", with: percent)
    }

    var body: some View {
        VStack(spacing: WZ.Space.space3) {
            Spacer(minLength: 0)
            Text(verbatim: text)
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .foregroundStyle(theme.textOnAccent)
                .padding(.horizontal, WZ.Space.space4)
                .padding(.vertical, WZ.Space.space2)
                .background(theme.overlay, in: Capsule())
        }
        .padding(WZ.Space.space4)
    }
}

/// How far a file is, with a cross in the ring that stops it while `cancel` is set
private struct UploadProgressRing: View {
    @Environment(\.theme) private var theme
    let progress: Double?
    var cancel: (() -> Void)?

    var body: some View {
        if let cancel {
            Button(action: cancel) {
                // An empty ring until it starts: a spinner would sit under the cross
                ring(progress ?? 0)
                    .overlay {
                        Image("ph-x-regular")
                            .font(.system(size: WZ.SizeIcon.sm, weight: .bold))
                            .foregroundStyle(theme.textOnAccent)
                    }
                    .padding(WZ.Space.space1)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            ring(progress)
        }
    }

    private func ring(_ progress: Double?) -> some View {
        ZStack {
            Circle().fill(theme.overlay)
            if let progress {
                Circle().stroke(theme.textOnAccent.opacity(0.3), lineWidth: WZ.BorderWidth.thick)
                Circle()
                    .trim(from: 0, to: max(progress, 0.03))
                    .stroke(theme.textOnAccent, style: StrokeStyle(lineWidth: WZ.BorderWidth.thick, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .animation(.easeOut(duration: WZ.MotionDuration.normal), value: progress)
            } else {
                ProgressView().tint(theme.textOnAccent)
            }
        }
        .frame(width: WZ.Space.space10, height: WZ.Space.space10)
        .accessibilityLabel(String(localized: "attachment.uploading"))
        .accessibilityValue(progress.map { "\(Int($0 * 100))%" } ?? "")
    }
}

private struct NewMessagesDivider: View {
    let onDismiss: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            Rectangle().fill(theme.accent).frame(height: WZ.BorderWidth.thin)
            Text(String(localized: "timeline.unreadMessages").uppercased())
                .font(.wizard(WZ.FontSize.xs, .bold))
                .tracking(0.4)
                .foregroundStyle(theme.accent)
                .fixedSize()
            Rectangle().fill(theme.accent).frame(height: WZ.BorderWidth.thin)
            Button(action: onDismiss) {
                Image("ph-x-regular")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(theme.textOnAccent)
                    .frame(width: 16, height: 16)
                    .background(theme.accent.opacity(0.8), in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "common.dismiss"))
        }
        .padding(.horizontal, WZ.Space.space6)
        .padding(.vertical, WZ.Space.space3)
    }
}

private struct UnreadBar: View {
    let start: UnreadStart
    let onJump: () -> Void
    let onDismiss: () -> Void
    @Environment(\.theme) private var theme

    private var label: String {
        guard start.count > 0 else { return String(localized: "timeline.unreadMessages") }
        return L10n.format(start.more ? "timeline.newMessagesOver" : "inbox.newMessages", start.count)
    }

    var body: some View {
        HStack(spacing: WZ.Space.space0) {
            Button(action: onJump) {
                HStack(spacing: WZ.Space.space3) {
                    Image("ph-arrow-up-regular")
                        .font(.system(size: WZ.SizeIcon.xs, weight: .semibold))
                    Text(label)
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .lineLimit(1)
                }
                .padding(.leading, WZ.Space.space6)
                .padding(.trailing, WZ.Space.space3)
                .frame(minHeight: WZ.Space.space10)
                .contentShape(Rectangle())
            }
            .accessibilityHint(String(localized: "timeline.jumpToUnread"))
            Button(action: onDismiss) {
                Image("ph-x-regular")
                    .font(.system(size: WZ.SizeIcon.xs, weight: .semibold))
                    .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(String(localized: "common.markRead"))
        }
        .buttonStyle(.plain)
        .foregroundStyle(theme.textPrimary)
        .floatingGlass(in: Capsule())
    }
}

private struct JumpToNewestButton: View {
    let newCount: Int
    let action: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: action) {
            Image("ph-caret-down-regular")
                .font(.system(size: WZ.SizeIcon.sm, weight: .semibold))
                .foregroundStyle(theme.textOnAccent)
                .frame(width: WZ.Size.touchTarget, height: WZ.Size.touchTarget)
                .background(theme.accent, in: Circle())
                .shadow(color: .black.opacity(0.25), radius: WZ.Space.space2, y: WZ.Space.space1)
                .overlay(alignment: .top) {
                    if newCount > 0 {
                        Text(newCount > 99 ? "99+" : "\(newCount)")
                            .font(.wizard(WZ.FontSize.xs, .bold).monospacedDigit())
                            .foregroundStyle(theme.accent)
                            .padding(.horizontal, WZ.Space.space2)
                            .frame(minWidth: WZ.Space.space7, minHeight: WZ.Space.space7)
                            .background(theme.textOnAccent, in: Capsule())
                            .offset(y: -WZ.Space.space4)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(newCount > 0 ? L10n.format("timeline.jumpToNewestNew", newCount) : String(localized: "timeline.jumpToNewest"))
        .sensoryFeedback(.impact(weight: .light), trigger: newCount)
    }
}

/// What the chat shows while its first messages have not arrived: loading, then slow, then failed
/// with Retry. Empty history and unreadable messages are not this — once anything arrives the
/// timeline is ready and those are the start/undecryptable rows themselves
private struct InitialTimelineNotice: View {
    let state: InitialTimelineLoad
    let onRetry: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(spacing: WZ.Space.space5) {
            switch state {
            case .loading:
                ProgressView().tint(theme.accent)
                Text(String(localized: "common.loading"))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textMuted)
            case .slow:
                ProgressView().tint(theme.accent)
                Text(String(localized: "timeline.loadingSlow"))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textMuted)
                    .multilineTextAlignment(.center)
            case .failed(let message):
                Image("ph-warning-circle-regular")
                    .font(.system(size: WZ.SizeIcon.xl))
                    .foregroundStyle(theme.danger)
                Text(String(localized: "timeline.loadFailed"))
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.textPrimary)
                Text(message)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
                    .multilineTextAlignment(.center)
                Button(String(localized: "common.retry")) { onRetry() }
                    .buttonStyle(SecondaryButtonStyle())
            case .ready:
                EmptyView()
            }
        }
        .multilineTextAlignment(.center)
        .accessibilityElement(children: .contain)
    }
}

private struct TimelinePlaceholder: View {
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space6) {
            row(0.55, 0.35)
            row(0.7, 0.5)
            row(0.45, 0.6)
        }
        .padding(.horizontal, WZ.Space.space6)
        .padding(.vertical, WZ.Space.space5)
        .shimmer()
        .accessibilityLabel(String(localized: "timeline.loadingOlderMessages"))
    }

    private func row(_ first: CGFloat, _ second: CGFloat) -> some View {
        HStack(alignment: .top, spacing: WZ.Space.space5) {
            Circle().fill(theme.fill).frame(width: WZ.Space.space9, height: WZ.Space.space9)
            GeometryReader { geometry in
                VStack(alignment: .leading, spacing: WZ.Space.space4) {
                    Capsule().fill(theme.fill).frame(width: geometry.size.width * first, height: WZ.Space.space5)
                    Capsule().fill(theme.fill).frame(width: geometry.size.width * second, height: WZ.Space.space5)
                }
            }
            .frame(height: WZ.Space.space9)
        }
    }
}

private struct ThreadTitle: View {
    let room: RoomSummary
    let width: CGFloat
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space0) {
            Text(String(localized: "timeline.threadPanel"))
                .font(.wizard(WZ.FontSize.lg, .semibold))
                .foregroundStyle(theme.textPrimary)
            Text(room.displayName)
                .font(.wizard(WZ.FontSize.xs))
                .foregroundStyle(theme.textMuted)
        }
        .lineLimit(1)
        // A fixed width, as in RoomChatTitle: a flexible bar item is cut down to its first letter
        .frame(width: width, alignment: .leading)
    }
}

/// Back in the chat header, with the mentions waiting in other rooms as a badge
struct RoomBackButton: View {
    let roomId: String
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.railRoom) private var railRoom
    @Environment(\.theme) private var theme

    var body: some View {
        Button { if let railRoom { railRoom.showList() } else { dismiss() } } label: {
            Image("ph-caret-left-bold")
                .font(.system(size: WZ.SizeIcon.md, weight: .bold))
                .foregroundStyle(theme.textPrimary)
                .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                .overlay(alignment: .topTrailing) {
                    if let roomList = session.roomList {
                        MentionCountBadge(roomList: roomList, roomId: roomId)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(String(localized: "common.back"))
    }
}

private struct MentionCountBadge: View {
    @ObservedObject var roomList: RoomListModel
    let roomId: String

    var body: some View {
        let count = roomList.mentionRooms.filter { $0.id != roomId }.reduce(0) { $0 + $1.mentionCount }
        if count > 0 {
            MentionBadge(count: count)
                .offset(x: WZ.Space.space2, y: -WZ.Space.space2)
        }
    }
}

/// Flat chat header title: avatar, bold name with a chevron, and one subtitle line. A DM shows the partner's
/// status or presence (and their profile on tap); a room shows its member count (and room info on tap).
private struct RoomChatTitle: View {
    let room: RoomSummary
    let partnerId: String?
    let maxWidth: CGFloat
    let onTap: () -> Void
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @State private var partner: UserProfile?

    private var status: String? {
        guard let custom = partner?.customStatus else { return nil }
        if let expiresAt = custom.expiresAt, Double(expiresAt) / 1000 < Date.now.timeIntervalSince1970 { return nil }
        return custom.text
    }

    private var presence: String? {
        guard prefs.showPresenceDots, let state = partner?.presence?.state else { return nil }
        switch state {
        case .online: return String(localized: "presence.online")
        case .unavailable: return String(localized: "presence.away")
        case .offline: return String(localized: "presence.offline")
        }
    }

    private var subtitle: String? {
        if partnerId != nil { return status ?? presence }
        if room.memberCount > 0 { return L10n.plural("room.settings.roles.memberCount", count: room.memberCount, room.memberCount) }
        guard let topic = room.topic, !topic.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return topic
    }

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: WZ.Space.space3) {
                avatar
                VStack(alignment: .leading, spacing: WZ.Space.space0) {
                    HStack(spacing: WZ.Space.space2) {
                        Text(room.title)
                            .italic(room.isEmpty)
                            .font(.wizard(WZ.FontSize.md, .bold))
                            .foregroundStyle(theme.textPrimary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            // The name keeps the width; only the chevron is fixed and small
                            .layoutPriority(1)
                        Image("ph-caret-right-bold")
                            .font(.system(size: WZ.SizeIcon.xs, weight: .bold))
                            .foregroundStyle(theme.textMuted)
                    }
                    if let subtitle {
                        Text(subtitle)
                            .font(.wizard(WZ.FontSize.xs))
                            .foregroundStyle(theme.textMuted)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            // A fixed width: iOS 27 shrinks a flexible bar item until the name is gone
            .frame(width: maxWidth, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(partnerId != nil ? String(localized: "call.viewProfile") : String(localized: "timeline.showsRoomSettingsMembers"))
        .task(id: partnerId) {
            partner = nil
            guard let partnerId else { return }
            partner = await session.profile(of: partnerId)
        }
    }

    @ViewBuilder
    private var avatar: some View {
        if let partnerId {
            CosmeticAvatar(userId: partnerId, name: room.displayName, url: partner?.avatarUrl ?? room.dmUserAvatar,
                           size: WZ.SizeAvatar.sm, presence: partner?.presence?.state, presenceRingColor: theme.bgSecondary)
        } else if prefs.showRoomAvatars || room.isDirect {
            AvatarView(name: room.displayName, url: room.avatarUrl ?? (room.isDirect ? room.dmUserAvatar : nil), id: room.avatarId, size: WZ.SizeAvatar.sm,
                       initial: !room.isDirect)
        }
    }
}

struct RoomTitle: View {
    let room: RoomSummary
    var maxWidth: CGFloat = WZ.Size.sidebar
    /// When the call began; its running time stands below the name
    var startedAt: Int64?

    /// Shrinks the title (it truncates) so the bar's buttons never fold into an overflow menu.
    /// The back button takes its touch target and each other button `buttonWidth`; what is left,
    /// minus the bar's own margins and a gap, belongs to the title.
    static func maxWidth(barWidth: CGFloat, buttons: Int, buttonWidth: CGFloat = RoomTitle.barButtonWidth) -> CGFloat {
        // Not measured yet: a guess from the screen, so the title doesn't start too wide and jump
        let width = barWidth > 0 ? barWidth : UIScreen.main.bounds.width
        let taken = WZ.Size.touchTarget + buttonWidth * CGFloat(buttons)
            + WZ.Space.space6 * 2 + WZ.Space.space5
        return min(WZ.Size.sidebar, max(WZ.Size.touchTarget * 2, width - taken))
    }

    /// iOS 26 spaces bar buttons wider than their touch target, and iOS 27 wider still
    static var barButtonWidth: CGFloat {
        if #available(iOS 27, *) { return 56 }
        if #available(iOS 26, *) { return 52 }
        return WZ.Size.touchTarget
    }
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: startedAt == nil ? WZ.Space.space3 : WZ.Space.space4) {
            // A DM always shows the other person's picture
            if prefs.showRoomAvatars || room.isDirect {
                AvatarView(name: room.displayName, url: room.avatarUrl ?? (room.isDirect ? room.dmUserAvatar : nil), id: room.avatarId,
                           size: startedAt == nil ? WZ.SizeAvatar.xs : WZ.SizeAvatar.sm, initial: !room.isDirect)
            }
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(room.title)
                    .italic(room.isEmpty)
                    .font(.wizard(startedAt == nil ? WZ.FontSize.lg : WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.textPrimary)
                if let startedAt {
                    CallTimerText(startedAt: startedAt)
                        .font(.wizard(WZ.FontSize.xs))
                        .foregroundStyle(theme.textMuted)
                }
            }
        }
        .lineLimit(1)
        .frame(maxWidth: maxWidth, alignment: .leading)
    }
}

private struct TimelineStart: View {
    let room: RoomSummary
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(spacing: WZ.Space.space4) {
            AvatarView(name: room.displayName, url: room.avatarUrl, id: room.avatarId, size: WZ.SizeAvatar.xl, initial: !room.isDirect)
                .padding(.bottom, WZ.Space.space2)
            Text(room.title)
                .italic(room.isEmpty)
                .font(.wizard(WZ.FontSize.xxl, .bold))
                .foregroundStyle(theme.textPrimary)
            Text(String(localized: "timeline.thisIsTheStart"))
                .font(.wizard(WZ.FontSize.md))
                .foregroundStyle(theme.textMuted)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, WZ.Space.space6)
        .padding(.top, WZ.Space.space9)
        .padding(.bottom, WZ.Space.space5)
    }
}

private struct TimelineRow: View, Equatable {
    let entry: ChatEntry
    let actions: MessageActions
    let isPrivateRoom: Bool
    /// The room's width, which caps a bubble at the web's share of the message column
    var availableWidth: CGFloat = 0
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    private static let profileScheme = "mudrix-profile:"

    /// A system row's text, its names as links (by span index) that open the person's profile
    private func systemText(_ subject: ChatEntry.SystemSubject) -> AttributedString {
        subject.spans.enumerated().reduce(into: AttributedString()) { text, item in
            var part = AttributedString(item.element.text)
            if item.element.userId != nil { part.link = URL(string: Self.profileScheme + String(item.offset)) }
            text += part
        }
    }

    /// Compares everything the row displays: the whole entry (ChatEntry's synthesized `==` covers
    /// every stored property), the room kind and the inputs of `MessageActions` that can change.
    /// The closures are ignored on purpose: they only capture stable models and state setters.
    /// Environment and observed objects (prefs, theme) still re-render the row when they change.
    static func == (lhs: TimelineRow, rhs: TimelineRow) -> Bool {
        guard lhs.entry == rhs.entry, lhs.isPrivateRoom == rhs.isPrivateRoom,
              lhs.availableWidth == rhs.availableWidth else { return false }
        let a = lhs.actions
        let b = rhs.actions
        let pinned = lhs.entry.eventId.map { a.pinnedIds.contains($0) } == rhs.entry.eventId.map { b.pinnedIds.contains($0) }
        return pinned
            && a.roomId == b.roomId
            && a.canPin == b.canPin
            && a.canRedactOthers == b.canRedactOthers
            && a.canPost == b.canPost
            && a.canReact == b.canReact
            && a.canRedactOwn == b.canRedactOwn
            && a.linkPreviews === b.linkPreviews
            && (a.openThread == nil) == (b.openThread == nil)
    }

    var body: some View {
        switch entry.kind {
        case .dateDivider(let date):
            HStack(spacing: WZ.Space.space4) {
                Rectangle().fill(theme.border).frame(height: WZ.BorderWidth.thin)
                Text(Self.dateText(date, prefs.dateFormat))
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.textMuted)
                    .lineLimit(1)
                    .fixedSize()
                Rectangle().fill(theme.border).frame(height: WZ.BorderWidth.thin)
            }
            .padding(.horizontal, WZ.Space.space6)
            .padding(.top, WZ.Space.space6)
            .padding(.bottom, WZ.Space.space3)
        case .system(let text, let subject):
            HStack(spacing: WZ.Space.space3) {
                if let subject {
                    AvatarView(name: subject.name, url: subject.avatarUrl, id: subject.userId, size: WZ.SizeAvatar.xs)
                        .onTapGesture { actions.openProfile(subject.userId) }
                        .accessibilityAddTraits(.isButton)
                }
                VStack(alignment: .leading, spacing: WZ.Space.space2) {
                    Text(subject.map(systemText) ?? AttributedString(text))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                        .tint(theme.textMuted)
                        .multilineTextAlignment(.leading)
                        .environment(\.openURL, OpenURLAction { url in
                            guard let spans = subject?.spans,
                                  let index = Int(url.absoluteString.dropFirst(Self.profileScheme.count)),
                                  spans.indices.contains(index), let userId = spans[index].userId else { return .discarded }
                            actions.openProfile(userId)
                            return .handled
                        })
                    if let previews = subject?.previews, !previews.isEmpty {
                        HStack(spacing: WZ.Space.space2) {
                            ForEach(Array(previews.enumerated()), id: \.offset) { _, url in
                                RoomPackPreviewImage(url: url)
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, MemberRuns.textStart(prefs.messageLayout))
            .padding(.trailing, WZ.Space.space6)
            .padding(.vertical, WZ.Space.space1)
            .contentShape(Rectangle())
            // Developer mode reads a state or member event's source with a long press
            .onLongPressGesture(minimumDuration: 0.35) {
                if prefs.developerMode && entry.eventId != nil { actions.viewSource(entry) }
            }
        case .call(let call):
            CallTile(call: call, roomId: actions.roomId, openProfile: actions.openProfile)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, WZ.Space.space6)
                .padding(.vertical, WZ.Space.space1)
        default:
            MessageRow(entry: entry, actions: actions, isPrivateRoom: isPrivateRoom,
                       availableWidth: availableWidth)
        }
    }

    static func dateText(_ date: Date, _ style: DateFormatStyle, weekday: Bool = false) -> String {
        if Calendar.current.isDateInToday(date) { return String(localized: "timeline.dateToday") }
        if Calendar.current.isDateInYesterday(date) { return String(localized: "timeline.dateYesterday") }
        return Formats.longDate(date, style, weekday: weekday)
    }
}

/// VoiceOver reads a tappable avatar as the person's name instead of its pictures
private struct ProfileButtonAccessibility: ViewModifier {
    let name: String

    func body(content: Content) -> some View {
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(name)
            .accessibilityHint(String(localized: "call.viewProfile"))
            .accessibilityAddTraits(.isButton)
    }
}

struct MessageRow: View {
    let entry: ChatEntry
    var actions: MessageActions?
    var isPrivateRoom = true
    /// The room's width, used to cap a bubble at the web's share of the message column
    var availableWidth: CGFloat = 0
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.roomRoles) private var roomRoles
    @AppStorage("gifConsent") private var gifConsent = false
    @StateObject private var gifLoader = GifLinkLoader()
    @State private var spoilersRevealed = false
    @State private var showFailed = false
    @State private var swipe: CGFloat = 0
    private static let replyThreshold: CGFloat = 64
    /// Modern and Compact body text: the web's `chatSize(0.95)`, 15.2pt at the default chat text size
    private static let bodySize: CGFloat = WZ.FontSize.md * 0.95

    /// The web's bubble padding (8px 14px); the Android port uses the same, so bubbles match there
    private static let bubblePaddingH: CGFloat = WZ.Space.space5 + WZ.Space.space1
    private static let bubblePaddingV: CGFloat = WZ.Space.space4
    /// The bubble layout's avatar column: 24pt wide with the 20pt avatar centred in it
    private var bubbleAvatarColumn: CGFloat { WZ.SizeAvatar.xs + WZ.Space.space2 }

    private var scale: CGFloat { prefs.chatScale }
    private var spacing: CGFloat { prefs.chatSpacing }
    private var isClassic: Bool { prefs.messageLayout == .classic }
    private var isCompact: Bool { prefs.messageLayout == .compact }
    /// Bubble layout: your rows sit on the right without an avatar, unless "Show my messages on the right" is off
    private var isOwnBubble: Bool { isClassic && entry.isOwn && prefs.alignOwnRight }
    private var senderColor: Color { theme.nameColor(entry.colorId, colored: prefs.colorUsernames) }

    /// The web caps a text bubble at 78% of its column and a media bubble at 90% (both at most
    /// 620pt), and Android follows it. Own rows have no avatar column and keep 16pt on the right.
    private var bubbleMaxWidth: CGFloat? {
        guard isClassic, availableWidth > 0 else { return nil }
        let avatar = isOwnBubble ? 0 : bubbleAvatarColumn + WZ.Space.space5
        let trailing = isOwnBubble ? WZ.Space.space6 : 0
        let column = max(availableWidth - WZ.Space.space6 * 2 - avatar - trailing, 0)
        return min(column * (entry.hasMedia ? 0.9 : 0.78), 620)
    }

    /// Bubble text is the accent's on-colour; an emoji-only bubble keeps the normal text ramp
    private var messageTextColor: Color {
        isClassic && entry.isOwn && !isEmojiOnlyMessage ? theme.textOnAccent : theme.textPrimary
    }

    private var isMessageText: Bool {
        if case .message = entry.kind { true } else { false }
    }


    private var isText: Bool {
        switch entry.kind {
        case .message, .redacted, .undecryptable: return true
        default: return false
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: WZ.Space.space5) {
            if isCompact {
                EmptyView()
            } else if isClassic {
                // Bubble layout: no avatar column for your own rows; others get the web's 20pt
                // avatar in a 24pt column.
                if !isOwnBubble {
                    if entry.isGrouped {
                        Color.clear.frame(width: bubbleAvatarColumn, height: WZ.Space.space0)
                    } else {
                        CosmeticAvatar(userId: entry.sender, name: entry.senderName,
                                       url: entry.senderAvatarUrl, size: WZ.SizeAvatar.xs)
                            .frame(width: bubbleAvatarColumn)
                            .padding(.top, WZ.Space.space1)
                            .onTapGesture { actions?.openProfile(entry.sender) }
                            .allowsHitTesting(actions != nil)
                            .modifier(ProfileButtonAccessibility(name: entry.senderName))
                    }
                }
            } else if entry.isGrouped {
                Color.clear.frame(width: WZ.SizeAvatar.md, height: WZ.Space.space0)
            } else {
                CosmeticAvatar(userId: entry.sender, name: entry.senderName, url: entry.senderAvatarUrl, size: WZ.SizeAvatar.md)
                    .padding(.top, WZ.Space.space1)
                    .onTapGesture { actions?.openProfile(entry.sender) }
                    .allowsHitTesting(actions != nil)
                    .modifier(ProfileButtonAccessibility(name: entry.senderName))
            }
            VStack(alignment: isOwnBubble ? .trailing : .leading, spacing: WZ.Space.space0) {
                if isCompact {
                    if !isMessageText {
                        HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space3) {
                            Text(verbatim: Formats.time(entry.timestamp, prefs.timeFormat))
                                .font(.wizard(WZ.FontSize.xs * scale))
                                .foregroundStyle(theme.textMuted)
                            Text(entry.senderName)
                                .font(.wizard(WZ.FontSize.md * scale, .semibold))
                                .foregroundStyle(senderColor)
                                .lineLimit(1)
                                .onTapGesture { actions?.openProfile(entry.sender) }
                                .allowsHitTesting(actions != nil)
                            personaVia
                        }
                    }
                } else if !entry.isGrouped {
                    HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space4) {
                        Text(entry.senderName)
                            .font(.wizard((isClassic ? WZ.FontSize.sm : WZ.FontSize.md) * scale, .semibold))
                            .foregroundStyle(roomRoles.color(of: entry.sender) ?? senderColor)
                            .lineLimit(1)
                            .onTapGesture { actions?.openProfile(entry.sender) }
                            .allowsHitTesting(actions != nil)
                        personaVia
                        // Bubble layout: every bubble carries its time at the bottom (a media-only
                        // bubble in the pill over the media), so the header has the name alone.
                        if !bubbleCarriesTime {
                            Text(verbatim: Formats.time(entry.timestamp, prefs.timeFormat))
                                .font(.wizard(WZ.FontSize.sm * scale))
                                .foregroundStyle(theme.textMuted)
                        }
                        if let eventId = entry.eventId, actions?.pinnedIds.contains(eventId) == true {
                            Image("ph-push-pin-regular")
                                .font(.system(size: WZ.SizeIcon.xs * scale, weight: .semibold))
                                .foregroundStyle(theme.textMuted)
                                .accessibilityLabel(String(localized: "timeline.pinned"))
                        }
                    }
                    // A small gap between the name and the text below it (the bubble frames its own)
                    .padding(.bottom, isClassic ? WZ.Space.space0 : WZ.Space.space2)
                }
                if let quote = entry.replyTo {
                    ReplyQuoteView(quote: quote, isPrivateRoom: isPrivateRoom)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            guard let actions, !quote.eventId.isEmpty else { return }
                            actions.jump(quote.eventId)
                        }
                        .allowsHitTesting(actions != nil)
                }
                HStack(alignment: isClassic ? .bottom : .lastTextBaseline, spacing: WZ.Space.space3) {
                    forwardedFrame
                        .opacity(entry.isSending && !entry.sendFailed && isText ? 0.5 : 1)
                        .overlay {
                            if entry.isSending && !entry.sendFailed && !isText {
                                UploadProgressRing(progress: nil)
                            }
                        }
                        .modifier(MessagePressScale())
                    // Modern and Compact: the old app's shield, docked right after the message's own text with no
                    // column of its own, and only for a real warning. The bubble layout draws its own inside the bubble.
                    if !isClassic, let shield = Shields.inlineWarning(Shields.display(entry.shield)) {
                        MessageShieldButton(display: shield, scale: scale)
                    }
                    if entry.sendFailed {
                        Button { showFailed = true } label: {
                            Image("ph-warning-circle-regular")
                                .font(.system(size: WZ.SizeIcon.md))
                                .foregroundStyle(theme.danger)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(String(localized: "timeline.notSent"))
                        .confirmationDialog(String(localized: "timeline.notSentTitle"), isPresented: $showFailed, titleVisibility: .visible) {
                            Button(String(localized: "composer.voice.retry")) { actions?.retry() }
                            Button(String(localized: "common.delete"), role: .destructive) { actions?.delete(entry) }
                        }
                    }
                }
                // The GIF a bare GIPHY / KLIPY link stands for replaces its link preview, so the URL is not shown twice
                if gifLoader.item == nil, case .message(let body, _, _) = entry.kind,
                   let url = MessageText.firstPreviewURL(in: entry.masked ?? body) {
                    // Sender-attached previews (MSC4095) show in every room; the homeserver is only asked with a loader
                    let pick = LinkPreviewPick.pick(prefs.linkPreviews, canFetch: actions?.linkPreviews != nil,
                                                    attached: entry.linkPreviews, firstURL: url)
                    if prefs.youtubeEmbeds != .off, let video = YouTubeLink.parse(LinkEmbedLinks.unwrapped(url.absoluteString)) {
                        // Also in encrypted rooms, where the card is made without the homeserver's preview
                        YouTubeCard(url: url, video: video, loader: actions?.linkPreviews)
                    } else if let match = LinkEmbedLinks.match(url.absoluteString) {
                        // embeds.now builds these cards; "on" is consent, also in encrypted rooms
                        LinkEmbedEntry(url: url, match: match, loader: actions?.linkPreviews, fallback: pick)
                    } else if let pick {
                        LinkPreviewCard(pick: pick, loader: actions?.linkPreviews)
                    }
                }
                if case .message(let body, _, _) = entry.kind, !body.isEmpty {
                    // linkPreviews is set only in unencrypted rooms, so until it is known the room counts as encrypted
                    IntegrationLinkCards(text: entry.masked ?? body, roomId: actions?.roomId, isEncrypted: actions?.linkPreviews == nil)
                }
                if !entry.reactions.isEmpty && entry.allowsActions {
                    ReactionsBar(reactions: entry.reactions, bubble: isClassic, own: entry.isOwn,
                                 onAdd: actions.flatMap { actions in
                                     actions.canReact ? { actions.moreReactions(entry) } : nil
                                 },
                                 onDetails: actions?.showReactions.map { show in { show(entry) } }) { key in
                                     if actions?.canReact == true { actions?.react(key, entry) }
                                 }
                }
                if let thread = entry.thread, thread.replies > 0, let actions, let openThread = actions.openThread {
                    ThreadSummaryBadge(thread: thread, roomId: actions.roomId, rootId: entry.eventId) { openThread(entry) }
                }
                if !entry.readBy.isEmpty, let roomId = actions?.roomId {
                    ReadReceiptsView(roomId: roomId, userIds: entry.readBy, readAt: entry.readAt)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .frame(maxWidth: .infinity, alignment: isOwnBubble ? .trailing : .leading)
            // Bubble layout: your bubbles keep 16pt from the edge (32 from the screen's), others
            // run to the row's own 16pt padding. Every other layout keeps its 12pt.
            .padding(.trailing, isOwnBubble ? WZ.Space.space6 : (isClassic ? 0 : WZ.Space.space5))
        }
        .padding(.horizontal, WZ.Space.space6)
        .padding(.top, (entry.isGrouped || isCompact ? 1 : 6) * spacing)
        .padding(.bottom, (entry.isGrouped || isCompact ? 1 : 2) * spacing)
        .offset(x: swipe)
        .background(alignment: .trailing) {
            if swipe < -8 {
                Image("ph-arrow-bend-up-left-regular")
                    .font(.system(size: WZ.SizeIcon.sm, weight: .semibold))
                    .foregroundStyle(swipe <= -Self.replyThreshold ? theme.accent : theme.textMuted)
                    .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                    .background(theme.fill, in: Circle())
                    .scaleEffect(min(-swipe / Self.replyThreshold, 1))
                    .padding(.trailing, WZ.Space.space5)
            }
        }
        .gesture(swipeToReply)
        .task(id: gifRequestKey) {
            await gifLoader.load(gifLink, consented: gifConsent)
        }
        .sensoryFeedback(.impact(weight: .medium), trigger: swipe <= -Self.replyThreshold)
    }

    /// One GIPHY or KLIPY link in a message: the whole body shows the GIF alone, with words it sits under the text
    private var gifMatch: GifLink.Found? {
        guard case .message(let body, let isEmote, _) = entry.kind, !isEmote else { return nil }
        return GifLink.find(in: entry.masked ?? body)
    }

    private var gifLink: GifLink? { gifMatch?.link }

    /// What to ask for again when the link or the GIF consent changes
    private var gifRequestKey: String {
        guard let gifMatch else { return "" }
        return "\(gifMatch.link.cacheKey)|\(gifConsent)"
    }

    /// Messages of only emoji (custom ones too) are shown larger, like on the web
    private var isEmojiOnlyMessage: Bool {
        guard case .message(let body, let isEmote, _) = entry.kind, !isEmote else { return false }
        guard let rich = entry.rich, rich.count == 1, case .paragraph(let paragraph) = rich[0],
              paragraph.spans.contains(where: { $0.emoticon != nil })
        else { return DisplayFormats.isOnlyEmoji(body) }
        return paragraph.spans.allSatisfy {
            $0.emoticon != nil || $0.text.allSatisfy(\.isWhitespace) || DisplayFormats.isOnlyEmoji($0.text)
        }
    }

    private var emojiOnlyFontSize: CGFloat? {
        guard isEmojiOnlyMessage else { return nil }
        switch prefs.emojiOnlySize {
        case .normal: return nil
        case .large: return 40
        case .jumbo: return 56
        }
    }

    /// The caption a picture or video shows under itself
    private var mediaCaption: String? {
        switch entry.kind {
        case .image(let media), .video(let media):
            guard let caption = media.caption, !caption.isEmpty else { return nil }
            return caption
        case .gallery(let caption, _):
            return caption
        default:
            return nil
        }
    }

    /// Bubble layout: a picture or video with no caption is the bubble itself, so its time sits in
    /// the pill over the media instead of beside the sender above it.
    private var showsMediaOnlyBubbleTime: Bool {
        guard isClassic else { return false }
        switch entry.kind {
        case .image, .video:
            return mediaCaption == nil
        case .gallery(let caption, let items):
            return caption == nil && items.allSatisfy(\.hasMedia)
        default:
            return false
        }
    }

    /// The classic rows that draw their own time: text, pictures and videos. Files, audio, polls,
    /// locations and stickers keep it beside the sender, as they have no bubble to put it in.
    private var bubbleCarriesTime: Bool {
        guard isClassic else { return false }
        switch entry.kind {
        case .message, .redacted, .undecryptable, .image, .video: return true
        case .gallery(let caption, _): return showsMediaOnlyBubbleTime || (caption != nil && entry.hasMedia)
        default: return false
        }
    }

    /// A forwarded message: a bar down the side and "Forwarded" above it
    @ViewBuilder
    private var forwardedFrame: some View {
        if entry.isForwarded && entry.allowsActions {
            HStack(spacing: WZ.Space.space4) {
                Capsule().fill(theme.accent).frame(width: WZ.Space.space1)
                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                    ForwardedLabel(scale: scale)
                    messageContent
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        } else {
            messageContent
        }
    }

    /// Own classic bubbles sit on the accent, so links, mentions and room pills there use the on-accent colour
    private var onAccent: Bool { isClassic && entry.isOwn && !isEmojiOnlyMessage }

    @ViewBuilder
    private var textOnlyContent: some View {
        if isClassic {
            VStack(alignment: .trailing, spacing: WZ.Space.space1) {
                textContent
                    .font(.wizard((emojiOnlyFontSize ?? WZ.FontSize.lg) * scale))
                    .lineSpacing(3 * scale)
                    .tint(onAccent ? theme.textOnAccent : theme.linkColor)
                // Every bubble carries its time in the same place, first of a run or not.
                HStack(spacing: WZ.Space.space2) {
                    Text(verbatim: Formats.time(entry.timestamp, prefs.timeFormat))
                        .font(.wizard(WZ.FontSize.xs * scale))
                        .foregroundStyle((entry.isOwn ? theme.textOnAccent : theme.textPrimary).opacity(0.65))
                    if let shield = Shields.display(entry.shield) {
                        MessageShieldButton(display: shield, scale: scale)
                    }
                }
            }
            // Emoji-only messages are just the big emoji, with no coloured bubble.
            .padding(.horizontal, isEmojiOnlyMessage ? 0 : Self.bubblePaddingH)
            .padding(.vertical, isEmojiOnlyMessage ? 0 : Self.bubblePaddingV)
            .background {
                if !isEmojiOnlyMessage {
                    BubbleFill(own: entry.isOwn)
                        .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
                }
            }
            .frame(maxWidth: bubbleMaxWidth, alignment: .leading)
        } else {
            textContent
                .environment(\.fillsMessageWidth, true)
                .font(.wizard((emojiOnlyFontSize ?? Self.bodySize) * scale))
                .lineSpacing(isCompact ? 0 : 3 * scale)
                .multilineTextAlignment(.leading)
                .tint(theme.linkColor)
        }
    }

    @ViewBuilder
    private var messageContent: some View {
        if isText {
            if let item = gifLoader.item {
                if let match = gifMatch, !match.bare {
                    VStack(alignment: .leading, spacing: WZ.Space.space2 * scale) {
                        textOnlyContent
                        GifLinkPicture(item: item)
                    }
                } else {
                    GifLinkPicture(item: item)
                }
            } else {
                textOnlyContent
            }
        } else {
            mediaContent
                .overlay(alignment: .bottomTrailing) {
                    if showsMediaOnlyBubbleTime {
                        HStack(spacing: WZ.Space.space2) {
                            if let shield = Shields.display(entry.shield) {
                                MessageShieldButton(display: shield, onOverlay: true, scale: scale)
                            }
                            BubbleTimePill(time: Formats.time(entry.timestamp, prefs.timeFormat))
                        }
                        .padding(WZ.Space.space3)
                    }
                }
        }
    }

    /// The bubble around a picture, video or gallery: media goes edge to edge and only a caption
    /// (and a warning shield) gets padding. Media-only bubbles keep no coloured frame.
    private func mediaBubble<Content: View>(hasCaption: Bool,
                                            @ViewBuilder content: () -> Content) -> some View {
        // A captioned bubble is as wide as its media; the caption wraps to fit instead of stretching it
        let layout = isClassic && hasCaption
            ? AnyLayout(MediaWidthStack(spacing: 0))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: WZ.Space.space2))
        return layout {
            content()
            // A captioned bubble carries its time (and any warning) under the caption, inside the
            // bubble; a media-only one shows both in the pill over the media instead.
            if isClassic, hasCaption {
                HStack(spacing: WZ.Space.space2) {
                    Spacer(minLength: 0)
                    Text(verbatim: Formats.time(entry.timestamp, prefs.timeFormat))
                        .font(.wizard(WZ.FontSize.xs * scale))
                        .foregroundStyle((entry.isOwn ? theme.textOnAccent : theme.textPrimary).opacity(0.65))
                    if let shield = Shields.display(entry.shield) {
                        MessageShieldButton(display: shield, scale: scale)
                    }
                }
                .padding(.horizontal, WZ.Space.space5)
                .padding(.bottom, Self.bubblePaddingV)
            }
        }
        .background {
            if isClassic && hasCaption {
                BubbleFill(own: entry.isOwn)
                    .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
            }
        }
        .frame(maxWidth: bubbleMaxWidth, alignment: .leading)
    }

    private func tombstone(_ text: String, icon: String) -> some View {
        (Text(Image(icon)).font(.system(size: 13 * scale)) + Text(verbatim: " ") + Text(text).italic())
            .font(.wizard(WZ.FontSize.sm * scale))
            .lineSpacing(3 * scale)
            .frame(minHeight: (WZ.FontSize.lg * 1.2 + 3) * scale)
            .foregroundStyle(theme.textMuted)
    }

    private var swipeToReply: SwipeToReplyGesture {
        SwipeToReplyGesture { dx in
            guard actions?.canPost == true, entry.canBeRepliedTo, entry.allowsActions, entry.itemKey != nil else { return }
            swipe = max(min(dx, 0) * 0.6, -(Self.replyThreshold + 20))
        } onEnd: {
            if swipe <= -Self.replyThreshold { actions?.reply(entry) }
            withAnimation(.spring(duration: WZ.MotionDuration.slow)) { swipe = 0 }
        }
    }

    private var compactPrefix: Text {
        guard isCompact else { return Text(verbatim: "") }
        return Text(verbatim: Formats.time(entry.timestamp, prefs.timeFormat))
            .font(.wizard(WZ.FontSize.xs * scale))
            .foregroundColor(theme.textMuted)
            + Text(verbatim: " ")
            + Text(entry.senderName)
            .font(.wizard(WZ.FontSize.md * scale, .semibold))
            .foregroundColor(senderColor)
            + (entry.personaAccountName.map {
                Text(verbatim: " ") + Text(L10n.plain("timeline.personaVia", $0))
                    .font(.wizard(WZ.FontSize.xs * scale))
                    .foregroundColor(theme.textMuted)
            } ?? Text(verbatim: ""))
            + Text(verbatim: " ")
    }

    /// "via account" after the name of a message sent with a persona; opens the account's profile
    @ViewBuilder
    private var personaVia: some View {
        if let account = entry.personaAccountName {
            Text(L10n.plain("timeline.personaVia", account))
                .font(.wizard(WZ.FontSize.xs * scale))
                .foregroundStyle(theme.textMuted)
                .lineLimit(1)
                .onTapGesture { actions?.openProfile(entry.sender) }
                .allowsHitTesting(actions != nil)
                .accessibilityLabel(L10n.plain("timeline.personaViaLabel", entry.sender))
                .accessibilityAddTraits(.isButton)
        }
    }

    @ViewBuilder
    private var textContent: some View {
        switch entry.kind {
        case .message(_, let isEmote, let isNotice) where entry.rich != nil:
            VStack(alignment: .leading, spacing: WZ.Space.space3 * scale) {
                if isCompact { compactPrefix }
                RichBlocksView(blocks: (entry.rich ?? []).prefixed(isEmote ? "* \(entry.senderName) " : ""), style: RichStyle(
                    mentions: entry.mentions, revealSpoilers: spoilersRevealed || entry.masked == nil,
                    prettifyLinks: prefs.prettifyLinks, scale: scale, theme: theme,
                    roomName: actions?.roomName ?? { _, _ in nil },
                    emojiSize: (emojiOnlyFontSize ?? (isClassic ? WZ.FontSize.lg : Self.bodySize)) * scale * 1.2, onAccent: onAccent))
                    .italic(isEmote)
                if entry.isEdited {
                    Text(String(localized: "timeline.edited"))
                        .font(.wizard(WZ.FontSize.xs * scale))
                        .foregroundStyle(theme.textMuted)
                }
            }
            .foregroundStyle(isNotice ? theme.textMuted : messageTextColor)
            .environment(\.openURL, OpenURLAction { url in
                if RoomLinks.permalink(url.absoluteString) != nil, let actions {
                    actions.openRoomLink(url.absoluteString)
                    return .handled
                }
                guard let userId = MessageText.mentionedUser(url) else { return .systemAction }
                actions?.openProfile(userId)
                return .handled
            })
            .spoilerCover(entry.masked, revealed: $spoilersRevealed)
        case .message(let body, let isEmote, let isNotice):
            (compactPrefix + MessageText.text(
                MessageText.withRoomPills(MessageText.withMentions(
                    MessageText.attributed(isEmote ? "* \(entry.senderName) \(body)" : body,
                                           prettifyLinks: prefs.prettifyLinks),
                    entry.mentions, theme: theme, onAccent: onAccent),
                    theme: theme, onAccent: onAccent, roomName: actions?.roomName ?? { _, _ in nil }))
                .foregroundColor(isNotice ? theme.textMuted : messageTextColor)
                .italic(isEmote)
             + Text(entry.isEdited ? String(localized: "timeline.edited") : "")
                .font(.wizard(WZ.FontSize.xs * scale))
                .foregroundColor(theme.textMuted))
                .tracksLinks(body.contains("://"))
                .contentDirection(of: isEmote ? entry.senderName + body : body)
                .environment(\.openURL, OpenURLAction { url in
                    if RoomLinks.permalink(url.absoluteString) != nil, let actions {
                        actions.openRoomLink(url.absoluteString)
                        return .handled
                    }
                    guard let userId = MessageText.mentionedUser(url) else { return .systemAction }
                    actions?.openProfile(userId)
                    return .handled
                })
        case .redacted:
            tombstone(String(localized: "timeline.messageDeleted"), icon: "ph-trash-regular")
        case .undecryptable(let reason):
            VStack(alignment: .leading, spacing: WZ.Space.space3) {
                tombstone(String(localized: "timeline.waitingForThisMessage"), icon: "ph-lock-regular")
                Text(TimelineModel.decryptionMessage(reason))
                    .font(.wizard(WZ.FontSize.sm * scale))
                    .foregroundStyle(theme.textMuted)
                UndecryptableHowToFix(reason: reason)
                if let roomId = actions?.roomId {
                    UndecryptableActions(roomId: roomId, reason: reason)
                }
            }
        default:
            EmptyView()
        }
    }

    /// The pictures and videos of a gallery message: a grid, or a single one as it always looks
    @ViewBuilder
    private func galleryMedia(_ visual: [ChatEntry]) -> some View {
        let radius = isClassic ? WZ.Radius.xl : WZ.Radius.lg
        if visual.count == 1, case .image(let media) = visual[0].kind {
            ImageMessageView(media: media, entry: visual[0], isPrivateRoom: isPrivateRoom, spoiler: visual[0].mediaSpoiler,
                             eventIds: entry.mediaEventIds, roomId: actions?.roomId,
                             cornerRadius: isClassic ? WZ.Radius.xl : 14)
        } else if visual.count == 1, case .video(let media) = visual[0].kind {
            VideoMessageView(media: media, spoiler: visual[0].mediaSpoiler, eventIds: entry.mediaEventIds,
                             cornerRadius: radius, durationAtLeading: showsMediaOnlyBubbleTime)
        } else {
            GalleryGridView(items: visual, isPrivateRoom: isPrivateRoom, cornerRadius: radius, isBubble: isClassic)
        }
    }

    /// A caption is a message of its own: formatting, mentions, links and spoilers work in it.
    /// `inBubble`: it shares the bubble of the picture above it, so it is padded and takes the bubble's colours.
    private func captionText(_ caption: String, inBubble: Bool) -> some View {
        let onAccent = inBubble && entry.isOwn
        let size = isClassic ? WZ.FontSize.lg : Self.bodySize
        return Group {
            if let rich = entry.rich {
                RichBlocksView(blocks: rich, style: RichStyle(
                    mentions: entry.mentions, revealSpoilers: spoilersRevealed || entry.masked == nil,
                    prettifyLinks: prefs.prettifyLinks, scale: scale, theme: theme,
                    roomName: actions?.roomName ?? { _, _ in nil },
                    emojiSize: size * scale * 1.2, onAccent: onAccent))
                    .spoilerCover(entry.masked, revealed: $spoilersRevealed)
            } else {
                MessageText.text(MessageText.withRoomPills(MessageText.withMentions(MessageText.attributed(caption, prettifyLinks: prefs.prettifyLinks),
                                                                        entry.mentions, theme: theme, onAccent: onAccent),
                                               theme: theme, onAccent: onAccent, roomName: actions?.roomName ?? { _, _ in nil }))
                    .tracksLinks(caption.contains("://"))
            }
        }
        .font(.wizard(size * scale))
        .foregroundStyle(onAccent ? theme.textOnAccent : theme.textPrimary)
        .tint(onAccent ? theme.textOnAccent : theme.linkColor)
        .multilineTextAlignment(.leading)
        .environment(\.openURL, OpenURLAction { url in
            if RoomLinks.permalink(url.absoluteString) != nil, let actions {
                actions.openRoomLink(url.absoluteString)
                return .handled
            }
            guard let userId = MessageText.mentionedUser(url) else { return .systemAction }
            actions?.openProfile(userId)
            return .handled
        })
        .padding(.horizontal, inBubble ? Self.bubblePaddingH : 0)
        .padding(.vertical, inBubble ? Self.bubblePaddingV : 0)
    }

    @ViewBuilder
    private var mediaContent: some View {
        switch entry.kind {
        case .image(let media):
            mediaBubble(hasCaption: mediaCaption != nil) {
                if entry.galleryItems.count >= 2 {
                    GalleryGridView(items: entry.galleryItems, isPrivateRoom: isPrivateRoom,
                                    cornerRadius: isClassic ? WZ.Radius.xl : WZ.Radius.lg,
                                    isBubble: isClassic)
                } else {
                    ImageMessageView(media: media, entry: entry, isPrivateRoom: isPrivateRoom, spoiler: entry.mediaSpoiler,
                                     eventIds: entry.mediaEventIds, roomId: actions?.roomId,
                                     cornerRadius: isClassic ? WZ.Radius.xl : 14)
                }
                if let caption = media.caption, !caption.isEmpty { captionText(caption, inBubble: isClassic) }
            }
        case .sticker(let media):
            // Stickers keep no bubble background in any layout.
            ImageMessageView(media: media, isSticker: true, isPrivateRoom: isPrivateRoom,
                             eventIds: entry.mediaEventIds, roomId: actions?.roomId)
        case .video(let media):
            mediaBubble(hasCaption: mediaCaption != nil) {
                VideoMessageView(media: media, spoiler: entry.mediaSpoiler, eventIds: entry.mediaEventIds,
                                 cornerRadius: isClassic ? WZ.Radius.xl : WZ.Radius.lg,
                                 durationAtLeading: showsMediaOnlyBubbleTime)
                if let caption = media.caption, !caption.isEmpty { captionText(caption, inBubble: isClassic) }
            }
        case .audio(let media, let isVoice, let waveform):
            AudioMessageView(entry: entry, media: media, isVoice: isVoice, waveform: waveform)
        case .file(let media):
            VStack(alignment: .leading, spacing: WZ.Space.space2) {
                FileMessageView(media: media)
                if let caption = media.caption, !caption.isEmpty { captionText(caption, inBubble: false) }
            }
        case .location(_, let geoUri, let description):
            LocationMessageView(geoUri: geoUri, description: description)
        case .liveLocation(let share):
            LiveLocationMessageView(share: share, stop: actions?.stopLiveLocation)
        case .poll(let poll):
            PollMessageView(poll: poll, isOwn: entry.isOwn,
                            onVote: { actions?.vote($0, entry) }, onEnd: { actions?.endPoll(entry) })
        case .gallery(let caption, let items):
            VStack(alignment: .leading, spacing: WZ.Space.space2) {
                let visual = entry.galleryVisual
                if !visual.isEmpty {
                    mediaBubble(hasCaption: caption != nil) {
                        galleryMedia(visual)
                        if let caption { captionText(caption, inBubble: isClassic) }
                    }
                }
                ForEach(items) { item in
                    switch item.kind {
                    case .audio(let media, let isVoice, let waveform):
                        AudioMessageView(entry: item, media: media, isVoice: isVoice, waveform: waveform)
                    case .file(let media): FileMessageView(media: media)
                    default: EmptyView()
                    }
                }
                if visual.isEmpty, let caption { captionText(caption, inBubble: false) }
            }
        default:
            EmptyView()
        }
    }
}

/// The small encryption shield on a message; tapping it says why it is there.
private struct MessageShieldButton: View {
    let display: Shields.Display
    var onOverlay = false
    var scale: CGFloat = 1
    @Environment(\.theme) private var theme

    private var tint: Color {
        switch display.kind {
        case .red: theme.danger
        case .warning: theme.warningColor
        case .grey: theme.textMuted
        }
    }

    var body: some View {
        Button { CopyToast.shared.show(L10n.format(display.reasonKey), .note) } label: {
            Image(display.kind == .grey ? "ph-shield-check-regular" : "ph-shield-warning-regular")
                .font(.system(size: WZ.SizeIcon.xs * scale))
                .foregroundStyle(onOverlay ? theme.textOnAccent : tint)
                .padding(onOverlay ? WZ.Space.space1 : 0)
                .background {
                    if onOverlay {
                        Circle().fill(theme.overlay)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.format(display.reasonKey))
    }
}

private extension View {
    @ViewBuilder
    func spoilerCover(_ masked: String?, revealed: Binding<Bool>) -> some View {
        if let masked {
            onTapGesture { withAnimation { revealed.wrappedValue.toggle() } }
                .accessibilityElement(children: revealed.wrappedValue ? .contain : .ignore)
                .accessibilityLabel(revealed.wrappedValue ? "" : masked)
                .accessibilityHint(revealed.wrappedValue ? "" : String(localized: "timeline.containsASpoilerTap"))
                .accessibilityAction { revealed.wrappedValue.toggle() }
        } else {
            self
        }
    }
}

/// The fill behind a bubble: yours a deep accent, others' a light tint of it on the raised
/// surface — the web's `BUBBLE_OWN_BG`/`BUBBLE_OTHER_BG` mix and Android's `bubbleFill`.
private struct BubbleFill: View {
    let own: Bool
    @Environment(\.theme) private var theme

    var body: some View {
        ZStack {
            own ? Color.black : theme.bgTertiary
            theme.accent.opacity(own ? 0.78 : 0.14)
        }
    }
}

/// The time over a media-only bubble, in a small translucent pill.
private struct BubbleTimePill: View {
    let time: String
    @Environment(\.theme) private var theme

    var body: some View {
        Text(time)
            .font(.wizard(WZ.FontSize.xs, .semibold))
            .foregroundStyle(theme.textOnAccent)
            .padding(.horizontal, WZ.Space.space3)
            .padding(.vertical, WZ.Space.space1)
            .background(theme.overlay, in: Capsule())
    }
}

/// Media with a caption under it: everything is as wide as the media (or 200 pt when the media is narrower and the
/// caption longer), so a captioned bubble fits its picture
private struct MediaWidthStack: Layout {
    let spacing: CGFloat
    private let minCaptionWidth: CGFloat = 200

    private func width(_ proposal: ProposedViewSize, _ subviews: Subviews) -> CGFloat {
        guard let first = subviews.first else { return 0 }
        let media = first.sizeThatFits(proposal).width
        let caption = subviews.dropFirst().map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        return min(max(media, min(caption, minCaptionWidth)), proposal.width ?? .infinity)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let width = width(proposal, subviews)
        let heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)).height }
        return CGSize(width: width, height: heights.reduce(0, +) + spacing * CGFloat(subviews.count - 1))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) {
        var y = bounds.minY
        for subview in subviews {
            let size = ProposedViewSize(width: bounds.width, height: nil)
            subview.place(at: CGPoint(x: bounds.minX, y: y), proposal: size)
            y += subview.sizeThatFits(size).height + spacing
        }
    }
}

private extension EnvironmentValues {
    /// Whether a finger is resting on the message, before and while its menu opens
    @Entry var messagePressed: Bool = false
}

/// Grows a held message a little. A view of its own, so a touch redraws this and not the whole row.
private struct MessagePressScale: ViewModifier {
    @Environment(\.messagePressed) private var pressed

    func body(content: Content) -> some View {
        // 3%, capped at 6pt past the top and bottom so a tall message doesn't cover the rows next to it
        content.visualEffect { [pressed] view, proxy in
            view.scaleEffect(pressed ? min(1.03, 1 + 12 / max(proxy.size.height, 1)) : 1)
        }
    }
}

/// A long press that also reports the finger going down and coming back up, or the press being given up
private final class MenuPressRecognizer: UILongPressGestureRecognizer {
    var onPress: (Bool) -> Void = { _ in }
    private var isDown = false

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        report(state != .failed)
    }

    // A press given up for a scroll or a swipe isn't reset until the finger lifts, so it's dropped here as it fails
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        if state == .failed { report(false) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        if state == .failed { report(false) }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        if state == .failed { report(false) }
    }

    override func reset() {
        super.reset()
        report(false)
    }

    private func report(_ down: Bool) {
        guard down != isDown else { return }
        isDown = down
        onPress(down)
    }
}

private struct MenuPressGesture: UIGestureRecognizerRepresentable {
    let onPress: (Bool) -> Void
    let action: (MessageMenuDrag) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> MenuPressRecognizer {
        let press = MenuPressRecognizer()
        press.onPress = onPress
        press.minimumPressDuration = 0.35
        press.delegate = context.coordinator
        return press
    }

    func updateUIGestureRecognizer(_ recognizer: MenuPressRecognizer, context: Context) {
        recognizer.onPress = onPress
    }

    func handleUIGestureRecognizerAction(_ recognizer: MenuPressRecognizer, context: Context) {
        let coordinator = context.coordinator
        let point = recognizer.location(in: nil)
        switch recognizer.state {
        case .began:
            // Stop the timeline scrolling while the finger slides over the menu
            for pan in coordinator.pans.allObjects where pan.isEnabled {
                pan.isEnabled = false
                pan.isEnabled = true
            }
            let drag = MessageMenuDrag(start: point)
            coordinator.drag = drag
            action(drag)
        case .changed:
            coordinator.drag?.location = point
        case .ended:
            coordinator.drag?.location = point
            coordinator.drag?.released = true
            coordinator.drag = nil
        case .cancelled, .failed:
            coordinator.drag?.location = nil
            coordinator.drag?.released = true
            coordinator.drag = nil
        default:
            break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var drag: MessageMenuDrag?
        let pans = NSHashTable<UIGestureRecognizer>.weakObjects()

        func gestureRecognizer(_ recognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            // Scrolling and swipe-to-reply may run alongside the press; taps on links and buttons may not
            guard other is UIPanGestureRecognizer else { return false }
            pans.add(other)
            return true
        }
    }
}

/// Starts only on a clearly sideways drag to the left, so vertical drags always scroll
struct SwipeToReplyGesture: UIGestureRecognizerRepresentable {
    let onChange: (CGFloat) -> Void
    let onEnd: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .changed: onChange(recognizer.translation(in: recognizer.view).x * Self.leadingSign(recognizer.view))
        case .ended, .cancelled, .failed: onEnd()
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
            let velocity = pan.velocity(in: pan.view)
            return velocity.x * SwipeToReplyGesture.leadingSign(pan.view) < 0 && abs(velocity.x) > abs(velocity.y) * 1.6
        }
    }

    /// Swipes count along the reading direction, so they mirror in right-to-left layouts
    static func leadingSign(_ view: UIView?) -> CGFloat {
        view?.effectiveUserInterfaceLayoutDirection == .rightToLeft ? -1 : 1
    }
}

private final class FrameBox {
    var value = CGRect.zero
}

private struct MessageContextMenu: ViewModifier {
    let entry: ChatEntry
    let actions: MessageActions
    @State private var frame = FrameBox()
    @State private var tileFrames = GalleryTileFrames()
    @State private var linkFrames = LinkFrames()
    @State private var pressed = false
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

    /// A gallery is several messages, so the whole grid growing would point at the wrong one
    private var showsPress: Bool {
        pressed && entry.galleryItems.count < 2 && !prefs.reducesMotion(systemSetting: systemReduceMotion)
    }

    func body(content: Content) -> some View {
        if entry.isContent && entry.allowsActions {
            content
                .environment(\.messagePressed, showsPress)
                .environment(\.linkFrames, linkFrames)
                // Pictures sent one by one and shown as a gallery are separate messages, each with its own menu
                .environment(\.galleryTileFrames, entry.galleryItems.count >= 2 ? tileFrames : nil)
                // The whole row width answers a long press, not only the drawn text
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { [frame] in frame.value = $0 }
                .gesture(MenuPressGesture { down in
                    // The delay keeps taps, scrolling and swipes to reply from growing the message
                    withAnimation(.easeOut(duration: WZ.MotionDuration.normal).delay(down ? WZ.MotionDuration.fast : 0)) {
                        pressed = down
                    }
                } action: { [frame, tileFrames, linkFrames] drag in
                    let target = tileFrames.entry(at: drag.start, in: entry.galleryItems) ?? entry
                    actions.openMenu(target, frame.value, drag, linkFrames.link(at: drag.start))
                })
                // Drawn over the rows next to it while it's grown
                .zIndex(showsPress ? 1 : 0)
        } else {
            content
        }
    }
}

struct MessageActions {
    let reply: (ChatEntry) -> Void
    let react: (String, ChatEntry) -> Void
    let moreReactions: (ChatEntry) -> Void
    /// Opens the reaction details of a message (a long press on one of its reactions)
    var showReactions: ((ChatEntry) -> Void)?
    let edit: (ChatEntry) -> Void
    let delete: (ChatEntry) -> Void
    let vote: (String, ChatEntry) -> Void
    let endPoll: (ChatEntry) -> Void
    var stopLiveLocation: () async -> Void = {}
    let roomId: String
    let openProfile: (String) -> Void
    /// Goes to a message by event ID, e.g. the one a reply quotes
    let jump: (String) -> Void
    var openRoomLink: (String) -> Void = { _ in }
    var roomName: (_ link: String, _ text: String) -> String? = { _, _ in nil }
    var pinnedIds: Set<String> = []
    var canPin = false
    var canRedactOthers = false
    var canPost = true
    var canReact = true
    var canRedactOwn = true
    var togglePin: (ChatEntry) -> Void = { _ in }
    var report: (ChatEntry) -> Void = { _ in }
    var viewSource: (ChatEntry) -> Void = { _ in }
    var forward: (ChatEntry) -> Void = { _ in }
    var editHistory: (ChatEntry) -> Void = { _ in }
    var selectText: (ChatEntry) -> Void = { _ in }
    var openThread: ((ChatEntry) -> Void)?
    /// Set only in unencrypted rooms (see `LinkPreviewLoader`).
    var linkPreviews: LinkPreviewLoader?
    var retry: () -> Void = {}
    var remind: (ChatEntry) -> Void = { _ in }
    var openMenu: (ChatEntry, CGRect, MessageMenuDrag, URL?) -> Void = { _, _, _, _ in }
}

enum MessageText {
    private static let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    private final class Cached {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private static let cache = NSCache<NSString, Cached>()

    static func isEmojiOnly(_ text: String) -> Bool {
        var found = false
        for character in text where !character.isWhitespace {
            let scalars = character.unicodeScalars
            guard let first = scalars.first, first.properties.isEmoji,
                  first.properties.isEmojiPresentation || scalars.count > 1 else { return false }
            found = true
        }
        return found
    }

    static func attributed(_ text: String, prettifyLinks: Bool) -> AttributedString {
        let key = "\(prettifyLinks ? 1 : 0)\(text)" as NSString
        if let cached = cache.object(forKey: key) { return cached.value }
        let result = detectLinks(text, prettifyLinks: prettifyLinks)
        cache.setObject(Cached(result), forKey: key)
        return result
    }

    private static let fence = try? NSRegularExpression(pattern: "^ {0,3}(`{3,}|~{3,})(.*)$")
    private static let inlineCode = try? NSRegularExpression(pattern: "(?<!`)(`+)(?!`)[\\s\\S]*?[^`]\\1(?!`)")

    /// Fenced code blocks and inline code spans, whose links stay plain text
    static func codeRanges(_ text: String) -> [NSRange] {
        var ranges: [NSRange] = []
        var offset = 0
        var open: (start: Int, marker: Character, length: Int)?
        for line in text.components(separatedBy: "\n") {
            let ns = line as NSString
            let groups = fence?.firstMatch(in: line, range: NSRange(location: 0, length: ns.length))
                .map { (ns.substring(with: $0.range(at: 1)), ns.substring(with: $0.range(at: 2))) }
            if let current = open {
                if case let (marker, info)? = groups, marker.first == current.marker, marker.count >= current.length,
                   info.trimmingCharacters(in: .whitespaces).isEmpty {
                    ranges.append(NSRange(location: current.start, length: offset + ns.length - current.start))
                    open = nil
                }
            } else if case let (marker, info)? = groups, let first = marker.first, !(first == "`" && info.contains("`")) {
                open = (offset, first, marker.count)
            }
            offset += ns.length + 1
        }
        let unfenced = NSMutableString(string: text)
        if let current = open {
            ranges.append(NSRange(location: current.start, length: unfenced.length - current.start))
        }
        for range in ranges {
            unfenced.replaceCharacters(in: range, with: String(repeating: " ", count: range.length))
        }
        let inline = inlineCode?.matches(in: unfenced as String, range: NSRange(location: 0, length: unfenced.length)) ?? []
        return ranges + inline.map(\.range)
    }

    // The same rules as the web's findUrls: only links typed with http(s)://, so bare domains and Matrix IDs
    // aren't links, and the sentence's own punctuation isn't part of the link
    private static let webCandidate = try? NSRegularExpression(pattern: #"https?://[^\s<>"`]+"#, options: .caseInsensitive)
    private static let trailingPunctuation: Set<Character> = [".", ",", ";", ":", "!", "?", "'", "*", "_", "~", "]", "}", ")", ">", "…"]
    private static let closingBrackets: [Character: Character] = [")": "(", "]": "[", "}": "{"]

    private static func trimURL(_ candidate: String) -> String {
        var url = candidate
        while let last = url.last, trailingPunctuation.contains(last) {
            // A bracket that closes one opened inside the link belongs to it
            if let opening = closingBrackets[last], url.filter({ $0 == opening }).count >= url.filter({ $0 == last }).count { break }
            url.removeLast()
        }
        return url
    }

    /// The links in plain text outside code: typed http(s) links, and other links the system finds (email addresses)
    static func webLinks(in text: String, skipping code: [NSRange]? = nil) -> [(range: NSRange, url: URL)] {
        let ns = text as NSString
        let visible = NSMutableString(string: text)
        for range in code ?? codeRanges(text) {
            visible.replaceCharacters(in: range, with: String(repeating: " ", count: range.length))
        }
        let all = NSRange(location: 0, length: visible.length)
        let web = (webCandidate?.matches(in: visible as String, range: all) ?? []).compactMap { match -> (range: NSRange, url: URL)? in
            let url = trimURL(ns.substring(with: match.range))
            guard let parsed = URL(string: url), parsed.host?.isEmpty == false else { return nil }
            return (NSRange(location: match.range.location, length: (url as NSString).length), parsed)
        }
        let other = (detector?.matches(in: visible as String, range: all) ?? []).compactMap { match -> (range: NSRange, url: URL)? in
            guard let url = match.url, !["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                  !web.contains(where: { NSIntersectionRange($0.range, match.range).length > 0 }) else { return nil }
            return (match.range, url)
        }
        return (web + other).sorted { $0.range.location < $1.range.location }
    }

    private static func detectLinks(_ text: String, prettifyLinks: Bool) -> AttributedString {
        let ns = text as NSString
        var result = AttributedString()
        var cursor = 0
        let all = NSRange(location: 0, length: ns.length)
        let code = codeRanges(text)
        let uris = (RoomLinks.matrixURIPattern?.matches(in: text, range: all) ?? []).compactMap { match -> (range: NSRange, url: URL)? in
            guard !code.contains(where: { NSIntersectionRange($0, match.range).length > 0 }),
                  let link = RoomLinks.matrixTo(ns.substring(with: match.range)),
                  let url = URL(string: link) ?? URL(string: link.replacingOccurrences(of: "#/#", with: "#/%23")) else { return nil }
            return (match.range, url)
        }
        let detected = webLinks(in: text, skipping: code).filter { match in
            !uris.contains(where: { NSIntersectionRange($0.range, match.range).length > 0 })
        }
        for match in (uris + detected).sorted(by: { $0.range.location < $1.range.location }) {
            let url = match.url
            if match.range.location > cursor {
                result += AttributedString(ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor)))
            }
            let original = ns.substring(with: match.range)
            var link = AttributedString(prettifyLinks ? linkLabel(text: url.absoluteString, link: url.absoluteString) ?? original : original)
            link.link = url
            // Same affordance as on the web and Android: the underline carries the "this is a
            // link" signal, the colour alone never has to.
            link.underlineStyle = .single
            result += link
            cursor = match.range.location + match.range.length
        }
        if cursor < ns.length {
            result += AttributedString(ns.substring(from: cursor))
        }
        return result
    }

    /// A room, message or user link as a pill (its spaces kept from wrapping)
    static func roomPill(_ label: String, link: String, theme: MudrixTheme, onAccent: Bool = false) -> AttributedString {
        let color = onAccent ? theme.textOnAccent : theme.accent
        var pill = AttributedString(label.replacingOccurrences(of: " ", with: "\u{00A0}"))
        pill.foregroundColor = color
        pill.backgroundColor = color.opacity(0.18)
        pill.inlinePresentationIntent = .stronglyEmphasized
        pill.link = URL(string: link) ?? URL(string: link.replacingOccurrences(of: "#/#", with: "#/%23"))
        return pill
    }

    /// Links to rooms and messages as pills named by `roomName`, and bare links to users as mention pills
    static func withRoomPills(_ text: AttributedString, theme: MudrixTheme, onAccent: Bool = false,
                              roomName: (_ link: String, _ text: String) -> String?) -> AttributedString {
        guard text.runs.contains(where: { $0.link.map { RoomLinks.permalink($0.absoluteString) != nil || mentionedUser($0) != nil } ?? false }) else {
            return text
        }
        var result = AttributedString()
        for run in text.runs {
            let slice = AttributedString(text[run.range])
            let shown = String(slice.characters)
            if let url = run.link, let userId = mentionedUser(url), RoomLinks.isBare(url.absoluteString, text: shown) {
                result += roomPill(userId, link: url.absoluteString, theme: theme, onAccent: onAccent)
                continue
            }
            guard let link = run.link?.absoluteString,
                  let label = RoomLinks.pillLabel(link, text: shown, name: roomName(link, shown)) else {
                result += slice
                continue
            }
            result += roomPill(label, link: link, theme: theme, onAccent: onAccent)
        }
        return result
    }

    /// Mention pills: accent for others, the mention colour for you and whole-room mentions
    static func withMentions(_ text: AttributedString, _ mentions: [MessageMention], theme: MudrixTheme,
                             onAccent: Bool = false) -> AttributedString {
        var text = text
        var cursor = text.startIndex
        for mention in mentions {
            guard let range = text[cursor...].range(of: mention.label) else { continue }
            let color = mention.isOwn ? theme.mention : onAccent ? theme.textOnAccent : theme.accent
            text[range].foregroundColor = color
            text[range].backgroundColor = color.opacity(0.18)
            text[range].inlinePresentationIntent = .stronglyEmphasized
            text[range].link = URL(string: "https://matrix.to/#/\(mention.userId)")
            cursor = range.upperBound
        }
        let plain = String(text.characters)
        for match in plain.matches(of: RoomMention.pattern) {
            let token = match.output.1
            let start = plain.distance(from: plain.startIndex, to: token.startIndex)
            let lower = text.characters.index(text.startIndex, offsetBy: start)
            let upper = text.characters.index(lower, offsetBy: token.count)
            guard text[lower..<upper].link == nil else { continue }
            text[lower..<upper].foregroundColor = theme.mention
            text[lower..<upper].backgroundColor = theme.mention.opacity(0.16)
            text[lower..<upper].inlinePresentationIntent = .stronglyEmphasized
        }
        return text
    }

    static func mentionedUser(_ url: URL) -> String? {
        guard url.host() == "matrix.to", let fragment = url.fragment(), fragment.hasPrefix("/@") else { return nil }
        return String(fragment.dropFirst())
    }
}

/// What a formatted message's text needs besides its blocks
struct RichStyle {
    let mentions: [MessageMention]
    let revealSpoilers: Bool
    let prettifyLinks: Bool
    let scale: CGFloat
    let theme: MudrixTheme
    var roomName: (_ link: String, _ text: String) -> String? = { _, _ in nil }
    /// How tall custom emoji are drawn: a little taller than the text
    var emojiSize: CGFloat = 20
    var onAccent = false
}

extension RichBlock {
    /// The block's text, which its direction is read from
    var plainText: String {
        switch self {
        case .paragraph(let paragraph): paragraph.spans.map(\.text).joined()
        case .heading(let heading): heading.spans.map(\.text).joined()
        case .quote(let quote): quote.blocks.map(\.plainText).joined(separator: "\n")
        case .itemList(let list): list.items.flatMap { $0 }.map(\.plainText).joined(separator: "\n")
        case .code(let code): code.text
        case .rule: ""
        }
    }
}

extension [RichBlock] {
    func prefixed(_ prefix: String) -> [RichBlock] {
        guard !prefix.isEmpty else { return self }
        let span = RichSpan(text: prefix, bold: false, italic: false, strike: false, underline: false, code: false, spoiler: false)
        guard case .paragraph(let paragraph) = first else { return [.paragraph(.init(spans: [span]))] + self }
        return [.paragraph(.init(spans: [span] + paragraph.spans))] + dropFirst()
    }
}

/// A formatted message as the web shows it: paragraphs, headings, quotes, lists and code blocks
struct RichBlocksView: View {
    let blocks: [RichBlock]
    let style: RichStyle
    var alignment: HorizontalAlignment = .leading

    var body: some View {
        VStack(alignment: alignment, spacing: WZ.Space.space3 * style.scale) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                RichBlockView(block: block, style: style)
            }
        }
    }
}

private struct RichBlockView: View {
    let block: RichBlock
    let style: RichStyle

    private var theme: MudrixTheme { style.theme }

    var body: some View {
        switch block {
        case .paragraph(let paragraph):
            RichText(spans: paragraph.spans, style: style)
                .fixedSize(horizontal: false, vertical: true)
                .contentDirection(of: block.plainText)
        case .heading(let heading):
            RichText(spans: heading.spans, style: style)
                .font(.wizard((heading.level <= 1 ? WZ.FontSize.xxl : heading.level == 2 ? WZ.FontSize.xl : WZ.FontSize.lg)
                              * style.scale, .bold))
                .fixedSize(horizontal: false, vertical: true)
                .contentDirection(of: block.plainText)
        case .quote(let quote):
            HStack(alignment: .top, spacing: WZ.Space.space4) {
                RoundedRectangle(cornerRadius: WZ.Radius.xs).fill(theme.border).frame(width: WZ.Space.space1)
                AnyView(RichBlocksView(blocks: quote.blocks, style: style))
                    .foregroundStyle(theme.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .contentDirection(of: block.plainText)
        case .itemList(let list):
            VStack(alignment: .leading, spacing: WZ.Space.space2 * style.scale) {
                ForEach(Array(list.items.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space3) {
                        Text(list.ordered ? "\(Int(list.start) + index)." : "•")
                            .monospacedDigit()
                            .foregroundStyle(theme.textMuted)
                        AnyView(RichBlocksView(blocks: item, style: style))
                    }
                }
            }
            .contentDirection(of: block.plainText)
        case .code(let code):
            // As wide as its longest line; a scroll view would take the whole width
            ViewThatFits(in: .horizontal) {
                codeText(code)
                ScrollView(.horizontal, showsIndicators: false) { codeText(code) }
            }
            .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.md, style: .continuous))
        case .rule:
            Rectangle().fill(theme.border).frame(height: WZ.BorderWidth.thin)
        }
    }

    private func codeText(_ code: RichBlock.Code) -> some View {
        VStack(alignment: .leading, spacing: WZ.Space.space1) {
            if let language = code.language {
                Text(verbatim: language)
                    .font(.wizard(WZ.FontSize.xs * style.scale))
                    .foregroundStyle(theme.textMuted)
            }
            Text(code.text)
                .font(.system(size: WZ.FontSize.md * style.scale, design: .monospaced))
                .fixedSize()
                .textSelection(.enabled)
        }
        .padding(WZ.Space.space4)
        .environment(\.layoutDirection, .leftToRight)
    }
}

/// One line of text with the custom emoji in `emotes` (":shortcode:" to image) drawn as their images
struct EmojiText: View {
    let text: String
    let emotes: [String: String]
    let size: CGFloat
    @Environment(\.theme) private var theme

    var body: some View {
        if emotes.isEmpty {
            Text(text)
        } else {
            RichText(spans: InlineEmoji.spans(text, emotes: emotes),
                     style: RichStyle(mentions: [], revealSpoilers: true, prettifyLinks: false, scale: 1, theme: theme,
                                      emojiSize: size))
        }
    }
}

/// Styled runs as one text, custom emoji drawn inline as their images (animated ones move when GIFs autoplay)
struct RichText: View {
    let spans: [RichSpan]
    let style: RichStyle
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.displayScale) private var displayScale
    @EnvironmentObject private var prefs: AppPreferences
    @State private var images: [String: UIImage] = [:]

    private var hasLinks: Bool {
        spans.contains { $0.link != nil || $0.text.contains("://") }
    }

    private var urls: [String] {
        var seen = Set<String>()
        return spans.compactMap(\.emoticon).filter { seen.insert($0).inserted }
    }

    var body: some View {
        if urls.isEmpty {
            MessageText.text(MessageText.rich(spans, style: style)).tracksLinks(hasLinks)
        } else {
            Group {
                if prefs.autoplayGifs, images.values.contains(where: { $0.images != nil }) {
                    TimelineView(.animation(minimumInterval: 1 / 20)) { context in
                        text(at: context.date.timeIntervalSinceReferenceDate)
                    }
                } else {
                    text(at: nil)
                }
            }
            .tracksLinks(hasLinks)
            .task(id: "\(urls)|\(style.emojiSize)|\(prefs.autoplayGifs)") { await load() }
        }
    }

    private func text(at time: TimeInterval?) -> Text {
        var result = Text(verbatim: "")
        var run: [RichSpan] = []
        func flush() {
            if !run.isEmpty { result = result + MessageText.text(MessageText.rich(run, style: style)) }
            run = []
        }
        for span in spans {
            guard let url = span.emoticon else { run.append(span); continue }
            flush()
            if span.spoiler && !style.revealSpoilers {
                var hidden = AttributedString(span.text)
                hidden.foregroundColor = style.theme.textMuted
                hidden.backgroundColor = style.theme.textMuted
                result = result + Text(hidden)
            } else if let image = images[url] {
                result = result + Text(Image(uiImage: frame(of: image, at: time)))
                    .baselineOffset(-style.emojiSize * 0.2)
                    .accessibilityLabel(span.text)
            } else {
                result = result + Text(span.text).foregroundColor(style.theme.textMuted)
            }
        }
        flush()
        return result
    }

    private func frame(of image: UIImage, at time: TimeInterval?) -> UIImage {
        guard let frames = image.images, !frames.isEmpty else { return image }
        guard let time, image.duration > 0 else { return frames[0] }
        let index = Int(time.truncatingRemainder(dividingBy: image.duration) / image.duration * Double(frames.count))
        return frames[min(index, frames.count - 1)]
    }

    private func load() async {
        guard let mediaLoader else { return }
        let size = style.emojiSize
        let animated = prefs.autoplayGifs
        for url in urls {
            let key = "\(url)|\(size)|\(animated)|\(displayScale)"
            if let cached = InlineEmoji.cache.object(forKey: key as NSString) {
                images[url] = cached
                continue
            }
            let source: MediaSource = .object(["url": .string(url)])
            guard let loaded = await mediaLoader.image(for: source, thumbnailSize: 96, animated: animated) else { continue }
            let scaled = InlineEmoji.scaled(loaded, height: size, scale: displayScale)
            InlineEmoji.cache.setObject(scaled, forKey: key as NSString)
            images[url] = scaled
        }
    }
}

@MainActor
enum InlineEmoji {
    /// `text` as runs, each ":shortcode:" in `emotes` its own run carrying the image
    static func spans(_ text: String, emotes: [String: String]) -> [RichSpan] {
        func span(_ text: Substring, _ emoticon: String? = nil) -> RichSpan {
            RichSpan(text: String(text), bold: false, italic: false, strike: false, underline: false, code: false,
                     spoiler: false, emoticon: emoticon)
        }
        var result: [RichSpan] = []
        var plainStart = text.startIndex
        var searchFrom = text.startIndex
        while let match = text[searchFrom...].firstMatch(of: #/:[^\s:]+:/#) {
            guard let url = emotes[String(match.output)] else {
                // The closing colon may open the next shortcode
                searchFrom = text.index(before: match.range.upperBound)
                continue
            }
            if match.range.lowerBound > plainStart { result.append(span(text[plainStart..<match.range.lowerBound])) }
            result.append(span(match.output, url))
            plainStart = match.range.upperBound
            searchFrom = plainStart
        }
        if plainStart < text.endIndex { result.append(span(text[plainStart...])) }
        return result
    }

    static let cache = NSCache<NSString, UIImage>()

    /// `image` (every frame of an animated one) drawn `height` points tall, at most three times as wide
    static func scaled(_ image: UIImage, height: CGFloat, scale: CGFloat) -> UIImage {
        let frames = image.images ?? [image]
        guard let first = frames.first, first.size.height > 0 else { return image }
        let size = CGSize(width: min(first.size.width / first.size.height * height, height * 3), height: height)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        let drawn = frames.map { frame in
            renderer.image { _ in frame.draw(in: CGRect(origin: .zero, size: size)) }
        }
        if image.images != nil {
            return UIImage.animatedImage(with: drawn, duration: image.duration) ?? drawn[0]
        }
        return drawn[0]
    }
}

extension MessageText {
    /// Styled runs as one attributed string: bold, italic, strikethrough, code, links, mention
    /// pills and hidden spoilers
    static func rich(_ spans: [RichSpan], style: RichStyle) -> AttributedString {
        let theme = style.theme
        var result = AttributedString()
        for span in spans {
            // A link whose text is the link itself is shortened like in plain messages; other text stays
            let pretty = style.prettifyLinks && span.mention == nil
                ? span.link.flatMap { RoomLinks.permalink($0) == nil ? linkLabel(text: span.text, link: $0) : nil }
                : nil
            var part = span.link == nil && span.mention == nil && !span.code
                ? attributed(span.text, prettifyLinks: style.prettifyLinks)
                : AttributedString(pretty ?? span.text)
            var intent: InlinePresentationIntent = []
            if span.bold { intent.insert(.stronglyEmphasized) }
            if span.italic { intent.insert(.emphasized) }
            if span.code { intent.insert(.code) }
            if !intent.isEmpty { part.inlinePresentationIntent = intent }
            if span.strike { part.strikethroughStyle = .single }
            if span.underline { part.underlineStyle = .single }
            if span.code { part.backgroundColor = theme.fill }
            if let link = span.link, let url = URL(string: link) { part.link = url }
            // Inline markdown links get the web's underline too; mention and room pills are links
            // of their own and keep their plain pill text.
            let roomLabel = span.mention == nil
                ? span.link.flatMap { RoomLinks.pillLabel($0, text: span.text, name: style.roomName($0, span.text)) }
                : nil
            if span.link != nil, span.mention == nil, roomLabel == nil {
                part.underlineStyle = .single
            }
            if let link = span.link, let roomLabel {
                part = roomPill(roomLabel, link: link, theme: theme, onAccent: style.onAccent)
            }
            if let userId = span.mention {
                let isOwn = style.mentions.contains { $0.userId == userId && $0.isOwn }
                let color = isOwn ? theme.mention : style.onAccent ? theme.textOnAccent : theme.accent
                part = AttributedString(span.text.replacingOccurrences(of: " ", with: "\u{00A0}"))
                part.foregroundColor = color
                part.backgroundColor = color.opacity(0.18)
                part.inlinePresentationIntent = .stronglyEmphasized
                part.link = URL(string: "https://matrix.to/#/\(userId)")
            }
            if span.spoiler && !style.revealSpoilers {
                part = AttributedString(coverable(span.text))
                part.foregroundColor = theme.textMuted
                part.backgroundColor = theme.textMuted
            }
            result += part
        }
        return withMentions(result, [], theme: theme, onAccent: style.onAccent)
    }

    // Emoji ignore the text colour and "@room" would become a pill, so both would show through
    private static func coverable(_ text: String) -> String {
        String(text.map { character in
            if character == "@" { return "a" }
            let isEmoji = character.unicodeScalars.contains { !$0.isASCII && ($0.properties.isEmoji || $0.value == 0xFE0F) }
            return isEmoji ? "M" : character
        })
    }
}

private struct OfflineStatus: View {
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space3) {
            ProgressView().controlSize(.mini).tint(theme.warningColor)
            Text(String(localized: "banner.offline"))
                .font(.wizard(WZ.FontSize.sm, .medium))
                .foregroundStyle(theme.warningColor)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, WZ.Space.space8)
        .accessibilityElement(children: .combine)
    }
}

private struct TypingIndicator: View {
    let names: [String]
    let ids: [String]
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    var body: some View {
        Text(withNameColors(text, Array(zip(names, ids.map { theme.nameColor($0, colored: prefs.colorUsernames) }))))
            .font(.wizard(WZ.FontSize.sm, .medium))
            .foregroundStyle(theme.textMuted)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, WZ.Space.space8)
    }

    private var text: String {
        switch names.count {
        case 1: return L10n.format("timeline.oneTyping", "\(names[0])")
        case 2: return L10n.format("timeline.twoTyping", "\(names[0])", "\(names[1])")
        default: return String(localized: "timeline.typingMany")
        }
    }
}


extension View {
    @ViewBuilder
    func hidingScrollEdgeEffects() -> some View {
        if #available(iOS 26, *) {
            scrollEdgeEffectHidden(true, for: .all)
        } else {
            self
        }
    }

    func flippedVertically() -> some View { scaleEffect(x: 1, y: -1, anchor: .center) }

    func fillingWindow() -> some View { GeometryReader { _ in self }.ignoresSafeArea(edges: .vertical) }
}
