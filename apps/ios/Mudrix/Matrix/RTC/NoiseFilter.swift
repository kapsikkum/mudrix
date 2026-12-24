import Foundation
import LiveKit
import MudrixCore

/// How background noise is filtered out of the microphone in calls: `standard` is WebRTC's own noise
/// suppression, `enhanced` the RNNoise filter (crates/denoise) in its place
enum NoiseFilterMode: String, CaseIterable {
    case off, standard, enhanced

    var titleKey: String { "settings.voiceVideo.noiseFilter.\(rawValue)" }

    @MainActor static var current: NoiseFilterMode { Sounds.prefs?.noiseFilter ?? .standard }
}

/// The enhanced filter, run by WebRTC on the captured microphone audio
final class NoiseFilter: NSObject, AudioCustomProcessingDelegate, @unchecked Sendable {
    static let shared = NoiseFilter()

    private let lock = NSLock()
    private var denoiser: Denoiser?

    /// Puts the filter on the microphone when enhanced is picked, and takes it off otherwise
    @MainActor static func apply(_ picked: NoiseFilterMode? = nil) {
        let enhanced = (picked ?? .current) == .enhanced
        guard (AudioManager.shared.capturePostProcessingDelegate != nil) != enhanced else { return }
        AudioManager.shared.capturePostProcessingDelegate = enhanced ? shared : nil
    }

    var audioProcessingName: String { "mudrix-denoise" }

    func audioProcessingInitialize(sampleRate sampleRateHz: Int, channels: Int) {
        lock.withLock { denoiser = nil }
    }

    // WebRTC hands over 10 ms at a time, so this only runs when that is 480 samples (48 kHz)
    func audioProcessingProcess(audioBuffer: LKAudioBuffer) {
        guard audioBuffer.frames * 100 == Denoiser.sampleRate else { return }
        lock.withLock {
            let denoiser = denoiser ?? Denoiser(scale: 1)
            self.denoiser = denoiser
            denoiser.process(audioBuffer.rawBuffer(forChannel: 0), count: audioBuffer.frames)
        }
    }

    func audioProcessingRelease() {
        lock.withLock { denoiser = nil }
    }
}
