import AVFoundation
import Combine
import CoreLocation
import MapKit
import SwiftUI

struct PollCreatorSheet: View {
    let onSend: (String, [String], Bool) async -> Void
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @State private var question = ""
    @State private var options = ["", ""]
    @State private var disclosed = true
    @State private var sending = false

    private var canSend: Bool {
        !question.trimmingCharacters(in: .whitespaces).isEmpty
            && options.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.count >= 2
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(String(localized: "composer.poll.questionLabel")) {
                    TextField("", text: $question, prompt: Text(String(localized: "composer.poll.questionPlaceholder")).foregroundColor(theme.textMuted),
                              axis: .vertical)
                }
                .listRowBackground(theme.groupedRow)
                Section(String(localized: "composer.poll.optionsLabel")) {
                    ForEach(options.indices, id: \.self) { index in
                        HStack {
                            TextField("", text: $options[index],
                                      prompt: Text(L10n.format("composer.option", "\(index + 1)")).foregroundColor(theme.textMuted))
                            if options.count > 2 {
                                Button {
                                    options.remove(at: index)
                                } label: {
                                    Image("ph-minus-circle-regular").foregroundStyle(theme.error)
                                }
                                .buttonStyle(.borderless)
                                .accessibilityLabel(String(localized: "composer.poll.removeOption"))
                            }
                        }
                    }
                    if options.count < 20 {
                        Button {
                            options.append("")
                        } label: {
                            Label(String(localized: "composer.poll.addOption"), image: "ph-plus-circle-regular")
                        }
                    }
                }
                .listRowBackground(theme.groupedRow)
                Section {
                    Picker(String(localized: "composer.poll.kindLabel"), selection: $disclosed) {
                        Text(String(localized: "composer.poll.kindDisclosed")).tag(true)
                        Text(String(localized: "composer.poll.kindUndisclosed")).tag(false)
                    }
                } footer: {
                    Text(disclosed ? String(localized: "composer.poll.kindDisclosedDesc")
                                   : String(localized: "composer.poll.kindUndisclosedDesc")).font(.wizard(WZ.FontSize.sm))
                }
                .listRowBackground(theme.groupedRow)
            }
            .scrollContentBackground(.hidden)
            .background(theme.groupedBackground.ignoresSafeArea())
            .navigationTitle(String(localized: "composer.poll.create"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "composer.poll.send")) {
                        Task {
                            sending = true
                            await onSend(question.trimmingCharacters(in: .whitespaces),
                                         options.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty },
                                         disclosed)
                            dismiss()
                        }
                    }
                    .fontWeight(.semibold)
                    .disabled(!canSend || sending)
                }
            }
        }
        .tint(theme.control)
    }
}

@MainActor
private final class OneShotLocation: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published var coordinate: CLLocationCoordinate2D?
    @Published var error: String?
    @Published var requesting = false
    private let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    }

    func request() {
        error = nil
        requesting = true
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        } else {
            manager.requestLocation()
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            switch manager.authorizationStatus {
            case .authorizedWhenInUse, .authorizedAlways: if self.requesting { manager.requestLocation() }
            case .denied, .restricted:
                self.requesting = false
                self.error = String(localized: "composer.location.permissionDenied")
            default: break
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        Task { @MainActor in
            self.coordinate = locations.last?.coordinate
            self.requesting = false
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in
            self.requesting = false
            self.error = String(localized: "composer.location.unavailable")
        }
    }
}

struct LocationShareSheet: View {
    let onSend: (Double, Double, String?) async -> Void
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @StateObject private var location = OneShotLocation()
    @State private var latitude = ""
    @State private var longitude = ""
    @State private var note = ""
    @State private var camera: MapCameraPosition = .userLocation(fallback: .automatic)

    private var coordinate: CLLocationCoordinate2D? {
        guard let lat = Double(latitude), let lon = Double(longitude),
              (-90...90).contains(lat), (-180...180).contains(lon) else { return nil }
        return CLLocationCoordinate2D(latitude: lat, longitude: lon)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Map(position: $camera) {
                        if let coordinate { Marker("", coordinate: coordinate).tint(theme.accent) }
                    }
                    .frame(height: WZ.Size.callTile)
                    .listRowInsets(EdgeInsets())
                    Button {
                        location.request()
                    } label: {
                        if location.requesting {
                            Label(String(localized: "composer.location.requesting"), image: "ph-navigation-arrow-regular")
                        } else {
                            Label(String(localized: "composer.location.useCurrent"), image: "ph-navigation-arrow-regular")
                        }
                    }
                }
                .listRowBackground(theme.groupedRow)
                Section {
                    TextField(String(localized: "composer.location.latitude"), text: $latitude).keyboardType(.numbersAndPunctuation)
                    TextField(String(localized: "composer.location.longitude"), text: $longitude).keyboardType(.numbersAndPunctuation)
                    TextField("", text: $note, prompt: Text(String(localized: "composer.location.descriptionPlaceholder")).foregroundColor(theme.textMuted))
                } footer: {
                    if let error = location.error { Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error) }
                }
                .listRowBackground(theme.groupedRow)
            }
            .scrollContentBackground(.hidden)
            .background(theme.groupedBackground.ignoresSafeArea())
            .navigationTitle(String(localized: "composer.location.share"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "composer.location.send")) {
                        guard let coordinate else { return }
                        Task {
                            await onSend(coordinate.latitude, coordinate.longitude,
                                         note.trimmingCharacters(in: .whitespaces).isEmpty ? nil : note)
                            dismiss()
                        }
                    }
                    .fontWeight(.semibold)
                    .disabled(coordinate == nil)
                }
            }
            .onChange(of: location.coordinate?.latitude) { _, _ in
                guard let coordinate = location.coordinate else { return }
                latitude = String(format: "%.6f", coordinate.latitude)
                longitude = String(format: "%.6f", coordinate.longitude)
                camera = .region(MKCoordinateRegion(center: coordinate, latitudinalMeters: 600, longitudinalMeters: 600))
            }
            .onAppear { location.request() }
        }
        .tint(theme.control)
    }
}

/// Records a voice message, then keeps it until it is sent or deleted. Nothing leaves here without `startSending`.
@MainActor
final class VoiceRecorder: NSObject, ObservableObject {
    enum State: Equatable {
        case idle, requesting, recording, paused, recorded, sending, denied, failed, tooShort

        /// The composer shows the recorder in place of the message field
        var isOpen: Bool { self == .recording || self == .paused || self == .recorded || self == .sending }

        /// What to tell the user
        var problem: String? {
            switch self {
            case .denied: return String(localized: "settings.voiceVideo.testFailed")
            case .failed: return String(localized: "composer.voice.failed")
            case .tooShort: return String(localized: "composer.voice.tooShort")
            case .idle, .requesting, .recording, .paused, .recorded, .sending: return nil
            }
        }
    }

    struct Recording: Equatable {
        let url: URL
        let duration: TimeInterval
        let waveform: [Float]
    }

    /// Anything shorter is a slip of the finger
    private static let minimumDuration: TimeInterval = 0.5

    @Published private(set) var state = State.idle
    @Published private(set) var elapsed: TimeInterval = 0
    @Published private(set) var samples: [Float] = []
    /// The finished recording, from `stop` until it is sent or deleted
    @Published private(set) var recording: Recording?
    /// Plays `recording`
    let playback = AudioPlayback()
    private var recorder: AVAudioRecorder?
    private var timer: Timer?
    private var interruptions: Set<AnyCancellable> = []

    func start() async {
        guard !state.isOpen, state != .requesting else { return }
        state = .requesting
        let allowed = await AVAudioApplication.requestRecordPermission()
        // The composer may have gone while the question was up
        guard state == .requesting else { return }
        guard allowed else {
            state = .denied
            return
        }
        AudioPlayback.pauseCurrent()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
        do {
            // A call in this app has set the session up already, and goes on beside the recording
            if !AppServices.calls.isInCall {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
                try session.setActive(true)
            }
            let recorder = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 48_000,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
            ])
            recorder.isMeteringEnabled = true
            self.recorder = recorder
            guard recorder.record() else {
                fail(url)
                return
            }
        } catch {
            fail(url)
            return
        }
        samples = []
        elapsed = 0
        state = .recording
        keepScreenOn(true)
        watchInterruptions()
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
    }

    private func fail(_ url: URL) {
        endSession()
        try? FileManager.default.removeItem(at: url)
        state = .failed
    }

    func togglePause() {
        guard let recorder else { return }
        if state == .recording {
            recorder.pause()
            state = .paused
        } else {
            AudioPlayback.pauseCurrent()
            recorder.record()
            state = .recording
        }
        keepScreenOn(state == .recording)
    }

    /// Ends the recording and keeps it to listen to, send or delete
    func stop(forCall: Bool = false) {
        guard let recorder else { return }
        let duration = recorder.currentTime > 0 ? recorder.currentTime : elapsed
        recorder.stop()
        endSession(forCall: forCall)
        finish(Recording(url: recorder.url, duration: duration, waveform: WaveformView.resample(samples, to: 100)))
    }

    func finish(_ finished: Recording) {
        guard finished.duration >= Self.minimumDuration,
              FileManager.default.fileExists(atPath: finished.url.path) else {
            try? FileManager.default.removeItem(at: finished.url)
            state = .tooShort
            return
        }
        elapsed = finished.duration
        recording = finished
        state = .recorded
    }

    /// The recording to send. It stays here until `sendEnded`, so one that fails to go is not lost
    func startSending() -> Recording? {
        guard state == .recorded else { return nil }
        playback.stop()
        state = .sending
        return recording
    }

    /// Lets go of `sending` when it went or its composer is gone; otherwise it waits here again.
    /// False when it is lost: not sent, and no composer left to keep it.
    @discardableResult
    func sendEnded(_ sending: Recording, sent: Bool) -> Bool {
        let waiting = recording == sending
        if sent || !waiting { try? FileManager.default.removeItem(at: sending.url) }
        if waiting {
            if sent { recording = nil }
            state = sent ? .idle : .recorded
        }
        return sent || waiting
    }

    /// Deletes the recording, finished or not; one on its way can no longer be taken back
    func cancel() {
        guard state != .sending else { return }
        if let recorder {
            recorder.stop()
            recorder.deleteRecording()
            endSession()
        }
        playback.stop()
        if let recording { try? FileManager.default.removeItem(at: recording.url) }
        recording = nil
        state = .idle
    }

    /// The composer going away: nothing may keep recording (or its file) past it, except what is being sent
    func dispose() {
        if state == .sending {
            recording = nil
            state = .idle
        }
        cancel()
    }

    /// What to tell the user, once: the next recording can fail the same way and has to say so again
    func takeProblem() -> String? {
        guard let problem = state.problem else { return nil }
        state = .idle
        return problem
    }

    /// The time next to the waveform: what is left while it plays, the whole length otherwise
    nonisolated static func shownSeconds(duration: TimeInterval, progress: Double, playing: Bool) -> TimeInterval {
        (playing ? duration * (1 - progress) : duration).rounded()
    }

    /// Whether [name] is one of the temporary voice recordings kept in the temporary directory
    nonisolated static func isRecordingFile(_ name: String) -> Bool {
        name.hasPrefix("voice-") && name.hasSuffix(".m4a")
    }

    /// Drops every temporary voice recording: what an account leaves behind when it signs out
    static func purgeRecordings() {
        let directory = FileManager.default.temporaryDirectory
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [.isDirectoryKey]) else { return }
        for file in files where isRecordingFile(file.lastPathComponent) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// What ends a recording without a tap: a phone call, the app leaving the screen and a call in this app
    private func watchInterruptions() {
        let center = NotificationCenter.default
        center.publisher(for: AVAudioSession.interruptionNotification)
            .filter { note in
                note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue
            }
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.stop() }
            .store(in: &interruptions)
        center.publisher(for: UIApplication.didEnterBackgroundNotification)
            .sink { [weak self] _ in self?.stop() }
            .store(in: &interruptions)
        AppServices.calls.$state
            .map { $0 == .joining || $0 == .joined }
            .removeDuplicates()
            .dropFirst()
            .filter { $0 }
            .sink { [weak self] _ in self?.stop(forCall: true) }
            .store(in: &interruptions)
    }

    /// The audio session stays as it is when a call in this app uses it, or is about to
    private func endSession(forCall: Bool = false) {
        timer?.invalidate()
        timer = nil
        recorder = nil
        interruptions = []
        keepScreenOn(false)
        guard !forCall, !AppServices.calls.isInCall else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Talking touches nothing, and a screen that turns off would end the recording
    private func keepScreenOn(_ on: Bool) {
        UIApplication.shared.isIdleTimerDisabled = on || AppServices.calls.isInCall
    }

    private func tick() {
        guard let recorder, state == .recording else { return }
        // The system stopped it, for example when its microphone was unplugged
        guard recorder.isRecording else {
            stop()
            return
        }
        recorder.updateMeters()
        let power = recorder.averagePower(forChannel: 0)
        samples.append(max(0.05, min(1, pow(10, power / 40))))
        elapsed = recorder.currentTime
    }
}
