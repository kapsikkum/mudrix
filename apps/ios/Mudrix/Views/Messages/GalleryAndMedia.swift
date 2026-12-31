import Photos
import MudrixCore
import QuickLook
import SwiftUI

struct SpoilerCover: View {
    let reason: String
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(spacing: WZ.Space.space3) {
            if !reason.isEmpty {
                Text(reason)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textPrimary)
                    .multilineTextAlignment(.center)
                    .lineLimit(3)
            }
            Label(String(localized: "timeline.spoilerMedia"), image: "ph-eye-slash-regular")
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .foregroundStyle(theme.textOnAccent)
                .padding(.horizontal, WZ.Space.space4)
                .padding(.vertical, WZ.Space.space2)
                .background(theme.overlay, in: Capsule())
        }
        .padding(WZ.Space.space4)
        .accessibilityElement(children: .combine)
        .accessibilityHint(String(localized: "timeline.tapToReveal"))
    }
}

/// Several pictures (and videos) sent together, laid out as the web's `MessageGallery`: square tiles in two
/// columns, three columns from five pictures, one tall tile with two squares beside it for three,
/// and at most eight tiles with a "+N" tile for the rest.
struct GalleryGridView: View {
    let items: [ChatEntry]
    var isPrivateRoom = true
    /// The bubble layout clips the grid with the bubble's own corner radius
    var cornerRadius: CGFloat = WZ.Radius.lg
    /// Bubble layout: the grid is clipped by the bubble, with tighter gaps
    var isBubble = false

    @State private var openIndex: Int?
    @Environment(\.galleryTileFrames) private var tileFrames
    @Environment(\.mediaViewerActions) private var viewerActions
    @Environment(\.mediaTimeline) private var mediaTimeline
    private static let maxVisible = 8
    /// The web's gallery is at most 400 wide
    static let maxWidth: CGFloat = 400

    private typealias Item = (entry: ChatEntry, media: ChatEntry.MediaContent, isVideo: Bool)

    private var gap: CGFloat { isBubble ? WZ.Space.space1 : WZ.Space.space2 }
    private var tileRadius: CGFloat { isBubble ? 0 : WZ.Radius.md }

    private var media: [Item] {
        items.compactMap { entry in
            switch entry.kind {
            case .image(let media): return (entry, media, false)
            case .video(let media): return (entry, media, true)
            default: return nil
            }
        }
    }

    var body: some View {
        let all = media
        let visible = Array(all.prefix(Self.maxVisible))
        let extra = all.count - visible.count
        GalleryLayout(ids: visible.map(\.entry.id) + (extra > 0 ? ["more"] : []), gap: gap) { index in
            if visible.indices.contains(index) {
                tile(visible[index], index: index)
            } else {
                GalleryMoreTile(count: extra) { openIndex = Self.maxVisible }
            }
        }
        .frame(maxWidth: Self.maxWidth, alignment: .leading)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .fullScreenCover(item: Binding(get: { openIndex.map(IdentifiedInt.init) }, set: { openIndex = $0?.id })) { start in
            MediaViewer(items: all.map { MediaViewerItem(media: $0.media, entry: $0.entry, isVideo: $0.isVideo,
                                                         spoiler: $0.entry.mediaSpoiler, covered: $0.entry.mediaSpoiler != nil) },
                        startIndex: start.id, actions: viewerActions, model: mediaTimeline, isPrivateRoom: isPrivateRoom)
        }
        // The group has the count; without this every tile would read it out instead of its own label
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.format("timeline.photos", all.count))
    }

    private func tile(_ item: Item, index: Int) -> some View {
        GalleryTile(media: item.media, isVideo: item.isVideo, eventId: item.entry.eventId, spoiler: item.entry.mediaSpoiler,
                    isPrivateRoom: isPrivateRoom, cornerRadius: tileRadius) {
            openIndex = index
        }
        // Where each picture is, so a long press opens the menu of the one pressed
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { [tileFrames] in
            tileFrames?.frames[item.entry.id] = $0
        }
    }
}

/// Where a gallery's tiles are on screen, by entry id, set by a message row whose pictures are separate events
final class GalleryTileFrames {
    var frames: [String: CGRect] = [:]

    func entry(at point: CGPoint, in items: [ChatEntry]) -> ChatEntry? {
        items.first { frames[$0.id]?.contains(point) == true }
    }
}

extension EnvironmentValues {
    @Entry var galleryTileFrames: GalleryTileFrames?
    /// The actions of the room a picture is opened from
    @Entry var mediaViewerActions: MediaViewerActions?
    /// The timeline a picture is opened from, so the viewer can page through all of the room's media
    @Entry var mediaTimeline: TimelineModel?
}

/// Tells the chat a page was opened from that it's hidden, so nothing arriving there counts as read
private struct PageOverChat: ViewModifier {
    let isOpen: Bool
    @Environment(\.mediaTimeline) private var timeline
    @State private var counted = false

    func body(content: Content) -> some View {
        content
            .onAppear { count(isOpen) }
            .onChange(of: isOpen) { _, isOpen in count(isOpen) }
            .onDisappear { count(false) }
    }

    private func count(_ open: Bool) {
        guard open != counted, let timeline else { return }
        counted = open
        timeline.pagesOver += open ? 1 : -1
    }
}

extension View {
    /// For a full-screen page opened from a message, or the message itself where the system shows the page (`isOpen`)
    func pageOverChat(isOpen: Bool = true) -> some View {
        modifier(PageOverChat(isOpen: isOpen))
    }
}

/// The arrangement of a gallery's tiles: two columns of squares, three from five tiles
struct GalleryLayout<Tile: View>: View {
    let ids: [String]
    let gap: CGFloat
    @ViewBuilder let tile: (Int) -> Tile

    private var columns: Int { ids.count >= 5 ? 3 : 2 }

    var body: some View {
        if ids.count == 3 {
            tallGrid
        } else {
            // Not a lazy grid: in the flipped timeline it takes its tiles for off-screen and draws nothing
            VStack(spacing: gap) {
                ForEach(Array(stride(from: 0, to: ids.count, by: columns)), id: \.self) { start in
                    HStack(spacing: gap) {
                        ForEach(start..<(start + columns), id: \.self) { index in
                            if ids.indices.contains(index) {
                                tile(index).id(ids[index]).aspectRatio(1, contentMode: .fit)
                            } else {
                                Color.clear.aspectRatio(1, contentMode: .fit)
                            }
                        }
                    }
                }
            }
        }
    }

    /// Three pictures: one tall tile on the left, two equal squares stacked on the right. The grid
    /// is square, so the right tiles stay square instead of matching the tall picture's aspect.
    private var tallGrid: some View {
        GeometryReader { proxy in
            let side = proxy.size.width
            let small = max((side - gap) / 2, 0)
            HStack(spacing: gap) {
                tile(0).frame(width: small, height: side)
                VStack(spacing: gap) {
                    tile(1).frame(width: small, height: small)
                    tile(2).frame(width: small, height: small)
                }
                .frame(width: small)
            }
        }
        .aspectRatio(1, contentMode: .fit)
    }
}

/// The "+N" tile that closes a gallery with more pictures than the eight shown
private struct GalleryMoreTile: View {
    let count: Int
    let onOpen: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        ZStack {
            theme.fill
            Rectangle().fill(theme.overlay)
            Text("+\(count)")
                .font(.wizard(WZ.FontSize.lg, .bold))
                .foregroundStyle(theme.textOnAccent)
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: onOpen)
        .accessibilityLabel("+\(count)")
        .accessibilityAddTraits(.isButton)
    }
}

struct IdentifiedInt: Identifiable { let id: Int }

private struct GalleryTile: View {
    let media: ChatEntry.MediaContent
    var isVideo = false
    /// The tile's own event, for "Hide media" (each picture of a hidden gallery is revealed on its own)
    var eventId: String?
    let spoiler: String?
    let isPrivateRoom: Bool
    /// Zero in the bubble layout, where the bubble's own corners clip the whole grid
    var cornerRadius: CGFloat = WZ.Radius.md
    let onOpen: () -> Void

    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @ObservedObject private var hiddenMedia = HiddenMedia.shared
    @State private var image: UIImage?
    @State private var revealed = false
    @State private var failure: MediaFailure?
    /// Bumped by a tap on a failed tile, to load it again
    @State private var attempt = 0

    private var reducedMotion: Bool { prefs.reducesMotion(systemSetting: systemReduceMotion) }

    /// A picture fades in the first time it lands, unless motion is reduced
    private func fadeIn(_ loaded: UIImage) {
        guard image == nil else {
            image = loaded
            return
        }
        withAnimation(reducedMotion ? nil : .easeOut(duration: WZ.MotionDuration.normal)) { image = loaded }
    }

    /// The loaded picture, or the one still in memory from an earlier time on screen
    private var shown: UIImage? {
        if let image { return image }
        guard !hidden else { return nil }
        return source.flatMap { mediaLoader?.cachedImage(for: $0, thumbnailSize: 400, animated: false) }
    }

    /// A video is only downloaded to be played
    private var source: MediaSource? { isVideo ? media.thumbnail : media.thumbnail ?? media.source }

    private var hidden: Bool {
        guard !revealed else { return false }
        if spoiler != nil { return true }
        if hiddenMedia.isHidden(eventId) { return true }
        switch prefs.mediaVisibility {
        case .always: return false
        case .private: return !isPrivateRoom
        case .never: return true
        }
    }

    var body: some View {
        ZStack {
            // An overlay keeps the tile's size: a picture that fills it is wider or taller than the
            // tile, and would push the tile over its neighbours
            theme.fill.overlay {
                if let image = shown {
                    Image(uiImage: image).resizable().scaledToFill()
                        .transition(.opacity)
                }
            }
            if shown == nil, let failure, !hidden {
                FailedPictureTile(failure: failure, compact: true)
            }
            if hidden {
                Rectangle().fill(.thinMaterial)
                Image(spoiler != nil ? "ph-eye-slash-regular" : "ph-eye-regular")
                    .font(.system(size: WZ.SizeIcon.md, weight: .semibold))
                    .foregroundStyle(theme.textPrimary)
            } else if isVideo {
                Image("ph-play-fill")
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textOnAccent)
                    .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                    .background(theme.overlay, in: Circle())
            }
        }
        .overlay(alignment: .bottomLeading) {
            if isVideo, !hidden, let duration = media.duration {
                Text(Duration.seconds(duration).formatted(.time(pattern: .minuteSecond)))
                    .font(.wizard(WZ.FontSize.xs, .semibold))
                    .foregroundStyle(theme.textOnAccent)
                    .padding(.horizontal, WZ.Space.space3).padding(.vertical, WZ.Space.space1)
                    .background(theme.overlay, in: Capsule())
                    .padding(WZ.Space.space2)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture {
            if hidden {
                withAnimation { revealed = true }
                if hiddenMedia.isHidden(eventId) { hiddenMedia.reveal(eventId.map { [$0] } ?? []) }
            } else if failure != nil {
                failure = nil
                attempt += 1
            } else {
                onOpen()
            }
        }
        .task(id: "\(hidden)-\(attempt)") {
            guard !hidden, let mediaLoader, let source else { return }
            do {
                let loaded = try await mediaLoader.loadImage(for: source, thumbnailSize: 400, animated: false)
                guard !Task.isCancelled else { return }
                fadeIn(loaded)
                failure = nil
            } catch {
                if !Task.isCancelled, image == nil { failure = MediaFailure(error) }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spokenLabel)
        .accessibilityAddTraits(.isButton)
    }

    private var spokenLabel: String {
        if hidden { return String(localized: "timeline.showMedia") }
        if let failure, shown == nil {
            return String(localized: failure == .decrypt ? "timeline.mediaDecryptFailed" : "timeline.mediaLoadFailed")
        }
        return isVideo ? String(localized: "timeline.summary.video") : String(localized: "timeline.photo")
    }
}

/// The viewer's black backdrop, fading while a picture is dragged away
private struct MediaBackdrop: View {
    @ObservedObject var progress: MediaDismissProgress

    var body: some View {
        Color.black.opacity(1.0 - (progress.value * 0.85)).ignoresSafeArea()
    }
}

/// One page of the full-screen viewer; `entry` is the message it belongs to, for the actions
struct MediaViewerItem: Identifiable {
    let media: ChatEntry.MediaContent
    var entry: ChatEntry?
    var isVideo = false
    /// What the timeline already shows, kept up while the full-size picture loads
    var placeholder: UIImage?
    /// Plays a GIF the timeline shows still, as the full-size picture
    var animates = false
    var spoiler: String?
    /// Covered until tapped: a spoiler, media hidden from the message menu, or media this room doesn't show
    var covered = false

    var id: String { entry?.id ?? "\(media.filename)|\(media.source)" }

    /// Every picture and video of `entries`, oldest first, with galleries taken apart
    static func roomMedia(_ entries: [ChatEntry]) -> [MediaViewerItem] {
        var seen = Set<String>()
        return entries.flatMap { entry -> [MediaViewerItem] in
            if entry.galleryItems.count >= 2 { return entry.galleryItems.compactMap(item) }
            if case .gallery(_, let items) = entry.kind { return items.compactMap(item) }
            return item(entry).map { [$0] } ?? []
        }
        .filter { seen.insert($0.id).inserted }
    }

    private static func item(_ entry: ChatEntry) -> MediaViewerItem? {
        switch entry.kind {
        case .image(let media):
            MediaViewerItem(media: media, entry: entry, spoiler: entry.mediaSpoiler, covered: entry.mediaSpoiler != nil)
        case .video(let media):
            MediaViewerItem(media: media, entry: entry, isVideo: true, spoiler: entry.mediaSpoiler, covered: entry.mediaSpoiler != nil)
        default:
            nil
        }
    }
}

/// What the viewer can do with a picture's message; each one left nil is not offered
struct MediaViewerActions {
    var reply: ((ChatEntry) -> Void)?
    var react: ((String, ChatEntry) -> Void)?
    var moreReactions: ((ChatEntry) -> Void)?
    var forward: ((ChatEntry) -> Void)?
    var showInChat: ((ChatEntry) -> Void)?
    var openAllMedia: (() -> Void)?

    var isEmpty: Bool {
        reply == nil && react == nil && moreReactions == nil && forward == nil && showInChat == nil && openAllMedia == nil
    }
}

/// Swipes through pictures (and videos) full screen; with `actions`, the picture's message can be replied to,
/// reacted to and forwarded. With `model`, it pages through all of that timeline's pictures and videos when
/// the one opened is in it, loading older ones as you near the oldest; otherwise through `items`.
struct MediaViewer: View {
    let items: [MediaViewerItem]
    let startIndex: Int
    var actions: MediaViewerActions?
    var model: TimelineModel?
    var isPrivateRoom = true

    var body: some View {
        Group {
            if let model, items.indices.contains(startIndex) {
                LiveMediaViewer(model: model, fallback: items, start: items[startIndex], actions: actions, isPrivateRoom: isPrivateRoom)
            } else {
                MediaViewerContent(items: items, startIndex: startIndex, actions: actions)
            }
        }
        .pageOverChat()
    }
}

/// The room's media as the timeline loads it, or `fallback` when the picture opened isn't in it
private struct LiveMediaViewer: View {
    @ObservedObject var model: TimelineModel
    let fallback: [MediaViewerItem]
    let start: MediaViewerItem
    let actions: MediaViewerActions?
    let isPrivateRoom: Bool
    @EnvironmentObject private var prefs: AppPreferences
    @ObservedObject private var hiddenMedia = HiddenMedia.shared

    private var roomHides: Bool {
        switch prefs.mediaVisibility {
        case .always: return false
        case .private: return !isPrivateRoom
        case .never: return true
        }
    }

    var body: some View {
        let live = MediaViewerItem.roomMedia(model.entries)
        if let startIndex = live.firstIndex(where: { $0.id == start.id }) {
            let items = live.map { item -> MediaViewerItem in
                var item = item
                if item.id == start.id {
                    item.placeholder = start.placeholder
                    item.animates = start.animates
                } else {
                    item.covered = item.covered || roomHides || hiddenMedia.isHidden(item.entry?.eventId)
                }
                return item
            }
            // Saving all stays with the gallery that was opened, not the whole room
            MediaViewerContent(items: items, startIndex: startIndex, actions: actions,
                               saveAllItems: fallback.count > 1 ? fallback : [],
                               loadOlder: model.reachedStart ? nil : loadOlder)
        } else {
            MediaViewerContent(items: fallback, startIndex: fallback.firstIndex { $0.id == start.id } ?? 0, actions: actions)
        }
    }

    private func loadOlder() async {
        let oldest = MediaViewerItem.roomMedia(model.entries).first?.id
        for _ in 0..<10 {
            guard !Task.isCancelled, !model.reachedStart else { return }
            await model.paginateBackwards()
            if MediaViewerItem.roomMedia(model.entries).first?.id != oldest { return }
            try? await Task.sleep(for: .milliseconds(150))
        }
    }
}

private struct MediaViewerContent: View {
    let items: [MediaViewerItem]
    var actions: MediaViewerActions?
    /// The photos "Save all" saves; nil saves every photo of `items`
    var saveAllItems: [MediaViewerItem]?
    /// Loads older pictures in front of `items`; nil when there are none to load
    var loadOlder: (() async -> Void)?
    private let startId: String?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @Environment(\.mediaLoader) private var mediaLoader
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var recentEmoji: RecentEmoji
    @State private var scrollId: String?
    @State private var revealed: Set<String>
    @State private var placed = false
    @State private var isZoomed = false
    @State private var barsHidden = false
    @State private var menuOpen = false
    @State private var saving = false
    @State private var saveResult: String?
    @StateObject private var dismissProgress = MediaDismissProgress()

    init(items: [MediaViewerItem], startIndex: Int, actions: MediaViewerActions? = nil,
         saveAllItems: [MediaViewerItem]? = nil, loadOlder: (() async -> Void)? = nil) {
        self.items = items
        self.actions = actions
        self.saveAllItems = saveAllItems
        self.loadOlder = loadOlder
        let startId = items.indices.contains(startIndex) ? items[startIndex].id : nil
        self.startId = startId
        // The picture you opened was already uncovered in the chat
        _revealed = State(initialValue: startId.map { [$0] } ?? [])
    }

    private var index: Int { (scrollId ?? startId).flatMap { id in items.firstIndex { $0.id == id } } ?? 0 }

    private var nearOldest: Bool { loadOlder != nil && index < 3 }

    private var savedPhotos: [MediaViewerItem] { (saveAllItems ?? items).filter { !$0.isVideo } }

    private var entry: ChatEntry? { items.indices.contains(index) ? items[index].entry : nil }

    private func isVideoItem(_ position: Int) -> Bool {
        items.indices.contains(position) && items[position].isVideo
    }

    private var photoCount: Int { savedPhotos.count }

    var body: some View {
        NavigationStack {
            // A paging scroll view rather than a TabView, so paging can be switched off while zoomed
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(items) { item in
                        MediaPage(item: item, covered: item.covered && !revealed.contains(item.id),
                                  isZoomed: $isZoomed, progress: dismissProgress,
                                  onReveal: { revealed.insert(item.id) },
                                  onTap: { withAnimation(.easeInOut(duration: 0.2)) { barsHidden.toggle() } },
                                  onLongPress: { menuOpen = true },
                                  onDismiss: { dismiss() })
                            .containerRelativeFrame([.horizontal, .vertical])
                            .id(item.id)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $scrollId)
            // A position given before the pages have a size is lost, and the first picture showed
            // whichever one was tapped: so it is set once they have one, and shown from then on
            .opacity(placed ? 1 : 0)
            .onScrollGeometryChange(for: Bool.self) { $0.contentSize.width > 0 && $0.containerSize.width > 0 } action: { _, laidOut in
                guard laidOut, !placed else { return }
                Task {
                    scrollId = startId
                    placed = true
                }
            }
            .scrollDisabled(isZoomed)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if items.count > 1 && !barsHidden {
                    ThumbnailStrip(items: items, selection: $scrollId, current: items.indices.contains(index) ? items[index].id : nil,
                                   revealed: revealed, loadOlder: loadOlder)
                        .background(.bar)
                }
            }
            .task(id: nearOldest ? items.first?.id : nil) {
                if nearOldest { await loadOlder?() }
            }
            .scrollIndicators(.hidden)
            .background { MediaBackdrop(progress: dismissProgress) }
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.visible, for: .navigationBar, .bottomBar)
            .toolbar(barsHidden ? .hidden : .visible, for: .navigationBar)
            .toolbar(barsHidden || entry == nil || actions?.isEmpty != false ? .hidden : .visible, for: .bottomBar)
            .statusBarHidden(barsHidden)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "common.done")) { dismiss() } }
                ToolbarItem(placement: .principal) { header }
                ToolbarItemGroup(placement: .bottomBar) { actionBar }
                ToolbarItem(placement: .primaryAction) {
                    Menu { mediaMenuItems } label: {
                        Image("ph-dots-three-bold").accessibilityLabel(String(localized: "common.more"))
                    }
                }
            }
            .confirmationDialog("", isPresented: $menuOpen, titleVisibility: .hidden) { mediaMenuItems }
            .alert(saveResult ?? "", isPresented: Binding(get: { saveResult != nil }, set: { if !$0 { saveResult = nil } })) {
                Button(String(localized: "common.done")) {}
            }
        }
        .preferredColorScheme(.dark)
        .presentationBackground(.clear)
    }

    /// Who sent the picture on screen and when, with its place in the set
    @ViewBuilder
    private var header: some View {
        let page = items.count > 1 ? L10n.format("timeline.pageIndicator", "\(index + 1)", items.count) : nil
        VStack(spacing: 0) {
            if let entry {
                Text(entry.senderName)
                    .font(.wizard(WZ.FontSize.md, .semibold))
                Text([Formats.abbreviatedDateTime(entry.timestamp, prefs.dateFormat, prefs.timeFormat), page]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.wizard(WZ.FontSize.xs))
                    .foregroundStyle(.secondary)
            } else if let page {
                Text(page).font(.wizard(WZ.FontSize.md, .semibold))
            }
        }
        .lineLimit(1)
        .accessibilityElement(children: .combine)
    }

    /// React, reply and forward to the picture's message, find it in the chat, or open the room's media
    @ViewBuilder
    private var actionBar: some View {
        if let entry, let actions {
            if entry.itemKey != nil, let react = actions.react {
                Menu {
                    ControlGroup {
                        ForEach(recentEmoji.quickReactions, id: \.self) { emoji in
                            Button {
                                recentEmoji.use(emoji, label: Emoji.label(of: emoji))
                                react(emoji, entry)
                            } label: {
                                Text(emoji)
                            }
                            .accessibilityLabel(Emoji.label(of: emoji))
                        }
                    }
                    .controlGroupStyle(.palette)
                    if let moreReactions = actions.moreReactions {
                        Button { close { moreReactions(entry) } } label: {
                            Label(menu: String(localized: "timeline.addReaction"), icon: "ph-smiley-regular")
                        }
                    }
                } label: {
                    Image("ph-smiley-regular")
                }
                .accessibilityLabel(String(localized: "timeline.react"))
            }
            if entry.canBeRepliedTo, let reply = actions.reply {
                Button { close { reply(entry) } } label: { Image("ph-arrow-bend-up-left-regular") }
                    .accessibilityLabel(String(localized: "timeline.reply"))
            }
            if entry.eventId != nil, let forward = actions.forward {
                Button { close { forward(entry) } } label: { Image("ph-arrow-bend-up-right-regular") }
                    .accessibilityLabel(String(localized: "timeline.forward"))
            }
            Spacer()
            if entry.eventId != nil, let showInChat = actions.showInChat {
                Button { close { showInChat(entry) } } label: { Image("ph-chat-circle-regular") }
                    .accessibilityLabel(String(localized: "timeline.showInChat"))
            }
            if let openAllMedia = actions.openAllMedia {
                Button { close(then: openAllMedia) } label: { Image("ph-images-regular") }
                    .accessibilityLabel(String(localized: "timeline.allMedia"))
            }
        }
    }

    /// The viewer closes first, so what the action opens is not hidden under it
    private func close(then action: @escaping () -> Void) {
        dismiss()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: action)
    }

    /// Copy, Save and Share for the picture or video on screen (the long press menu and the bar's more button)
    @ViewBuilder
    private var mediaMenuItems: some View {
        let video = isVideoItem(index)
        if !video {
            Button { Task { await copyImage() } } label: {
                Label(menu: String(localized: "common.copyImage"), icon: "ph-copy-regular")
            }
        }
        Button { Task { await saveCurrent() } } label: {
            Label(menu: video ? String(localized: "common.saveVideo") : String(localized: "common.saveImage"),
                  icon: "ph-download-simple-regular")
        }
        .disabled(saving)
        if photoCount > 1 {
            Button { Task { await saveAll() } } label: {
                Label(menu: saving ? String(localized: "mediaLightbox.savingAll") : L10n.format("mediaLightbox.saveAll", photoCount),
                      icon: "ph-images-regular")
            }
            .disabled(saving)
        }
        Button { Task { await shareCurrent() } } label: {
            Label(menu: String(localized: "desktopPicker.share"), icon: "square.and.arrow.up")
        }
    }

    /// Hands the picture or video on screen to the system share sheet
    private func shareCurrent() async {
        guard items.indices.contains(index), let file = try? await localFile(items[index].media) else { return }
        ShareSheet.present(items: [file])
    }

    private func localFile(_ media: ChatEntry.MediaContent) async throws -> URL {
        guard let mediaLoader else { throw CocoaError(.fileNoSuchFile) }
        return try await mediaLoader.file(for: media.source, filename: media.filename, mimetype: media.mimetype)
    }

    /// Puts the decrypted picture on the pasteboard (a GIF as its data, so it stays animated)
    private func copyImage() async {
        guard items.indices.contains(index) else { return }
        let media = items[index].media
        do {
            let url = try await localFile(media)
            if media.mimetype == "image/gif" {
                UIPasteboard.general.setData(try Data(contentsOf: url), forPasteboardType: "com.compuserve.gif")
            } else if let picture = UIImage(contentsOfFile: url.path) {
                UIPasteboard.general.image = picture
            } else {
                throw CocoaError(.fileReadCorruptFile)
            }
            CopyToast.shared.show(String(localized: "common.copied"))
        } catch {
            CopyToast.shared.show(String(localized: "common.copyImageFailed"), .error)
        }
    }

    private func requestLibraryAccess() async -> Bool {
        let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        return access == .authorized || access == .limited
    }

    private func addToLibrary(_ media: ChatEntry.MediaContent, isVideo: Bool) async throws {
        let url = try await localFile(media)
        try await PHPhotoLibrary.shared().performChanges {
            let request = PHAssetCreationRequest.forAsset()
            let options = PHAssetResourceCreationOptions()
            options.originalFilename = media.filename
            request.addResource(with: isVideo ? .video : .photo, fileURL: url, options: options)
        }
    }

    /// Saves the picture or video on screen to the photo library
    private func saveCurrent() async {
        guard items.indices.contains(index), !saving else { return }
        let media = items[index].media
        let video = isVideoItem(index)
        saving = true
        defer { saving = false }
        do {
            guard await requestLibraryAccess() else { throw CocoaError(.userCancelled) }
            try await addToLibrary(media, isVideo: video)
            CopyToast.shared.show(String(localized: "common.savedToPhotos"))
        } catch {
            CopyToast.shared.show(String(localized: "common.downloadFailed"), .error)
        }
    }

    /// Saves every photo of the gallery to the photo library; says how many could not be saved
    private func saveAll() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        guard await requestLibraryAccess() else {
            saveResult = L10n.format("mediaLightbox.saveAllFailed", "\(photoCount)", "\(photoCount)")
            return
        }
        var failed = 0
        var total = 0
        for item in savedPhotos {
            total += 1
            do {
                try await addToLibrary(item.media, isVideo: false)
            } catch {
                failed += 1
            }
        }
        if failed > 0 {
            saveResult = L10n.format("mediaLightbox.saveAllFailed", "\(failed)", "\(total)")
        } else {
            CopyToast.shared.show(String(localized: "common.savedToPhotos"))
        }
    }
}

/// Small previews of every page under the viewer, the current one centred and outlined
private struct ThumbnailStrip: View {
    static let size: CGFloat = 44
    static let height: CGFloat = size + 2 * WZ.Space.space3
    let items: [MediaViewerItem]
    @Binding var selection: String?
    let current: String?
    let revealed: Set<String>
    let loadOlder: (() async -> Void)?

    var body: some View {
        GeometryReader { geo in
            let inset = max(0, (geo.size.width - Self.size) / 2)
            ScrollViewReader { proxy in
                ScrollView(.horizontal) {
                    LazyHStack(spacing: WZ.Space.space1) {
                        Color.clear.frame(width: max(0, inset - WZ.Space.space1))
                        if loadOlder != nil {
                            ProgressView()
                                .frame(width: Self.size, height: Self.size)
                                .task { await loadOlder?() }
                        }
                        ForEach(items) { item in
                            Button { withAnimation(.snappy) { selection = item.id } } label: {
                                StripThumb(item: item, isCurrent: item.id == current,
                                           covered: item.covered && !revealed.contains(item.id))
                            }
                            .buttonStyle(.plain)
                            .id(item.id)
                        }
                        Color.clear.frame(width: max(0, inset - WZ.Space.space1))
                    }
                }
                .scrollIndicators(.hidden)
                .onAppear { if let current { proxy.scrollTo(current, anchor: .center) } }
                .onChange(of: current) { _, id in
                    guard let id else { return }
                    withAnimation(.snappy) { proxy.scrollTo(id, anchor: .center) }
                }
                .onChange(of: items.first?.id) { _, _ in
                    if let current { proxy.scrollTo(current, anchor: .center) }
                }
            }
        }
        .frame(height: Self.height)
    }
}

private struct StripThumb: View {
    let item: MediaViewerItem
    let isCurrent: Bool
    let covered: Bool
    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Color.white.opacity(0.12)
            if covered {
                Image("ph-eye-slash-regular")
                    .font(.system(size: WZ.SizeIcon.sm, weight: .semibold))
                    .foregroundStyle(.white)
            } else {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
                if item.isVideo {
                    Image("ph-play-fill")
                        .font(.system(size: WZ.SizeIcon.xs, weight: .semibold))
                        .foregroundStyle(.white)
                        .shadow(radius: 2)
                        .padding(WZ.Space.space1)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                }
            }
        }
        .frame(width: ThumbnailStrip.size, height: ThumbnailStrip.size)
        .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.sm, style: .continuous))
        .overlay {
            if isCurrent {
                RoundedRectangle(cornerRadius: WZ.Radius.sm, style: .continuous).strokeBorder(.white, lineWidth: 2)
            }
        }
        .opacity(isCurrent ? 1 : 0.6)
        .contentShape(Rectangle())
        .task(id: covered) {
            guard !covered, image == nil, let mediaLoader,
                  let source = item.isVideo ? item.media.thumbnail : (item.media.thumbnail ?? item.media.source) else { return }
            image = await mediaLoader.image(for: source, thumbnailSize: 300, animated: false)
        }
        .accessibilityLabel(item.isVideo ? String(localized: "timeline.summary.video") : String(localized: "timeline.photo"))
        .accessibilityAddTraits(isCurrent ? .isSelected : [])
    }
}

private struct MediaPage: View {
    let item: MediaViewerItem
    /// Shows a cover instead of the picture, which isn't loaded until it's tapped
    let covered: Bool
    @Binding var isZoomed: Bool
    let progress: MediaDismissProgress
    let onReveal: () -> Void
    let onTap: () -> Void
    let onLongPress: () -> Void
    let onDismiss: () -> Void
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @State private var image: UIImage?
    @State private var failure: MediaFailure?
    /// Bumped by a tap on the failed tile, to load the picture again
    @State private var attempt = 0
    @StateObject private var download = VideoDownloader()

    private var reducedMotion: Bool { prefs.reducesMotion(systemSetting: systemReduceMotion) }
    private var media: ChatEntry.MediaContent { item.media }
    private var isVideo: Bool { item.isVideo }

    var body: some View {
        ZStack {
            if covered {
                ZStack {
                    theme.fill
                    Rectangle().fill(.thinMaterial)
                    if let spoiler = item.spoiler {
                        SpoilerCover(reason: spoiler)
                    } else {
                        Label(String(localized: "timeline.showMedia"), image: "ph-eye-regular")
                            .font(.wizard(WZ.FontSize.md, .semibold))
                            .foregroundStyle(theme.textPrimary)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture(perform: onReveal)
            } else if let image = image ?? item.placeholder {
                ZoomableImage(image: image, isZoomed: $isZoomed, progress: progress,
                              onTap: onTap, onLongPress: onLongPress, onDismiss: onDismiss)
                    .transition(.opacity)
            } else if let failure, !isVideo {
                FailedPictureTile(failure: failure)
                    .onTapGesture {
                        self.failure = nil
                        attempt += 1
                    }
            } else {
                ProgressView().tint(theme.textOnAccent)
            }
            if isVideo && !covered {
                Button { Task { await playVideo() } } label: {
                    VideoPlayButton(download: download)
                }
                if let error = download.error {
                    Text(error)
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textOnAccent)
                        .padding(WZ.Space.space4)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                }
            }
        }
        .task(id: "\(attempt)-\(covered)") {
            guard let mediaLoader, !covered else { return }
            if isVideo {
                if let thumbnail = media.thumbnail {
                    let loaded = await mediaLoader.image(for: thumbnail, thumbnailSize: 800, animated: false)
                    if let loaded { fadeIn(loaded) }
                }
            } else {
                do {
                    let loaded = try await mediaLoader.loadImage(for: media.source, thumbnailSize: nil,
                                                                 animated: media.isAnimated || item.animates)
                    guard !Task.isCancelled else { return }
                    fadeIn(loaded)
                    failure = nil
                } catch {
                    if !Task.isCancelled, image == nil, item.placeholder == nil { failure = MediaFailure(error) }
                }
            }
        }
    }

    /// The picture fades in the first time it lands, unless motion is reduced
    private func fadeIn(_ loaded: UIImage) {
        guard image == nil else {
            image = loaded
            return
        }
        withAnimation(reducedMotion ? nil : .easeOut(duration: WZ.MotionDuration.normal)) { image = loaded }
    }

    private func playVideo() async {
        guard let mediaLoader else { return }
        if download.isDownloading {
            download.cancel(using: mediaLoader)
        } else {
            await download.play(media, using: mediaLoader)
        }
    }
}

struct RoomMediaView: View {
    let room: RoomSummary
    /// Replies to a picture in the chat; nil where you can't post
    var onReply: ((ChatEntry) -> Void)?
    var onShowInChat: ((ChatEntry) -> Void)?

    enum Section: String, CaseIterable, Identifiable {
        case media, docs, links
        var id: Self { self }
        var title: LocalizedStringKey {
            switch self {
            case .media: return "timeline.mediaTabMedia"
            case .docs: return "timeline.mediaTabDocs"
            case .links: return "timeline.mediaTabLinks"
            }
        }
    }

    @State private var section = Section.media
    @State private var canPost = false
    @State private var canReact = false
    @State private var reactingTo: ReactionTarget?
    @State private var forwarding: ChatEntry?
    @StateObject private var reactionPacks = PacksStore()
    @EnvironmentObject private var session: MatrixSession
    @StateObject private var mediaModel: TimelineModel
    @StateObject private var docsModel: TimelineModel
    @StateObject private var linksModel: TimelineModel
    @Environment(\.theme) private var theme

    init(room: RoomSummary, client: MudrixClient, onReply: ((ChatEntry) -> Void)? = nil,
         onShowInChat: ((ChatEntry) -> Void)? = nil) {
        self.room = room
        self.onReply = onReply
        self.onShowInChat = onShowInChat
        _mediaModel = StateObject(wrappedValue: TimelineModel(client: client, roomId: room.id, onlyTypes: [.image, .video]))
        _docsModel = StateObject(wrappedValue: TimelineModel(client: client, roomId: room.id, onlyTypes: [.file, .audio]))
        _linksModel = StateObject(wrappedValue: TimelineModel(client: client, roomId: room.id, onlyTypes: [.text, .notice, .emote]))
    }

    private var model: TimelineModel {
        switch section {
        case .media: return mediaModel
        case .docs: return docsModel
        case .links: return linksModel
        }
    }

    var body: some View {
        VStack(spacing: WZ.Space.space0) {
            Picker(String(localized: "common.show"), selection: $section) {
                ForEach(Section.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, WZ.Space.space6)
            .padding(.vertical, WZ.Space.space4)

            switch section {
            case .media: MediaGrid(model: mediaModel, actions: actions(mediaModel))
            case .docs: DocsList(model: docsModel, actions: actions(docsModel))
            case .links: LinksList(model: linksModel, actions: actions(linksModel))
            }
        }
        .background(theme.bgSecondary)
        .navigationTitle(String(localized: "timeline.mediaLinksAndDocs"))
        .navigationBarTitleDisplayMode(.inline)
        // One solid block with the tabs under it, whether or not the list below has scrolled
        .toolbarBackground(theme.bgSecondary, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .task(id: section) { await model.start() }
        .sheet(item: $forwarding) { entry in
            if let eventId = entry.eventId {
                ForwardSheet(client: mediaModel.client, fromRoomId: room.id, eventId: eventId, preview: entry.summary)
            }
        }
        .sheet(item: $reactingTo) { target in
            MediaPicker(tab: .emoji, store: reactionPacks, onEmoji: { emoji, image in
                Task { await target.model.toggleReaction(image?.url ?? emoji, on: target.entry) }
            }, onSticker: { _ in }, onGif: { _ in }, emojiOnly: true)
            .task { await reactionPacks.load(session: session, roomId: room.id) }
        }
        .task(id: room.id) {
            guard let permissions = (try? await mediaModel.client.roomDetails(roomId: room.id))?.permissions else { return }
            canPost = permissions.sendMessages
            canReact = permissions.react
        }
    }

    private func actions(_ model: TimelineModel) -> MediaViewerActions {
        MediaViewerActions(
            reply: canPost ? onReply : nil,
            react: canReact ? { key, entry in Task { await model.toggleReaction(key, on: entry) } } : nil,
            moreReactions: canReact ? { reactingTo = ReactionTarget(model: model, entry: $0) } : nil,
            forward: { entry in if entry.eventId != nil { forwarding = entry } },
            showInChat: onShowInChat
        )
    }
}

/// A picture to react to from the media tab, with the timeline it came from
private struct ReactionTarget: Identifiable {
    let model: TimelineModel
    let entry: ChatEntry
    var id: String { entry.id }
}

/// The long-press menu of one entry in the media tab: show it in the chat, copy or share it
private struct EntryMenuItems: View {
    let entry: ChatEntry
    let actions: MediaViewerActions
    var media: ChatEntry.MediaContent?
    var url: URL?
    @Environment(\.mediaLoader) private var mediaLoader

    var body: some View {
        if let showInChat = actions.showInChat, entry.eventId != nil {
            Button { showInChat(entry) } label: { Label(menu: String(localized: "timeline.showInChat"), icon: "ph-chat-circle-regular") }
        }
        if let url {
            Button { copyToClipboard(url.absoluteString, message: String(localized: "timeline.linkCopied")) } label: {
                Label(menu: String(localized: "common.copyLink"), icon: "ph-copy-regular")
            }
            ShareLink(item: url) { Label(menu: String(localized: "desktopPicker.share"), icon: "square.and.arrow.up") }
        }
        if let media, let mediaLoader {
            Button {
                Task {
                    guard let file = try? await mediaLoader.file(for: media.source, filename: media.filename, mimetype: media.mimetype) else { return }
                    ShareSheet.present(items: [file])
                }
            } label: {
                Label(menu: String(localized: "desktopPicker.share"), icon: "square.and.arrow.up")
            }
        }
    }
}

/// Groups [items] (newest first) by the month of [date]
private func monthSections<T>(_ items: [T], date: (T) -> Date) -> [(month: Date, items: [T])] {
    var result: [(month: Date, items: [T])] = []
    for item in items {
        let month = Calendar.current.dateInterval(of: .month, for: date(item))?.start ?? date(item)
        if result.last?.month == month {
            result[result.count - 1].items.append(item)
        } else {
            result.append((month, [item]))
        }
    }
    return result
}

private struct MonthHeader: View {
    let month: Date
    @Environment(\.theme) private var theme

    var body: some View {
        Text(month.formatted(.dateTime.month(.wide).year()))
            .font(.wizard(WZ.FontSize.sm, .semibold))
            .foregroundStyle(theme.textMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, WZ.Space.space4)
            .padding(.vertical, WZ.Space.space2)
            .background(theme.bgSecondary)
            .accessibilityAddTraits(.isHeader)
    }
}

private struct LoadMoreFooter: View {
    @ObservedObject var model: TimelineModel
    let isEmpty: Bool
    let emptyText: String
    let emptyIcon: String
    @Environment(\.theme) private var theme

    var body: some View {
        Group {
            if !model.reachedStart {
                ProgressView()
                    .tint(theme.textMuted)
                    .frame(maxWidth: .infinity)
                    .padding(WZ.Space.space8)
                    .task {
                        while !Task.isCancelled && !model.reachedStart {
                            await model.paginateBackwards()
                            try? await Task.sleep(for: .milliseconds(150))
                        }
                    }
            } else if isEmpty {
                EmptyState(title: emptyText, image: emptyIcon)
                    .padding(.top, WZ.Space.space10)
            }
        }
    }
}

private struct MediaGrid: View {
    @ObservedObject var model: TimelineModel
    let actions: MediaViewerActions
    @State private var openIndex: Int?

    private typealias Item = (entry: ChatEntry, media: ChatEntry.MediaContent, isVideo: Bool)

    private var items: [Item] {
        model.entries.reversed().flatMap(\.parts).compactMap { entry in
            switch entry.kind {
            case .image(let media): return (entry, media, false)
            case .video(let media): return (entry, media, true)
            default: return nil
            }
        }
    }

    var body: some View {
        let items = items
        let indexed = Array(items.enumerated())
        ScrollView {
            LazyVStack(alignment: .leading, spacing: WZ.Space.space0, pinnedViews: .sectionHeaders) {
                // Newest first, a heading per month
                ForEach(monthSections(indexed, date: { $0.element.entry.timestamp }), id: \.month) { section in
                    Section {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: WZ.Space.space1), count: 3),
                                  spacing: WZ.Space.space1) {
                            ForEach(section.items, id: \.element.entry.id) { index, item in
                                MediaThumb(media: item.media, isVideo: item.isVideo) { openIndex = index }
                                    .aspectRatio(1, contentMode: .fill)
                                    .contextMenu { EntryMenuItems(entry: item.entry, actions: actions, media: item.media) }
                            }
                        }
                    } header: {
                        MonthHeader(month: section.month)
                    }
                }
                LoadMoreFooter(model: model, isEmpty: items.isEmpty, emptyText: String(localized: "timeline.noPhotosOrVideos"), emptyIcon: "ph-images-regular")
            }
        }
        .fullScreenCover(item: Binding(get: { openIndex.map(IdentifiedInt.init) }, set: { openIndex = $0?.id })) { start in
            MediaViewer(items: items.map { MediaViewerItem(media: $0.media, entry: $0.entry, isVideo: $0.isVideo) },
                        startIndex: start.id, actions: actions, model: model)
        }
    }
}

private struct MediaThumb: View {
    let media: ChatEntry.MediaContent
    let isVideo: Bool
    /// Opening the viewer; a failed tile retries instead, like `FailedPictureTile`
    let onOpen: () -> Void
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @State private var image: UIImage?
    @State private var failed = false
    /// Bumped by a tap on a failed tile, to load it again
    @State private var attempt = 0

    private var reducedMotion: Bool { prefs.reducesMotion(systemSetting: systemReduceMotion) }

    /// A tile fades in the first time it lands, unless motion is reduced
    private func fadeIn(_ loaded: UIImage) {
        guard image == nil else {
            image = loaded
            return
        }
        withAnimation(reducedMotion ? nil : .easeOut(duration: WZ.MotionDuration.normal)) { image = loaded }
    }

    var body: some View {
        Color.clear
            .overlay {
                ZStack {
                    theme.fill
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                            .transition(.opacity)
                    } else if failed {
                        FailedPictureTile()
                    }
                }
            }
            .overlay(alignment: .bottomLeading) {
                if isVideo {
                    HStack(spacing: WZ.Space.space1) {
                        Image("ph-video-camera-regular")
                        if let duration = media.duration {
                            Text(Duration.seconds(duration).formatted(.time(pattern: .minuteSecond)))
                        }
                    }
                    .font(.wizard(WZ.FontSize.xs, .semibold))
                    .foregroundStyle(theme.textOnAccent)
                    .shadow(radius: 2)
                    .padding(WZ.Space.space2)
                }
            }
            .clipped()
            .contentShape(Rectangle())
            .onTapGesture {
                if failed {
                    failed = false
                    attempt += 1
                } else {
                    onOpen()
                }
            }
            .task(id: attempt) {
                guard let mediaLoader, let source = isVideo ? media.thumbnail : (media.thumbnail ?? media.source) else { return }
                let loaded = await mediaLoader.image(for: source, thumbnailSize: 300, animated: false)
                guard !Task.isCancelled else { return }
                if let loaded { fadeIn(loaded) }
                failed = loaded == nil && image == nil
            }
            .accessibilityLabel(isVideo ? String(localized: "timeline.summary.video") : String(localized: "timeline.photo"))
            .accessibilityAddTraits(.isButton)
    }
}

private struct DocsList: View {
    @ObservedObject var model: TimelineModel
    let actions: MediaViewerActions
    @Environment(\.theme) private var theme

    private var items: [(entry: ChatEntry, media: ChatEntry.MediaContent)] {
        model.entries.reversed().flatMap(\.parts).compactMap { entry in
            switch entry.kind {
            case .file(let media): return (entry, media)
            case .audio(let media, let isVoice, _) where !isVoice: return (entry, media)
            default: return nil
            }
        }
    }

    var body: some View {
        let items = items
        List {
            ForEach(monthSections(items, date: { $0.entry.timestamp }), id: \.month) { section in
                Section {
                    ForEach(section.items, id: \.entry.id) { item in
                        DocRow(entry: item.entry, media: item.media)
                            .contextMenu { EntryMenuItems(entry: item.entry, actions: actions, media: item.media) }
                            .listRowBackground(theme.bgSecondary)
                    }
                } header: {
                    MonthHeader(month: section.month).listRowInsets(EdgeInsets())
                }
            }
            LoadMoreFooter(model: model, isEmpty: items.isEmpty, emptyText: String(localized: "timeline.noDocuments"), emptyIcon: "ph-file-regular")
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
    }
}

/// A file with its name, size and type, opened with Quick Look
private struct DocRow: View {
    let entry: ChatEntry
    let media: ChatEntry.MediaContent
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @State private var previewURL: URL?
    @State private var loading = false

    var body: some View {
        let ext = (media.filename as NSString).pathExtension.lowercased()
        Button {
            guard let mediaLoader, !loading else { return }
            Task {
                loading = true
                previewURL = try? await mediaLoader.file(for: media.source, filename: media.filename, mimetype: media.mimetype)
                loading = false
            }
        } label: {
            HStack(spacing: WZ.Space.space5) {
                ZStack {
                    if loading {
                        ProgressView()
                    } else {
                        Image(media.mimetype?.hasPrefix("audio/") == true ? "ph-music-note-regular" : "ph-file-regular")
                            .font(.system(size: WZ.SizeIcon.lg))
                            .foregroundStyle(theme.accent)
                    }
                }
                .frame(width: WZ.Space.space12, height: WZ.Space.space12)
                .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                    Text(media.filename)
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.textPrimary)
                        .truncationMode(.middle)
                    Text(verbatim: [media.size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }, ext.isEmpty ? nil : ext]
                        .compactMap { $0 }.joined(separator: " · "))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                    Text(verbatim: "\(entry.senderName) · \(Formats.abbreviatedDate(entry.timestamp, prefs.dateFormat))")
                        .font(.wizard(WZ.FontSize.xs))
                        .foregroundStyle(theme.textMuted)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .quickLookPreview($previewURL)
    }
}

private struct LinksList: View {
    @ObservedObject var model: TimelineModel
    let actions: MediaViewerActions
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.openURL) private var openURL
    @Environment(\.theme) private var theme

    private var items: [(id: String, url: URL, entry: ChatEntry)] {
        var seen = Set<String>()
        return model.entries.reversed().flatMap { entry -> [(id: String, url: URL, entry: ChatEntry)] in
            guard case .message(let body, _, _) = entry.kind else { return [] }
            return MessageText.allWebURLs(in: entry.masked ?? body).compactMap { url in
                let id = "\(entry.id)|\(url.absoluteString)"
                guard seen.insert(id).inserted else { return nil }
                return (id, url, entry)
            }
        }
    }

    var body: some View {
        let items = items
        List {
            ForEach(monthSections(items, date: { $0.entry.timestamp }), id: \.month) { section in
                Section {
                    ForEach(section.items, id: \.id) { item in
                        Button { openURL(item.url) } label: {
                            HStack(spacing: WZ.Space.space5) {
                                Image("ph-link-simple-regular")
                                    .font(.system(size: WZ.SizeIcon.lg))
                                    .foregroundStyle(theme.accent)
                                    .frame(width: WZ.Space.space12, height: WZ.Space.space12)
                                    .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                                    Text(item.url.host?.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression) ?? item.url.absoluteString)
                                        .font(.wizard(WZ.FontSize.md, .semibold))
                                        .foregroundStyle(theme.textPrimary)
                                    Text(item.url.absoluteString)
                                        .font(.wizard(WZ.FontSize.sm))
                                        .foregroundStyle(theme.linkColor)
                                    Text(verbatim: "\(item.entry.senderName) · \(Formats.abbreviatedDate(item.entry.timestamp, prefs.dateFormat))")
                                        .font(.wizard(WZ.FontSize.sm))
                                        .foregroundStyle(theme.textMuted)
                                }
                                .lineLimit(1)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .contextMenu { EntryMenuItems(entry: item.entry, actions: actions, url: item.url) }
                        .listRowBackground(theme.bgSecondary)
                    }
                } header: {
                    MonthHeader(month: section.month).listRowInsets(EdgeInsets())
                }
            }
            LoadMoreFooter(model: model, isEmpty: items.isEmpty, emptyText: String(localized: "timeline.noLinks"), emptyIcon: "ph-link-simple-regular")
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
    }
}

extension MessageText {
    static func allWebURLs(in text: String) -> [URL] {
        webLinks(in: text).map(\.url).filter { ["http", "https"].contains($0.scheme?.lowercased() ?? "") }
    }
}
