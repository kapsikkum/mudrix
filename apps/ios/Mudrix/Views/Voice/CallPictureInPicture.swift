import AVKit
import LiveKit
import SwiftUI

/// Hands a joined call to a picture-in-picture window when the app goes to the background, while the
/// experimental setting (Audio & video > Video, off by default) is on
struct CallPictureInPictureSource: UIViewRepresentable {
    @EnvironmentObject private var calls: CallManager
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var notifier: MessageNotifier
    @Environment(\.theme) private var theme
    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(CallPictureInPicture.enabledKey) private var pictureInPicture = false

    func makeCoordinator() -> CallPictureInPicture { CallPictureInPicture() }

    func makeUIView(context: Context) -> UIView {
        let source = UIView()
        source.isUserInteractionEnabled = false
        context.coordinator.setUp(source: source, calls: calls, notifier: notifier)
        return source
    }

    func updateUIView(_ source: UIView, context: Context) {
        let content = CallPictureInPictureContent()
            .environmentObject(calls)
            .environmentObject(session)
            .environmentObject(prefs)
            .environment(\.theme, theme)
            .environment(\.mediaLoader, mediaLoader)
        context.coordinator.update(content: AnyView(content), enabled: pictureInPicture && calls.state == .joined,
                                   active: scenePhase == .active,
                                   landscape: CallPictureInPicture.watching(calls) != nil
                                       || CallPictureInPicture.featured(calls.participants)?.screen == true)
    }
}

@MainActor
final class CallPictureInPicture: NSObject, AVPictureInPictureControllerDelegate {
    /// Who the small window shows: a screen share first, then whoever is or was last speaking
    struct Featured {
        let participant: CallParticipantInfo
        let screen: Bool
        var track: VideoTrack? { screen ? participant.screenTrack : participant.cameraTrack }
    }

    static let enabledKey = "io.github.kapsikkum.mudrix.call.pictureInPicture"

    private var controller: AVPictureInPictureController?
    private weak var source: UIView?
    private let window = AVPictureInPictureVideoCallViewController()
    private let host = UIHostingController(rootView: AnyView(EmptyView()))
    private weak var calls: CallManager?
    private weak var notifier: MessageNotifier?

    static func watching(_ calls: CallManager) -> WatchState? {
        guard let watch = calls.watch, let state = watch.state, watch.watchingVideoId == state.videoId else { return nil }
        return state
    }

    static func featured(_ participants: [CallParticipantInfo], lastSpeaker: String? = nil) -> Featured? {
        let others = participants.filter { !$0.isLocal && $0.connected }
        if let sharing = others.first(where: { $0.screenTrack != nil }) {
            return Featured(participant: sharing, screen: true)
        }
        let person = others.first(where: \.speaking) ?? others.first { $0.identity == lastSpeaker }
            ?? others.first { $0.cameraTrack != nil } ?? others.first ?? participants.first(where: \.isLocal)
        return person.map { Featured(participant: $0, screen: false) }
    }

    func setUp(source: UIView, calls: CallManager, notifier: MessageNotifier) {
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return }
        self.calls = calls
        self.notifier = notifier
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        window.addChild(host)
        window.view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: window.view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: window.view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: window.view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: window.view.bottomAnchor),
        ])
        host.didMove(toParent: window)
        self.source = source
    }

    /// The controller only exists while the setting is on and you're in a call, so nothing else can start it
    func update(content: AnyView, enabled: Bool, active: Bool, landscape: Bool) {
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return }
        host.rootView = content
        window.preferredContentSize = landscape ? CGSize(width: 1920, height: 1080) : CGSize(width: 1080, height: 1920)
        guard enabled else {
            if let controller {
                controller.canStartPictureInPictureAutomaticallyFromInline = false
                if controller.isPictureInPictureActive { controller.stopPictureInPicture() }
                self.controller = nil
            }
            return
        }
        if controller == nil, let source {
            let controller = AVPictureInPictureController(
                contentSource: .init(activeVideoCallSourceView: source, contentViewController: window))
            controller.delegate = self
            self.controller = controller
        }
        guard let controller else { return }
        controller.canStartPictureInPictureAutomaticallyFromInline = true
        if controller.isPictureInPictureActive, active {
            controller.stopPictureInPicture()
        }
    }

    /// Back from the small window: to the voice room's call, or the full-screen call
    nonisolated func pictureInPictureController(
        _ pictureInPictureController: AVPictureInPictureController,
        restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void
    ) {
        Task { @MainActor in
            if let calls, calls.isInCall, let room = calls.room {
                if room.isVoice { notifier?.roomToOpen = room.id } else { calls.showCallScreen = true }
            }
            completionHandler(true)
        }
    }
}

/// The call in the small window: one person's video or picture, or what's playing in Watch Together
private struct CallPictureInPictureContent: View {
    @EnvironmentObject private var calls: CallManager
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @State private var lastSpeaker: String?
    @State private var name: String?
    @State private var avatarUrl: String?

    var body: some View {
        let featured = CallPictureInPicture.featured(calls.participants, lastSpeaker: lastSpeaker)
        let participant = featured?.participant
        let watching = CallPictureInPicture.watching(calls) != nil
        ZStack {
            theme.bgPrimary
            if watching {
                PictureInPictureWatch()
            } else if let featured, let participant {
                let label = name ?? participant.userId
                if let track = featured.track {
                    SwiftUIVideoView(track, layoutMode: featured.screen ? .fit : .fill, renderMode: .sampleBuffer)
                        .transition(.opacity)
                } else {
                    AvatarView(name: label, url: avatarUrl, id: participant.userId, size: WZ.SizeAvatar.xl)
                        .overlay {
                            Circle()
                                .stroke(participant.speaking ? theme.success : .clear, lineWidth: WZ.BorderWidth.thick)
                                .padding(-WZ.Space.space3)
                        }
                }
                if prefs.showCallReactions, let reaction = participant.reaction {
                    Text(reaction)
                        .font(.system(size: WZ.SizeIcon.xxl))
                        .transition(.scale.combined(with: .opacity))
                        .id(reaction)
                }
            }
        }
        .overlay(alignment: .bottomLeading) {
            if !watching, let participant {
                HStack(spacing: WZ.Space.space2) {
                    if participant.micMuted {
                        Image("ph-microphone-slash-regular")
                            .font(.system(size: WZ.SizeIcon.xs, weight: .bold))
                            .foregroundStyle(theme.danger)
                    }
                    Text(name ?? participant.userId)
                        .font(.wizard(WZ.FontSize.sm, .semibold))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(1)
                }
                .padding(.horizontal, WZ.Space.space4)
                .padding(.vertical, WZ.Space.space2)
                .background(.regularMaterial, in: Capsule())
                .padding(WZ.Space.space4)
            }
        }
        .animation(.default, value: participant?.identity)
        .ignoresSafeArea()
        .onChange(of: calls.participants.first { !$0.isLocal && $0.speaking }?.identity) { _, speaker in
            if let speaker { lastSpeaker = speaker }
        }
        .task(id: participant?.userId) {
            guard let userId = participant?.userId else { return }
            let profile = await session.memberProfile(userId, in: calls.room?.id)
            name = profile.name
            avatarUrl = profile.avatarUrl
        }
    }
}

/// The YouTube player can't run in the small window, so it says Watch Together is playing
private struct PictureInPictureWatch: View {
    @Environment(\.theme) private var theme

    var body: some View {
        ZStack {
            Color.black
            Label(String(localized: "call.watchTogether.name"), image: "ph-youtube-logo-fill")
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, WZ.Space.space4)
                .padding(.vertical, WZ.Space.space2)
                .background(theme.accent, in: Capsule())
        }
    }
}
