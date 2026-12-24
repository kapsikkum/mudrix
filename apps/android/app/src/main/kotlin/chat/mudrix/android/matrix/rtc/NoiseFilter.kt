package chat.mudrix.android.matrix.rtc

import chat.mudrix.core.Denoiser
import io.livekit.android.audio.AudioProcessorInterface
import java.nio.ByteBuffer

/**
 * How background noise is filtered out of the microphone in calls: `STANDARD` is WebRTC's own
 * noise suppression, `ENHANCED` the RNNoise filter (crates/denoise) in its place
 */
enum class NoiseFilterMode(val key: String) {
    OFF("off"),
    STANDARD("standard"),
    ENHANCED("enhanced"),
    ;

    companion object {
        val KEYS = entries.map { it.key }.toSet()
    }
}

/** The enhanced filter, run by WebRTC on the captured audio of the publishing connection */
class NoiseFilter : AudioProcessorInterface {
    private var denoiser: Denoiser? = null

    override fun isEnabled() = true

    override fun getName() = "mudrix-denoise"

    override fun initializeAudioProcessing(sampleRateHz: Int, numChannels: Int) = reset()

    override fun resetAudioProcessing(newRate: Int) = reset()

    // WebRTC hands over 10 ms at a time, so this only runs when that is 480 samples (48 kHz)
    @Synchronized
    override fun processAudio(numBands: Int, numFrames: Int, buffer: ByteBuffer) {
        if (numFrames * 100 != Denoiser.SAMPLE_RATE) return
        val denoiser = denoiser ?: Denoiser(1f).also { denoiser = it }
        denoiser.process(buffer, numFrames)
    }

    @Synchronized
    private fun reset() {
        denoiser?.close()
        denoiser = null
    }
}
