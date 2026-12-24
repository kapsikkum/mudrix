import Foundation
#if canImport(mudrix_core_ffiFFI)
import mudrix_core_ffiFFI
#endif

/// The call noise filter (RNNoise, crates/denoise), called through its C ABI in the core library
public final class Denoiser {
    public static let sampleRate = 48_000
    private let handle: OpaquePointer

    public init(scale: Float) {
        handle = mudrix_denoise_new(scale)
    }

    deinit {
        mudrix_denoise_free(handle)
    }

    /// Filters `count` float samples of 48 kHz mono audio in place; returns the voice probability
    @discardableResult
    public func process(_ samples: UnsafeMutablePointer<Float>, count: Int) -> Float {
        mudrix_denoise_process(handle, samples, count)
    }
}
