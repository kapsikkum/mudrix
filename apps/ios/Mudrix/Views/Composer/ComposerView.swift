import MudrixCore
import PhotosUI
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

struct ComposerView: View {
    @ObservedObject var timeline: TimelineModel
    let room: RoomSummary
    @Binding var replyTo: ChatEntry?
    @Binding var editing: ChatEntry?
    var threadRoot: String?
    let onTyping: (Bool) -> Void

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var recentEmoji: RecentEmoji
    @Environment(\.theme) private var theme
    @Environment(\.roomRoles) private var roomRoles
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.displayScale) private var displayScale
    @Environment(\.colorScheme) private var colorScheme

    @State private var draft = ""
    /// The link whose preview card shows, after a short pause in typing
    @State private var shownLink: String?
    /// The link whose preview the person removed; the message says so when sent
    @State private var removedLink: String?
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var formatting = false
    @State private var attachments: [PendingAttachment] = []
    /// What each video in the tray is sent as, by attachment
    @State private var videoInfo: [UUID: VideoInfo] = [:]
    @StateObject private var packStore = PacksStore()
    private var packs: [ImagePack] { packStore.packs }
    @State private var usedEmotes: [String: PackImage] = [:]
    /// The picked custom emoji's images, drawn in the text field
    @State private var emoteImages: [String: UIImage] = [:]
    @State private var mentions: [String: String] = [:]
    @State private var roomLinks: [String: String] = [:]
    @State private var members: [Member] = []
    /// The emoji/sticker/GIF picker, docked under the composer in the keyboard's place
    @State private var pickerTab: MediaPicker.Tab?
    @State private var pickerSearching = false
    @State private var pickerKeyboard = PickerKeyboard()
    @Environment(PickerLift.self) private var sharedLift: PickerLift?
    /// The tab the picker was last on, so the sticker button reopens it there
    @AppStorage("composer.pickerTab") private var lastPickerTab = MediaPicker.Tab.stickers
    @AppStorage("composer.keyboardHeight") private var keyboardHeight: Double = 0
    @State private var showPacks = false
    @State private var showPhotos = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showCamera = false
    @State private var showFiles = false
    @State private var showPoll = false
    @State private var showSchedule = false
    @State private var showLocation = false
    @State private var confirmingLeave = false
    @StateObject private var recorder = VoiceRecorder()
    @State private var sent = 0
    @State private var focused = false
    /// Installed integrations: composer actions, slash commands and API actions (device-only, see `IntegrationStore`)
    @ObservedObject private var integrations = IntegrationStore.shared
    @State private var apiRequest: PendingApiRequest?

    private var trimmed: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var attachesLinkPreviews: Bool {
        editing == nil && LinkPreviewPick.attaches(prefs.linkPreviews, isEncrypted: room.isEncrypted)
    }
    private var typedLink: String? {
        attachesLinkPreviews && attachments.isEmpty ? MessageText.firstTypedLink(in: draft) : nil
    }
    private var canSend: Bool { (!trimmed.isEmpty || !attachments.isEmpty || editing?.hasEditableCaption == true) && preparing == 0 }
    @State private var preparing = 0
    private var isRecording: Bool { [.recording, .paused, .recorded].contains(recorder.state) }

    var body: some View {
        composer
            .modifier(PickerLiftOffset(lift: pickerKeyboard.lift))
            // Searching needs the keyboard, so the picker opens full height and the keyboard covers its bottom
            .sheet(isPresented: Binding(get: { pickerSearching }, set: { if !$0 { setSearching(false) } })) {
                if let pickerTab {
                    pickerContent(pickerTab, searching: true)
                        .padding(.top, WZ.Space.space6)
                        .ignoresSafeArea(.keyboard, edges: .bottom)
                        .presentationDetents([.large])
                        .presentationDragIndicator(.visible)
                        .presentationBackground(theme.bgSecondary)
                }
            }
    }

    /// The docked picker, shown as the composer's input view in the keyboard's place
    private func panel(_ tab: MediaPicker.Tab) -> some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: WZ.Space.space9, topTrailingRadius: WZ.Space.space9, style: .continuous)
        return pickerContent(tab, searching: false)
            .safeAreaInset(edge: .top, spacing: WZ.Space.space0) { grabber }
            .safeAreaPadding(.bottom, pickerKeyboard.bottomInset)
            .clipShape(shape)
            .background { Rectangle().fill(.clear).floatingGlass(in: shape) }
    }

    private func pickerContent(_ tab: MediaPicker.Tab, searching: Bool) -> some View {
        MediaPickerPanel(tab: Binding(get: { tab }, set: { pickerTab = $0; lastPickerTab = $0 }),
                         searching: Binding(get: { searching }, set: setSearching),
                         store: packStore,
                         onEmoji: insertEmoji,
                         onSticker: { sticker in Task { await sendSticker(sticker) } },
                         onGif: sendGif,
                         onInsertLink: insertGifLink,
                         onBackspace: deleteBackward,
                         onManage: { showPacks = true },
                         drag: panelDrag)
    }

    // Hosted in the keyboard's window, which doesn't share this view's environment or show the chat behind the glass
    private func keyboardPanel(_ tab: MediaPicker.Tab) -> AnyView {
        let shape = UnevenRoundedRectangle(topLeadingRadius: WZ.Space.space9, topTrailingRadius: WZ.Space.space9, style: .continuous)
        return AnyView(panel(tab)
            .background(theme.bgSecondary, in: shape)
            .environment(\.theme, theme)
            .environment(\.mediaLoader, mediaLoader)
            .environment(\.colorScheme, colorScheme)
            .environmentObject(session)
            .environmentObject(prefs)
            .environmentObject(recentEmoji))
    }

    private var grabber: some View {
        Capsule()
            .fill(theme.textMuted.opacity(0.5))
            .frame(width: WZ.Space.space10, height: WZ.Space.space2)
            .frame(maxWidth: .infinity)
            .padding(.top, WZ.Space.space4)
            .padding(.bottom, WZ.Space.space2)
            .contentShape(Rectangle())
            .gesture(panelDrag)
            .accessibilityElement()
            .accessibilityLabel(String(localized: "common.close"))
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { closePicker() }
    }

    private var panelDrag: some Gesture {
        DragGesture(minimumDistance: WZ.Space.space4, coordinateSpace: .global)
            .onChanged { drag in
                if !pickerSearching { pickerKeyboard.dragChanged(drag.translation.height) }
            }
            .onEnded { drag in
                if !pickerSearching { pickerKeyboard.dragEnded(drag.predictedEndTranslation.height) }
            }
    }

    private var composer: some View {
        VStack(spacing: WZ.Space.space3) {
            if timeline.loadFailed {
                notice(String(localized: "timeline.loadFailed"), action: String(localized: "common.retry")) {
                    Task { await timeline.paginateBackwards(manual: true) }
                }
            }
            if let error = timeline.sendError {
                notice(error)
                    .onTapGesture { timeline.sendError = nil }
                    .task(id: error) { try? await Task.sleep(for: .seconds(5)); timeline.sendError = nil }
            }
            if recorder.state == .denied || recorder.state == .failed {
                voiceNotice
                    .onTapGesture { recorder.state = .idle }
                    .task(id: recorder.state) {
                        try? await Task.sleep(for: .seconds(5))
                        if !Task.isCancelled { recorder.state = .idle }
                    }
            }
            if isRecording {
                voiceRow
            } else {
                // The buttons at the sides stay level with the text, not with a formatting bar under it
                HStack(alignment: .composerTextRow, spacing: WZ.Space.space4) {
                    if editing == nil { plusBubble }
                    VStack(spacing: WZ.Space.space0) {
                        if let replyTo { contextBar(icon: "ph-arrow-bend-up-left-regular",
                                                    title: replyTo.senderName, text: replyTo.summary,
                                                    emotes: replyTo.rich?.emoticons ?? [:],
                                                    name: (replyTo.senderName, roomRoles.color(of: replyTo.sender)
                                                           ?? theme.nameColor(replyTo.colorId, colored: prefs.colorUsernames))) {
                            self.replyTo = nil
                        } }
                        if let editing { contextBar(icon: "ph-pencil-simple-regular", title: String(localized: "timeline.editing"), text: editing.summary,
                                                    emotes: editing.rich?.emoticons ?? [:]) {
                            self.editing = nil
                            draft = ""
                        } }
                        if let link = shownLink, link == typedLink, link != removedLink, let url = URL(string: link) {
                            LinkPreviewCard(pick: .fetch(url), loader: LinkPreviewLoader(client: timeline.client)) {
                                removedLink = link
                            }
                            .padding([.horizontal, .top], WZ.Space.space2)
                        }
                        if !attachments.isEmpty || preparing > 0 { attachmentTray }
                        if editing == nil {
                            PersonaChip(client: timeline.client, roomId: room.id, text: trimmed)
                        }
                        sendAsGalleryRow
                        // Only while text is selected: this stays over the text, as putting it under would move
                        // the text out from under the finger that is selecting it
                        if !formatting, focused, hasSelection {
                            formatBar
                                .padding(.top, WZ.Space.space2)
                                .transition(.opacity)
                        }
                        inputField
                            .alignmentGuide(.composerTextRow) { $0[.bottom] }
                        // Switched on from the menu: under the text, not over it. The system's Paste callout
                        // opens above the cursor, which is where this bar used to sit
                        if formatting {
                            formatBar
                                .padding(.bottom, WZ.Space.space2)
                                .transition(.opacity)
                        }
                    }
                    .floatingGlass(in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
                    trailingBubble
                }
            }
        }
        // Suggestions float over the timeline instead of pushing the composer up
        .overlay(alignment: .top) {
            if !suggestions.isEmpty {
                suggestionList
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, WZ.Space.space3)
                    .frame(height: 0, alignment: .bottom)
            }
        }
        .padding(.horizontal, WZ.Space.space4)
        .padding(.bottom, WZ.Space.space4)
        .padding(.top, WZ.Space.space2)
        .animation(.easeOut(duration: WZ.MotionDuration.fast), value: formatting || (focused && hasSelection))
        .animation(.easeOut(duration: WZ.MotionDuration.fast), value: formatting)
        .animation(.spring(duration: WZ.MotionDuration.slow), value: isRecording)
        // The picker opens as tall as the keyboard, so swapping them doesn't move the composer
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
            guard pickerTab == nil, let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
                  frame.height > 200, frame.minY < UIScreen.main.bounds.height else { return }
            keyboardHeight = frame.height
        }
        .onChange(of: focused) { _, isFocused in
            if !isFocused && !pickerSearching { pickerTab = nil }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: sent)
        .background(AudioStopper { [recorder] in recorder.dispose() })
        .task { await packStore.load(session: session, roomId: room.id) }
        .task(id: typedLink) {
            if typedLink != nil { try? await Task.sleep(for: .milliseconds(600)) }
            if !Task.isCancelled { shownLink = typedLink }
        }
        .onAppear {
            if draft.isEmpty, editing == nil,
               let saved = DraftStore.shared.draft(account: session.userId, key: draftKey) { draft = saved }
        }
        .onChange(of: draft) { _, text in
            guard editing == nil else { return }
            DraftStore.shared.setDraft(text, account: session.userId, key: draftKey)
        }
        .dropDestination(for: Data.self) { items, _ in
            for data in items { addData(data) }
            return !items.isEmpty
        }
        .task { members = await timeline.members() }
        // Leaving the room (or the thread) drops the attachments' background uploads, and writes
        // the draft while it is still this account's
        .onDisappear {
            timeline.cancelPreuploads()
            // A recording still running when the composer goes away is cancelled with its file
            if isRecording { recorder.cancel() }
            DraftStore.shared.flush()
        }
        .onChange(of: editing?.id) { _, _ in
            if let editing, let text = editing.editableText {
                // The message's custom emoji and mentions stay what they were, not plain text
                let emotes = Self.emotes(in: editing.rich ?? [])
                usedEmotes = emotes
                mentions = Dictionary(editing.mentions.map { ($0.label, $0.userId) }, uniquingKeysWith: { first, _ in first })
                draft = emotes.keys.reduce(text) { draft, code in
                    draft.replacingOccurrences(of: ":\(code):", with: Self.markedEmote(code))
                }
                focused = true
            }
        }
        .onChange(of: replyTo?.id) { _, id in if id != nil { focused = true } }
        .sheet(isPresented: $showPacks, onDismiss: { Task { await packStore.load(session: session, roomId: room.id) } }) {
            NavigationStack {
                RoomPacksView(roomId: room.id)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { Button(String(localized: "common.done")) { showPacks = false } }
                    }
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { result in
                showCamera = false
                switch result {
                case .photo(let image): if let data = image.jpegData(compressionQuality: 0.9) { addData(data, ext: "jpg") }
                case .video(let url): addCapturedVideo(url)
                case nil: break
                }
            }
            .ignoresSafeArea()
        }
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: 10,
                      matching: .any(of: [.images, .videos]))
        .onChange(of: attachments.map(\.id)) { old, ids in
            registerVideos(ids)
            // Next run loop, so the timeline's progress state is not published during this update
            for attachment in attachments where !old.contains(attachment.id) {
                Task { @MainActor in startPreupload(attachment) }
            }
        }
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            preparing += items.count
            Task { await addPhotos(items) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { addFiles(urls) }
        }
        .sheet(item: $apiRequest) { request in
            ApiConfirmSheet(request: request) { link in insertAtCursor(link) }
        }
        .sheet(isPresented: $showSchedule) {
            ScheduleSheet(client: timeline.client, roomId: room.id, roomEncrypted: room.isEncrypted, draft: Self.withoutEmoteMarks(draft), html: nil,
                          replyTo: replyTo?.eventId, threadRoot: threadRoot, mentionedUserIds: []) {
                draft = ""
                replyTo = nil
            }
        }
        .sheet(isPresented: $showPoll) {
            PollCreatorSheet { question, answers, disclosed in
                await timeline.createPoll(question: question, answers: answers, disclosed: disclosed)
            }
        }
        .sheet(isPresented: $showLocation) {
            LocationShareSheet { lat, lon, note in
                await timeline.sendLocation(latitude: lat, longitude: lon, description: note,
                                            replyTo: replyTo?.eventId)
                replyTo = nil
            }
        }
        .confirmationDialog(L10n.format("room.info.leaveConfirm", "\(room.displayName)"), isPresented: $confirmingLeave, titleVisibility: .visible) {
            Button(String(localized: "common.leave"), role: .destructive) {
                Task {
                    do {
                        try await timeline.client.leave(roomId: room.id)
                    } catch {
                        timeline.sendError = readableError(error)
                    }
                }
            }
        }
    }

    /// The picker opens as tall as the keyboard, so swapping between them moves nothing
    private var pickerHeight: CGFloat {
        let inset = pickerKeyboard.bottomInset
        return keyboardHeight > 0 ? max(keyboardHeight, 240 + inset) : 300 + inset
    }

    private func openPicker(_ tab: MediaPicker.Tab) {
        pickerKeyboard.onClose = { closePicker() }
        if let sharedLift { pickerKeyboard.lift = sharedLift }
        pickerKeyboard.reset(height: pickerHeight)
        pickerTab = tab
        focused = true
    }

    private func closePicker() {
        focused = false
        pickerSearching = false
        pickerTab = nil
    }

    private func setSearching(_ searching: Bool) {
        pickerSearching = searching
        focused = !searching
    }

    /// After a sticker or GIF is sent the picker goes back to its keyboard height, and out of search
    private func shrinkPicker() {
        if pickerSearching { setSearching(false) }
        pickerKeyboard.collapse()
    }

    /// The picker's backspace: removes the last character, or the whole custom emoji picked last
    private func deleteBackward() {
        if let match = draft.firstMatch(of: #/\u{2060}:[^:\s]+:$/#) {
            draft.removeSubrange(match.range)
        } else if !draft.isEmpty {
            draft.removeLast()
        }
    }

    /// Stickers while the box is empty (the keyboard while the picker is open), sending once there is something to
    /// send. One button that changes its face: glass scaled and faded in and out flickers, and animating the swap on
    /// the whole composer would drag the text field along.
    private var trailingBubble: some View {
        let sends = canSend || editing != nil
        let pickerOpen = pickerTab != nil
        return Button {
            if sends {
                Task { await submit() }
            } else if pickerOpen {
                pickerSearching = false
                pickerTab = nil
                focused = true
            } else {
                openPicker(lastPickerTab)
            }
        } label: {
            ZStack {
                Image("Sticker")
                    .resizable()
                    .frame(width: WZ.Space.space7, height: WZ.Space.space7)
                    .foregroundStyle(theme.textPrimary)
                    .opacity(sends || pickerOpen ? 0 : 1)
                    .scaleEffect(sends || pickerOpen ? 0.6 : 1)
                Image("ph-keyboard-regular")
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textPrimary)
                    .opacity(!sends && pickerOpen ? 1 : 0)
                    .scaleEffect(!sends && pickerOpen ? 1 : 0.6)
                Image(editing == nil ? "ph-paper-plane-right-fill" : "ph-check-bold")
                    .font(.system(size: WZ.SizeIcon.md, weight: .bold))
                    .foregroundStyle(theme.textOnAccent)
                    .opacity(sends ? (canSend ? 1 : 0.5) : 0)
                    .scaleEffect(sends ? 1 : 0.6)
            }
            .frame(width: WZ.Space.space10, height: WZ.Space.space10)
            .background(theme.accent.opacity(sends ? (canSend ? 1 : 0.5) : 0), in: Circle())
            .floatingGlass(in: Circle())
            .minTouchTarget()
            .animation(.easeOut(duration: WZ.MotionDuration.fast), value: sends)
            .animation(.easeOut(duration: WZ.MotionDuration.fast), value: canSend)
        }
        .buttonStyle(.plain)
        .disabled(sends && !canSend)
        .accessibilityLabel(sends ? (editing == nil ? String(localized: "composer.send") : String(localized: "composer.saveEdit"))
                            : pickerOpen ? String(localized: "composer.showKeyboard") : String(localized: "room.settings.widgets.stickers"))
    }

    private var plusBubble: some View {
        Menu {
            Button { showPhotos = true } label: { Label(menu: String(localized: "composer.photosVideos"), icon: "ph-images-regular") }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button { showCamera = true } label: { Label(menu: String(localized: "composer.camera"), icon: "ph-camera-regular") }
            }
            Button { showFiles = true } label: { Label(menu: String(localized: "composer.file"), icon: "ph-file-regular") }
            if UIPasteboard.general.hasImages {
                Button { pasteImages() } label: { Label(menu: String(localized: "composer.pasteImage"), icon: "ph-clipboard-text-regular") }
            }
            Divider()
            Button {
                formatting.toggle()
                if formatting { focused = true }
            } label: {
                Label(menu: String(localized: "composer.formatting.toolbar"), icon: "ph-text-aa-regular")
            }
            Button { showSchedule = true } label: { Label(menu: String(localized: "composer.schedule.menu"), icon: "ph-clock-counter-clockwise-regular") }
            Button { showPoll = true } label: { Label(menu: String(localized: "composer.poll.create"), icon: "ph-chart-bar-horizontal-regular") }
            Button { showLocation = true } label: { Label(menu: String(localized: "composer.location.share"), icon: "ph-map-pin-regular") }
            Button { Task { await recorder.start() } } label: { Label(menu: String(localized: "composer.voice.record"), icon: "ph-microphone-regular") }
            integrationMenuItems
        } label: {
            Image("ph-plus-regular")
                .font(.system(size: WZ.SizeIcon.md, weight: .medium))
                .foregroundStyle(theme.textPrimary)
                .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                .floatingGlass(in: Circle())
                .minTouchTarget()
        }
        .accessibilityLabel(String(localized: "composer.attach"))
    }

    /// Buttons of installed integrations: composer actions put text in the box, API actions ask first
    @ViewBuilder
    private var integrationMenuItems: some View {
        let actions = IntegrationMatching.composerActions(integrations.installed, integrations.grants, stored: integrations.settings)
        let apis = IntegrationMatching.apiActions(integrations.installed, integrations.grants, stored: integrations.settings)
        if !actions.isEmpty || !apis.isEmpty {
            Divider()
            ForEach(Array(actions.enumerated()), id: \.offset) { _, active in
                Button {
                    insertAtCursor(IntegrationMatching.renderInsert(active.action.insert, roomId: room.id, settings: active.settings))
                } label: {
                    Label(menu: L10n.format("integrations.composer.actionLabel", active.action.label, active.integrationName),
                          icon: Self.integrationIcon(active.action.icon))
                }
            }
            ForEach(Array(apis.enumerated()), id: \.offset) { _, active in
                Button { askApi(active, text: draft, args: "") } label: {
                    Label(menu: L10n.format("integrations.composer.actionLabel", active.action.label, active.integrationName),
                          icon: "ph-link-simple-regular")
                }
            }
        }
    }

    private static func integrationIcon(_ name: String?) -> String {
        switch name {
        case "send": return "ph-paper-plane-right-fill"
        case "download": return "ph-download-simple-regular"
        case "plus": return "ph-plus-regular"
        default: return "ph-link-simple-regular"
        }
    }

    /// Puts text into the message box at the cursor (never sends it)
    private func insertAtCursor(_ text: String) {
        let ns = draft as NSString
        let at = min(max(selection.location, 0), ns.length)
        draft = ns.replacingCharacters(in: NSRange(location: at, length: 0), with: text)
        selection = NSRange(location: at + (text as NSString).length, length: 0)
    }

    private func askApi(_ active: IntegrationMatching.ActiveApiAction, text: String, args: String) {
        guard let installed = integrations.installed.first(where: { $0.id == active.integrationId }) else { return }
        apiRequest = PendingApiRequest(
            integrationId: active.integrationId, integrationName: active.integrationName, action: active.action,
            permissions: installed.permissions,
            context: IntegrationApi.Context(roomId: room.id, text: text, args: args, settings: active.settings))
    }

    /// Names the built-in commands answer to, so an integration can never shadow one
    private static var reservedCommands: Set<String> {
        Set(SlashCommand.all.map(\.name)).union(["shrug", "tableflip", "unflip", "lenny", "rainbow", "plain", "html", "me", "np"])
    }

    private var integrationCommands: [IntegrationMatching.ActiveCommand] {
        IntegrationMatching.commands(integrations.installed, integrations.grants, reserved: Self.reservedCommands, stored: integrations.settings)
    }

    /// `/name args` of an installed integration: an insert command fills the box, an API command asks first.
    /// Returns false when no integration owns the name.
    private func runIntegrationCommand(_ text: String) -> Bool {
        let body = text.dropFirst()
        let name = body.prefix { !$0.isWhitespace }.lowercased()
        let args = body.dropFirst(name.count).trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, let command = integrationCommands.first(where: { $0.name.lowercased() == name }) else { return false }
        if let insert = command.insert {
            draft = IntegrationMatching.renderInsert(insert, roomId: room.id, args: args, settings: command.settings)
            return true
        }
        if let target = command.api,
           let active = IntegrationMatching.apiActions(integrations.installed, integrations.grants, stored: integrations.settings)
            .first(where: { $0.integrationId == command.integrationId && $0.action.id == target }) {
            draft = ""
            askApi(active, text: args, args: args)
            return true
        }
        return false
    }

    private var inputField: some View {
        ComposerTextView(
            text: $draft, selection: $selection, isFocused: $focused,
            placeholder: editing != nil ? String(localized: "composer.editMessage")
                : threadRoot != nil ? String(localized: "timeline.replyInThread")
                : L10n.format("composer.messageRoom", "\(room.displayName)"),
            font: Font.wizardUIFont(17),
            textColor: UIColor(theme.textPrimary),
            placeholderColor: UIColor(theme.textMuted),
            tintColor: UIColor(theme.accent),
            mentionColors: mentions.mapValues { UIColor($0 == session.userId ? theme.mention : theme.accent) },
            roomMentionColor: UIColor(theme.mention),
            emotes: emoteImages,
            customInput: pickerTab != nil && !pickerSearching ? pickerKeyboard.view : nil,
            updateCustomInput: {
                guard let pickerTab else { return }
                pickerKeyboard.setContent(key: "\(pickerTab)|\(theme.id)|\(colorScheme)", style: UIUserInterfaceStyle(colorScheme)) {
                    keyboardPanel(pickerTab)
                }
            },
            onTapWithCustomInput: { pickerTab = nil },
            onPaste: addPasted)
            .onChange(of: draft) { _, text in onTyping(!text.isEmpty) }
            .task(id: usedEmotes.keys.sorted()) { await loadEmoteImages() }
            .padding(.vertical, WZ.Space.space5)
            .padding(.horizontal, WZ.Space.space6)
            .frame(minHeight: WZ.Space.space10)
    }

    private var formatBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: WZ.Space.space1) {
                // The same options as the web's toolbar, written as the Markdown sending turns into formatting
                formatButton("ph-text-b-regular", label: "composer.formatting.bold") { wrap("**", "**") }
                formatButton("ph-text-italic-regular", label: "composer.formatting.italic") { wrap("_", "_") }
                formatButton("ph-text-strikethrough-regular", label: "composer.formatting.strikethrough") { wrap("~~", "~~") }
                formatButton("ph-code-regular", label: "composer.formatting.code") {
                    if draft[selectedRange].contains("\n") { wrap("```\n", "\n```", block: true) } else { wrap("`", "`") }
                }
                formatButton("ph-text-h-regular", label: "composer.formatting.heading") { prefixLines("# ") }
                formatButton("ph-list-bullets-regular", label: "composer.formatting.bulletList") { prefixLines("- ") }
                formatButton("ph-list-numbers-regular", label: "composer.formatting.numberedList") { numberLines() }
                formatButton("ph-quotes-regular", label: "composer.formatting.quote") { prefixLines("> ") }
                formatButton("ph-link-regular", label: "composer.formatting.link") { wrap("[", "](https://)") }
                if formatting {
                    formatButton("ph-x-regular", label: "common.close") { formatting = false }
                        .foregroundStyle(theme.textMuted)
                }
            }
        }
        // The row is wider than a phone, so it scrolls: a button that doesn't fit fades out at the
        // bubble's edge instead of being cut in half short of it
        .contentMargins(.horizontal, WZ.Space.space4, for: .scrollContent)
        .mask {
            HStack(spacing: WZ.Space.space0) {
                LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing)
                    .frame(width: WZ.Space.space6)
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                    .frame(width: WZ.Space.space6)
            }
        }
        .foregroundStyle(theme.textPrimary)
    }

    private func formatButton(_ icon: String, label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(icon)
                .font(.system(size: WZ.SizeIcon.sm, weight: .semibold))
                .frame(width: WZ.Space.space10, height: WZ.Space.space9)
                .minTouchTarget()
        }
        .accessibilityLabel(label)
    }

    private var hasSelection: Bool { selection.length > 0 }

    private var selectedRange: Range<String.Index> {
        Range(selection, in: draft) ?? draft.endIndex..<draft.endIndex
    }

    private func setCursor(_ index: String.Index) {
        selection = NSRange(index..<index, in: draft)
    }

    private func wrap(_ open: String, _ close: String, block: Bool = false) {
        let range = selectedRange
        let selected = String(draft[range])
        var before = String(draft[..<range.lowerBound])
        if block, !before.isEmpty, !before.hasSuffix("\n") { before += "\n" }
        let after = String(draft[range.upperBound...])
        draft = before + open + selected + close + after
        let cursorOffset = before.count + open.count + selected.count + (selected.isEmpty ? 0 : close.count)
        setCursor(draft.index(draft.startIndex, offsetBy: cursorOffset))
    }

    private func numberLines() {
        var number = 0
        prefixLines { _ in
            number += 1
            return "\(number). "
        }
    }

    private func prefixLines(_ prefix: String) {
        prefixLines { _ in prefix }
    }

    private func prefixLines(_ prefix: (Substring) -> String) {
        let range = selectedRange
        let lineStart = draft[..<range.lowerBound].lastIndex(of: "\n").map { draft.index(after: $0) } ?? draft.startIndex
        let lineEnd = draft[range.upperBound...].firstIndex(of: "\n") ?? draft.endIndex
        let lines = draft[lineStart..<lineEnd].split(separator: "\n", omittingEmptySubsequences: false)
        let replaced = lines.map { prefix($0) + $0 }.joined(separator: "\n")
        let startOffset = draft.distance(from: draft.startIndex, to: lineStart)
        draft.replaceSubrange(lineStart..<lineEnd, with: replaced)
        setCursor(draft.index(draft.startIndex, offsetBy: startOffset + replaced.count))
    }

    /// The context bar's title with the person's name in their colour
    private func contextTitle(_ title: String, _ name: (String, Color)?) -> AttributedString {
        var result = AttributedString(title)
        guard let (name, color) = name, !name.isEmpty, let range = result.range(of: name) else { return result }
        result[range].foregroundColor = color
        result[range].font = .wizard(WZ.FontSize.sm, .semibold)
        return result
    }

    private func contextBar(icon: String, title: String, text: String, emotes: [String: String] = [:],
                            name: (String, Color)? = nil, onClose: @escaping () -> Void) -> some View {
        HStack(spacing: WZ.Space.space4) {
            Image(icon).foregroundStyle(theme.textMuted)
            // One line: who (or what) it is about, then the message itself
            HStack(spacing: WZ.Space.space3) {
                Text(contextTitle(title, name))
                    .layoutPriority(1)
                EmojiText(text: text, emotes: emotes, size: WZ.FontSize.sm * 1.2)
            }
            .font(.wizard(WZ.FontSize.sm))
            .foregroundStyle(theme.textMuted)
            .lineLimit(1)
            Spacer(minLength: WZ.Space.space0)
            Button(action: onClose) {
                Image("ph-x-circle-regular").font(.system(size: WZ.SizeIcon.md))
            }
            .foregroundStyle(theme.textMuted)
            .accessibilityLabel(String(localized: "common.cancel"))
        }
        .padding(.horizontal, WZ.Space.space5)
        .padding(.top, WZ.Space.space4)
        .padding(.bottom, WZ.Space.space1)
    }

    private var attachmentTray: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: WZ.Space.space4) {
                ForEach(attachments) { attachment in
                    VStack(spacing: WZ.Space.space2) {
                    ZStack(alignment: .topTrailing) {
                        Group {
                            if let thumbnail = attachment.thumbnail {
                                Image(uiImage: thumbnail).resizable().scaledToFill()
                                    .overlay {
                                        if attachment.isVideo {
                                            Image("ph-play-fill")
                                                .font(.system(size: WZ.SizeIcon.sm))
                                                .foregroundStyle(theme.textOnAccent)
                                                .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                                                .background(theme.overlay, in: Circle())
                                        }
                                    }
                            } else {
                                VStack(spacing: WZ.Space.space2) {
                                    Image(attachment.isVideo ? "ph-video-camera-regular" : "ph-file-regular")
                                        .font(.system(size: WZ.SizeIcon.md))
                                    Text(attachment.url.lastPathComponent)
                                        .font(.wizard(WZ.FontSize.xs))
                                        .lineLimit(2)
                                }
                                .foregroundStyle(theme.textMuted)
                                .padding(WZ.Space.space3)
                            }
                        }
                        .frame(width: WZ.SizeAvatar.xl, height: WZ.SizeAvatar.xl)
                        .background(theme.fill)
                        .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                        Button {
                            timeline.cancelPreupload(attachment.id)
                            attachments.removeAll { $0.id == attachment.id }
                        } label: {
                            Image("ph-x-circle-regular")
                                .symbolRenderingMode(.palette)
                                .foregroundStyle(theme.textOnAccent, theme.overlay)
                                .font(.system(size: WZ.SizeIcon.md))
                        }
                        .offset(x: WZ.Space.space3, y: -WZ.Space.space3)
                        .accessibilityLabel(String(localized: "common.remove"))
                    }
                    // How far the background upload got, so a long video is seen to be going up
                    if let state = timeline.preuploadStates[attachment.id], state.status == .uploading {
                        ProgressView(value: state.progress)
                            .progressViewStyle(.linear)
                            .tint(theme.accent)
                            .frame(width: WZ.SizeAvatar.xl)
                            .accessibilityLabel(String(localized: "attachment.uploading"))
                    }
                    if attachment.isVideo, let info = videoInfo[attachment.id] {
                        VideoQualityChip(
                            info: info,
                            choices: VideoPlan.choices(meta: info.meta, fileSize: info.size,
                                                       prefs: prefs.videoUploadPrefs(), maxUploadBytes: session.uploadLimit),
                            onPick: { quality in setQuality(attachment.id, quality) })
                    }
                    // A background upload that failed is offered again; it is uploaded on send anyway
                    if timeline.preuploadStates[attachment.id]?.status == .failed {
                        Button {
                            timeline.retryPreupload(attachment.id, at: attachment.url)
                        } label: {
                            Label(String(localized: "common.retry"), image: "ph-arrow-counter-clockwise-regular")
                                .font(.wizard(WZ.FontSize.xs, .semibold))
                                .foregroundStyle(theme.warningColor)
                        }
                        .buttonStyle(.plain)
                    }
                    }
                }
                ForEach(0..<preparing, id: \.self) { _ in
                    ProgressView()
                        .tint(theme.textMuted)
                        .frame(width: WZ.SizeAvatar.xl, height: WZ.SizeAvatar.xl)
                        .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                        .accessibilityLabel(String(localized: "composer.preparing"))
                }
            }
            .padding(.horizontal, WZ.Space.space5)
            .padding(.top, WZ.Space.space5)
        }
    }

    /// Whether the pictures and videos in the tray go out as one gallery message
    @ViewBuilder
    private var sendAsGalleryRow: some View {
        if attachments.filter({ GalleryTags.isGalleryMedia(TimelineModel.mimetype(of: $0.url)) }).count >= 2 {
            Toggle(isOn: $prefs.sendAsGallery) {
                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                    Text(String(localized: "attachment.sendAsGallery"))
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.textPrimary)
                    Text(String(localized: "attachment.sendAsGalleryNote"))
                        .font(.wizard(WZ.FontSize.xs))
                        .foregroundStyle(theme.textMuted)
                }
            }
            .tint(theme.accent)
            .padding(.horizontal, WZ.Space.space5)
            .padding(.top, WZ.Space.space4)
        }
    }

    /// Gives every video in the tray what it is sent as by default (the settings, or the server's limit) and reads its details
    private func registerVideos(_ ids: [UUID]) {
        videoInfo = videoInfo.filter { ids.contains($0.key) }
        for attachment in attachments where attachment.isVideo && videoInfo[attachment.id] == nil {
            let id = attachment.id
            let url = attachment.url
            let size = MediaMetadata.fileSize(at: url)
            let quality = VideoPlan.defaultQuality(prefs.videoUploadPrefs(), size: size,
                                                   maxUploadBytes: session.uploadLimit, canCompress: true)
            videoInfo[id] = VideoInfo(meta: nil, size: size, quality: quality)
            Task {
                let meta = await MediaMetadata.videoMeta(at: url)
                if var info = videoInfo[id] {
                    info.meta = meta
                    videoInfo[id] = info
                }
            }
        }
    }

    private func setQuality(_ id: UUID, _ quality: VideoQuality) {
        guard var info = videoInfo[id] else { return }
        info.quality = quality
        videoInfo[id] = info
        // What is sent changed, so an upload of the original is no longer useful
        if let attachment = attachments.first(where: { $0.id == id }) { startPreupload(attachment) }
    }

    /// Uploads an attachment in the background when its bytes are final, like the web composer;
    /// cancels one whose bytes the send will rewrite
    private func startPreupload(_ attachment: PendingAttachment) {
        let limit = session.uploadLimit
        let size = MediaMetadata.fileSize(at: attachment.url)
        let options = ImagePrep.Options(stripMetadata: prefs.photoStripMetadata, maxSide: prefs.photoUploadSize.maxSide)
        var target: CompressTarget?
        if attachment.isVideo {
            let quality = videoInfo[attachment.id]?.quality
                ?? VideoPlan.defaultQuality(prefs.videoUploadPrefs(), size: size, maxUploadBytes: limit, canCompress: true)
            target = VideoPlan.qualityTarget(quality, prefs.videoUploadPrefs(), limit)
        }
        let processImage = ComposerUploads.imageWillProcess(mimetype: TimelineModel.mimetype(of: attachment.url),
                                                            options: options)
        if ComposerUploads.canPreupload(size: size, maxUploadBytes: limit, hasVideoTarget: target != nil,
                                       imageWillProcess: processImage) {
            timeline.preupload(attachment.id, at: attachment.url)
        } else {
            timeline.cancelPreupload(attachment.id)
        }
    }

    private func addPhotos(_ items: [PhotosPickerItem]) async {
        for item in items {
            defer { preparing = max(preparing - 1, 0) }
            let type = item.supportedContentTypes.first { $0.conforms(to: .image) || $0.conforms(to: .movie) }
                ?? .jpeg
            if type.conforms(to: .movie) {
                await attach(try? await item.loadTransferable(type: PickedVideo.self)?.url, isVideo: true)
            } else {
                let data = try? await item.loadTransferable(type: Data.self)
                await attach(data.flatMap {
                    try? MediaMetadata.temporaryCopy(of: $0, filename: Self.stampedName("image", type.preferredFilenameExtension ?? "jpg"))
                }, isVideo: false)
            }
        }
        photoItems = []
    }

    fileprivate static func stampedName(_ prefix: String, _ ext: String) -> String {
        "\(prefix)-\(Int(Date().timeIntervalSince1970 * 1000)).\(ext)"
    }

    private func attach(_ url: URL?, isVideo: Bool) async {
        guard let url else {
            timeline.sendError = String(localized: "composer.attachFailed")
            return
        }
        attachments.append(PendingAttachment(url: url, thumbnail: await MediaMetadata.preview(at: url, isVideo: isVideo),
                                             isVideo: isVideo))
    }

    private var draftKey: String { threadRoot.map { "draft.\(room.id).\($0)" } ?? "draft.\(room.id)" }

    private func addPasted(_ providers: [NSItemProvider]) {
        let media = providers.filter { provider in
            [UTType.image, .movie, .fileURL, .pdf].contains { provider.hasItemConformingToTypeIdentifier($0.identifier) }
        }
        guard !media.isEmpty else { return }
        preparing += media.count
        for provider in media {
            Task {
                defer { preparing = max(preparing - 1, 0) }
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier),
                   let data = await loadData(provider, type: .image) {
                    addData(data)
                } else if let type = [UTType.movie, .pdf, .fileURL].first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }),
                          let url = await loadFile(provider, type: type) {
                    await attach(url, isVideo: type == .movie)
                } else {
                    timeline.sendError = String(localized: "composer.attachFailed")
                }
            }
        }
    }

    private func loadData(_ provider: NSItemProvider, type: UTType) async -> Data? {
        await withCheckedContinuation { continuation in
            provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
                continuation.resume(returning: data)
            }
        }
    }

    private func loadFile(_ provider: NSItemProvider, type: UTType) async -> URL? {
        await withCheckedContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                continuation.resume(returning: url.flatMap {
                    try? MediaMetadata.temporaryCopy(ofFile: $0, filename: $0.lastPathComponent)
                })
            }
        }
    }

    private func pasteImages() {
        for image in UIPasteboard.general.images ?? [] {
            if let data = image.jpegData(compressionQuality: 0.9) { addData(data, ext: "jpg") }
        }
    }

    private func addData(_ data: Data, ext: String? = nil) {
        let isImage = UIImage(data: data) != nil
        let isGif = data.starts(with: [0x47, 0x49, 0x46])
        let fileExt = ext ?? (isGif ? "gif" : isImage ? "jpg" : "bin")
        let name = Self.stampedName(isImage ? "image" : "file", fileExt)
        guard let url = try? MediaMetadata.temporaryCopy(of: data, filename: name) else { return }
        attachments.append(PendingAttachment(url: url, thumbnail: AnimatedImage.thumbnail(from: data, maxPixelSize: 1200),
                                             isVideo: false))
    }

    private func addCapturedVideo(_ url: URL) {
        let name = Self.stampedName("video", url.pathExtension.isEmpty ? "mov" : url.pathExtension)
        let copy = try? MediaMetadata.temporaryCopy(ofFile: url, filename: name)
        Task { await attach(copy, isVideo: true) }
    }

    private func addFiles(_ urls: [URL]) {
        preparing += urls.count
        Task {
            for url in urls {
                let isVideo = UTType(filenameExtension: url.pathExtension)?.conforms(to: .movie) == true
                await attach(try? await MediaMetadata.importFile(url), isVideo: isVideo)
                preparing = max(preparing - 1, 0)
            }
        }
    }

    private func glassBubble(_ icon: String, label: String, color: Color? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(icon)
                .font(.system(size: WZ.SizeIcon.md, weight: .medium))
                .foregroundStyle(color ?? theme.textPrimary)
                .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                .contentShape(Circle())
                .floatingGlass(in: Circle())
                .minTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var voiceRow: some View {
        HStack(spacing: WZ.Space.space4) {
            glassBubble("ph-trash-regular", label: String(localized: "composer.voice.cancel"), color: theme.error) {
                recorder.cancel()
            }
            Group {
                if let recording = recorder.recording {
                    VoicePreview(playback: recorder.playback, recording: recording)
                        .padding(.trailing, WZ.Space.space5)
                } else {
                    HStack(spacing: WZ.Space.space4) {
                        Circle()
                            .fill(recorder.state == .recording ? theme.danger : theme.textMuted)
                            .frame(width: WZ.Space.space4, height: WZ.Space.space4)
                        VoiceTime(seconds: recorder.elapsed)
                        WaveformView(samples: Array(recorder.samples.suffix(60)), progress: 1)
                            .frame(height: WZ.Space.space8)
                        Button {
                            recorder.togglePause()
                        } label: {
                            Image(recorder.state == .recording ? "ph-pause-fill" : "ph-record-regular")
                                .font(.system(size: WZ.SizeIcon.md))
                                .frame(width: WZ.Space.space9, height: WZ.Space.space10)
                                .minTouchTarget()
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(recorder.state == .recording ? theme.textMuted : theme.danger)
                        .accessibilityLabel(recorder.state == .recording
                            ? String(localized: "composer.voice.pause")
                            : String(localized: "composer.voice.resume"))
                    }
                    .padding(.leading, WZ.Space.space5)
                    .padding(.trailing, WZ.Space.space2)
                }
            }
            .frame(height: WZ.Space.space10)
            .floatingGlass(in: Capsule())
            ZStack {
                if recorder.state == .recorded {
                    Button { sendRecording() } label: {
                        Image("ph-paper-plane-right-fill")
                            .font(.system(size: WZ.SizeIcon.md, weight: .bold))
                            .foregroundStyle(theme.textOnAccent)
                            .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                            .background(theme.accent, in: Circle())
                            .minTouchTarget()
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "composer.voice.send"))
                    .transition(.scale.combined(with: .opacity))
                } else {
                    glassBubble("ph-stop-fill", label: String(localized: "composer.voice.stop")) {
                        recorder.stop()
                    }
                    .transition(.scale.combined(with: .opacity))
                }
            }
        }
        .animation(.spring(duration: WZ.MotionDuration.slow), value: recorder.state)
    }

    private func sendRecording() {
        guard let recording = recorder.take() else { return }
        let reply = replyTo?.eventId
        replyTo = nil
        sent += 1
        focused = false
        Task {
            await timeline.sendVoiceMessage(at: recording.url, duration: recording.duration,
                                            waveform: recording.waveform, replyTo: reply)
        }
    }

    @ViewBuilder
    private var voiceNotice: some View {
        if recorder.state == .denied {
            notice(String(localized: "composer.voice.micPermission"), action: String(localized: "common.settings")) {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            }
        } else {
            notice(String(localized: "composer.voice.failed"))
        }
    }

    private enum Suggestion: Identifiable {
        case member(Member)
        case roomMention(String)
        case emoji(Emoji)
        case custom(PackImage)
        case command(String, String)
        case integration(IntegrationMatching.ActiveCommand)
        case room(id: String, name: String, avatarUrl: String?, detail: String?, link: String)

        var id: String {
            switch self {
            case .member(let member): return "m\(member.userId)"
            case .roomMention(let label): return "a\(label)"
            case .emoji(let emoji): return "e\(emoji.u)"
            case .custom(let image): return "c\(image.id)"
            case .command(let name, _): return "/\(name)"
            case .integration(let command): return "i/\(command.integrationId)/\(command.name)"
            case .room(_, _, _, _, let link): return "r\(link)"
            }
        }
    }

    private var currentToken: String? {
        guard let last = draft.split(separator: " ", omittingEmptySubsequences: false).last,
              !last.isEmpty, !last.contains("\n") else { return nil }
        // "(@name" still mentions, like the web
        return last.hasPrefix("(@") ? String(last.dropFirst()) : String(last)
    }

    /// A shortcode matches when it, or one of its words (split on _, - and camelCase), starts with `query`
    static func shortcode(_ code: String, matches query: String) -> Bool {
        let spaced = code.replacing(#/([a-z0-9])([A-Z])/#) { "\($0.1) \($0.2)" }
        let parts = spaced.split { $0 == "_" || $0 == "-" || $0 == " " }.map { $0.lowercased() }
        return code.lowercased().hasPrefix(query) || parts.contains { $0.hasPrefix(query) }
    }

    /// Exact matches first, then prefix and word matches, shorter codes, then the most used
    private static func ranked<T>(_ items: [T], query: String, code: (T) -> String, uses: (T) -> Int) -> [T] {
        items.enumerated().map { (index: $0.offset, item: $0.element, code: code($0.element).lowercased(),
                                  part: shortcode(code($0.element), matches: query), uses: uses($0.element)) }
            .sorted { a, b in
                if (a.code == query) != (b.code == query) { return a.code == query }
                if a.code.hasPrefix(query) != b.code.hasPrefix(query) { return a.code.hasPrefix(query) }
                if a.part != b.part { return a.part }
                if a.code.count != b.code.count { return a.code.count < b.code.count }
                if a.uses != b.uses { return a.uses > b.uses }
                return a.index < b.index
            }
            .map(\.item)
    }

    private var suggestions: [Suggestion] {
        if draft.hasPrefix("/"), !draft.contains(" ") {
            let query = draft.dropFirst().lowercased()
            let builtIn: [Suggestion] = SlashCommand.all.filter { $0.name.hasPrefix(query) }.map { .command($0.name, $0.description) }
            let extra: [Suggestion] = integrationCommands.filter { $0.name.lowercased().hasPrefix(query) }.map { .integration($0) }
            return builtIn + extra
        }
        guard let token = currentToken else { return [] }
        if token.hasPrefix("@") {
            let query = token.dropFirst().lowercased()
            let roomMentions: [Suggestion] = room.isDirect || room.isInvite ? [] : RoomMention.options
                .filter { query.isEmpty || $0.dropFirst().hasPrefix(query) }
                .prefix(query.isEmpty ? 1 : 3)
                .map { .roomMention($0) }
            let matched: [Suggestion] = members.filter {
                query.isEmpty || ($0.displayName ?? "").localizedCaseInsensitiveContains(query) || $0.userId.localizedCaseInsensitiveContains(query)
            }.prefix(6).map { .member($0) }
            return roomMentions + matched
        }
        if token.hasPrefix("#"), !token.dropFirst().contains("#") {
            let query = String(token.dropFirst())
            let roomList = session.roomList
            let rooms: [Suggestion] = (roomList?.joinedRooms ?? [])
                .filter { !$0.isDirect && !$0.isInvite && !$0.isTombstoned }
                .map { .room(id: $0.id, name: $0.displayName, avatarUrl: $0.avatarUrl,
                             detail: $0.isSpace ? String(localized: "explore.typeSpace") : $0.canonicalAlias,
                             link: RoomLinks.link($0)) }
            let joinedIds = Set((roomList?.joinedRooms ?? []).map(\.id))
            let spaces: [Suggestion] = (roomList?.allSpaces ?? []).filter { !joinedIds.contains($0.id) }
                .map { .room(id: $0.id, name: $0.name, avatarUrl: $0.avatarUrl, detail: String(localized: "explore.typeSpace"),
                             link: RoomLinks.link($0)) }
            let matches = (rooms + spaces).filter {
                guard case .room(_, let name, _, let detail, _) = $0 else { return false }
                return query.isEmpty || name.localizedCaseInsensitiveContains(query)
                    || (detail?.localizedCaseInsensitiveContains(query) ?? false)
            }
            let starting = matches.filter { if case .room(_, let name, _, _, _) = $0 { return name.lowercased().hasPrefix(query.lowercased()) } else { return false } }
            let rest = matches.filter { item in !starting.contains { $0.id == item.id } }
            return Array((starting + rest).prefix(6))
        }
        if token.hasPrefix(":"), token.count >= 2, !token.dropFirst().contains(":") {
            let query = token.dropFirst().lowercased()
            let uses = Dictionary(recentEmoji.entries.map { ($0.url ?? $0.emoji, $0.total ?? 0) }, uniquingKeysWith: max)
            let customMatches = packs.flatMap { $0.images.filter { $0.isEmoticon && Self.shortcode($0.shortcode, matches: query) } }
            let custom = Self.ranked(customMatches, query: query, code: \.shortcode, uses: { uses[$0.url] ?? 0 })
                .prefix(4).map { Suggestion.custom($0) }
            let emoji = Self.ranked(Emoji.all.filter { $0.hasKey(startingWith: query) }, query: query,
                                    code: { $0.s.first ?? $0.l }, uses: { uses[$0.e] ?? 0 })
                .prefix(6).map { Suggestion.emoji($0) }
            return Array(custom) + Array(emoji)
        }
        return []
    }

    /// A small card above the composer for errors, with an optional action such as retry
    private func notice(_ text: String, action: String? = nil, perform: @escaping () -> Void = {}) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space4) {
            Image("ph-warning-circle-regular")
                .font(.system(size: WZ.SizeIcon.sm))
                .foregroundStyle(theme.danger)
            Text(text)
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .multilineTextAlignment(.leading)
            if let action {
                Button(action, action: perform)
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.accent)
            }
        }
        .padding(.horizontal, WZ.Space.space5)
        .padding(.vertical, WZ.Space.space4)
        .floatingGlass(in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
    }

    private var suggestionList: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space0) {
            ForEach(suggestions) { suggestion in
                Button {
                    apply(suggestion)
                } label: {
                    HStack(spacing: WZ.Space.space4) {
                        switch suggestion {
                        case .member(let member):
                            AvatarView(name: member.displayName ?? member.userId, url: member.avatarUrl, id: member.userId, size: WZ.SizeAvatar.sm)
                            Text(member.displayName ?? member.userId).font(.wizard(WZ.FontSize.md, .medium))
                            Text(member.userId).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                        case .roomMention(let label):
                            AvatarView(name: String(label.dropFirst()), url: room.avatarUrl, id: room.id, size: WZ.SizeAvatar.sm, initial: true)
                            Text(String(label.dropFirst())).font(.wizard(WZ.FontSize.md, .medium))
                            Text(String(localized: "timeline.roomMentionNotify")).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                        case .emoji(let emoji):
                            Text(emoji.u).font(.system(size: WZ.SizeIcon.lg)).frame(width: WZ.Space.space8)
                            Text(":\(emoji.s.first ?? emoji.l):").font(.wizard(WZ.FontSize.md))
                        case .custom(let image):
                            PackThumb(url: image.url).frame(width: WZ.Space.space8, height: WZ.Space.space8)
                            Text(":\(image.shortcode):").font(.wizard(WZ.FontSize.md))
                        case .room(let id, let name, let avatarUrl, let detail, _):
                            AvatarView(name: name, url: avatarUrl, id: id, size: WZ.SizeAvatar.sm, initial: true)
                            Text(name).font(.wizard(WZ.FontSize.md, .medium))
                            if let detail { Text(detail).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted) }
                        case .command(let name, let description):
                            Text("/\(name)").font(.wizard(WZ.FontSize.md, .semibold)).frame(minWidth: WZ.SizeAvatar.xl, alignment: .leading)
                            Text(LocalizedStringKey(description)).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                        case .integration(let command):
                            Text("/\(command.name)").font(.wizard(WZ.FontSize.md, .semibold)).frame(minWidth: WZ.SizeAvatar.xl, alignment: .leading)
                            Text(verbatim: L10n.format("integrations.command.description", command.description, command.integrationName))
                                .font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                        }
                        Spacer(minLength: 0)
                    }
                    .lineLimit(1)
                    .foregroundStyle(theme.textPrimary)
                    .padding(.horizontal, WZ.Space.space5)
                    .frame(minHeight: WZ.Space.space10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.vertical, WZ.Space.space2)
        .floatingGlass(in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
    }

    private func apply(_ suggestion: Suggestion) {
        switch suggestion {
        case .command(let name, _):
            draft = "/\(name) "
            return
        case .integration(let command):
            draft = "/\(command.name) "
            return
        default: break
        }
        guard let token = currentToken else { return }
        draft.removeLast(token.count)
        switch suggestion {
        case .member(let member):
            // "@name" in the text, linked to the user in the HTML
            let name = member.displayName.map { "@" + $0 } ?? member.userId
            mentions[name] = member.userId
            draft += name + " "
        case .roomMention(let label):
            draft += label + " "
        case .room(_, let name, _, _, let link):
            let label = "#" + name
            roomLinks[label] = link
            draft += label + " "
        case .emoji(let emoji):
            recentEmoji.use(emoji.u, label: Emoji.label(of: emoji.u))
            draft += emoji.u + " "
        case .custom(let image):
            recentEmoji.use(":\(image.shortcode):", label: image.shortcode, url: image.url)
            usedEmotes[image.shortcode] = image
            draft += Self.markedEmote(image.shortcode) + " "
        case .command, .integration: break
        }
    }

    private func insertEmoji(_ text: String, _ image: PackImage?) {
        if let image { usedEmotes[image.shortcode] = image }
        draft += image.map { Self.markedEmote($0.shortcode) } ?? text
    }

    /// Inserts a GIF's link at the cursor, closes the picker and brings the keyboard back
    private func insertGifLink(_ link: String) {
        insertAtCursor(link)
        pickerSearching = false
        pickerTab = nil
        focused = true
    }

    private func submit() async {
        let text = trimmed
        let reply = replyTo?.eventId
        sent += 1
        if editing == nil { ShareSender.donate(room, avatar: room.avatarUrl.flatMap { session.media?.cachedThumbnail($0) }) }
        // The keyboard stays up so you can keep typing.

        if let editing {
            self.editing = nil
            draft = ""
            // Sent as HTML too, so custom emoji and mention links survive the edit
            let html = await Self.richHtml(text, emotes: usedEmotes, mentions: mentions, client: session.client)
            let userIds = mentions.filter { text.contains($0.key) && $0.value != session.userId }.map(\.value)
            let room = RoomMention.isIn(text)
            usedEmotes = [:]
            mentions = [:]
            await timeline.edit(editing, newText: Self.withoutEmoteMarks(text), html: html,
                                mentions: Mentions(userIds: Array(Set(userIds)).sorted(), room: room ? true : nil))
            return
        }

        if !attachments.isEmpty {
            let pending = attachments
            attachments = []
            draft = ""
            replyTo = nil
            var qualities: [URL: VideoQuality] = [:]
            for attachment in pending where attachment.isVideo {
                if let info = videoInfo[attachment.id] { qualities[attachment.url] = info.quality }
            }
            videoInfo = [:]
            let prep = UploadPrep(prefs: prefs, maxUploadBytes: session.uploadLimit, videoQualities: qualities)
            await timeline.sendFiles(pending.map { OutgoingUpload(url: $0.url, preview: $0.thumbnail, id: $0.id) },
                                     caption: text.isEmpty ? nil : Self.withoutEmoteMarks(text), replyTo: reply, prep: prep,
                                     asGallery: prefs.sendAsGallery)
            return
        }

        if text.hasPrefix("/"), !text.hasPrefix("//"), runIntegrationCommand(Self.withoutEmoteMarks(text)) { return }
        draft = ""
        replyTo = nil
        if text.hasPrefix("/"), !text.hasPrefix("//"),
           let result = await SlashCommand.run(Self.withoutEmoteMarks(text), timeline: timeline, session: session, replyTo: reply) {
            switch result {
            case .unknown: await send(text, replyTo: reply)
            case .confirmLeave: confirmingLeave = true
            case .handled: break
            }
            return
        }
        await send(text.hasPrefix("//") ? String(text.dropFirst()) : text, replyTo: reply)
    }

    private func send(_ original: String, replyTo: String?) async {
        let message = prefs.emoticonsToEmoji ? Emoticons.replaceInMessage(original) : original
        let links = roomLinks.filter { message.contains($0.key) }.sorted { $0.key.count > $1.key.count }
        let text = links.reduce(message) { body, entry in
            body.replacingOccurrences(of: entry.key, with: RoomLinks.target(entry.value) ?? entry.value)
        }
        let html = await Self.richHtml(text, emotes: usedEmotes, mentions: mentions, client: session.client,
                                       roomLinks: Dictionary(links.map { (RoomLinks.target($0.value) ?? $0.value, $0.value) },
                                                             uniquingKeysWith: { first, _ in first }))
        // Always set (even empty) so legacy push rules don't fire
        let userIds = mentions.filter { text.contains($0.key) && $0.value != session.userId }.map(\.value)
        let room = RoomMention.isIn(text)
        usedEmotes = [:]
        mentions = [:]
        roomLinks = [:]
        let link = attachesLinkPreviews ? MessageText.firstTypedLink(in: text) : nil
        let linkPreview: LinkPreviewChoice? = link.map { $0 == removedLink ? .hide : .attach(.init(url: $0)) }
        removedLink = nil
        await timeline.send(Self.withoutEmoteMarks(text), html: html, replyTo: replyTo,
                            mentions: Mentions(userIds: Array(Set(userIds)).sorted(), room: room ? true : nil),
                            linkPreview: linkPreview)
    }

    /// Builds HTML only when the message has custom emoji or mentions (otherwise the core turns
    /// the Markdown into HTML); its Markdown is rendered first so formatting isn't lost.
    static func richHtml(_ text: String, emotes: [String: PackImage], mentions: [String: String],
                         client: MudrixClient?, roomLinks: [String: String] = [:]) async -> String? {
        let usedEmotes = emotes.filter { text.contains(markedEmote($0.key)) }
        let usedMentions = mentions.filter { text.contains($0.key) }
        let usedRooms = roomLinks.filter { text.contains($0.key) }
        guard !usedEmotes.isEmpty || !usedMentions.isEmpty || !usedRooms.isEmpty else { return nil }
        let markdown = (try? await client?.markdownToHtml(body: text)) ?? nil
        var html = markdown ?? text.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\n", with: "<br>")
        // Longest first, so "@Ann" doesn't match inside "@Anna"
        for (name, userId) in usedMentions.sorted(by: { $0.key.count > $1.key.count }) {
            let escaped = name.replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
            html = html.replacingOccurrences(of: escaped, with: "<a href=\"https://matrix.to/#/\(userId)\">\(escaped)</a>")
        }
        for (label, link) in usedRooms.sorted(by: { $0.key.count > $1.key.count }) {
            let escaped = label.replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
            html = html.replacingOccurrences(of: escaped, with: "<a href=\"\(link)\">\(escaped)</a>")
        }
        for (code, image) in usedEmotes {
            html = html.replacingOccurrences(
                of: markedEmote(code),
                with: "<img data-mx-emoticon height=\"32\" src=\"\(image.url)\" alt=\":\(code):\" title=\":\(code):\">")
        }
        return withoutEmoteMarks(html)
    }

    /// Loads the picked custom emoji's images for the text field, as tall as its text
    private func loadEmoteImages() async {
        guard let mediaLoader else { return }
        let height = ceil(Font.wizardUIFont(17).lineHeight)
        for (code, image) in usedEmotes where emoteImages[code] == nil {
            let source: MediaSource = .object(["url": .string(image.url)])
            guard let loaded = await mediaLoader.image(for: source, thumbnailSize: 96, animated: prefs.autoplayGifs)
            else { continue }
            emoteImages[code] = InlineEmoji.scaled(loaded, height: height, scale: displayScale)
        }
    }

    /// A message's custom emoji as pack images, by shortcode, to send again when it is edited
    static func emotes(in blocks: [RichBlock]) -> [String: PackImage] {
        var found: [String: PackImage] = [:]
        for (text, url) in blocks.emoticons {
            let code = text.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
            found[code] = PackImage(shortcode: code, url: url, emoticon: true, sticker: false)
        }
        return found
    }

    /// Picked custom emoji are prefixed with a word joiner, so shortcodes typed by hand stay text
    static let emoteMark = "\u{2060}"

    static func markedEmote(_ code: String) -> String { emoteMark + ":\(code):" }

    static func withoutEmoteMarks(_ text: String) -> String { text.replacingOccurrences(of: emoteMark, with: "") }

    private func sendSticker(_ sticker: PackImage) async {
        shrinkPicker()
        var info: [String: JSONValue] = [:]
        let source: MediaSource = .object(["url": .string(sticker.url)])
        if let data = try? await timeline.client.media(source: source),
           let image = AnimatedImage.image(from: data, animated: false) {
            info["w"] = .number(Double(image.size.width * image.scale))
            info["h"] = .number(Double(image.size.height * image.scale))
            info["size"] = .number(Double(data.count))
            let isGif = data.starts(with: [0x47, 0x49, 0x46])
            info["mimetype"] = .string(isGif ? "image/gif" : data.starts(with: [0x89, 0x50]) ? "image/png" : "image/webp")
            if let images = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(images) > 1 {
                info["is_animated"] = .bool(true)
            }
        }
        await timeline.sendSticker(url: sticker.url, body: sticker.text, info: .object(info), replyTo: replyTo?.eventId)
        replyTo = nil
        sent += 1
        if pickerTab == nil { focused = false }
    }

    private func sendGif(_ gif: GiphyGif) async {
        shrinkPicker()
        // A favourite is only its URL: it may live on the homeserver (`mxc://`) or be an ordinary link
        let data: Data?
        if gif.url.hasPrefix("mxc://") {
            let source: MediaSource = .object(["url": .string(gif.url)])
            data = try? await timeline.client.media(source: source)
        } else if let url = URL(string: gif.url), let fetched = try? await URLSession.shared.data(from: url) {
            data = fetched.0
        } else {
            data = nil
        }
        guard let data else {
            timeline.sendError = String(localized: "composer.gifSendFailed")
            return
        }
        // Favourites carry no Giphy metadata, so their size comes from the downloaded picture
        var width = gif.width
        var height = gif.height
        if width <= 0 || height <= 0, let size = UIImage(data: data)?.size, size.width > 0, size.height > 0 {
            width = Int(size.width.rounded())
            height = Int(size.height.rounded())
        }
        guard await timeline.sendGif(data, width: width, height: height, replyTo: replyTo?.eventId) else {
            timeline.sendError = String(localized: "composer.gifSendFailed")
            return
        }
        replyTo = nil
        sent += 1
        if pickerTab == nil { focused = false }
    }
}

private extension VerticalAlignment {
    /// The bottom of the composer's text row, or of the whole bubble when nothing sets it
    private enum ComposerTextRow: AlignmentID {
        static func defaultValue(in context: ViewDimensions) -> CGFloat { context[.bottom] }
    }

    static let composerTextRow = VerticalAlignment(ComposerTextRow.self)
}

/// A video from the photo library, copied as a file
private struct PickedVideo: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let ext = received.file.pathExtension
            return PickedVideo(url: try MediaMetadata.temporaryCopy(
                ofFile: received.file, filename: ComposerView.stampedName("video", ext.isEmpty ? "mov" : ext)))
        }
    }
}

struct PendingAttachment: Identifiable {
    let id = UUID()
    let url: URL
    let thumbnail: UIImage?
    let isVideo: Bool
}

extension MediaPicker.Tab: Identifiable {
    var id: Self { self }
}

struct CameraPicker: UIViewControllerRepresentable {
    enum Result {
        case photo(UIImage)
        case video(URL)
    }

    let onFinish: (Result?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFinish: onFinish) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        picker.videoQuality = .typeHigh
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onFinish: (Result?) -> Void

        init(onFinish: @escaping (Result?) -> Void) { self.onFinish = onFinish }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let url = info[.mediaURL] as? URL {
                onFinish(.video(url))
            } else if let image = info[.originalImage] as? UIImage {
                onFinish(.photo(image))
            } else {
                onFinish(nil)
            }
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { onFinish(nil) }
    }
}

private struct VoiceTime: View {
    let seconds: TimeInterval
    @Environment(\.theme) private var theme

    var body: some View {
        Text(Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)))
            .font(.wizard(WZ.FontSize.md).monospacedDigit())
            .foregroundStyle(theme.textPrimary)
    }
}

private struct VoicePreview: View {
    @ObservedObject var playback: AudioPlayback
    let recording: VoiceRecorder.Recording
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space2) {
            Button {
                playback.toggle { [url = recording.url] in url }
            } label: {
                Image(playback.isPlaying ? "ph-pause-fill" : "ph-play-fill")
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textPrimary)
                    .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(playback.isPlaying ? String(localized: "voiceMessagePlayer.pause") : String(localized: "voiceMessagePlayer.play"))
            HStack(spacing: WZ.Space.space4) {
                VoiceTime(seconds: recording.duration * (playback.progress > 0 ? playback.progress : 1))
                WaveformView(samples: recording.waveform, progress: playback.progress)
                    .frame(height: WZ.Space.space8)
            }
        }
    }
}
