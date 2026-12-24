package chat.mudrix.core

import com.sun.jna.Native
import com.sun.jna.Pointer
import java.nio.Buffer

/** The call noise filter (RNNoise, crates/denoise), called through its C ABI in the core library */
class Denoiser(scale: Float) : AutoCloseable {
    private var handle: Pointer? = DenoiseLib.mudrix_denoise_new(scale)

    /** Filters `count` float samples of 48 kHz mono audio in place; returns the voice probability */
    fun process(samples: Buffer, count: Int): Float =
        handle?.let { DenoiseLib.mudrix_denoise_process(it, samples, count.toLong()) } ?: 0f

    override fun close() {
        handle?.let(DenoiseLib::mudrix_denoise_free)
        handle = null
    }

    companion object {
        const val SAMPLE_RATE = 48_000
    }
}

@Suppress("FunctionName")
internal object DenoiseLib {
    init {
        Native.register(DenoiseLib::class.java, "mudrix_core_ffi")
    }

    external fun mudrix_denoise_new(scale: Float): Pointer
    external fun mudrix_denoise_process(denoiser: Pointer, samples: Buffer, len: Long): Float
    external fun mudrix_denoise_free(denoiser: Pointer)
}
