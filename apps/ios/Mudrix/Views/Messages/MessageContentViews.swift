import AVFoundation
import AVKit
import MapKit
import MudrixCore
import QuickLook
import SwiftUI

struct ImageMessageView: View {
    let media: ChatEntry.MediaContent
    /// The message the picture is in, for the viewer's reply, react and forward
    var entry: ChatEntry?
    var isSticker = false
    var isPrivateRoom = true
    var spoiler: String?
    /// The event ids this picture is covered with, the whole gallery's when it is one ("Hide media")
    var eventIds: [String] = []
    /// The room the message is in, where the sticker's pack is looked for first
    var roomId: String?
    /// The bubble layout clips a picture with the bubble's own corner radius
    var cornerRadius: CGFloat = 14

    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @Environment(\.animatesMedia) private var animatesMedia
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @Environment(\.mediaViewerActions) private var viewerActions
    @Environment(\.mediaTimeline) private var mediaTimeline
    @ObservedObject private var hiddenMedia = HiddenMedia.shared
    @State private var image: UIImage?
    @State private var revealed = false
    @State private var holding = false
    @State private var showViewer = false
    @State private var failure: MediaFailure?
    /// Bumped by a tap on a failed picture, to load it again
    @State private var attempt = 0
    @State private var stickerLookup = false
    @State private var stickerPack: ImagePack?

    /// Whether "Hide media" covers this picture (every event of the group must be hidden)
    private var hiddenByAction: Bool { hiddenMedia.isHidden(all: eventIds) }

    private var hidden: Bool {
        guard !revealed else { return false }
        if spoiler != nil { return true }
        if hiddenByAction { return true }
        switch prefs.mediaVisibility {
        case .always: return false
        case .private: return !isPrivateRoom
        case .never: return true
        }
    }

    private var canAnimate: Bool {
        media.isAnimated || isSticker || ["image/gif", "image/webp", "image/apng"].contains(media.mimetype ?? "")
    }

    private var animate: Bool { canAnimate && (prefs.autoplayGifs || holding || animatesMedia) }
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
        return mediaLoader?.cachedImage(for: media.source, thumbnailSize: 800, animated: animate)
    }

    private var displaySize: CGSize {
        let maxWidth: CGFloat = isSticker ? 160 : 260
        let maxHeight: CGFloat = isSticker ? 160 : 320
        let width = media.width ?? maxWidth, height = media.height ?? maxWidth * 0.75
        let scale = min(maxWidth / max(width, 1), maxHeight / max(height, 1), 1)
        return CGSize(width: max(width * scale, 60), height: max(height * scale, 60))
    }

    var body: some View {
        ZStack {
            if let image = shown {
                Group {
                    if image.images != nil {
                        AnimatedImageView(image: image, contentMode: isSticker ? .scaleAspectFit : .scaleAspectFill)
                    } else {
                        Image(uiImage: image)
                            .resizable()
                            .aspectRatio(contentMode: isSticker ? .fit : .fill)
                    }
                }
                .transition(.opacity)
            } else if let failure, !hidden {
                FailedPictureTile(failure: failure)
            } else {
                BlurhashPlaceholder(hash: hidden ? nil : media.blurhash)
                ProgressView().tint(theme.textMuted)
            }
            if hidden {
                Rectangle().fill(.thinMaterial)
                if let spoiler {
                    SpoilerCover(reason: spoiler)
                } else {
                    Label(String(localized: "timeline.showMedia"), image: "ph-eye-regular")
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.textPrimary)
                }
            } else if media.isAnimated && !animate {
                Text(String(localized: "composer.gif"))
                    .font(.wizard(WZ.FontSize.xs, .bold))
                    .foregroundStyle(theme.textOnAccent)
                    .padding(.horizontal, WZ.Space.space3).padding(.vertical, WZ.Space.space1)
                    .background(theme.overlay, in: RoundedRectangle(cornerRadius: WZ.Radius.md))
                    .padding(WZ.Space.space3)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .allowsHitTesting(false)
            }
        }
        .frame(width: displaySize.width, height: displaySize.height)
        .clipShape(RoundedRectangle(cornerRadius: isSticker ? 0 : cornerRadius, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture {
            if hidden {
                revealed = true
                if hiddenByAction { hiddenMedia.reveal(eventIds) }
            } else if failure != nil {
                failure = nil
                attempt += 1
            } else if isSticker {
                openStickerPack()
            } else {
                showViewer = true
            }
        }
        .gesture(HoldGesture { holding = $0 })
        .overlay(alignment: .topTrailing) {
            if !hidden, let gifUrl = GifFavourites.receivedGifUrl(mimetype: media.mimetype, url: media.source["url"]?.string) {
                GifFavouriteStar(url: gifUrl)
            }
        }
        .task(id: "\(animate)-\(hidden)-\(attempt)") {
            guard !hidden, let mediaLoader else { return }
            do {
                let loaded = try await mediaLoader.loadImage(for: media.source, thumbnailSize: animate ? nil : 800,
                                                             animated: animate)
                guard !Task.isCancelled else { return }
                fadeIn(loaded)
                failure = nil
            } catch {
                if !Task.isCancelled, image == nil { failure = MediaFailure(error) }
            }
        }
        .fullScreenCover(isPresented: $showViewer) {
            MediaViewer(items: [MediaViewerItem(media: media, entry: entry, placeholder: shown, animates: canAnimate, spoiler: spoiler)],
                        startIndex: 0, actions: isSticker ? nil : viewerActions,
                        model: isSticker || entry == nil ? nil : mediaTimeline, isPrivateRoom: isPrivateRoom)
        }
        .sheet(item: $stickerPack) { pack in
            StickerPackSheet(pack: pack)
        }
        .accessibilityLabel(media.body)
    }

    /// Looks the pack a sticker came from up in this room first, then the others; only public packs show
    private func openStickerPack() {
        guard let url = StickerPacks.imageUrl(media.source), !stickerLookup else { return }
        stickerLookup = true
        let others = session.roomList?.joinedRooms.map(\.id) ?? []
        Task {
            let lookup = await StickerPacks.find(session: session, url: url,
                                                 roomIds: StickerPacks.roomOrder(current: roomId, others: others))
            stickerLookup = false
            switch lookup {
            case .found(let pack): stickerPack = pack
            case .unknown: CopyToast.shared.show(String(localized: "timeline.stickerPack.unknown"), .note)
            case .notPublic: CopyToast.shared.show(String(localized: "timeline.stickerPack.notPublic"), .note)
            }
        }
    }
}

/// A picture that could not be loaded: a warning tile (a lock when it couldn't be decrypted) that says why;
/// tapping it tries again (Android's `FailedPicture`). `compact` leaves only the icon, for small tiles.
struct FailedPictureTile: View {
    var failure: MediaFailure = .load
    var compact = false
    @Environment(\.theme) private var theme

    private var decrypt: Bool { failure == .decrypt }

    var body: some View {
        VStack(spacing: WZ.Space.space2) {
            Image(decrypt ? "ph-lock-regular" : "ph-warning-circle-regular")
                .font(.system(size: compact ? WZ.SizeIcon.md : WZ.SizeIcon.xl))
                .foregroundStyle(decrypt ? theme.textMuted : theme.warningColor)
            if !compact {
                Text(String(localized: decrypt ? "timeline.mediaDecryptFailed" : "timeline.mediaLoadFailed"))
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
                    .multilineTextAlignment(.center)
                Text(String(localized: "common.retry"))
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.accent)
            }
        }
        .padding(WZ.Space.space4)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.fill)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

struct ImageViewer: View {
    let image: UIImage?
    let title: String
    /// A GIF's full source, played here even when the timeline shows it still
    var animatedSource: MediaSource?
    var loader: MediaLoader?
    @Environment(\.dismiss) private var dismiss
    @State private var scale: CGFloat = 1
    @State private var animated: UIImage?

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                if let animated {
                    AnimatedImageView(image: animated, contentMode: .scaleAspectFit)
                        .scaleEffect(scale)
                        .gesture(MagnifyGesture().onChanged { scale = max(1, $0.magnification) }
                            .onEnded { _ in withAnimation { scale = 1 } })
                } else if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .scaleEffect(scale)
                        .gesture(MagnifyGesture().onChanged { scale = max(1, $0.magnification) }
                            .onEnded { _ in withAnimation { scale = 1 } })
                }
            }
            .task {
                guard let animatedSource, let loader else { return }
                if let full = await loader.image(for: animatedSource, thumbnailSize: nil, animated: true),
                   full.images != nil {
                    animated = full
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "common.done")) { dismiss() } }
                if let image {
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: Image(uiImage: image), preview: SharePreview(title, image: Image(uiImage: image)))
                    }
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}

struct VideoMessageView: View {
    let media: ChatEntry.MediaContent
    var spoiler: String?
    /// The event ids this video is covered with ("Hide media")
    var eventIds: [String] = []
    /// The bubble layout clips the video with the bubble's own corner radius
    var cornerRadius: CGFloat = WZ.Radius.lg
    /// Keep the bottom-right corner free for the bubble layout's time pill
    var durationAtLeading = false
    @State private var revealed = false
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @ObservedObject private var hiddenMedia = HiddenMedia.shared
    @State private var thumbnail: UIImage?
    @StateObject private var download = VideoDownloader()

    private var hiddenByAction: Bool { hiddenMedia.isHidden(all: eventIds) }

    /// The preview still in memory from an earlier time on screen
    private var cachedPreview: UIImage? {
        media.thumbnail.flatMap { mediaLoader?.cachedImage(for: $0, thumbnailSize: 600, animated: false) }
    }

    private var hidden: Bool {
        guard !revealed else { return false }
        return spoiler != nil || hiddenByAction
    }

    var body: some View {
        let width: CGFloat = 260
        let ratio = (media.height ?? 9) / max(media.width ?? 16, 1)
        ZStack {
            if let thumbnail = thumbnail ?? cachedPreview {
                Image(uiImage: thumbnail).resizable().scaledToFill()
            } else {
                BlurhashPlaceholder(hash: hidden ? nil : media.blurhash)
            }
            if hidden {
                Rectangle().fill(.thinMaterial)
                if let spoiler {
                    SpoilerCover(reason: spoiler)
                } else {
                    Label(String(localized: "timeline.showMedia"), image: "ph-eye-regular")
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.textPrimary)
                }
            } else {
                VideoPlayButton(download: download)
            }
            if let error = download.error {
                Text(error)
                    .font(.wizard(WZ.FontSize.xs))
                    .foregroundStyle(theme.textOnAccent)
                    .padding(WZ.Space.space3)
                    .background(theme.overlay, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(WZ.Space.space4)
            }
            if let duration = media.duration {
                Text(Duration.seconds(duration).formatted(.time(pattern: .minuteSecond)))
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.textOnAccent)
                    .padding(.horizontal, WZ.Space.space3).padding(.vertical, WZ.Space.space1)
                    .background(theme.overlay, in: Capsule())
                    .frame(maxWidth: .infinity, maxHeight: .infinity,
                           alignment: durationAtLeading ? .bottomLeading : .bottomTrailing)
                    .padding(WZ.Space.space4)
            }
        }
        .frame(width: width, height: min(width * ratio, 340))
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .onTapGesture {
            if hidden {
                withAnimation { revealed = true }
                if hiddenByAction { hiddenMedia.reveal(eventIds) }
            } else {
                Task { await play() }
            }
        }
        .task {
            guard let source = media.thumbnail, let mediaLoader else { return }
            thumbnail = await mediaLoader.image(for: source, thumbnailSize: 600, animated: false)
        }
        .accessibilityLabel(String(localized: "timeline.summary.video"))
    }

    private func play() async {
        guard let mediaLoader else { return }
        if download.isDownloading {
            download.cancel(using: mediaLoader)
        } else {
            await download.play(media, using: mediaLoader)
        }
    }
}

@MainActor
enum NativeVideoPlayer {
    static func present(url: URL) {
        guard let scene = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive }),
              var top = scene.keyWindow?.rootViewController else { return }
        while let presented = top.presentedViewController { top = presented }
        let player = AVPlayer(url: url)
        prepareToPlay(player)
        let controller = AVPlayerViewController()
        controller.player = player
        controller.modalPresentationStyle = .fullScreen
        controller.allowsPictureInPicturePlayback = true
        top.present(controller, animated: true) { controller.player?.play() }
    }

    static func prepareToPlay(_ player: AVPlayer) {
        AudioPlayback.pauseCurrent()
        AudioPlayback.currentVideo = player
        // Play sound even in silent mode, but don't touch the audio session during a call.
        let audio = AVAudioSession.sharedInstance()
        if audio.category != .playAndRecord { try? audio.setCategory(.playback, mode: .moviePlayback) }
    }
}

struct FileMessageView: View {
    let media: ChatEntry.MediaContent

    var body: some View {
        if TextFile.showsCard(filename: media.filename, mimetype: media.mimetype, size: media.size) {
            TextFileCard(media: media)
        } else {
            FileRow(media: media)
        }
    }
}

/// A file that is opened with Quick Look: an icon, its name and size
private struct FileRow: View {
    let media: ChatEntry.MediaContent
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @State private var previewURL: URL?
    @State private var loading = false

    var body: some View {
        // A plain tap gesture rather than a Button, so a long-press reaches the message menu
        HStack(spacing: WZ.Space.space5) {
            Image("ph-file-regular")
                .font(.system(size: WZ.SizeIcon.lg))
                .foregroundStyle(theme.accent)
                .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                .background(theme.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
            VStack(alignment: .leading, spacing: WZ.Space.space1) {
                Text(media.filename)
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.textPrimary)
                    .lineLimit(1)
                if let size = media.size {
                    Text(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
            }
            Spacer(minLength: 0)
            if loading { ProgressView() }
        }
        .padding(WZ.Space.space4)
        .frame(maxWidth: WZ.Size.sidebar)
        .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
        .onTapGesture { Task { await open() } }
        .quickLookPreview($previewURL)
        .pageOverChat(isOpen: previewURL != nil)
    }

    private func open() async {
        guard let mediaLoader, !loading else { return }
        loading = true
        defer { loading = false }
        previewURL = try? await mediaLoader.file(for: media.source, filename: media.filename, mimetype: media.mimetype)
    }
}

@MainActor
final class AudioPlayback: NSObject, ObservableObject, AVAudioPlayerDelegate {
    private static weak var current: AudioPlayback?
    /// A video, or the song of a link card
    static weak var currentVideo: AVPlayer?

    @Published var isPlaying = false
    @Published var isLoading = false
    @Published var progress: Double = 0
    private var player: AVAudioPlayer?
    private var timer: Timer?
    private var loading: Task<Void, Never>?

    func toggle(load: @escaping () async -> URL?) {
        if isPlaying { pause(); return }
        guard !isLoading else { return }
        if Self.current !== self { Self.pauseCurrent() }
        Self.current = self
        if player != nil { play(); return }
        isLoading = true
        loading = Task { [weak self] in
            let url = await load()
            guard let self, !Task.isCancelled else { return }
            isLoading = false
            guard let url else { return }
            // A call keeps its session, or its microphone would go silent
            if !AppServices.calls.isInCall { try? AVAudioSession.sharedInstance().setCategory(.playback) }
            player = try? AVAudioPlayer(contentsOf: url)
            player?.delegate = self
            play()
        }
    }

    private func play() {
        guard let player else { return }
        player.play()
        isPlaying = true
        timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] timer in
            guard self != nil else { return timer.invalidate() }
            Task { @MainActor in
                guard let self, let player = self.player, player.duration > 0 else { return }
                self.progress = player.currentTime / player.duration
            }
        }
    }

    func pause() {
        player?.pause()
        isPlaying = false
        timer?.invalidate()
        loading?.cancel()
        isLoading = false
    }

    static func pauseCurrent() {
        current?.pause()
        current = nil
        currentVideo?.pause()
        currentVideo = nil
    }

    func stop() {
        pause()
        player = nil
        progress = 0
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            self.isPlaying = false
            self.progress = 0
            self.timer?.invalidate()
        }
    }
}

/// The audio of an open room. It lives here because the lazy timeline drops rows that scroll away.
@MainActor
final class AudioPlaybacks {
    private var playbacks: [String: AudioPlayback] = [:]

    func playback(for entry: ChatEntry) -> AudioPlayback {
        let galleryIndex = entry.id.firstIndex(of: "#").map { String(entry.id[$0...]) } ?? ""
        let key = entry.eventId.map { $0 + galleryIndex } ?? entry.id
        if let playback = playbacks[key] { return playback }
        // While it was still sending, the message had no event ID
        let playback = playbacks.removeValue(forKey: entry.id) ?? AudioPlayback()
        playbacks[key] = playback
        return playback
    }

    func stopDeleted(in entries: [ChatEntry]) {
        guard !playbacks.isEmpty else { return }
        for entry in entries {
            guard case .redacted = entry.kind, let eventId = entry.eventId else { continue }
            for key in playbacks.keys where key == eventId || key.hasPrefix(eventId + "#") {
                playbacks.removeValue(forKey: key)?.stop()
            }
        }
    }

    func stopAll() {
        playbacks.values.forEach { $0.stop() }
        playbacks = [:]
    }
}

extension EnvironmentValues {
    @Entry var audioPlaybacks: AudioPlaybacks?
}

extension View {
    func audioPlaybacks(_ playbacks: AudioPlaybacks) -> some View {
        environment(\.audioPlaybacks, playbacks).background(AudioStopper(playbacks: playbacks))
    }
}

/// Stops the audio once the room is gone. SwiftUI can keep a removed view's state alive, and
/// `onDisappear` also runs when a thread or the settings cover the room.
private struct AudioStopper: UIViewRepresentable {
    let playbacks: AudioPlaybacks

    func makeCoordinator() -> AudioPlaybacks { playbacks }
    func makeUIView(context: Context) -> UIView { UIView() }
    func updateUIView(_ view: UIView, context: Context) {}
    static func dismantleUIView(_ view: UIView, coordinator: AudioPlaybacks) { coordinator.stopAll() }
}

struct AudioMessageView: View {
    let entry: ChatEntry
    let media: ChatEntry.MediaContent
    let isVoice: Bool
    let waveform: [Float]
    @Environment(\.audioPlaybacks) private var audioPlaybacks
    @StateObject private var ownPlayback = AudioPlayback()

    var body: some View {
        AudioPlayerView(playback: audioPlaybacks?.playback(for: entry) ?? ownPlayback,
                        media: media, isVoice: isVoice, waveform: waveform)
    }
}

private struct AudioPlayerView: View {
    @ObservedObject var playback: AudioPlayback
    let media: ChatEntry.MediaContent
    let isVoice: Bool
    let waveform: [Float]
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            Button {
                playback.toggle { [mediaLoader, media] in
                    try? await mediaLoader?.file(for: media.source, filename: media.filename, mimetype: media.mimetype)
                }
            } label: {
                Group {
                    if playback.isLoading { ProgressView().tint(theme.textOnAccent) } else {
                        Image(playback.isPlaying ? "ph-pause-fill" : "ph-play-fill")
                            .font(.system(size: WZ.SizeIcon.sm, weight: .bold))
                    }
                }
                .foregroundStyle(theme.textOnAccent)
                .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                .background(theme.accent, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(playback.isPlaying ? String(localized: "voiceMessagePlayer.pause") : String(localized: "voiceMessagePlayer.play"))

            if isVoice || !waveform.isEmpty {
                WaveformView(samples: waveform.isEmpty ? Array(repeating: 0.3, count: 32) : waveform,
                             progress: playback.progress)
                    .frame(width: WZ.SizeAvatar.xxl, height: WZ.Space.space8)
            } else {
                Text(media.filename)
                    .font(.wizard(WZ.FontSize.md, .medium))
                    .foregroundStyle(theme.textPrimary)
                    .lineLimit(1)
                    .frame(maxWidth: WZ.SizeAvatar.xxl, alignment: .leading)
            }
            if let duration = media.duration {
                Text(Duration.seconds(duration).formatted(.time(pattern: .minuteSecond)))
                    .font(.wizard(WZ.FontSize.sm).monospacedDigit())
                    .foregroundStyle(theme.textMuted)
            }
        }
        .padding(WZ.Space.space4)
        .padding(.trailing, WZ.Space.space3)
        .background(theme.fill, in: Capsule())
    }
}

struct WaveformView: View {
    let samples: [Float]
    var progress: Double = 0
    @Environment(\.theme) private var theme

    var body: some View {
        GeometryReader { geometry in
            let bars = Self.resample(samples, to: max(Int(geometry.size.width / 4), 1))
            HStack(alignment: .center, spacing: WZ.Space.space1) {
                ForEach(bars.indices, id: \.self) { index in
                    Capsule()
                        .fill(Double(index) / Double(bars.count) < progress ? theme.accent : theme.textMuted.opacity(0.6))
                        .frame(width: WZ.Space.space1, height: max(3, CGFloat(bars[index]) * geometry.size.height))
                }
            }
            .frame(maxHeight: .infinity)
        }
    }

    static func resample(_ samples: [Float], to count: Int) -> [Float] {
        guard !samples.isEmpty else { return Array(repeating: 0.1, count: count) }
        return (0..<count).map { index in
            let start = index * samples.count / count
            let end = max(start + 1, (index + 1) * samples.count / count)
            let slice = samples[start..<min(end, samples.count)]
            return min(1, slice.max() ?? 0)
        }
    }
}

struct LocationMessageView: View {
    let geoUri: String
    let description: String?
    @Environment(\.theme) private var theme
    @Environment(\.openURL) private var openURL

    private var coordinate: CLLocationCoordinate2D? {
        let parts = geoUri.replacingOccurrences(of: "geo:", with: "").split(separator: ";").first?
            .split(separator: ",").compactMap { Double($0) } ?? []
        guard parts.count >= 2 else { return nil }
        return CLLocationCoordinate2D(latitude: parts[0], longitude: parts[1])
    }

    var body: some View {
        if let coordinate {
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Map(initialPosition: .region(MKCoordinateRegion(center: coordinate, latitudinalMeters: 800,
                                                                longitudinalMeters: 800)),
                    interactionModes: []) {
                    Marker(description ?? "", coordinate: coordinate).tint(theme.accent)
                }
                .frame(width: WZ.Size.sidebar, height: WZ.SizeAvatar.xxl)
                HStack {
                    Label(description ?? String(localized: "timeline.location"), image: "ph-map-pin-regular")
                        .font(.wizard(WZ.FontSize.md, .medium))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(1)
                    Spacer()
                    Image("ph-arrow-square-out-regular").foregroundStyle(theme.textMuted)
                }
                .padding(WZ.Space.space4)
                .frame(width: WZ.Size.sidebar)
                .background(theme.fill)
            }
            .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
            .onTapGesture {
                let item = MKMapItem(placemark: MKPlacemark(coordinate: coordinate))
                item.name = description
                item.openInMaps()
            }
        } else {
            Label(description ?? geoUri, image: "ph-map-pin-regular")
                .foregroundStyle(theme.textPrimary)
        }
    }
}

struct PollMessageView: View {
    let poll: ChatEntry.PollContent
    let isOwn: Bool
    let onVote: (String) -> Void
    let onEnd: () -> Void
    @Environment(\.theme) private var theme

    private var hasVoted: Bool { poll.answers.contains(where: \.votedByMe) }
    private var showsResults: Bool { poll.hasEnded || (poll.isDisclosed && hasVoted) }

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space4) {
            Label(poll.question, image: "ph-chart-bar-horizontal-regular")
                .font(.wizard(WZ.FontSize.lg, .semibold))
                .foregroundStyle(theme.textPrimary)
            ForEach(poll.answers) { answer in
                Button {
                    onVote(answer.id)
                } label: {
                    VStack(alignment: .leading, spacing: WZ.Space.space3) {
                        HStack {
                            Image(answer.votedByMe ? "ph-check-circle-fill" : "ph-circle-regular")
                                .foregroundStyle(answer.votedByMe ? theme.accent : theme.textMuted)
                            Text(answer.text)
                                .font(.wizard(WZ.FontSize.md))
                                .foregroundStyle(theme.textPrimary)
                            Spacer()
                            if showsResults {
                                Text("\(answer.votes)")
                                    .font(.wizard(WZ.FontSize.sm, .semibold))
                                    .foregroundStyle(theme.textMuted)
                            }
                        }
                        if showsResults {
                            GeometryReader { geometry in
                                Capsule().fill(theme.fill)
                                    .overlay(alignment: .leading) {
                                        Capsule().fill(theme.accent)
                                            .frame(width: geometry.size.width * CGFloat(answer.votes)
                                                / CGFloat(max(poll.totalVotes, 1)))
                                    }
                            }
                            .frame(height: WZ.Space.space3)
                        }
                    }
                    .padding(WZ.Space.space4)
                    .background(theme.fill.opacity(0.6), in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(poll.hasEnded)
            }
            HStack {
                Text(poll.hasEnded ? L10n.format("timeline.finalResultsVotes", "\(poll.totalVotes)")
                     : showsResults || hasVoted ? L10n.format("timeline.votes", "\(poll.totalVotes)")
                     : String(localized: "timeline.tapAnOptionTo"))
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
                Spacer()
                if isOwn && !poll.hasEnded {
                    Button(String(localized: "timeline.poll.end"), action: onEnd)
                        .font(.wizard(WZ.FontSize.sm, .semibold))
                        .foregroundStyle(theme.control)
                }
            }
        }
        .padding(WZ.Space.space5)
        .frame(maxWidth: WZ.Size.panel)
        .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
    }
}

struct ReplyQuoteView: View {
    let quote: ChatEntry.ReplyQuote
    var isPrivateRoom = true
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @Environment(\.roomRoles) private var roomRoles
    @Environment(\.mediaLoader) private var mediaLoader
    @ObservedObject private var hiddenMedia = HiddenMedia.shared
    @State private var thumb: UIImage?

    /// A spoiler, "Hide media" or the media visibility setting covers the quoted picture too
    private var mediaHidden: Bool {
        if quote.spoiler || hiddenMedia.isHidden(quote.eventId) { return true }
        switch prefs.mediaVisibility {
        case .always: return false
        case .private: return !isPrivateRoom
        case .never: return true
        }
    }

    private var text: String {
        if quote.undecryptable { return String(localized: "timeline.couldNotDecrypt") }
        if let media = quote.media, let kind = quote.mediaKind {
            switch kind {
            case .image, .video: return media.shownCaption ?? quote.text
            case .sticker: return media.body
            case .audio, .file: return media.filename
            }
        }
        return quote.text.isEmpty ? String(localized: "timeline.originalMessage") : quote.text
    }

    private var thumbSource: MediaSource? {
        guard let media = quote.media, !mediaHidden else { return nil }
        switch quote.mediaKind {
        case .image, .sticker: return media.source
        case .video: return media.thumbnail
        default: return nil
        }
    }

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            Capsule().fill(theme.accent).frame(width: WZ.Space.space1)
            if quote.mediaKind != nil { mediaTile }
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(quote.senderName)
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(roomRoles.color(of: quote.sender)
                                     ?? theme.nameColor(quote.colorId.isEmpty ? quote.sender : quote.colorId, colored: prefs.colorUsernames))
                EmojiText(text: text, emotes: quote.emotes, size: WZ.FontSize.sm * 1.2)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
                    .italic(quote.undecryptable)
            }
            .lineLimit(1)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, WZ.Space.space2)
        .task(id: "\(quote.eventId)-\(mediaHidden)") {
            guard let thumbSource, let mediaLoader else {
                thumb = nil
                return
            }
            thumb = await mediaLoader.image(for: thumbSource, thumbnailSize: 96, animated: false)
        }
    }

    private var mediaTile: some View {
        ZStack {
            if let thumb, !mediaHidden {
                Image(uiImage: thumb)
                    .resizable()
                    .aspectRatio(contentMode: quote.mediaKind == .sticker ? .fit : .fill)
            } else {
                RoundedRectangle(cornerRadius: WZ.Radius.sm, style: .continuous).fill(theme.fill)
                Image(mediaHidden ? "ph-eye-slash-regular" : icon)
                    .font(.system(size: WZ.SizeIcon.sm))
                    .foregroundStyle(theme.textMuted)
            }
        }
        .frame(width: 36, height: 36)
        .clipShape(RoundedRectangle(cornerRadius: quote.mediaKind == .sticker ? 0 : WZ.Radius.sm, style: .continuous))
        .accessibilityHidden(true)
    }

    private var icon: String {
        switch quote.mediaKind {
        case .video: return "ph-video-camera-regular"
        case .audio: return "ph-waveform-regular"
        case .file: return "ph-file-regular"
        default: return "ph-image-regular"
        }
    }
}

/// A reaction's emoji, or its custom image
struct ReactionGlyph: View {
    let key: String
    var size: CGFloat = WZ.SizeIcon.sm

    var body: some View {
        if key.hasPrefix("mxc://") {
            PackThumb(url: key).frame(width: size * 1.2, height: size * 1.2)
        } else {
            Text(key).font(.system(size: size)).lineLimit(1)
        }
    }
}

/// The reaction chips under a message. A tap adds or removes your reaction, a long press opens the details
/// (`onDetails`). The last chip picks another reaction (`onAdd`).
struct ReactionsBar: View {
    let reactions: [ChatEntry.ReactionGroup]
    /// Bubble layout: the chips hang on the bubble's bottom edge, half over it, on the bubble's own side
    var bubble = false
    var own = false
    var onAdd: (() -> Void)?
    var onDetails: (() -> Void)?
    let onToggle: (String) -> Void
    @Environment(\.theme) private var theme

    private static let chipHeight: CGFloat = 30
    private static let glyphSize: CGFloat = 19

    private func chip(mine: Bool, @ViewBuilder content: () -> some View) -> some View {
        let shape = RoundedRectangle(cornerRadius: WZ.Radius.md, style: .continuous)
        return HStack(spacing: WZ.Space.space3, content: content)
            .padding(.horizontal, WZ.Space.space4)
            .frame(height: Self.chipHeight)
            .background(mine ? theme.accent.opacity(0.18) : theme.fill, in: shape)
            // Over a bubble, its colour must not show through
            .background(bubble ? theme.bgPrimary : .clear, in: shape)
            .overlay(shape.stroke(mine ? theme.accent : .clear, lineWidth: WZ.BorderWidth.thin))
            .contentShape(Rectangle())
    }

    var body: some View {
        WrapLayout(spacing: WZ.Space.space2) {
            ForEach(reactions) { reaction in
                chip(mine: reaction.reactedByMe) {
                    ReactionGlyph(key: reaction.key, size: Self.glyphSize)
                    Text("\(reaction.count)")
                        .font(.wizard(WZ.FontSize.md, .semibold).monospacedDigit())
                        .foregroundStyle(reaction.reactedByMe ? theme.textPrimary : theme.textMuted)
                }
                    .onTapGesture { onToggle(reaction.key) }
                    .onLongPressGesture(minimumDuration: 0.4) {
                        guard let onDetails else { return }
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        onDetails()
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityAddTraits(.isButton)
                    .accessibilityLabel("\(reaction.key) \(reaction.count)")
            }
            if let onAdd {
                Button(action: onAdd) {
                    chip(mine: false) {
                        Image("ph-smiley-fill")
                            .font(.system(size: Self.glyphSize))
                            .foregroundStyle(theme.textMuted)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "timeline.addReaction"))
            }
        }
        .padding(.top, bubble ? 0 : WZ.Space.space3)
        .padding(.bottom, bubble ? 0 : WZ.Space.space2)
        // Half of the chip hangs below the bubble's edge
        .offset(y: bubble ? -(Self.chipHeight / 2) : 0)
        .frame(maxWidth: .infinity, alignment: bubble && own ? .trailing : .leading)
    }
}

/// Every reaction on a message: a row of pills (tap one to add or remove your reaction, the first to pick
/// another) and everyone who reacted, you first; tapping your own row removes that reaction
struct ReactionDetailsSheet: View {
    let reactions: [ChatEntry.ReactionGroup]
    let roomId: String
    var canReact = true
    let onToggle: (String) -> Void
    let onAdd: () -> Void
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme

    private struct Reactor: Identifiable {
        let userId: String
        let key: String
        var id: String { "\(userId)\u{0}\(key)" }
    }

    var body: some View {
        let me = session.userId
        let total = reactions.reduce(0) { $0 + $1.count }
        let all = reactions.flatMap { group in group.senders.map { Reactor(userId: $0, key: group.key) } }
        let reactors = all.filter { $0.userId == me } + all.filter { $0.userId != me }
        VStack(alignment: .leading, spacing: WZ.Space.space5) {
            Text(L10n.format("timeline.reactionCount", total))
                .font(.wizard(WZ.FontSize.xl, .bold))
                .foregroundStyle(theme.textPrimary)
                .padding(.horizontal, WZ.Space.space6)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: WZ.Space.space3) {
                    if canReact {
                        pill(selected: false, label: String(localized: "timeline.addReaction"), action: onAdd) {
                            Image("ph-smiley-regular")
                                .font(.system(size: WZ.SizeIcon.md))
                                .foregroundStyle(theme.textMuted)
                                .overlay(alignment: .topTrailing) {
                                    Image("ph-plus-bold")
                                        .font(.system(size: WZ.SizeIcon.xs * 0.7))
                                        .foregroundStyle(theme.textMuted)
                                        .offset(x: WZ.Space.space2, y: -WZ.Space.space1)
                                }
                        }
                    }
                    ForEach(reactions) { group in
                        pill(selected: group.reactedByMe, label: "\(group.key) \(group.count)",
                             action: { onToggle(group.key) }) {
                            HStack(spacing: WZ.Space.space2) {
                                ReactionGlyph(key: group.key, size: WZ.SizeIcon.md)
                                Text("\(group.count)").font(.wizard(WZ.FontSize.md, .semibold).monospacedDigit())
                            }
                        }
                        .disabled(!canReact)
                    }
                }
                .padding(.horizontal, WZ.Space.space6)
            }
            ScrollView {
                LazyVStack(spacing: WZ.Space.space0) {
                    ForEach(reactors) { reactor in
                        ReactorRow(roomId: roomId, userId: reactor.userId, key: reactor.key,
                                   isMe: reactor.userId == me, canRemove: reactor.userId == me && canReact) {
                            onToggle(reactor.key)
                        }
                    }
                }
            }
        }
        .padding(.top, WZ.Space.space8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(theme.bgSecondary.ignoresSafeArea())
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func pill<Content: View>(selected: Bool, label: String, action: @escaping () -> Void,
                                     @ViewBuilder content: () -> Content) -> some View {
        Button(action: action) {
            content()
                .foregroundStyle(selected ? theme.accent : theme.textPrimary)
                .padding(.horizontal, WZ.Space.space5)
                .frame(minWidth: WZ.Space.space12, minHeight: WZ.Space.space10)
                .background(selected ? theme.accent.opacity(0.18) : theme.fill, in: Capsule())
                .overlay(Capsule().stroke(selected ? theme.accent : theme.border, lineWidth: WZ.BorderWidth.thin))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// One person's reaction in the reaction details; your own row says a tap removes it
private struct ReactorRow: View {
    let roomId: String
    let userId: String
    let key: String
    let isMe: Bool
    /// Your own reaction, in a room where you may react: a tap removes it
    let canRemove: Bool
    let onRemove: () -> Void
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var name: String?

    var body: some View {
        Button(action: onRemove) {
            HStack(spacing: WZ.Space.space5) {
                ReceiptAvatar(roomId: roomId, userId: userId, size: WZ.SizeAvatar.md)
                VStack(alignment: .leading, spacing: WZ.Space.space0) {
                    Text(isMe ? String(localized: "nav.you") : (name ?? userId))
                        .font(.wizard(WZ.FontSize.lg, .medium))
                        .foregroundStyle(theme.textPrimary)
                    if canRemove {
                        Text(String(localized: "timeline.reactionTapToRemove"))
                            .font(.wizard(WZ.FontSize.sm))
                            .foregroundStyle(theme.textMuted)
                    }
                }
                .lineLimit(1)
                Spacer(minLength: WZ.Space.space4)
                ReactionGlyph(key: key, size: WZ.SizeIcon.lg)
            }
            .padding(.horizontal, WZ.Space.space6)
            .padding(.vertical, WZ.Space.space3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .allowsHitTesting(canRemove)
        .task(id: userId) { if !isMe { name = await session.memberProfile(userId, in: roomId).name } }
    }
}

struct ReadReceiptsView: View {
    let roomId: String
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    let userIds: [String]
    var readAt: [String: Date] = [:]
    @Environment(\.theme) private var theme
    @State private var showList = false

    var body: some View {
        // Up to four faces; with more, three and a "+N" for the rest
        let visible = userIds.prefix(userIds.count > 4 ? 3 : 4)
        let overflow = userIds.count - visible.count
        Button { showList = true } label: {
            HStack(spacing: -WZ.Space.space2) {
                ForEach(visible, id: \.self) { userId in
                    ReceiptAvatar(roomId: roomId, userId: userId, size: 16)
                        .overlay(Circle().stroke(theme.bgPrimary, lineWidth: WZ.BorderWidth.thin))
                }
                if overflow > 0 {
                    Text("+\(overflow)")
                        .font(.wizard(WZ.FontSize.xs, .semibold))
                        .foregroundStyle(theme.textMuted)
                        .padding(.leading, WZ.Space.space4)
                }
            }
            .padding(.vertical, WZ.Space.space1)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.format("timeline.seenBy", userIds.count))
        .sheet(isPresented: $showList) {
            NavigationStack {
                ThemedList {
                    ForEach(userIds, id: \.self) { userId in
                        HStack(spacing: WZ.Space.space5) {
                            ReceiptAvatar(roomId: roomId, userId: userId, size: 32)
                            ReceiptName(roomId: roomId, userId: userId)
                            Spacer()
                            if let date = readAt[userId] {
                                Text(verbatim: Calendar.current.isDateInToday(date)
                                     ? Formats.time(date, prefs.timeFormat)
                                     : Formats.abbreviatedDateTime(date, prefs.dateFormat, prefs.timeFormat))
                                    .font(.wizard(WZ.FontSize.sm))
                                    .foregroundStyle(theme.textMuted)
                            }
                        }
                    }
                }
                .navigationTitle(String(localized: "timeline.seenByTitle"))
                .navigationBarTitleDisplayMode(.inline)
            }
            .presentationDetents([.medium, .large])
        }
    }
}

extension EnvironmentValues {
    /// The room's threads with unread replies, by root event id, for the dots on thread pills
    @Entry var threadUnreads: [String: ThreadUnread] = [:]
}

struct ThreadSummaryBadge: View {
    let thread: ThreadSummaryView
    let roomId: String
    let rootId: String?
    let onOpen: () -> Void
    @Environment(\.theme) private var theme
    @Environment(\.threadUnreads) private var threadUnreads

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: WZ.Space.space3) {
                if let sender = thread.latestSender {
                    ReceiptAvatar(roomId: roomId, userId: sender, size: WZ.SizeAvatar.xs, persona: thread.latestPersona)
                        .overlay(alignment: .bottomTrailing) {
                            // Unread replies: an accent dot, red when one mentions the user
                            if let unread = rootId.flatMap({ threadUnreads[$0] }) {
                                UnreadDot(mention: unread.mentions > 0)
                                    .overlay(Circle().stroke(theme.fill, lineWidth: WZ.BorderWidth.thick))
                                    .offset(x: WZ.Space.space1, y: WZ.Space.space1)
                            }
                        }
                }
                Text(L10n.format("timeline.threadReplies", thread.replies))
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.accent)
                if let preview {
                    Text(preview)
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: WZ.Space.space0)
                Image("ph-caret-right-bold")
                    .font(.system(size: WZ.SizeIcon.xs))
                    .foregroundStyle(theme.textMuted)
            }
            .padding(.horizontal, WZ.Space.space4)
            .padding(.vertical, WZ.Space.space3)
            .frame(maxWidth: WZ.Size.panel, alignment: .leading)
            .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
        }
        .buttonStyle(.plain)
        .padding(.top, WZ.Space.space2)
        .accessibilityHint(String(localized: "timeline.openThread"))
    }

    private var preview: String? {
        if thread.latestRedacted { return String(localized: "timeline.messageDeleted") }
        let line = thread.latestSummary?.split(separator: "\n").first.map { $0.trimmingCharacters(in: .whitespaces) }
        if let line, !line.isEmpty {
            return (thread.latestPersona?.displayName ?? thread.latestSenderName).map { "\($0): \(line)" } ?? line
        }
        return thread.latestUndecryptable ? String(localized: "timeline.couldNotDecrypt") : nil
    }
}

private struct ReceiptAvatar: View {
    let roomId: String
    @EnvironmentObject private var session: MatrixSession
    let userId: String
    let size: CGFloat
    /// The persona the message was sent with: its name and avatar instead of the member's
    var persona: PersonaView?
    @State private var name: String?
    @State private var url: String?

    var body: some View {
        AvatarView(name: persona?.displayName ?? name ?? userId, url: persona.avatar(or: url), id: userId, size: size)
            .task(id: userId) {
                let profile = await session.memberProfile(userId, in: roomId)
                name = profile.name
                url = profile.avatarUrl
            }
    }
}

private struct ReceiptName: View {
    let roomId: String
    @EnvironmentObject private var session: MatrixSession
    let userId: String
    @Environment(\.theme) private var theme
    @State private var name: String?

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space0) {
            Text(name ?? userId).font(.wizard(WZ.FontSize.lg, .medium)).foregroundStyle(theme.textPrimary)
            if name != nil { Text(userId).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted) }
        }
        .lineLimit(1)
        .task(id: userId) { name = await session.memberProfile(userId, in: roomId).name }
    }
}

private struct HoldGesture: UIGestureRecognizerRepresentable {
    let onChange: (Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        press.minimumPressDuration = 0.2
        press.delegate = context.coordinator
        return press
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began: onChange(true)
        case .ended, .cancelled, .failed: onChange(false)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ recognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}
