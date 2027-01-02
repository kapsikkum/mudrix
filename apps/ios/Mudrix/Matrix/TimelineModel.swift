import Foundation
import UIKit
import UniformTypeIdentifiers
import MudrixCore

struct PendingUpload: Identifiable {
    let id = UUID()
    let preview: UIImage?
    let isVideo: Bool
    let filename: String
    var progress: Double?
    /// True while a video is being shrunk before it is uploaded; `progress` is then that work's
    var compressing = false
    /// Stops the file; nil once it is uploaded
    var cancel: (() -> Void)?
    /// Non-nil when uploading or sending failed and the row stays for retry or cancel
    var error: String?
    var retry: (() -> Void)?
    /// The composer attachment whose background upload this file goes out with
    var uploadId: UUID?
    /// The media this was sent as: the row stays until the message with it is in the timeline, so
    /// nothing is missing or there twice in between
    var sentKey: String?
    /// The files sent as one gallery message, which are shown as one grid while they upload
    var gallery: UUID?
}

/// What the uploads look like in the timeline: a row each, but one grid for a gallery
enum UploadItem: Identifiable {
    case single(PendingUpload)
    case gallery(UUID, [PendingUpload])

    var id: UUID {
        switch self {
        case .single(let upload): return upload.id
        case .gallery(let id, _): return id
        }
    }

    static func grouping(_ uploads: [PendingUpload]) -> [UploadItem] {
        var items: [UploadItem] = []
        for upload in uploads {
            if let id = upload.gallery, case .gallery(id, let others)? = items.last {
                items[items.count - 1] = .gallery(id, others + [upload])
            } else if let id = upload.gallery {
                items.append(.gallery(id, [upload]))
            } else {
                items.append(.single(upload))
            }
        }
        return items
    }
}

/// One file a send will post; `id` is the composer attachment whose background upload may be reused
struct OutgoingUpload {
    let url: URL
    let preview: UIImage?
    let id: UUID?
}

struct MessageMention: Hashable {
    let label: String
    let userId: String
    let isOwn: Bool
}

/// Equatable is synthesized over every stored property (and the nested types below), so `==`
/// compares everything a row can display; TimelineRow relies on that to skip unchanged rows.
struct ChatEntry: Identifiable, Equatable {
    /// A piece of a system row's text; one with a user ID is a name that opens their profile
    struct SystemSpan: Equatable {
        let text: String
        let userId: String?
    }

    /// The person a membership, profile or state change is about, for its avatar and links
    struct SystemSubject: Equatable {
        let userId: String
        let name: String
        let avatarUrl: String?
        let spans: [SystemSpan]
        var previews: [String] = []
    }

    /// The line that sums up a run of joins, leaves and profile changes, and the people in it
    struct MemberRunSummary: Equatable {
        let text: String
        let users: [MemberRef]
    }

    enum Kind: Equatable {
        case message(body: String, isEmote: Bool, isNotice: Bool)
        case image(MediaContent)
        case sticker(MediaContent)
        case video(MediaContent)
        case audio(MediaContent, isVoice: Bool, waveform: [Float])
        case file(MediaContent)
        case location(body: String, geoUri: String, description: String?)
        /// Someone sharing where they are for a while; it changes in place while it runs
        case liveLocation(LiveLocationView)
        case poll(PollContent)
        case redacted
        /// The core's reason, for the explanation and for whether trying again can help
        case undecryptable(reason: String)
        case system(String, subject: SystemSubject? = nil)
        case call(CallHistoryView)
        case dateDivider(Date)
        /// Several files in one message (MSC4274); `items` are entries of their own, to draw like single ones
        case gallery(caption: String?, items: [ChatEntry])
    }

    /// What the media and file lists show: the items of a gallery message, otherwise the entry itself
    var parts: [ChatEntry] {
        if case .gallery(_, let items) = kind { return items }
        return [self]
    }

    /// The pictures and videos of a gallery message, which share a grid
    var galleryVisual: [ChatEntry] {
        guard case .gallery(_, let items) = kind else { return [] }
        return items.filter(\.hasMedia)
    }

    /// Editing this message changes its caption, which may also be empty
    var hasEditableCaption: Bool {
        if case .gallery = kind { return true }
        return editableMedia != nil
    }

    var editableMedia: MediaContent? {
        switch kind {
        case .image(let media), .video(let media), .file(let media): return media
        case .audio(let media, let isVoice, _): return isVoice ? nil : media
        default: return nil
        }
    }

    /// The file this message carries, whatever its kind
    var attachment: MediaContent? {
        switch kind {
        case .image(let media), .sticker(let media), .video(let media), .file(let media), .audio(let media, _, _): return media
        default: return nil
        }
    }

    var editableText: String? { markedText ?? plainText }

    private var plainText: String? {
        if case .message(let body, _, _) = kind { return body }
        if case .gallery(let caption, _) = kind { return caption ?? "" }
        guard let media = editableMedia else { return nil }
        guard let caption = media.caption, !caption.trimmingCharacters(in: .whitespaces).isEmpty,
              caption != media.filename else { return "" }
        return caption
    }

    /// The text Copy and Select text act on: a message's text, or an attachment's caption
    var copyableText: String? {
        if case .message(let body, _, _) = kind { return body.isEmpty ? nil : body }
        if case .gallery(let caption, _) = kind { return caption }
        guard let caption = plainText, !caption.isEmpty else { return nil }
        return caption
    }

    enum ContentType: Hashable {
        case text, notice, emote, image, video, audio, file, location
    }

    struct MediaContent: Equatable {
        let source: MediaSource
        let body: String
        let caption: String?
        let shownCaption: String?
        let filename: String
        let mimetype: String?
        let width: CGFloat?
        let height: CGFloat?
        let size: Int?
        let duration: TimeInterval?
        let thumbnail: MediaSource?
        let isAnimated: Bool
        /// The colours to show while the picture or video loads
        let blurhash: String?

        init(_ media: MediaInfo, body: String? = nil, caption: String? = nil) {
            source = media.source
            shownCaption = media.captionMasked ?? caption ?? media.caption
            self.body = body ?? media.captionMasked ?? media.caption ?? media.filename
            self.caption = caption ?? media.caption
            filename = media.filename
            mimetype = media.mimetype
            width = media.width.map { CGFloat($0) }
            height = media.height.map { CGFloat($0) }
            size = media.size
            duration = media.durationMs.map { TimeInterval($0) / 1000 }
            thumbnail = media.thumbnailSource
            isAnimated = media.isAnimated || media.mimetype == "image/gif"
            blurhash = media.blurhash
        }
    }

    struct PollContent: Equatable {
        struct Answer: Identifiable, Equatable {
            let id: String
            let text: String
            let votes: Int
            let votedByMe: Bool
        }
        let question: String
        let answers: [Answer]
        let maxSelections: Int
        let isDisclosed: Bool
        let hasEnded: Bool
        let totalVotes: Int
    }

    struct ReactionGroup: Identifiable, Equatable {
        var id: String { key }
        let key: String
        let count: Int
        let reactedByMe: Bool
        let senders: [String]
    }

    struct ReplyQuote: Equatable {
        enum MediaKind { case image, sticker, video, audio, file }

        let eventId: String
        let senderName: String
        let text: String
        var sender = ""
        /// What the name colour comes from: a persona's id, or the sender
        var colorId = ""
        /// The replied-to picture, sticker, video, audio or file, for the quote's thumbnail and text
        var media: MediaContent?
        var mediaKind: MediaKind?
        var spoiler = false
        var undecryptable = false
        /// The custom emoji in `text`: each ":shortcode:" with its image
        var emotes: [String: String] = [:]
    }

    let id: String
    let kind: Kind
    let sender: String
    let senderName: String
    let senderAvatarUrl: String?
    let isOwn: Bool
    let timestamp: Date
    let isSending: Bool
    let isEdited: Bool
    var itemKey: String?
    var eventId: String?
    var contentType: ContentType?
    var reactions: [ReactionGroup] = []
    var readBy: [String] = []
    var readAt: [String: Date] = [:]
    var sendFailed = false
    var replyTo: ReplyQuote?
    /// Sent with "Forward"
    var isForwarded = false
    var isEditable = false
    var allowsActions: Bool {
        switch kind {
        case .redacted, .undecryptable: false
        default: true
        }
    }
    private var isLiveLocation: Bool {
        if case .liveLocation = kind { return true }
        return false
    }
    // A live location is a state event: replies to those can't be sent, and a copy of one would say nothing
    var canBeRepliedTo: Bool { eventId != nil && allowsActions && !isLiveLocation }
    var canBeForwarded: Bool { eventId != nil && allowsActions && !isLiveLocation }
    var isGrouped = false
    /// The account's own name when the message shows a per-message profile's (MSC4144)
    var personaAccountName: String?
    var personaId: String?
    /// Messages from one sender with another persona don't group
    var personaKey: String?
    var colorId: String { personaId ?? sender }
    /// The text with its spoilers masked, when it has some
    var masked: String?
    /// Markdown with `||` around its spoilers, to edit
    var markedText: String?
    var mentions: [MessageMention] = []
    var rich: [RichBlock]?
    var mediaSpoiler: String?
    var galleryItems: [ChatEntry] = []
    var thread: ThreadSummaryView?
    /// The first message of the thread this one is a reply in
    var threadRoot: String?
    /// Previews the sender attached (MSC4095); empty when they removed them, nil when there are none
    var linkPreviews: [UrlPreview]?
    /// The encryption warning the core found on this message; nil when it is fine or the room is not encrypted
    var shield: ShieldView?
    /// The first entry's id of the run of member events this one is folded into
    var memberGroup: String?
    /// On a run's first entry: the line that sums the run up
    var memberSummary: MemberRunSummary?

    var summary: String {
        switch kind {
        case .message(let body, _, _): return masked ?? body
        case .image(let media): return media.shownCaption ?? String(localized: "timeline.summary.image")
        case .sticker(let media): return media.body
        case .video: return String(localized: "timeline.summary.video")
        case .audio(_, let isVoice, _): return isVoice ? String(localized: "room.preview.voice") : String(localized: "timeline.audioFile")
        case .file(let media): return media.filename
        case .location: return String(localized: "timeline.locationShared")
        case .liveLocation: return String(localized: "timeline.liveLocation.title")
        case .poll(let poll): return poll.question
        case .gallery(let caption, _): return masked ?? caption ?? String(localized: "timeline.summary.image")
        default: return ""
        }
    }

    /// Adds read receipts (yours aren't shown), newest first
    mutating func addReceipts(_ receipts: [ReadReceiptView], ownUserId: String) {
        var readAt: [String: Date] = [:]
        let others = receipts.filter { $0.userId != ownUserId }
        for receipt in others {
            if let ts = receipt.timestamp { readAt[receipt.userId] = Date(timeIntervalSince1970: TimeInterval(ts) / 1000) }
        }
        mergeReceipts(readBy: others.map(\.userId), readAt: readAt)
    }

    mutating func mergeReceipts(readBy users: [String], readAt dates: [String: Date]) {
        readAt.merge(dates) { a, b in max(a, b) }
        readBy = Array(Set(readBy + users))
            .sorted { (readAt[$0] ?? .distantPast) > (readAt[$1] ?? .distantPast) }
    }

    func shows(_ eventId: String) -> Bool {
        self.eventId == eventId || galleryItems.contains { $0.eventId == eventId }
    }

    var isContent: Bool {
        switch kind {
        case .system, .call, .dateDivider: return false
        default: return true
        }
    }

    /// Whether this message carries a picture or a video, which "Hide media" can cover (the web's `hasMedia`)
    var hasMedia: Bool {
        switch kind {
        case .image, .video: return true
        case .gallery: return !galleryVisual.isEmpty
        default: return false
        }
    }

    /// The event ids "Hide media" covers: those of all pictures sent in a row, else this message's
    var mediaEventIds: [String] {
        let group = galleryItems.count >= 2 ? galleryItems : [self]
        return group.compactMap(\.eventId)
    }
}

@MainActor
final class TimelineModel: ObservableObject {
    @Published private(set) var entries: [ChatEntry] = []
    /// The membership and state changes behind the timeline, for the audit log (Settings > Audit log)
    @Published private(set) var auditChanges: [AuditLog.Change] = []
    @Published private(set) var isPaginating = false
    @Published private(set) var reachedStart = false
    @Published private(set) var typingNames: [String] = []
    @Published private(set) var typingIds: [String] = []
    /// Who shares where they are in the room now, oldest first
    @Published private(set) var liveLocations: [LiveLocationView] = []
    @Published var sendError: String?
    /// The error behind the last failed send, for callers that retry or give up themselves
    private(set) var sendFailure: Error?
    /// The last page of older messages failed or timed out; the composer offers a retry
    @Published var loadFailed = false
    /// Where the very first load stands, so a slow, empty or failed open says so on screen instead
    /// of leaving placeholder rows up with no way to retry
    @Published private(set) var initialLoad: InitialTimelineLoad = .loading
    @Published private(set) var unreadStart: UnreadStart?
    @Published private(set) var pinnedIds: Set<String> = []
    /// False while it shows the messages around the read marker instead of the latest ones
    @Published private(set) var isLive = true
    /// The first unread entry to open at, from the first update of a timeline opened at unread
    @Published private(set) var openAt: String?
    /// Full-screen pages opened from its messages (pictures, files) that are over the chat now
    @Published var pagesOver = 0
    @Published private(set) var uploads: [PendingUpload] = []

    let client: MudrixClient
    let roomId: String
    private let kind: TimelineKind
    private let onlyTypes: Set<ChatEntry.ContentType>?
    private var timeline: RoomTimeline?
    private var opening: Task<Void, Never>?
    private var items: [TimelineEntry] = []
    private var converted: [ChatEntry?] = []
    private var subscriptions: [Subscription] = []
    private var requestedReplies: Set<String> = []
    private var isTyping = false
    private var ownUserId: String { client.userId ?? "" }
    /// Where pictures being sent are kept, so their messages don't download them again
    weak var media: MediaLoader?

    /// Background uploads of composer attachments, by attachment id (see `ComposerUploads`)
    private let preuploads = ComposerUploads()
    private let uploadCancels = UploadCancels()
    private var preuploadTasks: [UUID: Task<Void, Never>] = [:]
    private var preuploadSources: [UUID: JSONValue] = [:]
    /// What each composer attachment's background upload is doing, for the tray
    @Published private(set) var preuploadStates: [UUID: UploadState] = [:]

    private static let groupingInterval: TimeInterval = 5 * 60

    /// Whether images sent together are shown as one gallery (the "Group images" setting)
    var groupImages = true {
        didSet { if groupImages != oldValue { displayChanged() } }
    }

    /// Whether join, leave, kick and ban notices are shown (the "Hide joins and leaves" setting)
    var hideMembershipEvents = false {
        didSet { if hideMembershipEvents != oldValue { displayChanged() } }
    }

    /// Whether display name and picture changes are shown (the "Hide profile changes" setting)
    var hideProfileEvents = true {
        didSet { if hideProfileEvents != oldValue { displayChanged() } }
    }

    /// Whether other state changes are shown, so their source can be read (developer mode)
    var showStateEvents = false {
        didSet { if showStateEvents != oldValue { displayChanged() } }
    }

    /// A chat screen's timeline: the core groups images, leaves hidden events out and marks messages that continue
    /// the one above, as on every platform
    private let laidOutByCore: Bool

    init(client: MudrixClient, roomId: String, threadRoot: String? = nil, pinnedOnly: Bool = false,
         onlyTypes: Set<ChatEntry.ContentType>? = nil, opensAtUnread: Bool = false,
         laidOutByCore: Bool = false) {
        self.client = client
        self.roomId = roomId
        self.kind = threadRoot.map { .thread(.init(rootEventId: $0)) }
            ?? (pinnedOnly ? .pinned : opensAtUnread ? .unread : .main)
        self.onlyTypes = onlyTypes
        self.laidOutByCore = laidOutByCore
    }

    /// What the core is told the chat shows
    private var display: TimelineDisplay {
        TimelineDisplay(groupImages: groupImages, showJoinLeave: !hideMembershipEvents,
                        showProfileChanges: !hideProfileEvents, showStateEvents: showStateEvents)
    }

    private func displayChanged() {
        apply([])
        guard laidOutByCore, let timeline else { return }
        let display = self.display
        Task { try? await timeline.setDisplay(display: display) }
    }

    deinit {
        subscriptions.forEach { $0.cancel() }
        slowNotice?.cancel()
        initialSlowTask?.cancel()
    }

    func start() async {
        guard timeline == nil else { return }
        // Its own task: leaving the chat must not stop the opening a message is waiting for
        let opening = self.opening ?? Task { await open() }
        self.opening = opening
        await opening.value
    }

    /// Tries the first load again after it failed. While a load is still running (slow included)
    /// there is nothing to retry, and the running attempt is left to deliver on its own
    func retryInitialLoad() async {
        guard timeline == nil, let retrying = InitialTimelineLoad.retrying(current: initialLoad) else { return }
        initialLoad = retrying
        await start()
    }

    /// Stops the timers and background uploads that would otherwise keep working on a chat the
    /// person has left. The opening itself is deliberately not cancelled (see `start`), but no
    /// retry or timeout notice fires in the background any more
    func stopBackgroundRetries() {
        slowNotice?.cancel()
        slowNotice = nil
        initialSlowTask?.cancel()
        initialSlowTask = nil
        cancelPreuploads()
    }

    /// The timeline to send with. A message written while the chat is still loading waits for it.
    private func opened() async -> RoomTimeline? {
        await start()
        return timeline
    }

    private func open() async {
        defer { opening = nil }
        // From the first attempt, not from the timeline handle: an open that hangs before the
        // handle exists must still turn slow, and eventually say it failed, on screen
        armInitialSlowNotice()
        await AppServices.notifier.catchUp(client, roomId: roomId)
        // Beside the opening, not before it: only the message menu needs them
        Task { await loadPinned() }
        do {
            let timeline = kind == .main
                ? try await client.timeline(roomId: roomId)
                : try await client.timelineOf(roomId: roomId, kind: kind)
            self.timeline = timeline
            // Before watching, so the first rows already come laid out
            if laidOutByCore { try? await timeline.setDisplay(display: display) }
            if kind == .unread {
                unreadStart = try? await timeline.unreadStart()
                if AppServices.notifier.opensAtMessage(roomId) { try? await timeline.goLive() }
                subscriptions.append(timeline.watchShown { [weak self] update in
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        if update.live != self.isLive {
                            self.isLive = update.live
                            self.reachedStart = false
                        }
                        if let openAt = update.openAt { self.openAt = openAt }
                        self.apply(update.diffs)
                    }
                })
            } else {
                subscriptions.append(timeline.watch { [weak self] diffs in
                    MainActor.assumeIsolated { self?.apply(diffs) }
                })
            }
            if kind == .main || kind == .unread {
                subscriptions.append(timeline.watchTyping { [weak self] users in
                    MainActor.assumeIsolated {
                        self?.typingNames = users.map { $0.displayName ?? Self.localpart($0.userId) }
                        self?.typingIds = users.map(\.userId)
                    }
                })
                subscriptions.append(timeline.watchLiveLocations { [weak self] shares in
                    MainActor.assumeIsolated { self?.liveLocations = shares }
                })
            }
        } catch {
            initialSlowTask?.cancel()
            initialSlowTask = nil
            let message = readableError(error)
            initialLoad = .failed(message)
            sendError = message
            sendFailure = error
        }
    }

    /// Shows the latest messages instead of the ones around the read marker
    func goLive() async {
        try? await timeline?.goLive()
        for _ in 0..<40 where !isLive {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    func showUnread() async -> ChatEntry? {
        guard let eventId = try? await timeline?.showUnread() else { return nil }
        for _ in 0..<40 {
            if let entry = entry(eventId: eventId) { return entry }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return nil
    }

    func entry(eventId: String) -> ChatEntry? {
        entries.first { $0.shows(eventId) }
    }

    /// Loads newer messages while opened at the first unread one; true once it shows the latest
    func paginateForwards() async -> Bool {
        guard !isLive, let timeline else { return true }
        return (try? await timeline.paginateForward(events: 30)) ?? false
    }

    func loadPinned() async {
        pinnedIds = Set((try? await client.roomDetails(roomId: roomId))?.pinnedEventIds ?? [])
    }

    func togglePin(_ entry: ChatEntry) async {
        guard let timeline, let eventId = entry.eventId else { return }
        if pinnedIds.contains(eventId) {
            await report { try await timeline.unpin(eventId: eventId) }
            pinnedIds.remove(eventId)
        } else {
            await report { try await timeline.pin(eventId: eventId) }
            pinnedIds.insert(eventId)
        }
    }

    func reportMessage(_ entry: ChatEntry, reason: String?) async -> Bool {
        guard let eventId = entry.eventId else { return false }
        do {
            try await client.reportEvent(roomId: roomId, eventId: eventId, reason: reason)
            return true
        } catch {
            sendError = readableError(error)
            return false
        }
    }

    func source(of entry: ChatEntry) async -> String? {
        guard let eventId = entry.eventId,
              let source = try? await client.eventSource(roomId: roomId, eventId: eventId) else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(source.decrypted ?? source.original) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    func retry(_ entry: ChatEntry) async {
        guard let timeline, let itemKey = entry.itemKey else { return }
        await report { try await timeline.retrySend(itemKey: itemKey) }
    }

    func retrySending() {
        for entry in entries where entry.sendFailed {
            Task { await retry(entry) }
        }
    }

    /// Whether a message quoted in this thread is in the room instead; if not, the thread loads up to it
    func isOutsideThread(eventId: String) async -> Bool {
        guard entry(eventId: eventId) == nil,
              let inThread = try? await timeline?.showInThread(eventId: eventId) else { return false }
        if inThread {
            for _ in 0..<40 where entry(eventId: eventId) == nil {
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
        return !inThread
    }

    func loadUntil(eventId: String, maxPages: Int = 15) async -> Bool {
        for _ in 0..<maxPages {
            if entries.contains(where: { $0.eventId == eventId || $0.galleryItems.contains { $0.eventId == eventId } }) {
                return true
            }
            guard !reachedStart else { return false }
            await paginateBackwards(manual: true)
            try? await Task.sleep(for: .milliseconds(50))
        }
        return entries.contains { $0.eventId == eventId }
    }

    /// Loads the message, however old: further back than a few pages, only the part of the room around it
    func show(eventId: String) async -> Bool {
        guard kind == .unread else { return await loadUntil(eventId: eventId) }
        if await loadUntil(eventId: eventId, maxPages: 3) { return true }
        guard let shown = try? await timeline?.showEvent(eventId: eventId), shown else { return false }
        for _ in 0..<40 where entry(eventId: eventId) == nil {
            try? await Task.sleep(for: .milliseconds(50))
        }
        return entry(eventId: eventId) != nil
    }

    private var unreadable = UnreadableHistory()
    /// Older history stopped loading by itself because it is all messages this device cannot read
    @Published private(set) var historyPaused = false

    private var slowNotice: Task<Void, Never>?
    private var initialSlowTask: Task<Void, Never>?

    /// How long the first load may take before the chat says it is slow (still trying, not failed).
    /// Encrypted rooms can legitimately need several seconds to decrypt their first messages
    private let initialSlowAfter: Duration = .seconds(8)

    /// The first load is still under way after `initialSlowAfter` with nothing delivered: say so,
    /// so slow progress is not mistaken for an empty room or a stall. Delivering messages, reaching
    /// the start of history or failing cancels the wait
    private func armInitialSlowNotice() {
        initialSlowTask?.cancel()
        let threshold = initialSlowAfter
        initialSlowTask = Task { [weak self] in
            try? await Task.sleep(for: threshold)
            guard !Task.isCancelled, let self else { return }
            initialLoad = InitialTimelineLoad.slowIfStillWaiting(current: initialLoad, hasItems: !items.isEmpty,
                                                                 reachedStart: reachedStart)
        }
    }

    /// A page that takes longer than 25 seconds shows a retry instead of loading forever. The call
    /// itself can't be cancelled, so it still delivers its messages, and that takes the notice away
    private func armSlowNotice() {
        if loadFailed { loadFailed = false }
        slowNotice?.cancel()
        slowNotice = Task { [weak self] in
            try? await Task.sleep(for: .seconds(25))
            if !Task.isCancelled { self?.loadFailed = true }
        }
    }

    /// Loads a page of older messages; `manual` loads even while paused (the person asked for it)
    func paginateBackwards(manual: Bool = false) async {
        guard let timeline, !reachedStart else { return }
        if isPaginating {
            if loadFailed && manual { armSlowNotice() }
            return
        }
        if historyPaused && !manual { return }
        isPaginating = true
        defer { isPaginating = false }
        let known = Set(entries.map(\.id))
        armSlowNotice()
        let result = try? await timeline.paginateBack(events: 30)
        slowNotice?.cancel()
        guard let result else {
            // Leaving the room cancels pagination, which is not a failure
            if !Task.isCancelled { loadFailed = true }
            return
        }
        reachedStart = result
        loadFailed = false
        // Entries arrive through the timeline subscription, a moment after the page is loaded
        try? await Task.sleep(for: .milliseconds(150))
        let added = entries.filter { !known.contains($0.id) && $0.isContent }
        unreadable.record(added: added.count, unreadable: added.filter { if case .undecryptable = $0.kind { true } else { false } }.count)
        historyPaused = unreadable.paused
    }

    /// Whether the message went; false also when there was nothing to send or the room would not open
    @discardableResult
    func send(_ text: String, html: String? = nil, emote: Bool = false, replyTo: String? = nil, mentions: Mentions? = nil,
              linkPreview: LinkPreviewChoice? = nil) async -> Bool {
        sendFailure = nil
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let timeline = await opened() else { return false }
        return await report {
            try await timeline.sendMessage(kind: emote ? .emote : .text, body: trimmed, html: html, replyTo: replyTo, mentions: mentions,
                                           linkPreview: linkPreview)
        }
    }

    func sendNotice(_ text: String, replyTo: String? = nil) async {
        guard let timeline = await opened() else { return }
        await report { try await timeline.sendMessage(kind: .notice, body: text, replyTo: replyTo) }
    }

    /// `html` carries what the plain text can't (custom emoji, mention links); without it the core formats the Markdown
    func edit(_ entry: ChatEntry, newText: String, html: String? = nil, mentions: Mentions? = nil) async {
        guard let timeline, let itemKey = entry.itemKey else { return }
        if entry.hasEditableCaption {
            await report { try await timeline.editCaption(itemKey: itemKey, caption: newText, html: html, mentions: mentions) }
        } else {
            await report { try await timeline.editText(itemKey: itemKey, body: newText, html: html, mentions: mentions) }
        }
    }

    func redact(_ entry: ChatEntry) async {
        guard let timeline, let itemKey = entry.itemKey else { return }
        await report { try await timeline.redact(itemKey: itemKey) }
    }

    /// On a gallery, taking a reaction back takes it off every picture you gave it to; adding one reacts to the first
    func toggleReaction(_ key: String, on entry: ChatEntry) async {
        guard let timeline else { return }
        if !entry.galleryItems.isEmpty {
            let itemKeys = entry.galleryItems.compactMap(\.itemKey)
            await report { try await timeline.toggleGroupReaction(itemKeys: itemKeys, key: key) }
            return
        }
        guard let itemKey = entry.itemKey else { return }
        await report { try await timeline.toggleReaction(itemKey: itemKey, key: key) }
    }

    /// Whether the file was sent; a file that cannot be prepared or uploaded reports false
    @discardableResult
    func sendFile(at url: URL, caption: String? = nil, replyTo: String? = nil, spoiler: Bool = false,
                  prep: UploadPrep? = nil) async -> Bool {
        await sendFiles([(url, nil)], caption: caption, replyTo: replyTo, spoiler: spoiler, prep: prep)
    }

    // MARK: Uploading before sending

    /// Uploads an attachment in the background as soon as its bytes are final, so sending only waits
    /// for what is left (the web's `attachmentUploads.ts`, Android's `TimelineModel.preupload`)
    func preupload(_ id: UUID, at url: URL) {
        guard timeline != nil else { return }
        let token = preuploads.start(id)
        preuploadTasks.removeValue(forKey: id)?.cancel()
        preuploadSources.removeValue(forKey: id)
        preuploadStates = preuploads.snapshot()
        preuploadTasks[id] = Task { [weak self] in
            guard let self else { return }
            await self.runPreupload(id, url: url, token: token)
        }
    }

    /// Starts a failed background upload again; nothing happens when it never failed or is still running
    func retryPreupload(_ id: UUID, at url: URL) {
        guard timeline != nil, let token = preuploads.retry(id) else { return }
        preuploadTasks.removeValue(forKey: id)?.cancel()
        preuploadStates = preuploads.snapshot()
        preuploadTasks[id] = Task { [weak self] in
            guard let self else { return }
            await self.runPreupload(id, url: url, token: token)
        }
    }

    /// Stops and forgets an attachment's background upload (it was removed, sent, or the room changed)
    func cancelPreupload(_ id: UUID) {
        preuploadTasks.removeValue(forKey: id)?.cancel()
        if let token = preuploadRpcTokens.removeValue(forKey: id), let timeline {
            Task { _ = try? await timeline.cancelUpload(token: token) }
        }
        preuploadSources.removeValue(forKey: id)
        preuploads.forget(id)
        preuploadStates = preuploads.snapshot()
    }

    /// Stops every background upload, for when the composer goes away
    func cancelPreuploads() {
        for id in Array(preuploadTasks.keys) { cancelPreupload(id) }
    }

    private struct FailedUpload {
        let url: URL
        let preview: UIImage?
        let preuploadId: UUID?
        let caption: String?
        let replyTo: String?
        let spoiler: Bool
        let prep: UploadPrep?
        let extraContent: JSONValue?
        var ready: UploadedFile?
    }

    private var failedUploads: [UUID: FailedUpload] = [:]
    private var preuploadRpcTokens: [UUID: String] = [:]
    private var uploadRpcTokens: [UUID: String] = [:]

    private func keepFailedUpload(_ id: UUID, _ failed: FailedUpload, message: String) {
        failedUploads[id] = failed
        if let index = uploads.firstIndex(where: { $0.id == id }) {
            uploads[index].error = message
            uploads[index].progress = nil
            uploads[index].compressing = false
            uploads[index].sentKey = nil
            uploads[index].cancel = { [weak self] in self?.cancelUpload(id) }
            uploads[index].retry = { [weak self] in self?.retryUpload(id) }
        }
        sendError = message
    }

    /// Retries a failed file upload row using the saved file, caption, reply target, and prep options
    private func retryUpload(_ id: UUID) {
        guard let failed = failedUploads.removeValue(forKey: id),
              let index = uploads.firstIndex(where: { $0.id == id }) else { return }
        uploads[index].error = nil
        uploads[index].retry = nil
        uploads[index].progress = nil
        uploads[index].cancel = { [weak self] in self?.cancelUpload(id) }
        Task { [weak self] in
            guard let self else { return }
            guard let timeline = await self.opened() else {
                self.keepFailedUpload(id, failed, message: String(localized: "timeline.sendFailedGeneric"))
                return
            }
            defer { self.uploadCancels.forget(id) }
            do {
                let ready: UploadedFile?
                if let existing = failed.ready {
                    ready = existing
                } else {
                    ready = try await self.uploadCancels.run(id) {
                        try await self.uploaded(failed.url, as: id, in: timeline, prep: failed.prep, preuploadId: failed.preuploadId)
                    }
                }
                guard let ready else {
                    self.keepFailedUpload(id, failed, message: self.sendError ?? String(localized: "timeline.sendFailedGeneric"))
                    return
                }
                var payload = ready
                payload.caption = failed.caption
                payload.replyTo = failed.replyTo
                payload.spoiler = failed.spoiler
                payload.extraContent = failed.extraContent
                if let i = self.uploads.firstIndex(where: { $0.id == id }) {
                    self.uploads[i].sentKey = MediaLoader.key(ready.source)
                    self.uploads[i].cancel = nil
                }
                let sent = await self.report { try await timeline.sendUploaded(file: payload) }
                if sent {
                    self.finishUploads([id])
                } else {
                    var saved = failed
                    saved.ready = ready
                    self.keepFailedUpload(id, saved, message: self.sendError ?? String(localized: "timeline.sendFailedGeneric"))
                }
            } catch is CancellationError {
                self.uploads.removeAll { $0.id == id }
            } catch {
                self.keepFailedUpload(id, failed, message: readableError(error))
            }
        }
    }

    private func runPreupload(_ id: UUID, url: URL, token: Int) async {
        guard let timeline else { return }
        let rpcToken = "pre-\(id.uuidString)-\(token)"
        preuploadRpcTokens[id] = rpcToken
        defer {
            if preuploads.isCurrent(id, token: token) { preuploadRpcTokens.removeValue(forKey: id) }
        }
        do {
            let mimetype = Self.mimetype(of: url)
            let data = try await Task.detached(priority: .userInitiated) {
                try Data(contentsOf: url)
            }.value
            let source = try await timeline.uploadFile(data: data, mimetype: mimetype, cancelToken: rpcToken) { [weak self] progress in
                guard progress.total > 0 else { return }
                let fraction = Double(progress.current) / Double(progress.total)
                Task { @MainActor in
                    guard let self, self.preuploads.isCurrent(id, token: token) else { return }
                    self.preuploads.progress(id, token: token, fraction: fraction)
                    self.preuploadStates = self.preuploads.snapshot()
                    // Already sent from the composer: its row in the chat goes on from here
                    if let index = self.uploads.firstIndex(where: { $0.uploadId == id }) {
                        self.uploads[index].progress = self.preuploads.sentSoFar(id)
                    }
                }
            }
            guard preuploads.isCurrent(id, token: token) else { return }
            preuploadSources[id] = source
            preuploads.finish(id, token: token)
        } catch {
            preuploads.fail(id, token: token)
        }
        preuploadStates = preuploads.snapshot()
    }

    /// Waits for an attachment's background upload, if any; nil when there is nothing to send as it is
    private func awaitPreupload(_ id: UUID) async -> JSONValue? {
        if let task = preuploadTasks[id] { await task.value }
        let source = preuploadSources[id]
        cancelPreupload(id)
        return source
    }

    static func mimetype(of url: URL) -> String {
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        return type.preferredMIMEType ?? "application/octet-stream"
    }

    /// The caption and reply go with the first file; with `prep`, photos are cleaned and shrunk and
    /// big videos re-encoded first, as the settings say
    @discardableResult
    func sendFiles(_ files: [(url: URL, preview: UIImage?)], caption: String? = nil, replyTo: String? = nil,
                   spoiler: Bool = false, prep: UploadPrep? = nil) async -> Bool {
        await sendFiles(files.map { OutgoingUpload(url: $0.url, preview: $0.preview, id: nil) },
                        caption: caption, replyTo: replyTo, spoiler: spoiler, prep: prep)
    }

    /// Sends files that may already be uploading in the background: those are waited for and reused.
    /// Whether every file went: a file that failed to prepare, upload or send reports false for the lot
    @discardableResult
    func sendFiles(_ files: [OutgoingUpload], caption: String? = nil, replyTo: String? = nil,
                   spoiler: Bool = false, prep: UploadPrep? = nil, asGallery: Bool = false) async -> Bool {
        sendFailure = nil
        // Two or more pictures sent together are tagged so every client of ours shows them as one set
        let mimeTypes = files.map { Self.mimetype(of: $0.url) }
        let tags = GalleryTags.plan(mimeTypes: mimeTypes, id: UUID().uuidString.lowercased())
        let galleries = asGallery ? GalleryTags.batches(mimeTypes: mimeTypes) : []
        var pending = files.map { file in
            let type = UTType(filenameExtension: file.url.pathExtension) ?? .data
            var item = PendingUpload(preview: file.preview ?? (type.conforms(to: .image) ? UIImage(contentsOfFile: file.url.path) : nil),
                                     isVideo: type.conforms(to: .movie), filename: file.url.lastPathComponent)
            item.progress = preuploads.sentSoFar(file.id)
            item.uploadId = file.id
            let id = item.id
            item.cancel = { [weak self] in self?.cancelUpload(id) }
            return item
        }
        for batch in galleries {
            let id = UUID()
            for index in batch { pending[index].gallery = id }
        }
        uploads.append(contentsOf: pending)
        guard let timeline = await opened() else {
            finishUploads(pending.map(\.id))
            return false
        }
        var sent = true
        // The caption and reply go with the first message that is sent, so stopping one file doesn't lose them
        var isFirst = true
        for batch in galleries {
            var ready: [(index: Int, file: UploadedFile)] = []
            for index in batch {
                let failed = FailedUpload(
                    url: files[index].url,
                    preview: files[index].preview,
                    preuploadId: files[index].id,
                    caption: isFirst ? caption : nil,
                    replyTo: isFirst ? replyTo : nil,
                    spoiler: spoiler,
                    prep: prep,
                    extraContent: nil,
                    ready: nil
                )
                let uploaded = await upload(files[index].url, as: pending[index].id, prep: prep, preuploadId: files[index].id, failed: failed) { file in
                    var file = file
                    file.spoiler = spoiler
                    ready.append((index, file))
                    return true
                }
                if !uploaded { sent = false }
            }
            let text = isFirst ? caption : nil
            let reply = isFirst ? replyTo : nil
            if !ready.isEmpty { isFirst = false }
            // A file that failed or was stopped is left out; what remains is still sent together
            if ready.count == 1 {
                var file = ready[0].file
                file.caption = text
                file.replyTo = reply
                let ok = await report({ try await timeline.sendUploaded(file: file) })
                if !ok {
                    sent = false
                    let idx = ready[0].index
                    keepFailedUpload(
                        pending[idx].id,
                        FailedUpload(url: files[idx].url, preview: files[idx].preview, preuploadId: files[idx].id,
                                     caption: text, replyTo: reply, spoiler: spoiler, prep: prep, extraContent: nil, ready: file),
                        message: sendError ?? String(localized: "timeline.sendFailedGeneric")
                    )
                }
            } else if !ready.isEmpty {
                let gallery = GalleryFiles(items: ready.map(\.file), caption: text, replyTo: reply)
                let ok = await report({ try await timeline.sendGallery(gallery: gallery) })
                if !ok {
                    sent = false
                    let message = sendError ?? String(localized: "timeline.sendFailedGeneric")
                    for (pos, entry) in ready.enumerated() {
                        let idx = entry.index
                        keepFailedUpload(
                            pending[idx].id,
                            FailedUpload(url: files[idx].url, preview: files[idx].preview, preuploadId: files[idx].id,
                                         caption: pos == 0 ? text : nil, replyTo: pos == 0 ? reply : nil,
                                         spoiler: spoiler, prep: prep, extraContent: nil, ready: entry.file),
                            message: message
                        )
                    }
                }
            } else {
                sent = false
            }
            finishUploads(batch.map { pending[$0].id })
        }
        let inGallery = Set(galleries.joined())
        for (index, (file, item)) in zip(files, pending).enumerated() where !inGallery.contains(index) {
            let tag = galleries.isEmpty && tags.indices.contains(index) ? tags[index] : nil
            let text = isFirst ? caption : nil
            let reply = isFirst ? replyTo : nil
            let extra = tag.map { GalleryTags.content($0) }
            let failed = FailedUpload(
                url: file.url,
                preview: file.preview,
                preuploadId: file.id,
                caption: text,
                replyTo: reply,
                spoiler: spoiler,
                prep: prep,
                extraContent: extra,
                ready: nil
            )
            let uploaded = await upload(file.url, as: item.id, prep: prep, preuploadId: file.id, failed: failed) { uploaded in
                var uploaded = uploaded
                uploaded.caption = text
                uploaded.replyTo = reply
                uploaded.spoiler = spoiler
                uploaded.extraContent = extra
                isFirst = false
                let ok = await self.report { try await timeline.sendUploaded(file: uploaded) }
                if !ok {
                    var saved = failed
                    saved.ready = uploaded
                    self.keepFailedUpload(item.id, saved, message: self.sendError ?? String(localized: "timeline.sendFailedGeneric"))
                }
                return ok
            }
            if !uploaded { sent = false }
            finishUploads([item.id])
        }
        return sent
    }

    /// Takes away the rows of files that were sent, once their message shows; failed rows stay for retry
    private func finishUploads(_ ids: [UUID]) {
        uploads.removeAll { ids.contains($0.id) && $0.sentKey == nil && $0.error == nil }
        dropShownUploads()
        guard uploads.contains(where: { ids.contains($0.id) && $0.error == nil }) else { return }
        // Whatever the timeline does, a row never outstays its upload for long
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            self?.uploads.removeAll { ids.contains($0.id) && $0.error == nil }
        }
    }

    /// Removes the upload rows whose message has arrived in the timeline
    private func dropShownUploads() {
        guard uploads.contains(where: { $0.sentKey != nil }) else { return }
        let shown = Set(converted.flatMap { $0?.parts ?? [] }.compactMap { $0.attachment.map { MediaLoader.key($0.source) } })
        guard uploads.contains(where: { $0.sentKey.map(shown.contains) == true }) else { return }
        uploads.removeAll { $0.sentKey.map(shown.contains) == true }
    }

    /// Stops a file on its way, also one still waiting for its turn; it is not sent
    private func cancelUpload(_ id: UUID) {
        guard let index = uploads.firstIndex(where: { $0.id == id && $0.cancel != nil }) else { return }
        let upload = uploads.remove(at: index)
        failedUploads.removeValue(forKey: id)
        if let token = uploadRpcTokens.removeValue(forKey: id), let timeline {
            Task { _ = try? await timeline.cancelUpload(token: token) }
        }
        uploadCancels.cancel(id)
        if let uploadId = upload.uploadId { cancelPreupload(uploadId) }
    }

    /// Whether the file was uploaded and its send went through
    @discardableResult
    private func upload(_ original: URL, as id: UUID, prep: UploadPrep?, preuploadId: UUID? = nil,
                        failed: FailedUpload, send: (UploadedFile) async -> Bool) async -> Bool {
        guard let timeline else { return false }
        // The attachment's background upload is done with once this file is sent, or dropped
        defer {
            if let preuploadId { cancelPreupload(preuploadId) }
            uploadCancels.forget(id)
        }
        do {
            let ready = try await uploadCancels.run(id) {
                try await self.uploaded(original, as: id, in: timeline, prep: prep, preuploadId: preuploadId)
            }
            guard let ready else {
                keepFailedUpload(id, failed, message: sendError ?? String(localized: "timeline.sendFailedGeneric"))
                return false
            }
            if let index = uploads.firstIndex(where: { $0.id == id }) {
                uploads[index].sentKey = MediaLoader.key(ready.source)
                uploads[index].cancel = nil
            }
            return await send(ready)
        } catch is CancellationError {
            // Stopped: nothing to send and nothing to show
            sendFailure = CancellationError()
            return false
        } catch {
            let ok = await report { throw error }
            keepFailedUpload(id, failed, message: readableError(error))
            return ok
        }
    }

    /// Prepares and uploads one file, or takes what its background upload already did. Nil when it could not
    /// be prepared (the reason is in sendError).
    private func uploaded(_ original: URL, as id: UUID, in timeline: RoomTimeline, prep: UploadPrep?,
                          preuploadId: UUID?) async throws -> UploadedFile? {
        var url = original
        if let prep {
            guard let prepared = await prepare(original, id: id, prep: prep) else { return nil }
            url = prepared
        }
        defer {
            uploadRpcTokens.removeValue(forKey: id)
            if url != original { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        }
        try Task.checkCancellation()
        // Only bytes that are sent exactly as they are get a background upload, so a file that was
        // prepared above is uploaded here instead
        var preuploaded: JSONValue?
        if let preuploadId {
            if url == original {
                preuploaded = await awaitPreupload(preuploadId)
                // Stopped meanwhile: without this it would upload again from the start
                try Task.checkCancellation()
            } else {
                // The bytes were rewritten, so the background upload of the original is no use
                cancelPreupload(preuploadId)
            }
        }
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        let mimetype = type.preferredMIMEType ?? "application/octet-stream"
        var file = UploadedFile(source: .null, size: Int(MediaMetadata.fileSize(at: url)), filename: url.lastPathComponent,
                                mimetype: mimetype, spoiler: false, isAnimated: type.conforms(to: .gif))
        if type.conforms(to: .image) {
            if let size = MediaMetadata.imageSize(at: url) {
                file.width = Int(size.width)
                file.height = Int(size.height)
            }
            file.blurhash = await MediaMetadata.blurhash(at: url)
        } else if type.conforms(to: .movie) {
            let video = await MediaMetadata.video(at: url)
            file.width = video.size.map { Int($0.width) }
            file.height = video.size.map { Int($0.height) }
            file.durationMs = video.duration.map { Int($0 * 1000) }
        } else if type.conforms(to: .audio) {
            file.durationMs = await MediaMetadata.duration(at: url).map { Int($0 * 1000) }
        }
        if let preuploaded {
            file.source = preuploaded
        } else {
            let data = try Data(contentsOf: url)
            file.size = data.count
            let rpcToken = "up-\(id.uuidString)-\(UUID().uuidString)"
            uploadRpcTokens[id] = rpcToken
            file.source = try await timeline.uploadFile(data: data, mimetype: mimetype, cancelToken: rpcToken) { [weak self] progress in
                guard progress.total > 0 else { return }
                let fraction = Double(progress.current) / Double(progress.total)
                Task { @MainActor in
                    guard let self, let index = self.uploads.firstIndex(where: { $0.id == id }) else { return }
                    self.uploads[index].progress = fraction
                }
            }
            try Task.checkCancellation()
        }
        if type.conforms(to: .movie), let frame = await MediaMetadata.videoFrame(at: url) {
            let posterToken = "poster-\(id.uuidString)-\(UUID().uuidString)"
            uploadRpcTokens[id] = posterToken
            if let source = try? await timeline.uploadFile(data: frame.data, mimetype: "image/jpeg", cancelToken: posterToken, listener: { _ in }) {
                file.thumbnail = UploadedThumbnail(source: source, mimetype: "image/jpeg", width: frame.width,
                                                   height: frame.height, size: frame.data.count)
                file.blurhash = await MediaMetadata.blurhash(of: frame.data)
                await media?.keepSent(frame.data, as: source)
            }
        } else if type.conforms(to: .image), let data = try? Data(contentsOf: url) {
            await media?.keepSent(data, as: file.source)
        }
        return file
    }

    /// The file to upload for `url`: itself, or a cleaned or shrunk copy. Nil when it must not be sent.
    private func prepare(_ url: URL, id: UUID, prep: UploadPrep) async -> URL? {
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        if type.conforms(to: .image) { return await prepareImage(url, prep.photo) }
        if type.conforms(to: .movie) { return await prepareVideo(url, id: id, prep: prep) }
        return url
    }

    /// A photo that must lose its details and cannot is not sent; one that cannot be scaled goes as it is.
    /// A picture in a format many clients can't show (HEIC, AVIF, ...) is sent as a JPEG whatever the options.
    private func prepareImage(_ url: URL, _ options: ImagePrep.Options) async -> URL? {
        do {
            let data = try Data(contentsOf: url)
            let prepared = try await Task.detached(priority: .userInitiated) {
                try ImagePrep.prepare(data, options)
            }.value
            if prepared.fileExtension == nil && prepared.data == data { return url }
            var name = url.lastPathComponent
            if let ext = prepared.fileExtension { name = url.deletingPathExtension().lastPathComponent + "." + ext }
            return try MediaMetadata.temporaryCopy(of: prepared.data, filename: name)
        } catch {
            // Stopped meanwhile: nobody waits for this photo any more
            guard !Task.isCancelled else { return nil }
            sendError = String(localized: "composer.photoPrepareFailed")
            sendFailure = error
            return nil
        }
    }

    /// Re-encodes a video as the plan says; cancelling drops the file, any other failure sends the original
    private func prepareVideo(_ url: URL, id: UUID, prep: UploadPrep) async -> URL? {
        let size = MediaMetadata.fileSize(at: url)
        let quality = prep.videoQualities[url]
            ?? VideoPlan.defaultQuality(prep.videoPrefs, size: size, maxUploadBytes: prep.maxUploadBytes, canCompress: true)
        guard let target = VideoPlan.qualityTarget(quality, prep.videoPrefs, prep.maxUploadBytes),
              let meta = await MediaMetadata.videoMeta(at: url),
              let plan = VideoPlan.planCompression(meta, target) else { return url }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let output = folder.appendingPathComponent(url.deletingPathExtension().lastPathComponent + ".mp4")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            return url
        }
        setCompressing(id)
        defer { clearCompressing(id) }
        do {
            let compressed = try await VideoCompressor.compress(source: url, plan: plan, to: output) { [weak self] fraction in
                Task { @MainActor in self?.setCompressProgress(id, fraction) }
            }
            // The result is only worth sending if it is clearly smaller
            if Double(compressed) > Double(size) * (1 - VideoPlan.minSaving) {
                try? FileManager.default.removeItem(at: folder)
                return url
            }
            return output
        } catch is CancellationError {
            try? FileManager.default.removeItem(at: folder)
            return nil
        } catch {
            try? FileManager.default.removeItem(at: folder)
            sendError = String(localized: "composer.compressFailed")
            return url
        }
    }

    private func setCompressing(_ id: UUID) {
        guard let index = uploads.firstIndex(where: { $0.id == id }) else { return }
        uploads[index].compressing = true
        uploads[index].progress = 0
    }

    private func setCompressProgress(_ id: UUID, _ fraction: Double) {
        guard let index = uploads.firstIndex(where: { $0.id == id }), uploads[index].compressing else { return }
        uploads[index].progress = fraction
    }

    private func clearCompressing(_ id: UUID) {
        guard let index = uploads.firstIndex(where: { $0.id == id }) else { return }
        uploads[index].compressing = false
        uploads[index].progress = nil
    }

    /// Whether the voice message went. The recording is a temporary file: it goes once the send is done, sent or not
    @discardableResult
    func sendVoiceMessage(at url: URL, duration: TimeInterval, waveform: [Float], replyTo: String?) async -> Bool {
        defer { try? FileManager.default.removeItem(at: url) }
        guard let timeline = await opened() else { return false }
        let options = AttachmentOptions(
            filename: url.lastPathComponent,
            mimetype: "audio/mp4",
            voice: true,
            durationMs: Int(duration * 1000),
            waveform: waveform.map { Int(($0 * 1024).rounded()) },
            replyTo: replyTo
        )
        return await report {
            let data = try Data(contentsOf: url)
            try await timeline.sendFile(bytes: data, options: options)
        }
    }

    func sendSticker(url: String, body: String, info: JSONValue, replyTo: String?) async {
        await sendSticker(source: ["url": .string(url)], body: body, info: info, replyTo: replyTo)
    }

    /// Encrypted rooms get an encrypted upload (a `file` source), others a plain `url`
    func sendGif(_ data: Data, width: Int, height: Int, replyTo: String?) async -> Bool {
        do {
            let encrypted = (try? await client.roomDetails(roomId: roomId))?.isEncrypted ?? true
            let source: [String: JSONValue] = encrypted
                ? ["file": try await client.uploadEncryptedMedia(data: data)]
                : ["url": .string(try await client.uploadMedia(data: data, mimetype: "image/gif"))]
            let info = JSONValue(any: ["mimetype": "image/gif", "size": data.count, "is_animated": true, "w": width, "h": height])
            await sendSticker(source: source, body: "GIF", info: info, replyTo: replyTo)
            return true
        } catch {
            return false
        }
    }

    private func sendSticker(source: [String: JSONValue], body: String, info: JSONValue, replyTo: String?) async {
        guard let timeline = await opened() else { return }
        var content: [String: JSONValue] = ["body": .string(body), "info": info]
        content.merge(source) { _, new in new }
        if let replyTo {
            content["m.relates_to"] = .object(["m.in_reply_to": .object(["event_id": .string(replyTo)])])
        }
        await report { try await timeline.sendEvent(eventType: "m.sticker", content: .object(content)) }
    }

    func createPoll(question: String, answers: [String], disclosed: Bool) async {
        guard let timeline = await opened() else { return }
        await report {
            try await timeline.sendPoll(question: question, answers: answers, maxSelections: 1, undisclosed: !disclosed)
        }
    }

    func vote(_ answerId: String, in entry: ChatEntry) async {
        guard let timeline, let eventId = entry.eventId else { return }
        await report { try await timeline.vote(pollEventId: eventId, answers: [answerId]) }
    }

    func endPoll(_ entry: ChatEntry) async {
        guard let timeline, let eventId = entry.eventId else { return }
        await report { try await timeline.endPoll(pollEventId: eventId) }
    }

    func sendLocation(latitude: Double, longitude: Double, description: String?, replyTo: String?) async {
        guard let timeline = await opened() else { return }
        let geoUri = "geo:\(latitude),\(longitude)"
        let body = description.map { "\($0) (\(geoUri))" } ?? geoUri
        await report { try await timeline.sendLocation(body: body, geoUri: geoUri, description: description) }
    }

    /// Ends your own live location, whichever of your devices shares it
    func stopLiveLocation() async {
        guard let timeline else { return }
        do {
            try await timeline.stopLiveLocation()
        } catch {
            CopyToast.shared.show(L10n.format("timeline.liveLocation.stopFailed", readableError(error)), .error)
        }
    }

    /// Whether [work] succeeded; a failure is shown as [sendError] as before
    @discardableResult
    private func report(_ work: () async throws -> Void) async -> Bool {
        do {
            try await work()
            sendFailure = nil
            return true
        } catch {
            sendFailure = error
            sendError = readableError(error)
            return false
        }
    }

    /// Public receipts when "Send read receipts" is on, private ones otherwise
    func markAsRead(sendReceipts: Bool) async {
        try? await timeline?.markAsRead(_private: !sendReceipts)
    }

    func setTyping(_ typing: Bool) {
        guard typing != isTyping, let timeline else { return }
        isTyping = typing
        Task { try? await timeline.setTyping(typing: typing) }
    }

    func members() async -> [Member] {
        ((try? await client.members(roomId: roomId)) ?? []).filter { !$0.isInvite }
    }

    private func apply(_ diffs: [ListDiff<TimelineEntry>]) {
        let me = ownUserId
        let hideMembership = hideMembershipEvents
        let hideProfile = hideProfileEvents
        let showState = showStateEvents
        for diff in diffs {
            diff.apply(to: &items)
            converted.apply(diff.map { entry in
                Self.makeEntry(entry, ownUserId: me, hideMembership: hideMembership, hideProfile: hideProfile, showState: showState)
            })
        }
        loadMissingReplies()
        auditChanges = Self.collectAudit(items)
        if items.contains(where: { if case .timelineStart = $0 { return true }; return false }) {
            reachedStart = true
        }
        // Receipts on events that aren't shown move to the message above them
        var entries: [ChatEntry] = []
        for (item, entry) in zip(items, converted) {
            if let entry {
                entries.append(entry)
            } else if case .event(let event) = item, !event.readBy.isEmpty,
                      let last = entries.lastIndex(where: \.isContent) {
                entries[last].addReceipts(event.readBy, ownUserId: ownUserId)
            }
        }
        if let onlyTypes {
            entries = entries.filter { entry in
                guard case .dateDivider = entry.kind else {
                    return entry.parts.contains { $0.contentType.map(onlyTypes.contains) == true }
                }
                return true
            }
        }
        entries = entries.enumerated().filter { index, entry in
            guard case .dateDivider = entry.kind else { return true }
            guard index + 1 < entries.count else { return false }
            if case .dateDivider = entries[index + 1].kind { return false }
            return true
        }.map(\.element)
        // Laid out by the core, the rows come grouped already (`isGrouped`, galleries)
        if !laidOutByCore {
            for index in entries.indices.dropFirst() {
                let previous = entries[index - 1]
                let current = entries[index]
                guard current.isContent, previous.isContent, current.replyTo == nil else { continue }
                entries[index].isGrouped = previous.sender == current.sender
                    && previous.personaKey == current.personaKey
                    && current.timestamp.timeIntervalSince(previous.timestamp) < Self.groupingInterval
            }
        }
        self.entries = entries
        // The first load is over once anything at all has been delivered, undecryptable rows
        // included: from here on emptiness and decryption are what the rows themselves say
        let initial = InitialTimelineLoad.readyIfDelivered(current: initialLoad, hasItems: !items.isEmpty,
                                                           reachedStart: reachedStart)
        if initial != initialLoad {
            initialLoad = initial
            if initial == .ready {
                initialSlowTask?.cancel()
                initialSlowTask = nil
            }
        }
        dropShownUploads()
    }

    /// The membership and state changes in the timeline, whatever the timeline hides (the audit log shows all)
    private static func collectAudit(_ items: [TimelineEntry]) -> [AuditLog.Change] {
        items.compactMap { item in
            guard case .event(let event) = item else { return nil }
            switch event.content {
            case .membership(let membership):
                return AuditLog.Change(id: event.id, at: event.timestamp, sender: event.sender,
                                       senderName: event.senderName, membership: membership, state: nil)
            case .state(let state):
                return AuditLog.Change(id: event.id, at: event.timestamp, sender: event.sender,
                                       senderName: event.senderName, membership: nil, state: state)
            default:
                return nil
            }
        }
    }

    /// Asks once per message for the replied-to message the SDK has not loaded, so the quote fills in
    private func loadMissingReplies() {
        guard let timeline else { return }
        for case .event(let event) in items {
            guard case .unavailable? = event.inReplyTo, let id = event.eventId,
                  requestedReplies.insert(id).inserted else { continue }
            Task { try? await timeline.loadReplyDetails(eventId: id) }
        }
    }

    private static func makeEntry(_ item: TimelineEntry, ownUserId: String,
                                  hideMembership: Bool, hideProfile: Bool, showState: Bool) -> ChatEntry? {
        let event: TimelineEntry.Event
        switch item {
        case .dateDivider(let divider):
            let date = date(divider.timestamp)
            return ChatEntry(id: divider.id, kind: .dateDivider(date), sender: "", senderName: "",
                             senderAvatarUrl: nil, isOwn: false, timestamp: date, isSending: false, isEdited: false)
        case .readMarker, .timelineStart:
            return nil
        case .event(let value):
            event = value
        }

        let kind: ChatEntry.Kind
        var contentType: ChatEntry.ContentType?
        var masked: String?
        var markedText: String?
        var mentions: [MessageMention] = []
        var rich: [RichBlock]?
        var mediaSpoiler: String?
        switch event.content {
        case .text(let text):
            rich = text.rich
            let mentioned = Self.mentionText(text.html, ownUserId: ownUserId)
            kind = .message(body: mentioned?.text ?? text.body, isEmote: false, isNotice: false)
            contentType = .text
            masked = text.masked
            markedText = text.editable
            mentions = mentioned?.mentions ?? []
        case .notice(let notice):
            rich = notice.rich
            let mentioned = Self.mentionText(notice.html, ownUserId: ownUserId)
            kind = .message(body: mentioned?.text ?? notice.body, isEmote: false, isNotice: true)
            contentType = .notice
            masked = notice.masked
            markedText = notice.editable
            mentions = mentioned?.mentions ?? []
        case .emote(let emote):
            let mentioned = Self.mentionText(emote.html, ownUserId: ownUserId)
            kind = .message(body: mentioned?.text ?? emote.body, isEmote: true, isNotice: false)
            contentType = .emote
            masked = emote.masked
            markedText = emote.editable
            rich = emote.rich
            mentions = mentioned?.mentions ?? []
        case .image(let image):
            // Mentions in a formatted caption read as names, like in a text message
            let mentioned = Self.mentionText(image.media.captionHtml, ownUserId: ownUserId)
            masked = image.media.captionMasked
            markedText = image.media.captionEditable
            rich = image.media.captionRich
            kind = .image(.init(image.media, caption: masked == nil ? mentioned?.text : nil))
            mentions = mentioned?.mentions ?? []
            contentType = .image
            mediaSpoiler = image.media.spoiler ? image.media.spoilerReason ?? "" : nil
        case .video(let video):
            let mentioned = Self.mentionText(video.media.captionHtml, ownUserId: ownUserId)
            masked = video.media.captionMasked
            markedText = video.media.captionEditable
            rich = video.media.captionRich
            kind = .video(.init(video.media, caption: masked == nil ? mentioned?.text : nil))
            mentions = mentioned?.mentions ?? []
            contentType = .video
            mediaSpoiler = video.media.spoiler ? video.media.spoilerReason ?? "" : nil
        case .audio(let audio):
            let waveform = (audio.media.waveform ?? []).map { Float($0) / 1024 }
            kind = .audio(.init(audio.media), isVoice: audio.media.voice, waveform: waveform)
            masked = audio.media.captionMasked
            markedText = audio.media.captionEditable
            contentType = .audio
        case .file(let file):
            let mentioned = Self.mentionText(file.media.captionHtml, ownUserId: ownUserId)
            masked = file.media.captionMasked
            markedText = file.media.captionEditable
            rich = file.media.captionRich
            kind = .file(.init(file.media, caption: masked == nil ? mentioned?.text : nil))
            mentions = mentioned?.mentions ?? []
            contentType = .file
        case .sticker(let sticker):
            kind = .sticker(.init(sticker.media, body: sticker.body))
        case .location(let location):
            kind = .location(body: location.body, geoUri: location.geoUri, description: location.description)
            contentType = .location
        case .liveLocation(let live):
            kind = .liveLocation(live.share)
        case .poll(let value):
            let poll = value.poll
            kind = .poll(ChatEntry.PollContent(
                question: poll.question,
                answers: poll.answers.map { .init(id: $0.id, text: $0.text, votes: $0.votes, votedByMe: poll.myVotes.contains($0.id)) },
                maxSelections: poll.maxSelections,
                isDisclosed: !poll.undisclosed,
                hasEnded: poll.ended,
                totalVotes: poll.totalVotes
            ))
        case .gallery(let gallery):
            let mentioned = Self.mentionText(gallery.html, ownUserId: ownUserId)
            let caption = mentioned?.text ?? gallery.body
            kind = .gallery(caption: caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : caption,
                            items: Self.galleryItems(gallery.items, of: event))
            mentions = mentioned?.mentions ?? []
            rich = gallery.rich
            masked = gallery.masked
            markedText = gallery.editable
        case .redacted:
            kind = .redacted
        case .unableToDecrypt(let utd):
            kind = .undecryptable(reason: utd.reason)
        case .membership(let membership):
            guard !hideMembership else { return nil }
            guard let spans = describe(membership, sender: event.senderName ?? event.sender, senderId: event.sender) else { return nil }
            let avatar = membership.avatarUrl ?? (event.sender == membership.userId ? event.senderAvatar : nil)
            let subject = ChatEntry.SystemSubject(
                userId: membership.userId, name: membership.displayName ?? membership.userId, avatarUrl: avatar, spans: spans
            )
            kind = .system(spans.map(\.text).joined(), subject: subject)
        case .profileChange(let change):
            guard !hideProfile else { return nil }
            let name = change.currentDisplayName ?? event.senderName ?? change.userId
            let spans = Self.named(L10n.plain("timeline.profileChanged", name), name: name, userId: change.userId)
            let avatar = change.avatarUrl ?? (event.sender == change.userId && change.avatar == nil ? event.senderAvatar : nil)
            let subject = ChatEntry.SystemSubject(userId: change.userId, name: name, avatarUrl: avatar, spans: spans)
            kind = .system(spans.map(\.text).joined(), subject: subject)
        case .packChange(let change):
            let fallback = String(localized: "room.settings.emojis.roomPack")
            let pack = change.name?.trimmingCharacters(in: .whitespaces).nonEmpty ?? fallback
            let old = change.previousName?.trimmingCharacters(in: .whitespaces).nonEmpty ?? fallback
            let name = event.senderName ?? event.sender
            let users = ["name": event.sender]
            let spans: [ChatEntry.SystemSpan]
            switch change.action {
            case .renamed:
                spans = Self.linked("timeline.packRenamed", users, name, old, pack)
            case .created:
                spans = Self.linked("timeline.packCreated", users, name, pack)
            case .addedImages:
                spans = Self.linked("timeline.packAddedImages", users, name, pack)
            case .removedImages:
                spans = Self.linked("timeline.packRemovedImages", users, name, pack)
            case .deleted:
                spans = Self.linked("timeline.packDeleted", users, name, pack)
            case .changed:
                spans = Self.linked("timeline.packChanged", users, name, pack)
            }
            let subject = ChatEntry.SystemSubject(userId: event.sender, name: name, avatarUrl: event.senderAvatar,
                                                  spans: spans, previews: change.previewUrls)
            kind = .system(spans.map(\.text).joined(), subject: subject)
        case .state(let state):
            // Only developer mode shows the other state changes, so their source can be read
            guard showState else { return nil }
            let type = state.stateKey.isEmpty ? state.eventType : "\(state.eventType) \(state.stateKey)"
            let name = event.senderName ?? event.sender
            let spans = Self.linked("timeline.stateEventChanged", ["name": event.sender], name, type)
            let subject = ChatEntry.SystemSubject(userId: event.sender, name: name, avatarUrl: event.senderAvatar, spans: spans)
            kind = .system(spans.map(\.text).joined(), subject: subject)
        case .call(let call):
            kind = .call(call.call)
        default:
            return nil
        }

        var entry = ChatEntry(
            id: event.id,
            kind: kind,
            sender: event.sender,
            senderName: displayName(event),
            senderAvatarUrl: avatarUrl(event),
            isOwn: event.isOwn,
            timestamp: date(event.timestamp),
            isSending: event.sendState == .sending,
            isEdited: event.edited
        )
        applyPersona(event, to: &entry)
        entry.itemKey = event.itemKey
        entry.eventId = event.eventId
        entry.contentType = contentType
        entry.sendFailed = event.sendState == .failed
        entry.masked = masked
        entry.markedText = markedText
        entry.mentions = mentions
        entry.rich = rich
        entry.mediaSpoiler = mediaSpoiler
        entry.isEditable = event.isEditable
        entry.thread = event.thread
        entry.threadRoot = event.threadRoot
        entry.shield = event.shield
        entry.replyTo = event.inReplyTo.map(Self.quote)
        entry.isForwarded = event.forwarded
        entry.linkPreviews = event.linkPreviews
        entry.isGrouped = event.grouped == true
        entry.memberGroup = event.memberGroup
        entry.memberSummary = event.memberSummary.map(Self.memberRunSummary)
        // A group of images shows every picture's reactions and receipts together
        entry.reactions = (event.group?.reactions ?? event.reactions).map {
            .init(key: $0.key, count: $0.count, reactedByMe: $0.mine, senders: $0.senders)
        }
        entry.galleryItems = (event.group?.images ?? []).map { groupedImage($0, of: event, ownUserId: ownUserId) }
        entry.addReceipts(event.group?.readBy ?? event.readBy, ownUserId: ownUserId)
        return entry
    }

    /// The summary line of a run of member events, and everyone in it
    private static func memberRunSummary(_ summary: MemberSummary) -> ChatEntry.MemberRunSummary {
        var seen = Set<String>()
        let users = summary.parts.flatMap(\.users).filter { seen.insert($0.userId).inserted }
        let text = summary.parts.map { part in
            L10n.format("timeline.memberSummary.part", memberNames(part.users),
                        memberChanges(part.changes, many: part.users.count > 1))
        }.joined(separator: ", ")
        return .init(text: text, users: users)
    }

    /// "Ana", "Ana and Ben", "Ana and 2 others"
    private static func memberNames(_ users: [MemberRef]) -> String {
        let names = users.map { $0.name ?? $0.userId }
        switch names.count {
        case 0: return ""
        case 1: return names[0]
        case 2: return L10n.format("timeline.memberSummary.pair", names[0], names[1])
        // The count comes first in the catalog, ahead of the name the text shows before it
        default: return L10n.plural("timeline.memberSummary.others", count: names.count - 1, names.count - 1, names[0])
        }
    }

    /// "joined", "joined and left", "joined, left and changed their name"
    private static func memberChanges(_ changes: [MemberChange], many: Bool) -> String {
        let group = many ? "many" : "one"
        let phrases = changes.map { change in
            L10n.plural("timeline.memberSummary.\(group).\(change.kind.rawValue)", count: Int(change.count), Int(change.count))
        }
        guard let last = phrases.last else { return "" }
        guard phrases.count > 1 else { return last }
        return L10n.format("timeline.memberSummary.pair", phrases.dropLast().joined(separator: ", "), last)
    }

    /// One picture of the images the core grouped into `host` (the first of them)
    private static func groupedImage(_ image: GroupedImage, of host: TimelineEntry.Event,
                                     ownUserId: String) -> ChatEntry {
        var entry = ChatEntry(id: image.id, kind: .image(ChatEntry.MediaContent(image.media)), sender: host.sender,
                              senderName: displayName(host), senderAvatarUrl: avatarUrl(host),
                              isOwn: host.isOwn, timestamp: date(image.timestamp),
                              isSending: image.sendState == .sending, isEdited: image.edited)
        applyPersona(host, to: &entry)
        entry.itemKey = image.itemKey
        entry.eventId = image.eventId
        entry.threadRoot = host.threadRoot
        entry.contentType = .image
        entry.sendFailed = image.sendState == .failed
        entry.mediaSpoiler = image.media.spoiler ? image.media.spoilerReason ?? "" : nil
        entry.isEditable = image.isEditable
        entry.shield = host.shield
        entry.reactions = image.reactions.map {
            .init(key: $0.key, count: $0.count, reactedByMe: $0.mine, senders: $0.senders)
        }
        entry.addReceipts(image.readBy, ownUserId: ownUserId)
        return entry
    }

    private static func date(_ timestamp: Int) -> Date {
        Date(timeIntervalSince1970: TimeInterval(timestamp) / 1000)
    }

    nonisolated static func localpart(_ userId: String) -> String {
        String(userId.dropFirst().prefix { $0 != ":" })
    }

    private static let mentionLink = try? NSRegularExpression(
        pattern: #"<a\s[^>]*href=["']https://matrix\.to/#/((?:@|%40)[^"'?]+)[^"']*["'][^>]*>(.*?)</a>"#,
        options: [.caseInsensitive, .dotMatchesLineSeparators])

    /// The body has only names, so mentions (matrix.to links in the HTML, as Element sends them)
    /// are read from the HTML and shown as "@name" pills
    static func mentionText(_ html: String?, ownUserId: String?) -> (text: String, mentions: [MessageMention])? {
        guard let html, let mentionLink else { return nil }
        var text = html.replacingOccurrences(of: "(?s)<mx-reply>.*?</mx-reply>", with: "",
                                             options: [.regularExpression, .caseInsensitive])
        let matches = mentionLink.matches(in: text, range: NSRange(location: 0, length: (text as NSString).length))
        guard !matches.isEmpty else { return nil }
        var mentions: [MessageMention] = []
        for match in matches.reversed() {
            let ns = text as NSString
            let userId = ns.substring(with: match.range(at: 1)).removingPercentEncoding ?? ns.substring(with: match.range(at: 1))
            let name = decodeEntities(ns.substring(with: match.range(at: 2))
                .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression))
                .trimmingCharacters(in: .whitespaces)
            // A link whose text is the link itself shows the user ID, not "@https://matrix.to/..."
            let bare = name.isEmpty || name.hasPrefix("http") || name.hasPrefix("matrix:")
            let label = bare ? userId : name.hasPrefix("@") ? name : "@" + name
            mentions.insert(MessageMention(label: label, userId: userId, isOwn: userId == ownUserId), at: 0)
            let escaped = label.replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
            text = ns.replacingCharacters(in: match.range, with: escaped)
        }
        text = text
            .replacingOccurrences(of: "<br\\s*/?>", with: "\n", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: "</(p|div|li|h[1-6]|blockquote|pre|tr)>", with: "\n", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: "<li[^>]*>", with: "• ", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"<img[^>]*alt="([^"]*)"[^>]*>"#, with: "$1", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
            .replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
        return (decodeEntities(text).trimmingCharacters(in: .whitespacesAndNewlines), mentions)
    }

    private static func decodeEntities(_ text: String) -> String {
        text.replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&amp;", with: "&")
    }

    private static func galleryItems(_ items: [GalleryItem], of event: TimelineEntry.Event) -> [ChatEntry] {
        items.enumerated().map { index, item in
            let media = ChatEntry.MediaContent(item.media)
            let kind: ChatEntry.Kind
            let contentType: ChatEntry.ContentType
            switch item.kind {
            case .image: (kind, contentType) = (.image(media), .image)
            case .video: (kind, contentType) = (.video(media), .video)
            case .audio:
                let waveform = (item.media.waveform ?? []).map { Float($0) / 1024 }
                (kind, contentType) = (.audio(media, isVoice: item.media.voice, waveform: waveform), .audio)
            case .file: (kind, contentType) = (.file(media), .file)
            }
            var entry = ChatEntry(id: "\(event.id)#\(index)", kind: kind, sender: event.sender,
                                  senderName: displayName(event), senderAvatarUrl: avatarUrl(event),
                                  isOwn: event.isOwn, timestamp: date(event.timestamp),
                                  isSending: event.sendState == .sending, isEdited: event.edited)
            applyPersona(event, to: &entry)
            entry.itemKey = event.itemKey
            entry.eventId = event.eventId
            entry.contentType = contentType
            entry.mediaSpoiler = item.media.spoiler ? item.media.spoilerReason ?? "" : nil
            return entry
        }
    }

    private static func displayName(_ event: TimelineEntry.Event) -> String {
        event.persona?.displayName ?? event.senderName ?? event.sender
    }

    private static func avatarUrl(_ event: TimelineEntry.Event) -> String? {
        event.persona.avatar(or: event.senderAvatar)
    }

    private static func applyPersona(_ event: TimelineEntry.Event, to entry: inout ChatEntry) {
        guard let persona = event.persona else { return }
        entry.personaKey = persona.key
        if persona.displayName != nil {
            entry.personaAccountName = event.senderName ?? event.sender
            entry.personaId = persona.id
        }
    }

    private static func quote(_ reply: ReplyPreview) -> ChatEntry.ReplyQuote {
        switch reply {
        case .ready(let ready):
            var quote = ChatEntry.ReplyQuote(eventId: ready.eventId,
                                             senderName: ready.persona?.displayName ?? ready.senderName ?? ready.sender,
                                             text: quoteText(ready.content) ?? ready.summary, sender: ready.sender,
                                             colorId: ready.persona.colorId(or: ready.sender))
            switch ready.content {
            case .text(let text):
                quote.emotes = text.rich?.emoticons ?? [:]
            case .notice(let notice):
                quote.emotes = notice.rich?.emoticons ?? [:]
            case .emote(let emote):
                quote.emotes = emote.rich?.emoticons ?? [:]
            case .image(let image):
                quote.media = .init(image.media)
                quote.mediaKind = .image
                quote.spoiler = image.media.spoiler
            case .sticker(let sticker):
                quote.media = .init(sticker.media, body: sticker.body)
                quote.mediaKind = .sticker
            case .video(let video):
                quote.media = .init(video.media)
                quote.mediaKind = .video
                quote.spoiler = video.media.spoiler
            case .audio(let audio):
                quote.media = .init(audio.media)
                quote.mediaKind = .audio
            case .file(let file):
                quote.media = .init(file.media)
                quote.mediaKind = .file
            case .unableToDecrypt:
                quote.undecryptable = true
            default:
                break
            }
            return quote
        case .unavailable(let reply):
            return .init(eventId: reply.eventId, senderName: "", text: "")
        case .pending(let reply):
            return .init(eventId: reply.eventId, senderName: "", text: "")
        }
    }

    /// What a reply quotes when the core's summary (a file name) isn't what the message shows
    private static func quoteText(_ content: EntryContent) -> String? {
        switch content {
        case .image(let image): image.media.captionMasked ?? image.media.caption ?? String(localized: "timeline.summary.image")
        case .video(let video): video.media.captionMasked ?? video.media.caption ?? String(localized: "timeline.summary.video")
        case .audio(let audio) where audio.media.voice: String(localized: "room.preview.voice")
        default: nil
        }
    }

    static func decryptionMessage(_ reason: UtdReason) -> String {
        switch reason {
        case "sentBeforeWeJoined": return String(localized: "timeline.decryptBeforeJoined")
        case "malformed": return String(localized: "timeline.decryptMalformed")
        case "verificationViolation": return String(localized: "timeline.decryptSenderIdentityReset")
        case "unsignedDevice", "unknownDevice": return String(localized: "timeline.decryptUnverifiedSender")
        case "withheldForUnverifiedOrInsecureDevice", "withheldBySender": return String(localized: "timeline.decryptWithheld")
        case "historicalMessageAndDeviceIsUnverified": return String(localized: "timeline.decryptUnverifiedSession")
        default: return String(localized: "timeline.couldNotDecrypt")
        }
    }

    private static func describe(_ membership: EntryContent.Membership, sender: String, senderId: String) -> [ChatEntry.SystemSpan]? {
        let name = membership.displayName ?? membership.userId
        let subject = ["name": membership.userId]
        // The core passes the SDK's change names through
        switch membership.change {
        case "Joined", "InvitationAccepted": return linked("timeline.userJoined", subject, name)
        case "Left": return linked("timeline.userLeft", subject, name)
        case "KickedAndBanned": return linked("timeline.userBanned", subject, name)
        case "Kicked": return linked("timeline.userKicked", ["user": membership.userId, "kicker": senderId], name, sender)
        default: return nil
        }
    }

    /// The text split at its rich-text tags (`<name>...</name>`); `users` maps a tag to the user ID its name links to
    private static func linked(_ key: String, _ users: [String: String], _ args: CVarArg...) -> [ChatEntry.SystemSpan] {
        let raw = String(format: NSLocalizedString(key, comment: ""), locale: .current, arguments: args)
        var spans: [ChatEntry.SystemSpan] = []
        var last = raw.startIndex
        for match in raw.matches(of: #/<(name|user|kicker)>(.*?)</\1>/#) {
            if last < match.range.lowerBound { spans.append(.init(text: String(raw[last..<match.range.lowerBound]), userId: nil)) }
            spans.append(.init(text: String(match.output.2), userId: users[String(match.output.1)]))
            last = match.range.upperBound
        }
        if last < raw.endIndex { spans.append(.init(text: String(raw[last...]), userId: nil)) }
        return spans
    }

    /// Plain text with the first `name` in it linked to `userId`
    private static func named(_ text: String, name: String, userId: String) -> [ChatEntry.SystemSpan] {
        guard let range = text.range(of: name) else { return [.init(text: text, userId: nil)] }
        var spans: [ChatEntry.SystemSpan] = []
        if range.lowerBound > text.startIndex { spans.append(.init(text: String(text[..<range.lowerBound]), userId: nil)) }
        spans.append(.init(text: name, userId: userId))
        if range.upperBound < text.endIndex { spans.append(.init(text: String(text[range.upperBound...]), userId: nil)) }
        return spans
    }
}

/// A plain-English message for `error`, translating core codes and Matrix errcodes
func readableError(_ error: Error) -> String {
    let wizard = error as? WizardError
    let message = (wizard?.message ?? error.localizedDescription)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    let lower = message.lowercased()

    if let code = wizard?.code {
        switch code {
        case "network", "homeserver", "wellKnownInvalid", "notMatrix":
            return String(localized: "errors.network")
        case "invalidId":
            return String(localized: "errors.invalidId")
        case "invalidCredentials":
            return String(localized: "errors.invalidCredentials")
        case "unknownRoom":
            return String(localized: "errors.notFound")
        case "unsupportedByServer":
            return String(localized: "errors.unsupportedByServer")
        default:
            break
        }
    }

    if let errcode = wizard?.errcode?.uppercased() {
        switch errcode {
        case "M_INVITE_BLOCKED", "ORG.MATRIX.MSC4155.INVITE_BLOCKED":
            return String(localized: "errors.inviteBlocked")
        case "M_FORBIDDEN":
            if lower.contains("already in the room") || lower.contains("already joined")
                || lower.contains("already a member") {
                return String(localized: "errors.alreadyInRoom")
            }
            if lower.contains("not in room") || lower.contains("not in the room")
                || lower.contains("isn't in the joined state") {
                return String(localized: "errors.notInRoom")
            }
            if lower.contains("invite") { return String(localized: "errors.forbiddenInvite") }
            if lower.contains("kick") { return String(localized: "errors.forbiddenKick") }
            if lower.contains("ban") { return String(localized: "errors.forbiddenBan") }
            if lower.contains("redact") { return String(localized: "errors.forbiddenRedact") }
            return String(localized: "errors.forbidden")
        case "M_NOT_FOUND":
            if lower.contains("user") || lower.contains("profile") {
                return String(localized: "errors.userNotFound")
            }
            return String(localized: "errors.notFound")
        case "M_LIMIT_EXCEEDED":
            return String(localized: "errors.rateLimited")
        case "M_TOO_LARGE":
            return String(localized: "errors.tooLarge")
        case "M_USER_DEACTIVATED":
            return String(localized: "errors.userDeactivated")
        case "M_ROOM_IN_USE":
            return String(localized: "errors.roomInUse")
        case "M_UNRECOGNIZED":
            return String(localized: "errors.unsupportedByServer")
        case "M_RESOURCE_LIMIT_EXCEEDED":
            return String(localized: "errors.serverUnavailable")
        default:
            break
        }
    }

    if lower.contains("502 bad gateway") || lower.contains("503 service unavailable")
        || lower.contains("504 gateway timeout") {
        return String(localized: "errors.serverUnavailable")
    }
    if error is URLError || lower.contains("error sending request")
        || lower.contains("timed out") || lower.contains("connection refused")
        || lower.contains("connection reset") {
        return String(localized: "errors.network")
    }
    if lower.contains("auth check failed") || lower.contains("does not have enough power")
        || lower.contains("insufficient power level") {
        return lower.contains("invite")
            ? String(localized: "errors.forbiddenInvite")
            : String(localized: "errors.forbidden")
    }
    return message.isEmpty ? String(localized: "errors.generic") : message
}

extension [RichBlock] {
    /// The custom emoji in formatted text: each ":shortcode:" with its image, first one wins
    var emoticons: [String: String] {
        var found: [String: String] = [:]
        func visit(_ spans: [RichSpan]) {
            for span in spans { if let url = span.emoticon, found[span.text] == nil { found[span.text] = url } }
        }
        for block in self {
            switch block {
            case .paragraph(let paragraph): visit(paragraph.spans)
            case .heading(let heading): visit(heading.spans)
            case .quote(let quote): found.merge(quote.blocks.emoticons) { first, _ in first }
            case .itemList(let list): for item in list.items { found.merge(item.emoticons) { first, _ in first } }
            case .code, .rule: break
            }
        }
        return found
    }
}

extension String {
    /// The trimmed string, or nil when it has no visible characters
    var nonEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

extension Optional where Wrapped == PersonaView {
    /// A persona's avatar: its own, none when it clears the sender's, else the account's
    func avatar(or account: String?) -> String? {
        guard let persona = self else { return account }
        return persona.clearsAvatar ? nil : persona.avatarUrl ?? account
    }

    /// The name colour of a message: a named persona gets its own
    func colorId(or sender: String) -> String {
        self?.displayName == nil ? sender : self?.id ?? sender
    }
}
