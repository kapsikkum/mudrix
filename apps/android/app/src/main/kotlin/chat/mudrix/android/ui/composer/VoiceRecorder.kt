package chat.mudrix.android.ui.composer

import android.content.Context
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Build
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import java.io.File
import java.util.UUID
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import chat.mudrix.android.matrix.CallManager
import chat.mudrix.android.ui.room.AudioPlayback
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.tokens.WZ

/**
 * Records a voice message with a live loudness waveform, then keeps it until it is sent or deleted.
 * Nothing leaves here without [startSending].
 */
class VoiceRecorder internal constructor(
    private val folder: File,
    private val scope: CoroutineScope,
    private val input: VoiceInput,
    private val now: () -> Long = System::currentTimeMillis,
) {
    constructor(context: Context, scope: CoroutineScope) : this(context.cacheDir, scope, Microphone(context))

    enum class State {
        idle, requesting, recording, paused, recorded, sending, denied, failed, tooShort;

        /** The composer shows the recorder in place of the message field */
        val isOpen: Boolean get() = this == recording || this == paused || this == recorded || this == sending

        /** What to tell the user, as a translation key */
        val problem: String? get() = when (this) {
            denied -> "settings.voiceVideo.testFailed"
            failed -> "composer.voice.failed"
            tooShort -> "composer.voice.tooShort"
            else -> null
        }
    }

    class Recording(val file: File, val duration: Double, val waveform: List<Float>)

    var state by mutableStateOf(State.idle)
    var elapsed by mutableStateOf(0.0)
        private set
    var samples by mutableStateOf(listOf<Float>())
        private set
    /** The finished recording, from [stop] until it is sent or deleted */
    var recording by mutableStateOf<Recording?>(null)
        private set
    /** Plays [recording] */
    var playback by mutableStateOf(AudioPlayback(scope))
        private set

    private var file: File? = null
    private var ticker: Job? = null
    private var recordedMs = 0L
    private var resumedAt = 0L

    /** Starts recording; the caller has already been granted RECORD_AUDIO */
    fun start() {
        if (state.isOpen) return
        val file = File(folder, "voice-${UUID.randomUUID()}.m4a")
        try {
            AudioPlayback.pauseCurrent()
            input.start(file, onInterrupted = ::stop)
        } catch (e: Exception) {
            input.stop()
            file.delete()
            state = State.failed
            return
        }
        this.file = file
        samples = emptyList()
        elapsed = 0.0
        recordedMs = 0
        resumedAt = now()
        state = State.recording
        ticker = scope.launch {
            while (isActive) {
                delay(100)
                tick()
            }
        }
    }

    fun togglePause() {
        runCatching {
            if (state == State.recording) {
                input.pause()
                recordedMs = currentMs()
                state = State.paused
            } else if (state == State.paused) {
                AudioPlayback.pauseCurrent()
                input.resume()
                resumedAt = now()
                state = State.recording
            }
        }
    }

    /** Ends the recording and keeps it to listen to, send or delete */
    fun stop() {
        val file = file ?: return
        val duration = currentMs() / 1000.0
        if (!endInput() || duration < MIN_SECONDS) {
            file.delete()
            state = State.tooShort
            return
        }
        elapsed = duration
        playback = AudioPlayback(scope)
        recording = Recording(file, duration, resample(samples, 100))
        state = State.recorded
    }

    /** The recording to send. It stays here until [sendEnded], so one that fails to go is not lost */
    fun startSending(): Recording? {
        if (state != State.recorded) return null
        playback.release()
        state = State.sending
        return recording
    }

    /** Lets go of [sending] when it went or its composer is gone; otherwise it waits here again */
    fun sendEnded(sending: Recording, sent: Boolean) {
        val waiting = recording === sending
        if (sent || !waiting) sending.file.delete()
        if (!waiting) return
        if (sent) recording = null
        state = if (sent) State.idle else State.recorded
    }

    /** Deletes the recording, finished or not; one on its way can no longer be taken back */
    fun cancel() {
        if (state == State.sending) return
        file?.let {
            endInput()
            it.delete()
        }
        playback.release()
        recording?.file?.delete()
        recording = null
        state = State.idle
    }

    /** The composer going away: nothing may keep recording (or its file) past it, except what is being sent */
    fun dispose() {
        if (state == State.sending) {
            recording = null
            state = State.idle
        }
        cancel()
        samples = emptyList()
        elapsed = 0.0
    }

    /** What to tell the user, once: the next recording can fail the same way and has to say so again */
    fun takeProblem(): String? = state.problem?.also { state = State.idle }

    /** Whether the recording can be played */
    private fun endInput(): Boolean {
        ticker?.cancel()
        ticker = null
        file = null
        return input.stop()
    }

    private fun currentMs(): Long =
        recordedMs + if (state == State.recording) now() - resumedAt else 0

    internal fun tick() {
        if (state != State.recording) return
        samples = samples + max(0.05f, min(1f, input.level()))
        elapsed = currentMs() / 1000.0
    }

    companion object {
        /** Anything shorter is a slip of the finger */
        const val MIN_SECONDS = 0.5

        /** Whether [name] is one of the temporary voice recordings kept in the cache directory */
        fun isVoiceFile(name: String): Boolean = name.startsWith("voice-") && name.endsWith(".m4a")

        /** Drops every voice recording in [folder]: what a killed app or a signed-out account leaves behind */
        fun deleteFiles(folder: File) {
            folder.listFiles()?.filter { isVoiceFile(it.name) }?.forEach { it.delete() }
        }

        /** The time next to the waveform: what is left while it plays, the whole length otherwise */
        fun shownSeconds(duration: Double, progress: Float, playing: Boolean): Int =
            (if (playing) duration * (1 - progress) else duration).roundToInt()

        /** The loudest sample per bucket */
        fun resample(samples: List<Float>, count: Int): List<Float> {
            if (samples.isEmpty()) return List(count) { 0.1f }
            return (0 until count).map { index ->
                val start = index * samples.size / count
                val end = max(start + 1, (index + 1) * samples.size / count)
                min(1f, samples.subList(start, min(end, samples.size)).maxOrNull() ?: 0f)
            }
        }
    }
}

/** What [VoiceRecorder] records from; the microphone, except in tests */
internal interface VoiceInput {
    /** Throws when it can't record. [onInterrupted] is called when something else needs the microphone */
    fun start(file: File, onInterrupted: () -> Unit)
    fun pause()
    fun resume()

    /** Frees the microphone; whether the file can be played */
    fun stop(): Boolean

    /** The loudness since the last call, from 0 to 1 */
    fun level(): Float
}

/** AAC in MP4 from the microphone, which it holds the audio focus for: a phone call ends the recording */
private class Microphone(private val context: Context) : VoiceInput {
    private val audio = context.getSystemService(AudioManager::class.java)
    private var recorder: MediaRecorder? = null
    private var focus: AudioFocusRequest? = null

    override fun start(file: File, onInterrupted: () -> Unit) {
        // A call in this app goes on beside the recording
        if (!CallManager.shared.isInCall) holdFocus(onInterrupted)
        @Suppress("DEPRECATION")
        val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else MediaRecorder()
        this.recorder = recorder
        recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
        recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
        recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        recorder.setAudioSamplingRate(48_000)
        recorder.setAudioChannels(1)
        recorder.setAudioEncodingBitRate(96_000)
        recorder.setOutputFile(file.absolutePath)
        recorder.setOnErrorListener { _, _, _ -> onInterrupted() }
        recorder.prepare()
        recorder.start()
    }

    private fun holdFocus(onLost: () -> Unit) {
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setOnAudioFocusChangeListener { change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) onLost()
            }
            .build()
        check(audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "the microphone is in use" }
        focus = request
    }

    override fun pause() {
        recorder?.pause()
    }

    override fun resume() {
        recorder?.resume()
    }

    override fun stop(): Boolean {
        // Throws when nothing was recorded yet
        val stopped = runCatching { recorder?.stop() ?: error("not recording") }.isSuccess
        recorder?.release()
        recorder = null
        focus?.let(audio::abandonAudioFocusRequest)
        focus = null
        return stopped
    }

    // The square root is the curve iOS gets from 10^(dB/40), so waveforms look the same in both apps
    override fun level(): Float = sqrt(runCatching { recorder?.maxAmplitude }.getOrNull().let { it ?: 0 } / 32767f)
}

/** Loudness bars, all played: the recording so far */
@Composable
internal fun RecordingWaveform(samples: List<Float>, modifier: Modifier = Modifier) {
    val color = theme.accent
    Canvas(modifier) {
        val bar = WZ.Space.space1.toPx()
        val count = max((size.width / (bar * 2)).toInt(), 1)
        val bars = VoiceRecorder.resample(samples, count)
        bars.forEachIndexed { index, value ->
            val height = max(3f, value * size.height)
            drawRoundRect(
                color,
                topLeft = Offset(index * bar * 2, (size.height - height) / 2),
                size = Size(bar, height),
                cornerRadius = CornerRadius(bar / 2),
            )
        }
    }
}
