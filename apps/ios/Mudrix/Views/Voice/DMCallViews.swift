import MudrixCore
import SwiftUI

struct IncomingCallBanner: View {
    let call: RingingCall
    @EnvironmentObject private var calls: CallManager
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var name: String?
    @State private var avatarUrl: String?
    @State private var pulse = false

    private var kindLabel: String {
        let kind = call.voiceOnly ? String(localized: "call.incomingVoiceCall") : String(localized: "call.incomingVideoCall")
        guard let room = session.roomList?.room(id: call.roomId), !room.isDirect else { return kind }
        return "\(kind) · \(room.displayName)"
    }

    var body: some View {
        HStack(spacing: WZ.Space.space5) {
            AvatarView(name: name ?? call.callerName ?? call.callerId, url: avatarUrl, id: call.callerId, size: WZ.SizeAvatar.lg)
                .overlay(Circle().stroke(theme.success, lineWidth: WZ.BorderWidth.thick).scaleEffect(pulse ? 1.25 : 1).opacity(pulse ? 0 : 1))
            VStack(alignment: .leading, spacing: WZ.Space.space1) {
                Text(name ?? call.callerName ?? call.callerId)
                    .font(.wizard(WZ.FontSize.lg, .semibold))
                    .foregroundStyle(theme.textPrimary)
                    .lineLimit(1)
                Label(kindLabel, image: call.voiceOnly ? "ph-phone-regular" : "ph-video-camera-regular")
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
            Spacer(minLength: 4)
            round("ph-phone-x-regular", color: theme.danger, label: "common.decline") { calls.declineIncoming(session: session) }
            round(call.voiceOnly ? "ph-phone-regular" : "ph-video-camera-regular", color: theme.success, label: "common.accept") {
                calls.acceptIncoming(session: session)
            }
        }
        .padding(WZ.Space.space5)
        .floatingGlass(in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
        .padding(.horizontal, WZ.Space.space5)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.format("call.incomingFrom", "\(name ?? call.callerId)"))
        .task(id: call.callerId) {
            let profile = await session.memberProfile(call.callerId, in: call.roomId)
            name = profile.name
            avatarUrl = profile.avatarUrl
        }
        .onAppear {
            withAnimation(.easeOut(duration: 1.2).repeatForever(autoreverses: false)) { pulse = true }
        }
        .sensoryFeedback(.impact(weight: .heavy), trigger: pulse)
    }

    private func round(_ icon: String, color: Color, label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(icon)
                .font(.system(size: WZ.SizeIcon.md, weight: .semibold))
                .foregroundStyle(theme.textOnAccent)
                .frame(width: WZ.Space.space11, height: WZ.Space.space11)
                .background(color, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

struct DMCallScreen: View {
    @EnvironmentObject private var calls: CallManager
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var otherName: String?
    @State private var otherAvatar: String?

    private var waitingForOther: Bool { !calls.participants.contains { !$0.isLocal } }

    var body: some View {
        VStack(spacing: WZ.Space.space0) {
            HStack {
                Button { calls.showCallScreen = false } label: {
                    Image("ph-caret-down-regular")
                        .font(.system(size: WZ.SizeIcon.sm, weight: .semibold))
                        .foregroundStyle(theme.textPrimary)
                        .frame(width: WZ.Space.space10, height: WZ.Space.space10)
                        .floatingGlass(in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "call.minimize"))
                Spacer()
                VStack(spacing: WZ.Space.space0) {
                    Text(calls.room?.name ?? "")
                        .font(.wizard(WZ.FontSize.lg, .semibold))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(1)
                    if calls.state == .joined, !waitingForOther, let started = calls.callStartedAt {
                        CallTimerText(startedAt: started)
                            .font(.wizard(WZ.FontSize.sm))
                            .foregroundStyle(theme.textMuted)
                    }
                }
                Spacer()
                Color.clear.frame(width: WZ.Space.space10, height: WZ.Space.space10)
            }
            .padding(.horizontal, WZ.Space.space6)
            .padding(.top, WZ.Space.space4)

            if let room = calls.room {
                if waitingForOther {
                    waiting(room)
                } else {
                    CallStageView(room: room)
                }
                AloneNotice()
                CallControls()
                    .padding(.horizontal, WZ.Space.space6)
                    .padding(.bottom, WZ.Space.space4)
            }
        }
        .background(theme.bgSecondary.ignoresSafeArea())
        .task(id: calls.room?.id) {
            guard let room = calls.room else { return }
            if let other = room.dmUserId {
                let profile = await session.memberProfile(other, in: room.id)
                otherName = profile.name ?? other
                otherAvatar = profile.avatarUrl
            }
        }
        .onChange(of: calls.isInCall) { _, inCall in if !inCall { calls.showCallScreen = false } }
    }

    private func waiting(_ room: RoomSummary) -> some View {
        VStack(spacing: WZ.Space.space6) {
            Spacer()
            AvatarView(name: otherName ?? room.displayName, url: otherAvatar ?? room.avatarUrl, id: room.avatarId, size: WZ.SizeAvatar.xxl)
            Text(otherName ?? room.displayName)
                .font(.wizard(WZ.FontSize.xxl, .bold))
                .foregroundStyle(theme.textPrimary)
            Group {
                switch calls.ring {
                case .ringing: Text(String(localized: "call.ringing"))
                case .declined: Text(String(localized: "call.event.declined"))
                case .unanswered: Text(String(localized: "call.event.unanswered"))
                case nil: Text(calls.state == .joining ? String(localized: "call.statusConnecting") : String(localized: "call.waitingForThem"))
                }
            }
            .font(.wizard(WZ.FontSize.lg))
            .foregroundStyle(calls.ring == .declined ? theme.danger : theme.textMuted)
            if calls.ring == .declined || calls.ring == .unanswered {
                Button { calls.ringAgain() } label: { Label(String(localized: "call.callAgain"), image: "ph-phone-outgoing-regular") }
                    .buttonStyle(PrimaryButtonStyle())
                    .frame(maxWidth: WZ.Size.sidebar)
            }
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}

/// "You're the only one here": offered in a direct call once the other person is gone, then the call ends on its own
struct AloneNotice: View {
    @EnvironmentObject private var calls: CallManager
    @Environment(\.theme) private var theme

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { context in
            let now = Int64(context.date.timeIntervalSince1970 * 1000)
            if let seconds = calls.aloneSecondsLeft(now: now) {
                notice(seconds: seconds)
            }
        }
    }

    private func notice(seconds: Int) -> some View {
        VStack(alignment: .leading, spacing: WZ.Space.space3) {
            Text(String(localized: "call.aloneTitle"))
                .font(.wizard(WZ.FontSize.md, .semibold))
                .foregroundStyle(theme.textPrimary)
            Text(L10n.format("call.aloneLeaving", "\(seconds)"))
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
            HStack(spacing: WZ.Space.space5) {
                action(String(localized: "call.stay"), color: theme.accent) { calls.stayInCall() }
                if calls.ring == .unanswered || calls.ring == .declined {
                    action(String(localized: "call.ringAgain"), color: theme.accent) {
                        calls.ringAgain()
                        calls.stayInCall()
                    }
                }
                action(String(localized: "call.leaveNow"), color: theme.danger) { calls.leave() }
            }
        }
        .padding(WZ.Space.space5)
        .floatingGlass(in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
        .padding(.horizontal, WZ.Space.space5)
    }

    private func action(_ label: String, color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.wizard(WZ.FontSize.md, .semibold))
                .foregroundStyle(color)
        }
        .buttonStyle(.plain)
        .padding(.vertical, WZ.Space.space2)
    }
}

struct JoinCallBar: View {
    let room: RoomSummary
    @EnvironmentObject private var calls: CallManager
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            Image("ph-phone-regular")
                .font(.system(size: WZ.SizeIcon.xs, weight: .bold))
                .foregroundStyle(theme.textOnAccent)
                .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                .background(theme.success, in: Circle())
            Text(room.inCallElsewhere ? String(localized: "call.inCallElsewhere") : String(localized: "call.inProgress"))
                .font(.wizard(WZ.FontSize.md, .semibold))
                .foregroundStyle(theme.textPrimary)
                .lineLimit(2)
            Spacer()
            Button(room.inCallElsewhere ? String(localized: "call.joinHere") : String(localized: "common.join")) {
                calls.showCallScreen = true
                Task { await calls.join(room, session: session, intent: "audio") }
            }
            .font(.wizard(WZ.FontSize.md, .semibold))
            .buttonStyle(.borderedProminent)
            .tint(theme.success)
        }
        .padding(.horizontal, WZ.Space.space5)
        .padding(.vertical, WZ.Space.space4)
        .floatingGlass(in: Capsule())
        .padding(.horizontal, WZ.Space.space5)
    }
}
