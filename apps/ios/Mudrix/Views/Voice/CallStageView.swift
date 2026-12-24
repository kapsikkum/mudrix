import LiveKit
import MudrixCore
import SwiftUI

struct CallStageView: View {
    let room: RoomSummary

    @EnvironmentObject private var calls: CallManager
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @State private var volumeFor: CallParticipantInfo?
    @State private var streamVolumeFor: CallParticipantInfo?
    @State private var focusedScreen: String?

    private var screenShares: [CallParticipantInfo] { calls.participants.filter { $0.screenTrack != nil } }

    var body: some View {
        ScrollView {
            VStack(spacing: WZ.Space.space5) {
                if calls.reconnecting {
                    Label(String(localized: "call.statusReconnecting"), image: "ph-wifi-slash-regular")
                        .font(.wizard(WZ.FontSize.sm, .semibold))
                        .foregroundStyle(theme.warningColor)
                }
                if let watch = calls.watch {
                    WatchTogetherStage(watch: watch, room: room)
                }
                ForEach(screenShares) { participant in
                    if let track = participant.screenTrack {
                        ScreenShareTile(roomId: room.id, participant: participant, track: track) {
                            streamVolumeFor = participant
                        }
                    }
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: WZ.Space.space5)], spacing: WZ.Space.space5) {
                    ForEach(calls.participants) { participant in
                        ParticipantTile(roomId: room.id, participant: participant)
                            .onTapGesture { if !participant.isLocal { volumeFor = participant } }
                            .contextMenu { if !participant.isLocal { tileMenu(participant) } }
                    }
                }
            }
            .padding(WZ.Space.space6)
            .animation(.easeOut(duration: WZ.MotionDuration.normal), value: calls.participants)
        }
        .overlay {
            if calls.state == .joining {
                ProgressView(String(localized: "call.statusConnecting"))
                    .tint(theme.accent)
                    .padding(WZ.Space.space7)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
            }
        }
        // Names on the tiles take the space's cosmetic role colours, as the web's call stage does
        .roomRoles(for: room.id)
        .sheet(item: $volumeFor) { participant in
            VolumeSheet(roomId: room.id, userId: participant.userId)
                .presentationDetents([.height(260)])
        }
        .sheet(item: $streamVolumeFor) { participant in
            VolumeSheet(roomId: room.id, userId: participant.userId, stream: true)
                .presentationDetents([.height(200)])
        }
    }

    @ViewBuilder
    private func tileMenu(_ participant: CallParticipantInfo) -> some View {
        Button {
            calls.toggleLocalMute(participant.userId)
        } label: {
            participant.locallyMuted
                ? Label(String(localized: "call.unmuteForMe"), image: "ph-speaker-high-regular")
                : Label(String(localized: "call.muteForMe"), image: "ph-speaker-slash-regular")
        }
        Button { volumeFor = participant } label: { Label(String(localized: "call.volume"), image: "ph-sliders-regular") }
        // Only their soundboard clips are silenced, on this device (Settings > Soundboard lists who is muted)
        Button {
            if prefs.soundboardMutedUsers.contains(participant.userId) {
                prefs.soundboardMutedUsers.removeAll { $0 == participant.userId }
            } else {
                prefs.soundboardMutedUsers.append(participant.userId)
            }
        } label: {
            prefs.soundboardMutedUsers.contains(participant.userId)
                ? Label(String(localized: "soundboard.person.unmute"), image: "ph-bell-regular")
                : Label(String(localized: "soundboard.person.mute"), image: "ph-bell-slash-regular")
        }
    }
}

private struct ParticipantTile: View {
    let roomId: String
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var calls: CallManager
    let participant: CallParticipantInfo
    @Environment(\.theme) private var theme
    @Environment(\.roomRoles) private var roomRoles
    @State private var name: String?
    @State private var avatarUrl: String?
    /// Only a camera that has shown a frame can leave a still one behind
    @State private var hadCamera = false

    private var label: String {
        let name = name ?? participant.userId
        if participant.isOwnOtherDevice { return L10n.format("call.ownOtherDevice", name) }
        return name
    }

    /// The live camera, or the paused one whose last frame fills an idle tile
    private var stillTrack: VideoTrack? {
        participant.cameraTrack ?? (hadCamera ? participant.cameraStillTrack : nil)
    }
    private var cameraPaused: Bool { participant.cameraTrack == nil && stillTrack != nil }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous).fill(theme.fill)
            if let track = stillTrack {
                SwiftUIVideoView(track, layoutMode: .fill)
                    .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
                    .overlay(Color.black.opacity(cameraPaused ? 0.45 : 0))
            } else {
                CosmeticAvatar(userId: participant.userId, name: name ?? participant.userId,
                               url: avatarUrl, size: WZ.SizeAvatar.lg)
                    .opacity(participant.connected ? 1 : 0.5)
            }
            if prefs.showCallReactions, let reaction = participant.reaction {
                Text(reaction)
                    .font(.system(size: WZ.SizeIcon.xxl))
                    .transition(.scale.combined(with: .opacity))
                    .id(reaction)
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .overlay {
            RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous)
                .stroke(participant.speaking ? theme.success : .clear, lineWidth: WZ.BorderWidth.thick)
        }
        .overlay(alignment: .topLeading) {
            HStack(spacing: WZ.Space.space2) {
                if cameraPaused {
                    Image("ph-video-camera-slash-regular")
                        .font(.system(size: WZ.SizeIcon.xs, weight: .bold))
                        .foregroundStyle(theme.textPrimary)
                        .frame(width: WZ.Space.space8, height: WZ.Space.space8)
                        .background(.regularMaterial, in: Circle())
                        .accessibilityHidden(true)
                }
                if participant.keyMissing {
                    Label(String(localized: "call.keyMissing"), image: "ph-key-regular")
                        .font(.wizard(WZ.FontSize.xs, .semibold))
                        .foregroundStyle(theme.warningColor)
                        .lineLimit(1)
                        .padding(.horizontal, WZ.Space.space4)
                        .padding(.vertical, WZ.Space.space2)
                        .background(.regularMaterial, in: Capsule())
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(String(localized: "call.keyMissing"))
                        .accessibilityHint(String(localized: participant.isLocal ? "call.keyMissingSelfHint"
                                                                                  : "call.keyMissingHint"))
                }
            }
            .padding(WZ.Space.space4)
        }
        .overlay(alignment: .topTrailing) {
            if prefs.showCallReactions, participant.handRaised {
                Text("🖐️")
                    .font(.system(size: WZ.SizeIcon.md))
                    .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                    .background(.regularMaterial, in: Circle())
                    .padding(WZ.Space.space4)
            }
        }
        .overlay(alignment: .bottomLeading) {
            HStack(spacing: WZ.Space.space2) {
                if participant.micMuted || participant.locallyMuted {
                    Image(participant.locallyMuted ? "ph-speaker-slash-regular" : "ph-microphone-slash-regular")
                        .font(.system(size: WZ.SizeIcon.xs, weight: .bold))
                        .foregroundStyle(theme.danger)
                }
                Text(label)
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(roomRoles.color(of: participant.userId) ?? theme.textPrimary)
                    .lineLimit(1)
                if !participant.connected {
                    ProgressView().controlSize(.mini)
                }
            }
            .foregroundStyle(theme.textPrimary)
            .padding(.horizontal, WZ.Space.space4)
            .padding(.vertical, WZ.Space.space2)
            .background(.regularMaterial, in: Capsule())
            .padding(WZ.Space.space4)
        }
        .animation(.spring(duration: WZ.MotionDuration.slow), value: participant.reaction)
        .animation(.easeOut(duration: WZ.MotionDuration.fast), value: participant.speaking)
        .onChange(of: participant.cameraTrack != nil) { _, live in
            if live { hadCamera = true }
        }
        .onAppear { if participant.cameraTrack != nil { hadCamera = true } }
        .accessibilityElement(children: .combine)
        .accessibilityHint(participant.isLocal ? "" : String(localized: "call.volumeHint"))
        // Your own live camera gets a button to switch between the front and back camera
        .overlay(alignment: .bottomTrailing) {
            if participant.isLocal && participant.cameraTrack != nil {
                Button { calls.flipCamera() } label: {
                    Image("ph-camera-rotate-regular")
                        .font(.system(size: WZ.SizeIcon.md))
                        .foregroundStyle(theme.textPrimary)
                        .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                        .background(.regularMaterial, in: Circle())
                }
                .buttonStyle(.plain)
                .padding(WZ.Space.space4)
                .accessibilityLabel(String(localized: "call.switchCamera"))
            }
        }
        .task(id: participant.userId) {
            let profile = await session.memberProfile(participant.userId, in: roomId)
            name = profile.name
            avatarUrl = profile.avatarUrl
        }
    }
}

private struct ScreenShareTile: View {
    let roomId: String
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var calls: CallManager
    let participant: CallParticipantInfo
    let track: VideoTrack
    let onStreamVolume: () -> Void
    @Environment(\.theme) private var theme
    @Environment(\.roomRoles) private var roomRoles
    @State private var name: String?

    var body: some View {
        content
            .aspectRatio(16 / 9, contentMode: .fit)
            .background(theme.bgTertiary, in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
            .overlay(alignment: .bottomLeading) {
                Label(L10n.format("call.userScreen", "\(name ?? participant.userId)"), image: "ph-monitor-arrow-up-regular")
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(roomRoles.color(of: participant.userId) ?? theme.textPrimary)
                    .padding(.horizontal, WZ.Space.space4)
                    .padding(.vertical, WZ.Space.space2)
                    .background(.regularMaterial, in: Capsule())
                    .padding(WZ.Space.space4)
            }
            // On your own share: how many people are watching it
            .overlay(alignment: .topLeading) {
                if participant.isLocal, !participant.screenWatchers.isEmpty {
                    let count = participant.screenWatchers.count
                    HStack(spacing: WZ.Space.space2) {
                        Image("ph-eye-regular").font(.system(size: WZ.SizeIcon.xs, weight: .bold))
                        Text(verbatim: "\(count)")
                    }
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.textPrimary)
                    .padding(.horizontal, WZ.Space.space4)
                    .padding(.vertical, WZ.Space.space2)
                    .background(.regularMaterial, in: Capsule())
                    .padding(WZ.Space.space4)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(L10n.plural("call.streamViewers", count: count, count))
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if hasMenu {
                    Menu { menuItems } label: { TileMenuLabel() }
                        .menuOrder(.fixed)
                        .tint(theme.textPrimary)
                        .padding(WZ.Space.space4)
                }
            }
            .contextMenu { if hasMenu { menuItems } }
            .task(id: participant.userId) {
                name = await session.memberProfile(participant.userId, in: roomId).name
            }
    }

    /// Your own share stays hidden unless you turn its preview on, so it doesn't show itself over and over
    @ViewBuilder private var content: some View {
        if participant.isLocal && !calls.showOwnScreen {
            VStack(spacing: WZ.Space.space4) {
                Image("ph-monitor-arrow-up-regular")
                    .font(.system(size: WZ.SizeIcon.xl))
                    .accessibilityHidden(true)
                Text(String(localized: "call.ownScreenHidden"))
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .multilineTextAlignment(.center)
            }
            .foregroundStyle(theme.textPrimary)
            .padding(WZ.Space.space6)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            SwiftUIVideoView(track, layoutMode: .fit)
        }
    }

    private var hasMenu: Bool { participant.isLocal || participant.screenAudio }

    @ViewBuilder private var menuItems: some View {
        if participant.isLocal {
            Toggle(isOn: $calls.showOwnScreen) {
                Label(menu: String(localized: "call.showOwnScreen"), icon: "ph-monitor-regular")
            }
            Button(role: .destructive) {
                if calls.screenSharing { calls.toggleScreenShare() }
            } label: {
                Label(menu: String(localized: "call.stopSharingScreen"), icon: "ph-monitor-arrow-up-regular", destructive: true)
            }
        } else if participant.screenAudio {
            Button(action: onStreamVolume) {
                Label(menu: String(localized: "call.streamVolume"), icon: "ph-speaker-high-regular")
            }
        }
    }
}

/// The round more button on a call tile
struct TileMenuLabel: View {
    var body: some View {
        Image("ph-dots-three-bold")
            .font(.system(size: 16, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: 28, height: 28)
            .background(.black.opacity(0.6), in: Circle())
            .contentShape(Circle())
            .accessibilityLabel(String(localized: "common.moreOptions"))
    }
}

private struct VolumeSheet: View {
    let roomId: String
    @EnvironmentObject private var session: MatrixSession
    let userId: String
    /// The volume of their screen share's sound instead of their voice
    var stream = false
    @EnvironmentObject private var calls: CallManager
    @Environment(\.theme) private var theme
    @State private var name: String?
    @State private var avatarUrl: String?

    private var participant: CallParticipantInfo? { calls.participants.first { $0.userId == userId } }
    private var level: Double { (stream ? participant?.streamVolume : participant?.volume) ?? 1 }

    var body: some View {
        VStack(spacing: WZ.Space.space6) {
            HStack(spacing: WZ.Space.space5) {
                AvatarView(name: name ?? userId, url: avatarUrl, id: userId, size: WZ.SizeAvatar.md)
                Text(stream ? L10n.format("call.screenShareOf", name ?? userId) : name ?? userId)
                    .font(.wizard(WZ.FontSize.lg, .semibold)).foregroundStyle(theme.textPrimary).lineLimit(1)
                Spacer()
            }
            VStack(alignment: .leading, spacing: WZ.Space.space3) {
                HStack {
                    Text(String(localized: stream ? "call.streamVolume" : "call.volume")).font(.wizard(WZ.FontSize.md, .medium))
                    Spacer()
                    Text("\(Int((level * 100).rounded()))%")
                        .font(.wizard(WZ.FontSize.md).monospacedDigit())
                        .foregroundStyle(theme.textMuted)
                }
                HStack(spacing: WZ.Space.space4) {
                    Image("ph-speaker-none-regular").foregroundStyle(theme.textMuted)
                    Slider(value: Binding(get: { level },
                                          set: { stream ? calls.setStreamVolume($0, for: userId) : calls.setVolume($0, for: userId) }),
                           in: 0...(stream ? 1 : 2))
                        .tint(theme.accent)
                    Image("ph-speaker-high-regular").foregroundStyle(theme.textMuted)
                }
            }
            if !stream {
                Toggle(String(localized: "call.muteForMe"), isOn: Binding(get: { participant?.locallyMuted ?? false },
                                                    set: { _ in calls.toggleLocalMute(userId) }))
                    .font(.wizard(WZ.FontSize.md, .medium))
                    .tint(theme.accent)
            }
        }
        .foregroundStyle(theme.textPrimary)
        .padding(WZ.Space.space8)
        .task {
            let profile = await session.memberProfile(userId, in: roomId)
            name = profile.name
            avatarUrl = profile.avatarUrl
        }
    }
}
