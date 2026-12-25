import Foundation

/// Orders changes to the shared state: a higher version wins, ties go to the larger user ID
struct WatchClock: Equatable {
    var version: Int
    var by: String

    func isNewer(than other: WatchClock?) -> Bool {
        guard let other else { return true }
        return version > other.version || (version == other.version && by > other.by)
    }
}

/// A video waiting in the queue (or one that has played), and who put it there
struct WatchQueueItem: Equatable, Hashable, Identifiable {
    var id: String
    var videoId: String
    var addedBy: String

    var json: [String: Any] { ["id": id, "videoId": videoId, "addedBy": addedBy] }
}

struct WatchState: Equatable {
    var videoId: String
    var startedBy: String
    /// Who queued the playing video (the person who started watching, for the first one)
    var addedBy: String
    var playing: Bool
    var position: Double
    var at: Double
    var rate: Double = 1
    var version: Int = 0
    var by: String
    var waitingFor: String?
    var queue: [WatchQueueItem] = []
    var history: [WatchQueueItem] = []

    var clock: WatchClock { WatchClock(version: version, by: by) }

    func expectedPosition(now: Double = WatchTogether.now) -> Double {
        playing ? position + (now - at) / 1000 * rate : position
    }

    var json: [String: Any] {
        ["videoId": videoId, "startedBy": startedBy, "playing": playing, "position": position, "at": at,
         "rate": rate, "version": version, "by": by, "waitingFor": waitingFor.map { $0 as Any } ?? NSNull(),
         "addedBy": addedBy, "queue": queue.map(\.json), "history": history.map(\.json)]
    }
}

@MainActor
final class WatchTogether: ObservableObject {
    static let topic = Namespace.mudrixKey("watch")
    /// Both names are listened for, only the current one is sent
    static let topics: Set<String> = [topic, Namespace.upstreamKey("watch")]
    /// The most videos that can wait in the queue, and how many played ones are remembered
    static let queueLimit = 100
    static let historyLimit = 20
    private static let advanceGuard = 5000.0
    private static let heartbeatSeconds = 10.0
    private static let lateJoinRequestDelay = 1.5
    private static let offsetSamples = 10
    private static let startSoundWindow = 5.0
    private static let rates: ClosedRange<Double> = 0.25...2

    @Published private(set) var state: WatchState?
    /// The video you agreed to load. YouTube only sees you once you choose to watch.
    @Published var watchingVideoId: String? {
        didSet { if watchingVideoId != oldValue { send(viewerMessage(watchingVideoId)) } }
    }
    @Published private var viewerVideos: [String: String] = [:]

    /// Who in the call watches the current video (user IDs), you included
    var viewers: [String] {
        guard let videoId = state?.videoId else { return [] }
        var ids: [String] = []
        for p in participants() where (p.isLocal ? watchingVideoId : viewerVideos[p.identity]) == videoId {
            if !ids.contains(p.userId) { ids.append(p.userId) }
        }
        return ids
    }
    @Published var consent: Bool { didSet { UserDefaults.standard.set(consent, forKey: "youtubeConsent") } }
    /// You put the invitation away; it comes back when Watch Together stops and starts again
    @Published var inviteHidden = false
    /// Whether the queue sheet is open; the stage and the start sheet open it
    @Published var queueOpen = false
    /// Raised to ask the call stage to bring Watch Together into focus
    @Published var focusRequest = 0
    /// Whether Watch Together is the tile in focus on the call stage
    @Published var stageFocused = false
    /// The player's volume on this device, from 0 to 1
    @Published var volume: Double { didSet { UserDefaults.standard.set(volume, forKey: "watch.volume") } }
    /// The current video's length in seconds, once the player knows it
    @Published var duration: Double = 0

    let ownUserId: String
    private let send: ([String: Any]) -> Void
    private let participants: () -> [(identity: String, userId: String, isLocal: Bool)]
    private var offsets: [String: [Double]] = [:]
    private var clock: WatchClock?
    private var heartbeat: Timer?

    nonisolated static var now: Double { Date().timeIntervalSince1970 * 1000 }

    init(ownUserId: String, send: @escaping ([String: Any]) -> Void,
         participants: @escaping () -> [(identity: String, userId: String, isLocal: Bool)]) {
        self.ownUserId = ownUserId
        self.send = send
        self.participants = participants
        consent = UserDefaults.standard.bool(forKey: "youtubeConsent")
        volume = UserDefaults.standard.object(forKey: "watch.volume") as? Double ?? 1
        heartbeat = Timer.scheduledTimer(withTimeInterval: Self.heartbeatSeconds, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.beat() }
        }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.lateJoinRequestDelay))
            guard let self else { return }
            if self.state == nil { self.send(["t": "request"]) }
            self.send(["t": "who"])
        }
    }

    func close() {
        heartbeat?.invalidate()
        heartbeat = nil
    }

    private func nextClock() -> WatchClock {
        WatchClock(version: (clock?.version ?? 0) + 1, by: ownUserId)
    }

    /// Plays the first video and queues the rest
    func start(videoIds: [String]) {
        guard let first = videoIds.first else { return }
        consent = true
        watchingVideoId = first
        let next = nextClock()
        publish(WatchState(videoId: first, startedBy: ownUserId, addedBy: ownUserId, playing: true, position: 0,
                           at: Self.now, version: next.version, by: next.by,
                           queue: videoIds.dropFirst().prefix(Self.queueLimit).map(item)))
    }

    /// Adds videos to the end of the queue; returns how many did not fit
    @discardableResult
    func enqueue(_ videoIds: [String]) -> Int {
        guard let current = state else { return videoIds.count }
        let room = max(0, Self.queueLimit - current.queue.count)
        if room > 0 { change { $0.queue += videoIds.prefix(room).map(self.item) } }
        return max(0, videoIds.count - room)
    }

    func remove(_ id: String) {
        change { $0.queue.removeAll { $0.id == id } }
    }

    func reorder(_ ids: [String]) {
        change { state in
            let ordered = ids.compactMap { id in state.queue.first { $0.id == id } }
            state.queue = ordered + state.queue.filter { !ids.contains($0.id) }
        }
    }

    func playNext(_ id: String) {
        guard let entry = state?.queue.first(where: { $0.id == id }) else { return }
        change { $0.queue = [entry] + $0.queue.filter { $0.id != id } }
    }

    func playNow(_ entry: WatchQueueItem) {
        guard let current = state else { return }
        play(entry, queue: current.queue.filter { $0.id != entry.id })
    }

    func shuffle() {
        change { $0.queue.shuffle() }
    }

    func clear() {
        change { $0.queue = [] }
    }

    func skip() {
        guard let current = state else { return }
        if let next = current.queue.first {
            play(next, queue: Array(current.queue.dropFirst()))
        } else {
            change { $0.playing = false }
        }
    }

    /// The video ended: plays the next one in the queue. Returns whether there was one.
    func advance(fromVideoId: String) -> Bool {
        guard let current = state, current.videoId == fromVideoId, let next = current.queue.first else { return false }
        // Someone else's player may report the end of the last video just after the next one started
        if current.playing && current.position < 1 && Self.now - current.at < Self.advanceGuard { return true }
        play(next, queue: Array(current.queue.dropFirst()))
        return true
    }

    private func item(_ videoId: String) -> WatchQueueItem {
        WatchQueueItem(id: Self.newQueueId(), videoId: videoId, addedBy: ownUserId)
    }

    /// A change to the queue: the playing video carries on where it is
    private func change(_ modify: (inout WatchState) -> Void) {
        guard let current = state else { return }
        var next = fresh(current)
        modify(&next)
        stamp(&next)
        publish(next)
    }

    /// Plays a video from the queue or history; the one playing now goes to the top of the history
    private func play(_ entry: WatchQueueItem, queue: [WatchQueueItem]) {
        guard let current = state else { return }
        var next = current
        next.videoId = entry.videoId
        next.addedBy = entry.addedBy
        next.playing = true
        next.position = 0
        next.at = Self.now
        next.waitingFor = nil
        next.queue = queue
        let played = WatchQueueItem(id: Self.newQueueId(), videoId: current.videoId, addedBy: current.addedBy)
        next.history = Array(([played] + current.history).prefix(Self.historyLimit)).filter { $0.id != entry.id }
        stamp(&next)
        publish(next)
    }

    static func newQueueId() -> String {
        let chars = Array("abcdefghijklmnopqrstuvwxyz0123456789")
        return String((0..<8).map { _ in chars.randomElement()! })
    }

    /// Play or pause at a position; leaving waitingFor out clears any buffering hold
    func update(playing: Bool, position: Double, waitingFor: String? = nil) {
        guard var next = state else { return }
        next.playing = playing
        next.position = max(0, position)
        next.at = Self.now
        next.waitingFor = waitingFor
        stamp(&next)
        publish(next)
    }

    func updateRate(_ rate: Double, position: Double) {
        guard var next = state else { return }
        next.rate = min(Self.rates.upperBound, max(Self.rates.lowerBound, rate))
        next.position = max(0, position)
        next.at = Self.now
        stamp(&next)
        publish(next)
    }

    func stop() {
        let next = nextClock()
        clock = next
        state = nil
        inviteHidden = false
        queueOpen = false
        watchingVideoId = nil
        send(["t": "stop", "sentAt": Self.now, "version": next.version, "by": next.by])
    }

    private func stamp(_ state: inout WatchState) {
        let next = nextClock()
        state.version = next.version
        state.by = next.by
    }

    private func publish(_ next: WatchState) {
        clock = next.clock
        apply(next)
        broadcast(next)
    }

    /// Takes on a state. If you were watching, the next video in the queue loads for you too. The start sound plays
    /// only when Watch Together begins, not when joining it midway or when the queue moves on.
    private func apply(_ next: WatchState?) {
        let previous = state
        state = next
        if next == nil {
            inviteHidden = false
            queueOpen = false
        }
        if next?.videoId != previous?.videoId { duration = 0 }
        if let next, let previous, next.videoId != previous.videoId, watchingVideoId == previous.videoId {
            watchingVideoId = next.videoId
        }
        if let next, previous == nil, next.expectedPosition() < Self.startSoundWindow {
            Sounds.play(.watchTogetherStart)
        }
    }

    private func broadcast(_ state: WatchState) {
        send(["t": "state", "state": state.json, "sentAt": Self.now])
    }

    private func fresh(_ state: WatchState) -> WatchState {
        var copy = state
        copy.position = state.expectedPosition()
        copy.at = Self.now
        return copy
    }

    private func viewerMessage(_ videoId: String?) -> [String: Any] {
        ["t": "viewer", "videoId": videoId.map { $0 as Any } ?? NSNull()]
    }

    /// The starter (or else the first person by identity) keeps everyone's clock fresh and lifts stale holds
    private func beat() {
        guard let current = state else { return }
        let present = participants().sorted { $0.identity < $1.identity }
        let leader = present.first { $0.userId == current.startedBy } ?? present.first
        guard leader?.isLocal == true else { return }
        if let waitingFor = current.waitingFor, !present.contains(where: { $0.userId == waitingFor }) {
            var next = current
            next.playing = true
            next.waitingFor = nil
            next.at = Self.now
            stamp(&next)
            publish(next)
            return
        }
        broadcast(fresh(current))
    }

    func receive(_ data: Data, from identity: String) {
        guard let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        switch message["t"] as? String {
        case "request":
            if let state { broadcast(fresh(state)) }
        case "who":
            if let watchingVideoId { send(viewerMessage(watchingVideoId)) }
        case "viewer":
            if let videoId = message["videoId"] as? String, Self.isVideoId(videoId) {
                viewerVideos[identity] = videoId
            } else {
                viewerVideos[identity] = nil
            }
        case "stop":
            guard message["sentAt"] is NSNumber else { return }
            let version = (message["version"] as? NSNumber)?.intValue ?? 0
            let incoming = WatchClock(version: version, by: message["by"] as? String ?? "")
            if version > 0 && !incoming.isNewer(than: clock) { return }
            clock = version > 0 ? incoming : nextClock()
            apply(nil)
            watchingVideoId = nil
        case "state":
            guard let sentAt = (message["sentAt"] as? NSNumber)?.doubleValue,
                  let raw = message["state"] as? [String: Any],
                  let videoId = raw["videoId"] as? String, Self.isVideoId(videoId),
                  let startedBy = raw["startedBy"] as? String,
                  let playing = raw["playing"] as? Bool,
                  let position = (raw["position"] as? NSNumber)?.doubleValue, position.isFinite,
                  let at = (raw["at"] as? NSNumber)?.doubleValue else { return }
            var samples = offsets[identity, default: []]
            samples.append(Self.now - sentAt)
            samples = Array(samples.suffix(Self.offsetSamples))
            offsets[identity] = samples
            let rate = (raw["rate"] as? NSNumber)?.doubleValue ?? 1
            // Apps without the queue leave these out: keep what is known
            let current = state
            let addedBy = raw["addedBy"] as? String
                ?? (current?.videoId == videoId ? current?.addedBy : nil) ?? startedBy
            var incoming = WatchState(videoId: videoId, startedBy: startedBy, addedBy: addedBy, playing: playing,
                                      position: max(0, position), at: at + (samples.min() ?? 0),
                                      rate: Self.rates.contains(rate) ? rate : 1,
                                      version: (raw["version"] as? NSNumber)?.intValue ?? 0,
                                      by: raw["by"] as? String ?? startedBy,
                                      waitingFor: raw["waitingFor"] as? String,
                                      queue: Self.parseQueue(raw["queue"], limit: Self.queueLimit) ?? current?.queue ?? [],
                                      history: Self.parseQueue(raw["history"], limit: Self.historyLimit)
                                          ?? current?.history ?? [])
            // Apps without the version clock send 0: take theirs as the next change
            if incoming.version == 0 {
                incoming.version = nextClock().version
            } else if !incoming.clock.isNewer(than: clock) && incoming.clock != clock {
                return
            }
            clock = incoming.clock
            // With consent given, a new Watch Together loads by itself; when the queue moves on, apply() follows only
            // if you were watching
            if consent && state == nil { watchingVideoId = incoming.videoId }
            apply(incoming)
        default:
            return
        }
    }

    static func isVideoId(_ text: String) -> Bool {
        text.range(of: #"^[\w-]{11}$"#, options: .regularExpression) != nil
    }

    private static func parseQueue(_ value: Any?, limit: Int) -> [WatchQueueItem]? {
        guard let list = value as? [Any] else { return nil }
        return list.prefix(limit).compactMap { raw in
            guard let entry = raw as? [String: Any], let id = entry["id"] as? String, id.count <= 64,
                  let videoId = entry["videoId"] as? String, isVideoId(videoId),
                  let addedBy = entry["addedBy"] as? String else { return nil }
            return WatchQueueItem(id: id, videoId: videoId, addedBy: addedBy)
        }
    }

    /// A video link, a playlist link, or a video in a playlist
    static func parseLink(_ input: String) -> (videoId: String?, listId: String?)? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if isVideoId(text) { return (text, nil) }
        guard let url = URL(string: text.hasPrefix("http") ? text : "https://\(text)"),
              let rawHost = url.host?.lowercased() else { return nil }
        let host = rawHost.replacingOccurrences(of: #"^(www\.|m\.|music\.)"#, with: "", options: .regularExpression)
        var listId: String?
        if ["youtu.be", "youtube.com", "youtube-nocookie.com"].contains(host),
           let list = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "list" })?.value,
           list.range(of: #"^[\w-]{10,64}$"#, options: .regularExpression) != nil {
            listId = list
        }
        let videoId = parseVideoId(text)
        return videoId != nil || listId != nil ? (videoId, listId) : nil
    }

    static func parseVideoId(_ input: String) -> String? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if isVideoId(text) { return text }
        guard let url = URL(string: text.hasPrefix("http") ? text : "https://\(text)"),
              let rawHost = url.host?.lowercased() else { return nil }
        let host = rawHost.replacingOccurrences(of: #"^(www\.|m\.|music\.)"#, with: "", options: .regularExpression)
        var id: String?
        if host == "youtu.be" {
            id = url.pathComponents.dropFirst().first
        } else if host == "youtube.com" || host == "youtube-nocookie.com" {
            id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
            if id == nil {
                let parts = url.pathComponents
                if parts.count >= 3, ["embed", "shorts", "live", "v"].contains(parts[1]) { id = parts[2] }
            }
        }
        guard let id, isVideoId(id) else { return nil }
        return id
    }

    static func thumbnailURL(_ videoId: String) -> URL {
        URL(string: "https://i.ytimg.com/vi/\(videoId)/mqdefault.jpg")!
    }

    static func artworkURL(_ videoId: String) -> URL {
        URL(string: "https://i.ytimg.com/vi/\(videoId)/hqdefault.jpg")!
    }

    static func watchURL(_ videoId: String, seconds: Double = 0) -> URL {
        let t = Int(seconds)
        return URL(string: "https://www.youtube.com/watch?v=\(videoId)\(t > 0 ? "&t=\(t)s" : "")")!
    }
}
