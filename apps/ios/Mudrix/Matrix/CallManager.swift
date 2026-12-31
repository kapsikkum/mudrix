import AVFoundation
import LiveKit
import UIKit
import MudrixCore

struct CallParticipantInfo: Identifiable, Equatable {
    var id: String { identity }
    let identity: String
    let userId: String
    let deviceId: String
    let isLocal: Bool
    var isOwnOtherDevice = false
    var connected = false
    var speaking = false
    var micMuted = true
    var cameraTrack: VideoTrack?
    /// The camera track even while it is muted: its last frame stands in for an idle tile
    var cameraStillTrack: VideoTrack?
    /// They share their screen; the track only comes once you watch it
    var screenShared = false
    var watchingScreen = false
    var screenTrack: VideoTrack?
    /// Their screen share carries sound, which has its own volume
    var screenAudio = false
    var handRaised = false
    var reaction: String?
    var volume: Double = 1
    var streamVolume: Double = 1
    var locallyMuted = false
    /// A media key has not arrived (or does not fit), so this person's audio and video cannot be decrypted
    var keyMissing = false
    /// Who is watching your screen share (user IDs), on your own entry only
    var screenWatchers: [String] = []

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.identity == rhs.identity && lhs.connected == rhs.connected && lhs.speaking == rhs.speaking
            && lhs.micMuted == rhs.micMuted && lhs.cameraTrack === rhs.cameraTrack
            && lhs.cameraStillTrack === rhs.cameraStillTrack
            && lhs.screenShared == rhs.screenShared && lhs.watchingScreen == rhs.watchingScreen
            && lhs.screenTrack === rhs.screenTrack && lhs.screenAudio == rhs.screenAudio
            && lhs.streamVolume == rhs.streamVolume && lhs.handRaised == rhs.handRaised
            && lhs.reaction == rhs.reaction && lhs.volume == rhs.volume && lhs.locallyMuted == rhs.locallyMuted
            && lhs.keyMissing == rhs.keyMissing && lhs.screenWatchers == rhs.screenWatchers
    }
}

@MainActor
final class CallManager: NSObject, ObservableObject {
    enum State: Equatable { case idle, joining, joined, failed(String) }
    private static let reactionVisibleSeconds = 3.0
    private static let remoteRetryDelay = Duration.seconds(2)
    private static let leaveWait = Duration.seconds(5)
    private static let staleMemberSeconds = 20.0

    @Published private(set) var state = State.idle {
        // Calls keep the screen on
        didSet {
            UIApplication.shared.isIdleTimerDisabled = state == .joining || state == .joined
            announceState(from: oldValue)
            if !isInCall, oldValue == .joining || oldValue == .joined {
                Task { await BackgroundSync.use("call-ended") {} }
            }
        }
    }
    @Published private(set) var room: RoomSummary?
    @Published private(set) var participants: [CallParticipantInfo] = []
    @Published private(set) var cameraOn = false
    @Published private(set) var screenSharing = false
    /// Your own screen share's preview on the stage; hidden by default so the share doesn't film itself
    @Published var showOwnScreen = false
    @Published private(set) var handRaised = false
    /// The connection status the core reports while the call is up
    @Published private(set) var status = CallStatus.joiningMedia
    var reconnecting: Bool { status == .reconnecting }
    @Published private(set) var watch: WatchTogether?
    /// The soundboard of the call you are in; listening starts when you join
    let soundboard = Soundboard()
    /// When the longest-standing member joined (milliseconds since 1970): the call timer counts from it
    @Published private(set) var callStartedAt: Int64?

    enum RingState: Equatable { case ringing, declined, unanswered }
    @Published private(set) var ring: RingState?
    /// "You're the only one here": counts down and ends a direct call nobody else is in
    let alone = AloneTracker()
    /// `alone.isCounting` as a published value, so the minimised call bar shows the notice at the right moment
    @Published private(set) var aloneCounting = false
    private var aloneTask: Task<Void, Never>?
    /// People whose media cannot be decrypted yet, by identity: the tile shows `call.keyMissing`
    private var keyIssues: Set<String> = []
    @Published private(set) var incoming: RingingCall?
    @Published private(set) var incomingCallId: UUID?
    private let callKit = CallKitController()
    private var callId: UUID?
    private var callIsOutgoing = false
    private weak var appSession: MatrixSession?
    @Published var showCallScreen = false
    /// A failed DM or group call; voice rooms show their failure in the lobby
    @Published var alert: String?
    /// The last failure may go away with another call server, so the failure offers the setting
    @Published private(set) var failureOffersCallServer = false
    /// matrix.org's call server, offered as a backup for homeservers without one
    static let matrixOrgCallServer = "https://livekit-jwt.call.matrix.org"
    private var ringback: CallSounds.Loop?
    private var ringtone: CallSounds.Loop?
    private var onMissedCall: ((IncomingCall) -> Void)?
    private var attempt = 0
    private var joinInFlight = false
    /// Connecting the publishing connection (joining or reconnecting), retried until the core gives up
    private var publisherTask: Task<LiveKit.Room?, Never>?
    /// Leaving a call that failed, so joining again doesn't race the old membership
    private var pendingLeave: Task<Void, Never>?
    /// Since when members have had no media connection while ours is up
    private var unconnectedSince: [String: Date] = [:]
    private var knownOthers: Set<String> = []
    private let liveActivity = CallLiveActivityController()
    private var displayNames: [String: String] = [:]
    @Published var micMuted: Bool { didSet { UserDefaults.standard.set(micMuted, forKey: "voice.micMuted") } }
    @Published var deafened: Bool { didSet { UserDefaults.standard.set(deafened, forKey: "voice.deafened") } }
    @Published private(set) var talking = false
    var pushToTalk: Bool { UserDefaults.standard.bool(forKey: "pushToTalk") }
    private var micTesting = false
    private var micTask: Task<Void, Never>?
    private var micEnabled: Bool { !micTesting && (pushToTalk ? talking && !deafened : !micMuted && !deafened) }
    private var micPublished: Bool { pushToTalk ? !micTesting && !deafened : micEnabled }
    private var outputVolume: Double { UserDefaults.standard.object(forKey: "voice.outputVolume") as? Double ?? 1 }
    private var cameraOptions: CameraCaptureOptions {
        let back = UserDefaults.standard.string(forKey: "voice.cameraPosition") == "back"
        return CameraCaptureOptions(position: back ? .back : .front, dimensions: .h720_169, fps: 30)
    }

    /// Switches between the front and back camera while it's on, and remembers the choice
    func flipCamera() {
        guard let track = publisher?.localParticipant.firstCameraVideoTrack as? LocalVideoTrack,
              let capturer = track.capturer as? CameraCapturer else { return }
        Task {
            do {
                try await capturer.switchCameraPosition()
                UserDefaults.standard.set(capturer.position == .back ? "back" : "front", forKey: "voice.cameraPosition")
            } catch {
                NSLog("WZCALL switching camera: %@", String(describing: error))
            }
        }
    }

    private var session: CallSession?
    private var run: Subscription?
    private var incomingWatch: Subscription?
    private var members: [CallMember] = []
    private var mutedBeforeDeafen = false
    private var client: MudrixClient?
    private var keyProvider: BaseKeyProvider?
    private var connections: [String: LiveKit.Room] = [:]
    private var pendingServices: Set<String> = []
    private var refreshTimer: Timer?
    private var userVolumes: [String: Double] = [:]
    private var streamVolumes: [String: Double] = [:]
    private var mutedUsers: Set<String> = []
    private var appliedVolumes: [String: Double] = [:]
    private var reactions: [String: String] = [:]
    private var raisedHands: Set<String> = []
    /// Sent under Mudrix's name; the upstream name is still accepted from older clients
    private static let streamWatchTopic = Namespace.mudrixKey("stream-watch")
    private static let streamWatchTopics: Set<String> = [streamWatchTopic, Namespace.upstreamKey("stream-watch")]
    /// Names the sender in call data messages, which LiveKit loses when they are encrypted
    private static let senderKey = "sender"
    /// Screen shares you chose to watch, by their owner's identity
    private var watchedScreens: Set<String> = []
    /// Who shared a screen at the last look, to notice when one ends
    private var screenSharers: [String: RemoteParticipant] = [:]
    /// Who told you they watch your screen share
    private var streamWatchers: Set<String> = []
    /// What each track was last asked for, so it isn't asked again on every refresh
    private var requestedSubscriptions: [ObjectIdentifier: Bool] = [:]

    override init() {
        micMuted = UserDefaults.standard.bool(forKey: "voice.micMuted")
        deafened = UserDefaults.standard.bool(forKey: "voice.deafened")
        super.init()
        CallActivityActions.toggleMic = { [weak self] in self?.toggleMic() }
        CallActivityActions.toggleDeafen = { [weak self] in self?.toggleDeafen() }
        CallActivityActions.leave = { [weak self] in self?.leave() }
        callKit.onAnswer = { [weak self] id in self?.answerFromSystem(id) }
        callKit.onEnd = { [weak self] id in self?.endFromSystem(id) }
        callKit.onMute = { [weak self] id, muted in self?.muteFromSystem(id, muted) }
        liveActivity.end()
    }

    var isInCall: Bool { state == .joining || state == .joined }
    func isInCall(roomId: String) -> Bool { isInCall && room?.id == roomId }

    func join(_ room: RoomSummary, session app: MatrixSession, intent: String? = nil, ring: Bool = false,
              answering answeredId: UUID? = nil) async {
        if isInCall(roomId: room.id) || joinInFlight { return }
        joinInFlight = true
        defer { joinInFlight = false }
        if incoming?.roomId == room.id { dismissIncoming() }
        if isInCall { await leaveAndWait() }
        if let pendingLeave {
            let wait = Task { try? await Task.sleep(for: Self.leaveWait) }
            await withTaskGroup(of: Void.self) { group in
                group.addTask { await pendingLeave.value }
                group.addTask { await wait.value }
                await group.next()
                group.cancelAll()
            }
            wait.cancel()
        }
        alert = nil
        if case .failed = state { state = .idle }
        attempt += 1
        let current = attempt
        guard await AVAudioApplication.requestRecordPermission() else {
            await fail(String(localized: "call.micPermission"), room: room)
            return
        }
        guard attempt == current, let client = app.client else { return }
        self.room = room
        showOwnScreen = false
        self.client = client
        appSession = app
        status = .joiningMedia
        state = .joining
        if let answeredId {
            callId = answeredId
            callIsOutgoing = false
        } else {
            let id = UUID()
            callId = id
            callIsOutgoing = true
            callKit.start(id, name: room.displayName, video: intent == "video")
        }
        do {
            let callServer = Self.callServer(for: client.userId)
            if callServer == nil, try await client.rtcServiceUrl() == nil { throw JoinFailure.noSfu }
            guard attempt == current else { return }
            let session = try await client.joinCall(roomId: room.id, video: intent == "video", ring: ring, serviceUrl: callServer)
            guard attempt == current else {
                try? await session.leave()
                return
            }
            self.session = session
            // The ringback waits for LiveKit's audio session, but the state is set now so an
            // early decline or answer isn't missed
            if session.rang { self.ring = .ringing }
            if try await session.encrypted() {
                keyProvider = BaseKeyProvider(options: KeyProviderOptions(
                    sharedKey: false, ratchetWindowSize: 10, keyRingSize: 256, keyDerivationAlgorithm: .hkdf))
            }
            guard attempt == current else { return }
            run = session.run { [weak self] event in
                MainActor.assumeIsolated { self?.handle(event) }
            }
            guard await connectPublisher() != nil, attempt == current else { return }
            state = .joined
            if let callId, callIsOutgoing { callKit.connected(callId) }
            watch = WatchTogether(
                ownUserId: client.userId ?? "",
                send: { [weak self] message in self?.sendData(message, topic: WatchTogether.topic) },
                participants: { [weak self] in
                    (self?.participants ?? []).filter(\.connected).map { ($0.identity, $0.userId, $0.isLocal) }
                })
            soundboard.start(
                client: client, roomId: room.id, ownUserId: client.userId ?? "",
                isDeafened: { [weak self] in self?.deafened ?? true },
                graph: { [weak self] in self?.appSession?.roomList?.graph ?? [] },
                userId: { [weak self] identity in self?.members.first { $0.identity == identity }?.userId },
                send: { [weak self] content, topic in
                    self?.sendData(content.object?.mapValues(\.any) ?? [:], topic: topic)
                })
            if pushToTalk { micMuted = false }
            Sounds.play(.join)
            if self.ring == .ringing { ringback = Sounds.loop(.ringback) }
            liveActivity.start(roomName: room.displayName, isDirect: room.isDirect, state: activityState)
            if intent == "video" { toggleCamera() }
            syncRemoteConnections()
            startRefreshing()
            startWatchingAlone()
        } catch {
            guard attempt == current else { return }
            switch error {
            case is CancellationError: await fail(nil, room: room)
            case JoinFailure.noSfu: await fail(String(localized: "call.noSfuBackup"), room: room, offerCallServer: true)
            default:
                // The error's own text (the homeserver's or the SDK's) goes to the app's log; the alert uses the web's words
                Runtime.log("calls", "joining failed: \(error)", warning: true)
                // A Matrix error code means the homeserver answered and said no. Without one nothing
                // answered (offline, a timeout), which is said as a connection problem.
                let refused = (error as? WizardError)?.errcode != nil
                let reason = refused ? String(localized: "call.errorMembership")
                    : String(localized: "call.errorConnection")
                await fail(L10n.format("call.failed", reason), room: room)
            }
        }
    }

    /// Says "Connected" when the call joins and "Disconnected from the call" when it ends, for VoiceOver
    private func announceState(from previous: State) {
        func name(_ value: State) -> String {
            switch value {
            case .idle: return "idle"
            case .joining: return "joining"
            case .joined: return "joined"
            case .failed: return "failed"
            }
        }
        if let line = Announcer.callStateLine(previous: name(previous), current: name(state), roomName: room?.displayName) {
            Announcer.say(line)
        }
    }

    private enum JoinFailure: Error { case noSfu }

    /// The call server (LiveKit service) this account uses instead of its homeserver's, if any
    static func callServer(for userId: String?) -> String? {
        userId.flatMap { UserDefaults.standard.string(forKey: "voice.callServer.\($0)") }
    }

    static func setCallServer(_ url: String?, for userId: String?) {
        guard let userId else { return }
        UserDefaults.standard.set(url, forKey: "voice.callServer.\(userId)")
    }

    func leave() {
        Task { await leaveAndWait() }
    }

    private func leaveAndWait() async {
        attempt += 1
        if state == .joined { Sounds.play(room?.isVoice == true ? .leave : .callEnd) }
        let session = session
        await tearDown()
        try? await session?.leave()
        state = .idle
        room = nil
    }

    /// Connects the publishing connection, retrying with backoff. The core ends the call when the
    /// media doesn't come (back) in time, so this doesn't give up by itself.
    private func connectPublisher() async -> LiveKit.Room? {
        if let publisherTask { return await publisherTask.value }
        guard let session else { return nil }
        let task = Task { [weak self] () -> LiveKit.Room? in
            _ = try? await session.reportMedia(state: .connecting)
            var backoff = 1.0
            var tries = 0
            while let self, !Task.isCancelled, self.session === session {
                tries += 1
                do {
                    let publisher = try await self.connect(service: session.serviceUrl, publisher: true)
                    _ = try? await session.reportMedia(state: .connected)
                    Self.applyPreferredInput()
                    do {
                        _ = try await publisher.localParticipant.setMicrophone(enabled: self.micPublished)
                    } catch {
                        NSLog("WZCALL mic: %@", String(describing: error))
                    }
                    AudioManager.shared.isMicrophoneMuted = self.pushToTalk && !self.micEnabled
                    if self.cameraOn {
                        _ = try? await publisher.localParticipant.setCamera(enabled: true, captureOptions: self.cameraOptions)
                    }
                    return publisher
                } catch is CancellationError {
                    return nil
                } catch {
                    NSLog("WZCALL connecting failed (attempt %ld), retrying in %.0fs: %@", tries, backoff, String(describing: error))
                }
                _ = try? await session.reportMedia(state: .reconnecting)
                try? await Task.sleep(for: .seconds(backoff))
                backoff = min(backoff * 2, 10)
            }
            return nil
        }
        publisherTask = task
        let publisher = await task.value
        if publisherTask == task { publisherTask = nil }
        return publisher
    }

    /// The publishing connection dropped: connect again (the core decides when to give up)
    private func reconnect() {
        guard publisherTask == nil, state == .joined else { return }
        Task {
            if await connectPublisher() != nil {
                syncRemoteConnections()
                refresh()
            }
        }
    }

    /// Ends the call; `message` nil means it was cancelled and ends quietly
    private func fail(_ message: String?, room failedRoom: RoomSummary?, leave: Bool = true,
                      offerCallServer: Bool = false) async {
        attempt += 1
        let session = session
        let wasShowingScreen = showCallScreen
        await tearDown()
        if leave, let session {
            let leaving = Task { _ = try? await session.leave() }
            pendingLeave = leaving
            await leaving.value
        }
        room = nil
        guard let message else {
            failureOffersCallServer = false
            state = .idle
            return
        }
        failureOffersCallServer = offerCallServer
        state = .failed(message)
        guard failedRoom?.isVoice != true else { return }
        // The call screen is still animating away; an alert presented now would be dropped
        if wasShowingScreen { try? await Task.sleep(for: .milliseconds(600)) }
        if case .failed(message) = state { alert = message }
    }

    private func tearDown() async {
        micTask = nil
        AudioManager.shared.isMicrophoneMuted = false
        // An output picked during the call lasts for that call only
        AudioManager.shared.isSpeakerOutputPreferred = true
        aloneTask?.cancel()
        aloneTask = nil
        aloneCounting = false
        keyIssues = []
        statsTracks = []
        if let id = callId {
            callId = nil
            callKit.end(id)
        }
        publisherTask?.cancel()
        publisherTask = nil
        unconnectedSince = [:]
        liveActivity.end()
        displayNames = [:]
        stopRinging()
        ring = nil
        showCallScreen = false
        knownOthers = []
        watch?.close()
        watch = nil
        soundboard.stop()
        callStartedAt = nil
        refreshTimer?.invalidate()
        refreshTimer = nil
        run?.cancel()
        run = nil
        let rooms = Dictionary(connections.values.map { (ObjectIdentifier($0), $0) }, uniquingKeysWith: { a, _ in a }).values
        connections = [:]
        pendingServices = []
        for connection in rooms { await connection.disconnect() }
        session = nil
        members = []
        client = nil
        keyProvider = nil
        participants = []
        reactions = [:]
        raisedHands = []
        watchedScreens = []
        screenSharers = [:]
        streamWatchers = []
        requestedSubscriptions = [:]
        handRaised = false
        cameraOn = false
        screenSharing = false
        status = .joiningMedia
        appliedVolumes = [:]
    }

    private func handle(_ event: CallEvent) {
        switch event {
        case .members(let update):
            membersChanged(update.members)
        case .key(let key):
            guard let data = Data(base64Encoded: key.key) else { return }
            keyProvider?.setKey(keyData: data, participantId: key.identity, index: Int32(key.index))
            // The media key arrived, so whatever could not be decrypted can be now
            if keyIssues.remove(key.identity) != nil { refresh() }
        case .declined:
            if ring == .ringing { endRinging(.declined) }
        case .unanswered:
            if ring == .ringing { endRinging(.unanswered) }
        case .reaction(let reaction):
            show(reaction: reaction.emoji, for: reaction.identity)
        case .handRaised(let hand):
            if hand.raised { raisedHands.insert(hand.identity) } else { raisedHands.remove(hand.identity) }
            refresh()
        case .error(let error):
            NSLog("WZCALL %@", error.message)
            if error.fatal {
                let message = switch error.kind {
                case .timeout: String(localized: "call.joinTimeout")
                case .disconnected: String(localized: "call.disconnected")
                case .replaced: String(localized: "call.replaced")
                case .removed: String(localized: "call.removed")
                case .membership: L10n.format("call.failed", String(localized: "call.errorMembership"))
                }
                // The call server picked in settings didn't answer: offer to pick another
                let offer = error.kind == .timeout && Self.callServer(for: client?.userId) != nil
                Task { await fail(message, room: room, leave: false, offerCallServer: offer) }
            }
        case .status(let update):
            status = update.status
        }
    }

    private func membersChanged(_ members: [CallMember]) {
        self.members = members
        let started = members.map(\.joinedAt).filter { $0 > 0 }.min().map { Int64($0) }
        if started != callStartedAt { callStartedAt = started }
        guard let client else { return }
        for userId in Set(members.map(\.userId)) where displayNames[userId] == nil {
            displayNames[userId] = TimelineModel.localpart(userId)
            Task {
                if let name = try? await client.userProfile(userId: userId).displayName { self.displayNames[userId] = name }
            }
        }
        let others = Set(members.filter { $0.userId != client.userId }.map(\.userId))
        if state == .joined {
            if !others.subtracting(knownOthers).isEmpty { Sounds.play(.join) }
            else if !knownOthers.subtracting(others).isEmpty { Sounds.play(.leave) }
        }
        knownOthers = others
        if !others.isEmpty, ring == .ringing {
            stopRinging()
            ring = nil
        }
        syncRemoteConnections()
        refresh()
    }

    @discardableResult
    private func connect(service: String, publisher: Bool) async throws -> LiveKit.Room {
        guard let session else { throw CancellationError() }
        let sfu = try await session.sfuConfig(serviceUrl: service, publisher: publisher)
        guard self.session === session else { throw CancellationError() }
        // Two service URLs can lead to the same SFU; keep it under both so neither asks for tokens again
        if let same = connections.values.first(where: { $0.url == sfu.url }) {
            connections[service] = same
            return same
        }
        let options = RoomOptions(
            defaultCameraCaptureOptions: cameraOptions,
            defaultScreenShareCaptureOptions: ScreenShareCaptureOptions(dimensions: .h1080_169, fps: 30),
            // Microphone processing as chosen in Settings > Voice & Audio, from this call on
            defaultAudioCaptureOptions: AudioCaptureOptions(echoCancellation: Sounds.prefs?.echoCancellation ?? true,
                                                            autoGainControl: Sounds.prefs?.autoGainControl ?? true,
                                                            noiseSuppression: NoiseFilterMode.current == .standard),
            // VP8 is encoded in software on iPhone, so keep the resolution and give it enough
            // bitrate instead of letting WebRTC scale it down under load
            defaultVideoPublishOptions: VideoPublishOptions(encoding: VideoEncoding(maxBitrate: 2_500_000, maxFps: 30),
                                                            simulcastLayers: [.presetH180_169, .presetH360_169],
                                                            preferredCodec: .vp8,
                                                            degradationPreference: .maintainResolution),
            // No RED (redundant audio): browsers can't decrypt RED-wrapped frames
            defaultAudioPublishOptions: AudioPublishOptions(dtx: true, red: false),
            adaptiveStream: true,
            dynacast: true,
            encryptionOptions: keyProvider.map { EncryptionOptions(keyProvider: $0) })
        if publisher { NoiseFilter.apply() }
        let livekit = LiveKit.Room(delegate: self, roomOptions: options)
        do {
            // Screen shares are only received once you choose to watch them, like on the web
            try await livekit.connect(url: sfu.url, token: sfu.jwt, connectOptions: ConnectOptions(autoSubscribe: false))
        } catch {
            await livekit.disconnect()
            throw error
        }
        guard self.session === session else {
            await livekit.disconnect()
            throw CancellationError()
        }
        connections[service] = livekit
        return livekit
    }

    private func syncRemoteConnections() {
        guard let session, state == .joined else { return }
        let own = session.serviceUrl
        let wanted = Set(members.compactMap(\.serviceUrl).filter { $0 != own })
        for service in wanted where connections[service] == nil && !pendingServices.contains(service) {
            pendingServices.insert(service)
            Task {
                do { try await connect(service: service, publisher: false) } catch {
                    NSLog("WZCALL could not connect to %@: %@", service, String(describing: error))
                }
                pendingServices.remove(service)
            }
        }
        for (service, connection) in connections where service != own && !wanted.contains(service) {
            connections[service] = nil
            if !connections.values.contains(where: { $0 === connection }) {
                Task { await connection.disconnect() }
            }
        }
    }

    private func remoteDisconnected(_ connection: LiveKit.Room) {
        let services = connections.filter { $0.value === connection }.map(\.key)
        guard !services.isEmpty else { return }
        for service in services { connections[service] = nil }
        let session = session
        Task {
            try? await Task.sleep(for: Self.remoteRetryDelay)
            guard self.session === session else { return }
            syncRemoteConnections()
        }
    }

    private var publisher: LiveKit.Room? { session.flatMap { connections[$0.serviceUrl] } }

    private func sendData(_ message: [String: Any], topic: String) {
        guard let publisher else { return }
        // LiveKit loses the sender of encrypted data, so messages name it themselves
        var message = message
        if let sender = publisher.localParticipant.identity?.stringValue { message[Self.senderKey] = sender }
        guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
        Task {
            do {
                try await publisher.localParticipant.publish(data: data, options: DataPublishOptions(topic: topic, reliable: true))
            } catch {
                NSLog("WZCALL data: %@", String(describing: error))
            }
        }
    }

    /// Unmuting while deafened also undeafens you (you can't talk without hearing)
    func toggleMic() {
        if deafened {
            deafened = false
            micMuted = false
        } else {
            micMuted.toggle()
        }
        if let callId { callKit.setMuted(callId, micMuted) }
        if state == .joined { Sounds.play(micMuted ? .mute : .unmute) }
        applyMic()
    }

    func toggleDeafen() {
        if deafened {
            deafened = false
            micMuted = mutedBeforeDeafen
        } else {
            mutedBeforeDeafen = micMuted
            deafened = true
            micMuted = true
            soundboard.stopAll()
        }
        if state == .joined { Sounds.play(deafened ? .deafen : .undeafen) }
        applyMic()
    }

    func setTalking(_ on: Bool) {
        guard pushToTalk, talking != on else { return }
        talking = on
        applyMic()
    }

    func applyMic() {
        if pushToTalk { micMuted = false } else { talking = false }
        let published = micPublished
        let silenced = pushToTalk && !micEnabled
        let previous = micTask
        micTask = Task { [weak self] in
            await previous?.value
            _ = try? await self?.publisher?.localParticipant.setMicrophone(enabled: published)
            if published { AudioManager.shared.isMicrophoneMuted = silenced }
        }
        refresh()
    }

    func toggleCamera() {
        let enabled = !cameraOn
        Task {
            if enabled, await AVCaptureDevice.requestAccess(for: .video) == false { return }
            do {
                _ = try await publisher?.localParticipant.setCamera(enabled: enabled, captureOptions: cameraOptions)
                cameraOn = enabled
                if state == .joined { Sounds.play(enabled ? .cameraOn : .cameraOff) }
            } catch {
                NSLog("WZCALL camera: %@", String(describing: error))
            }
            refresh()
        }
    }

    func toggleScreenShare() {
        let enabled = !screenSharing
        Task {
            do {
                let publication = try await publisher?.localParticipant.setScreenShare(enabled: enabled)
                screenSharing = enabled && publication != nil
                Sounds.play(screenSharing ? .screenshareStart : .screenshareStop)
            } catch {
                NSLog("WZCALL screen share: %@", String(describing: error))
                screenSharing = publisher?.localParticipant.isScreenShareEnabled() ?? false
            }
            refresh()
        }
    }

    func applyOutputVolume() {
        appliedVolumes = [:]
        refresh()
    }

    func setMicTesting(_ on: Bool) {
        micTesting = on
        applyMic()
    }

    static func applyPreferredInput() {
        let session = AVAudioSession.sharedInstance()
        guard let uid = UserDefaults.standard.string(forKey: "voice.inputUID"), !uid.isEmpty,
              let port = session.availableInputs?.first(where: { $0.uid == uid }) else { return }
        try? session.setPreferredInput(port)
    }

    func setVolume(_ volume: Double, for userId: String) {
        userVolumes[userId] = volume
        refresh()
    }

    func setStreamVolume(_ volume: Double, for userId: String) {
        streamVolumes[userId] = min(max(volume, 0), 1)
        refresh()
    }

    func toggleLocalMute(_ userId: String) {
        if mutedUsers.contains(userId) { mutedUsers.remove(userId) } else { mutedUsers.insert(userId) }
        refresh()
    }

    func sendReaction(_ reaction: CallReaction) {
        guard let session else { return }
        show(reaction: reaction.emoji, for: session.identity)
        Task {
            do {
                try await session.sendReaction(emoji: reaction.emoji, name: reaction.name)
            } catch {
                NSLog("WZCALL reaction: %@", String(describing: error))
            }
        }
    }

    func toggleHand() {
        guard let session else { return }
        handRaised.toggle()
        let raise = handRaised
        if raise { raisedHands.insert(session.identity) } else { raisedHands.remove(session.identity) }
        if raise { Sounds.play(.raiseHand) }
        refresh()
        Task { try? await session.setHandRaised(raised: raise) }
    }

    private func show(reaction emoji: String, for identity: String) {
        reactions[identity] = emoji
        Sounds.play(.reaction)
        refresh()
        Task {
            try? await Task.sleep(for: .seconds(Self.reactionVisibleSeconds))
            if reactions[identity] == emoji { reactions[identity] = nil; refresh() }
        }
    }

    private func startRefreshing() {
        refreshTimer?.invalidate()
        refreshTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
    }

    private static var nowMillis: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    private var othersConnected: Int { participants.filter { !$0.isLocal && $0.connected }.count }

    /// The alone notice's clock: feeds the tracker and hangs up when its countdown runs out
    private func startWatchingAlone() {
        aloneTask?.cancel()
        aloneTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let now = Self.nowMillis
                self.alone.update(isDirect: self.room?.isDirect == true, joined: self.state == .joined,
                                  others: self.othersConnected, ring: self.ring, now: now,
                                  reconnecting: self.reconnecting)
                if self.aloneCounting != self.alone.isCounting { self.aloneCounting = self.alone.isCounting }
                if self.alone.tick(now: now) {
                    self.leave()
                    return
                }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    /// Seconds left before the alone notice ends the call, nil when there is nothing to show
    func aloneSecondsLeft(now: Int64) -> Int? {
        guard room?.isDirect == true, state == .joined, alone.isCounting else { return nil }
        return alone.secondsLeft(now: now)
    }

    /// "Stay" on the alone notice: no more notices until someone else joins
    func stayInCall() {
        alone.stay()
        refresh()
    }

    /// The connection numbers the stats sheet shows, gathered from the publisher's and a subscriber's reports
    func connectionStats() async -> ConnectionStats.Sample? {
        guard state == .joined else { return nil }
        let rooms = [publisher].compactMap { $0 } + connections.values.filter { $0 !== publisher }
        guard let primary = rooms.first(where: { $0.connectionState == .connected }) else { return nil }
        guard let reports = await statsReports(primary) else { return nil }
        return ConnectionStats.Sample(at: Self.nowMillis,
                                      server: primary.url.flatMap { URL(string: $0)?.host },
                                      publisher: reports.sent,
                                      subscriber: reports.received)
    }

    /// Tracks whose statistics timer has been started: asking again would restart the one-second timer
    private var statsTracks: Set<ObjectIdentifier> = []

    /// A report is only collected once a second after it is asked for, so wait a moment for the first one
    private func statsReports(_ room: LiveKit.Room) async -> (sent: [[String: Any]], received: [[String: Any]])? {
        let localTrack = Self.statsTrack(room.localParticipant)
        let remoteTrack = Self.statsTrack(room.remoteParticipants.values.first)
        for track in [localTrack, remoteTrack].compactMap({ $0 }) {
            // Asking twice restarts the timer, so each track is asked once
            if statsTracks.insert(ObjectIdentifier(track)).inserted {
                await track.set(reportStatistics: true)
            }
        }
        for _ in 0..<4 {
            let sent = localTrack?.statistics
            let received = remoteTrack?.statistics
            if sent != nil || received != nil {
                return (sent.map(ConnectionStats.report(from:)) ?? [],
                        received.map(ConnectionStats.report(from:)) ?? [])
            }
            try? await Task.sleep(for: .milliseconds(300))
        }
        return nil
    }

    private static func statsTrack(_ participant: Participant?) -> Track? {
        guard let participant else { return nil }
        let publications = participant.audioTracks + participant.videoTracks
        return publications.first { $0.track != nil && !$0.isMuted }?.track
            ?? publications.first { $0.track != nil }?.track
    }

    /// LiveKit reports a failing media key per track; the tile needs it per person
    private func updateKeyIssue(trackSid: String, failed: Bool) {
        guard let identity = identity(ofTrack: trackSid) else { return }
        let changed = failed ? keyIssues.insert(identity).inserted : keyIssues.remove(identity) != nil
        if changed { refresh() }
    }

    private func identity(ofTrack trackSid: String) -> String? {
        if let local = publisher?.localParticipant,
           (local.audioTracks + local.videoTracks).contains(where: { $0.sid.stringValue == trackSid }) {
            return local.identity?.stringValue
        }
        for connection in connections.values {
            for (identity, participant) in connection.remoteParticipants {
                let publications = participant.audioTracks + participant.videoTracks
                if publications.contains(where: { $0.sid.stringValue == trackSid }) { return identity.stringValue }
            }
        }
        return nil
    }

    /// Starts or stops watching someone's screen share, and tells its owner
    func setWatchingScreen(_ identity: String, _ watching: Bool) {
        if watching { watchedScreens.insert(identity) } else { watchedScreens.remove(identity) }
        sendData(["owner": identity, "watching": watching], topic: Self.streamWatchTopic)
        refresh()
    }

    /// Watching ends with the stream (or its owner's stay in the call), so a new one asks again
    private func forgetEndedScreens(_ remotes: [String: RemoteParticipant]) {
        let sharing = remotes.filter { _, participant in
            participant.videoTracks.contains { $0.source == .screenShareVideo }
        }
        let inCall = Set(members.map(\.identity))
        watchedScreens = watchedScreens.filter { identity in
            // After a lost connection it's a new participant, and their stream goes on
            let ended = sharing[identity] == nil && screenSharers[identity].map { $0 === remotes[identity] } == true
            return inCall.contains(identity) && !ended
        }
        screenSharers = screenSharers.merging(sharing) { _, new in new }.filter { inCall.contains($0.key) }
    }

    /// Everyone's voice and camera, but only the screen shares you chose to watch
    private func applySubscriptions(_ remotes: [String: RemoteParticipant]) {
        var seen = Set<ObjectIdentifier>()
        for (identity, participant) in remotes {
            for case let publication as RemoteTrackPublication in participant.trackPublications.values {
                let key = ObjectIdentifier(publication)
                seen.insert(key)
                let screen = publication.source == .screenShareVideo || publication.source == .screenShareAudio
                let want = !screen || watchedScreens.contains(identity)
                guard requestedSubscriptions[key] != want else { continue }
                requestedSubscriptions[key] = want
                Task {
                    do { try await publication.set(subscribed: want) } catch {
                        NSLog("WZCALL subscribing: %@", String(describing: error))
                        requestedSubscriptions[key] = nil
                    }
                }
            }
        }
        requestedSubscriptions = requestedSubscriptions.filter { seen.contains($0.key) }
    }

    private func receiveStreamWatch(_ data: Data, from: String) {
        guard !from.isEmpty, let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let owner = message["owner"] as? String, owner == publisher?.localParticipant.identity?.stringValue else { return }
        if message["watching"] as? Bool == true { streamWatchers.insert(from) } else { streamWatchers.remove(from) }
        refresh()
    }

    private func refresh() {
        guard session != nil else { if !participants.isEmpty { participants = [] }; return }
        var remotes: [String: RemoteParticipant] = [:]
        for connection in connections.values {
            for (identity, participant) in connection.remoteParticipants { remotes[identity.stringValue] = participant }
        }
        let local = publisher?.localParticipant
        if let local, screenSharing, !local.isScreenShareEnabled() { screenSharing = false }
        if screenSharing { streamWatchers.formIntersection(remotes.keys) } else { streamWatchers = [] }
        forgetEndedScreens(remotes)
        applySubscriptions(remotes)
        var list: [CallParticipantInfo] = []
        var seen = Set<String>()
        let mediaUp = publisher?.connectionState == .connected
        let before = Dictionary(participants.map { ($0.identity, $0.connected) }, uniquingKeysWith: { a, _ in a })
        let now = Date()
        for member in members where seen.insert(member.identity).inserted {
            let isLocal = member.isOwnDevice
            var info = CallParticipantInfo(identity: member.identity, userId: member.userId,
                                           deviceId: member.deviceId, isLocal: isLocal)
            info.isOwnOtherDevice = !isLocal && member.userId == client?.userId
            let participant: Participant? = isLocal ? local : remotes[member.identity]
            if isLocal || participant != nil || !mediaUp {
                if participant != nil { unconnectedSince[member.identity] = nil }
                // While our own media is down, keep showing who was connected instead of flickering
                if !isLocal, participant == nil { info.connected = before[member.identity] ?? false }
            } else {
                // A member whose media never shows up while ours is up has likely gone: hide them
                let since = unconnectedSince[member.identity] ?? now
                unconnectedSince[member.identity] = since
                if now.timeIntervalSince(since) >= Self.staleMemberSeconds { continue }
            }
            if let participant {
                info.connected = true
                info.speaking = participant.isSpeaking
                info.micMuted = !participant.isMicrophoneEnabled()
                info.cameraTrack = participant.videoTracks
                    .first { $0.source == .camera && !$0.isMuted }?.track as? VideoTrack
                // A paused camera keeps publishing a muted track: its last frame fills the idle tile
                info.cameraStillTrack = participant.videoTracks
                    .first { $0.source == .camera }?.track as? VideoTrack
                let screen = participant.videoTracks.first { $0.source == .screenShareVideo && !$0.isMuted }
                info.screenShared = screen != nil
                info.screenTrack = screen?.track as? VideoTrack
                info.screenAudio = participant.audioTracks.contains { $0.source == .screenShareAudio && !$0.isMuted }
            }
            info.watchingScreen = isLocal || watchedScreens.contains(member.identity)
            if isLocal { info.micMuted = !micPublished; info.connected = state == .joined }
            if info.micMuted || (isLocal && !micEnabled) { info.speaking = false }
            info.keyMissing = keyIssues.contains(member.identity)
            info.handRaised = raisedHands.contains(member.identity)
            info.reaction = reactions[member.identity]
            info.volume = userVolumes[member.userId] ?? 1
            info.streamVolume = streamVolumes[member.userId] ?? 1
            info.locallyMuted = mutedUsers.contains(member.userId)
            if isLocal {
                var seenWatchers = Set<String>()
                info.screenWatchers = members.filter { streamWatchers.contains($0.identity) }.map(\.userId)
                    .filter { seenWatchers.insert($0).inserted }
            }
            list.append(info)

            // Deafen and per-person volume, applied only when they change
            if let remote = participant as? RemoteParticipant {
                for publication in remote.audioTracks {
                    guard let track = publication.track as? RemoteAudioTrack else { continue }
                    // A shared screen's sound follows its own volume, and muting the person for you leaves it alone
                    let target: Double
                    if deafened {
                        target = 0
                    } else if publication.source == .screenShareAudio {
                        target = info.streamVolume * outputVolume
                    } else {
                        target = info.locallyMuted ? 0 : info.volume * outputVolume
                    }
                    let key = "\(member.identity)|\(publication.sid)"
                    if appliedVolumes[key] != target {
                        appliedVolumes[key] = target
                        track.volume = target
                    }
                }
            }
        }
        unconnectedSince = unconnectedSince.filter { seen.contains($0.key) }
        if list != participants { participants = list }
        liveActivity.update(activityState)
    }
}

struct RingingCall: Equatable {
    let roomId: String
    let eventId: String
    let callerId: String
    let callerName: String?
    let voiceOnly: Bool
    /// Rings audibly (DMs and small rooms), or only tells of a call in a larger room
    let ring: Bool
}

extension CallManager {
    var activityState: CallActivityAttributes.ContentState {
        let speaker = participants.first { $0.speaking && !$0.isLocal }
        return CallActivityAttributes.ContentState(
            micMuted: micMuted, deafened: deafened,
            othersSpeaking: speaker != nil,
            speakerName: speaker.map { displayNames[$0.userId] ?? $0.userId },
            participantCount: max(Set(participants.map(\.userId)).count, 1),
            ringing: ring == .ringing)
    }

    fileprivate func startRinging() {
        ring = .ringing
        ringback = Sounds.loop(.ringback)
    }

    func ringAgain() {
        guard ring != .ringing, let session else { return }
        Task {
            if (try? await session.ringAgain()) == true { startRinging() }
        }
    }

    fileprivate func endRinging(_ result: RingState) {
        stopRinging()
        ring = result
        CallSounds.play(result == .declined ? "call_declined" : "call_no_answer")
    }

    fileprivate func stopRinging() {
        ringback?.stop()
        ringback = nil
    }

    func watchIncoming(_ client: MudrixClient, session: MatrixSession, onMissedCall: @escaping (IncomingCall) -> Void) {
        appSession = session
        self.onMissedCall = onMissedCall
        session.roomList?.onNotificationModeChanged = { [weak self] roomId in
            self?.notificationModeChanged(roomId)
        }
        incomingWatch?.cancel()
        incomingWatch = client.watchIncomingCalls { [weak self] event in
            MainActor.assumeIsolated { self?.handleIncoming(event) }
        }
    }

    func stopWatchingIncoming() {
        incomingWatch?.cancel()
        incomingWatch = nil
        onMissedCall = nil
        dismissIncoming()
    }

    private func handleIncoming(_ event: IncomingCallEvent) {
        switch event {
        case .ringing(let ringing):
            ringIn(ringing.call)
        case .ended(let ended):
            if ended.call.ring { ringLog("ring \(ended.call.eventId) ended: \(ended.reason)") }
            // Only the ring that ended: a newer one in the same room keeps ringing
            if incoming?.roomId == ended.call.roomId, incoming?.eventId == ended.call.eventId { dismissIncoming() }
            if ended.call.ring, ended.reason == .callerLeft || ended.reason == .expired,
               incomingCallMayAlert(notificationMode(of: ended.call.roomId)) {
                onMissedCall?(ended.call)
            }
        }
    }

    private func notificationMode(of roomId: String) -> NotificationMode? {
        guard let roomList = appSession?.roomList, let room = roomList.room(id: roomId) else { return nil }
        return roomList.notificationMode(of: room)
    }

    private func notificationModeChanged(_ roomId: String) {
        guard let call = incoming, call.roomId == roomId else { return }
        if !incomingCallMayAlert(notificationMode(of: roomId)) { dismissIncoming() }
    }

    /// The sender a decrypted message names, if it is in the call
    fileprivate func namedSender(_ data: Data) -> String? {
        guard let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sender = message[Self.senderKey] as? String,
              members.contains(where: { $0.identity == sender }) else { return nil }
        return sender
    }

    private func ringLog(_ message: String, warning: Bool = false) {
        Runtime.log("calls", message, warning: warning)
    }

    private func ringIn(_ call: IncomingCall) {
        guard !isInCall(roomId: call.roomId) else { return }
        if let incoming, incoming.roomId != call.roomId { return }
        guard incomingCallMayAlert(notificationMode(of: call.roomId)) else {
            if incoming?.roomId == call.roomId { dismissIncoming() }
            return
        }
        incoming = RingingCall(roomId: call.roomId, eventId: call.eventId, callerId: call.sender,
                               callerName: call.senderName, voiceOnly: call.intent != "video", ring: call.ring)
        if call.ring {
            guard incomingCallId == nil, ringtone == nil else { return }
            let id = UUID()
            incomingCallId = id
            ringLog("ring \(call.eventId) from sync")
            let caller = call.senderName ?? call.sender
            Task {
                guard !(await callKit.reportIncoming(id, caller: caller, video: call.intent == "video")),
                      incomingCallId == id else { return }
                incomingCallId = nil
                if incoming?.roomId == call.roomId, ringtone == nil { ringtone = Sounds.loop(.ring) }
            }
        } else {
            ringtone?.stop()
            ringtone = nil
        }
    }

    private func answerFromSystem(_ id: UUID) {
        guard id == incomingCallId, let call = incoming, let session = appSession,
              let room = session.roomList?.room(id: call.roomId) else { return }
        incomingCallId = nil
        dismissIncoming()
        showCallScreen = !room.isVoice
        Task {
            await BackgroundSync.use("answer-call") {
                await join(room, session: session, intent: call.voiceOnly ? "audio" : "video", answering: id)
            }
        }
    }

    private func endFromSystem(_ id: UUID) {
        if id == incomingCallId {
            incomingCallId = nil
            guard let call = incoming else { return }
            ringLog("ring \(call.eventId) declined on this device")
            dismissIncoming()
            if call.ring, let client = appSession?.client {
                Task {
                    await BackgroundSync.use("decline-call") {
                        try? await client.declineCall(roomId: call.roomId, eventId: call.eventId)
                    }
                }
            }
        } else if id == callId {
            callId = nil
            leave()
        }
    }

    private func muteFromSystem(_ id: UUID, _ muted: Bool) {
        guard id == callId, !pushToTalk, muted != micMuted else { return }
        toggleMic()
    }

    func acceptIncoming(session: MatrixSession) {
        if let id = incomingCallId {
            callKit.answer(id)
            return
        }
        guard let call = incoming, let room = session.roomList?.room(id: call.roomId) else { return }
        dismissIncoming()
        showCallScreen = true
        Task { await join(room, session: session, intent: call.voiceOnly ? "audio" : "video", ring: false) }
    }

    func declineIncoming(session: MatrixSession) {
        if let id = incomingCallId {
            callKit.end(id)
            return
        }
        guard let call = incoming else { return }
        dismissIncoming()
        guard call.ring else { return }
        Task { try? await session.client?.declineCall(roomId: call.roomId, eventId: call.eventId) }
    }

    func dismissIncoming() {
        if let id = incomingCallId {
            incomingCallId = nil
            callKit.reportEnded(id, reason: .remoteEnded)
        }
        ringtone?.stop()
        ringtone = nil
        incoming = nil
    }
}

extension CallManager: RoomDelegate {
    nonisolated func room(_ room: LiveKit.Room, didUpdateConnectionState connectionState: ConnectionState,
                          from oldConnectionState: ConnectionState) {
        Task { @MainActor in
            guard room === self.publisher, let session = self.session else { return }
            if connectionState == .reconnecting {
                _ = try? await session.reportMedia(state: .reconnecting)
            } else if connectionState == .connected, oldConnectionState == .reconnecting {
                _ = try? await session.reportMedia(state: .connected)
            }
        }
    }

    nonisolated func room(_ room: LiveKit.Room, participant: RemoteParticipant?, didReceiveData data: Data,
                          forTopic topic: String, encryptionType: EncryptionType) {
        let attributed = participant?.identity?.stringValue
        Task { @MainActor in
            // LiveKit loses the sender of decrypted data, but only a call member's key decrypts it, so the
            // sender the message names is taken if it's in the call
            let from = attributed ?? (encryptionType != .none ? self.namedSender(data) : nil) ?? ""
            if WatchTogether.topics.contains(topic) { self.watch?.receive(data, from: from) }
            if Self.streamWatchTopics.contains(topic) { self.receiveStreamWatch(data, from: from) }
            if topic == SoundboardFormat.topic || SoundboardFormat.playTypes.contains(topic) {
                self.soundboard.receive(data: data, topic: topic, identity: from)
            }
        }
    }

    nonisolated func room(_ room: LiveKit.Room, trackPublication: TrackPublication, didUpdateE2EEState state: E2EEState) {
        let sid = trackPublication.sid.stringValue
        let failed = state == .missing_key || state == .decryption_failed || state == .encryption_failed
        Task { @MainActor in self.updateKeyIssue(trackSid: sid, failed: failed) }
    }

    nonisolated func room(_ room: LiveKit.Room, didDisconnectWithError error: LiveKitError?) {
        let reason = Self.disconnectReason(error)
        Task { @MainActor in
            guard let session = self.session else { return }
            if room === self.publisher {
                // The core tells from the disconnect reason whether to connect again
                for (service, connection) in self.connections where connection === room { self.connections[service] = nil }
                let again = (try? await session.reportMedia(state: .disconnected, reason: reason)) ?? true
                if again, self.session === session { self.reconnect() }
            } else if self.state == .joined {
                self.remoteDisconnected(room)
            }
        }
    }

    /// LiveKit's disconnect error as the call server's disconnect reason, which the core understands
    nonisolated private static func disconnectReason(_ error: LiveKitError?) -> String {
        guard let error else { return "CLIENT_INITIATED" }
        return switch error.type {
        case .cancelled: "CLIENT_INITIATED"
        case .duplicateIdentity: "DUPLICATE_IDENTITY"
        case .participantRemoved: "PARTICIPANT_REMOVED"
        case .roomDeleted: "ROOM_DELETED"
        case .serverShutdown: "SERVER_SHUTDOWN"
        case .joinFailure: "JOIN_FAILURE"
        case .stateMismatch: "STATE_MISMATCH"
        default: "UNKNOWN_REASON (\(error.type))"
        }
    }
}

struct CallReaction: Identifiable, Hashable {
    var id: String { name }
    let emoji: String
    let name: String

    static let all: [CallReaction] = [
        .init(emoji: "👍", name: "thumbsup"), .init(emoji: "👏", name: "clap"),
        .init(emoji: "😂", name: "laugh"), .init(emoji: "❤️", name: "heart"),
        .init(emoji: "🎉", name: "party"), .init(emoji: "😮", name: "surprised"),
        .init(emoji: "🤔", name: "thinking"), .init(emoji: "👎", name: "thumbsdown"),
    ]
}
