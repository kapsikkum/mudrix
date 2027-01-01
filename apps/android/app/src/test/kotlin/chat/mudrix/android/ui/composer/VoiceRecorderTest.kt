package chat.mudrix.android.ui.composer

import chat.mudrix.android.ui.room.AudioPlayback
import java.io.File
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Runnable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** [VoiceRecorder]: a recording waits after Stop, and only Send lets it go */
class VoiceRecorderTest {
    @get:Rule
    val folder = TemporaryFolder()

    private class FakeInput : VoiceInput {
        var starts = true
        var playable = true
        var running = false
        var interrupt: () -> Unit = {}

        override fun start(file: File, onInterrupted: () -> Unit) {
            file.writeText("audio")
            check(starts)
            running = true
            interrupt = onInterrupted
        }

        override fun pause() {}
        override fun resume() {}
        override fun stop(): Boolean {
            running = false
            return playable
        }

        override fun level() = 0.5f
    }

    /** The tests tick by hand */
    private object Never : CoroutineDispatcher() {
        override fun dispatch(context: CoroutineContext, block: Runnable) {}
    }

    private val input = FakeInput()
    private var clock = 0L
    private val recorder by lazy { VoiceRecorder(folder.root, CoroutineScope(Never), input) { clock } }
    private val files: List<File> get() = folder.root.listFiles()!!.toList()

    private fun record(ms: Long = 3000) {
        recorder.start()
        clock += ms
        recorder.tick()
    }

    private fun recorded(): VoiceRecorder.Recording {
        record()
        recorder.stop()
        return recorder.recording!!
    }

    @Test
    fun stopKeepsTheRecordingInsteadOfSendingIt() {
        val recording = recorded()
        assertEquals(VoiceRecorder.State.recorded, recorder.state)
        assertFalse(input.running)
        assertEquals(3.0, recording.duration, 0.0)
        assertEquals(List(100) { 0.5f }, recording.waveform)
        assertTrue(recording.file.exists())
    }

    @Test
    fun pausesDoNotCountAsLength() {
        record(2000)
        recorder.togglePause()
        assertEquals(VoiceRecorder.State.paused, recorder.state)
        clock += 60_000
        recorder.togglePause()
        assertEquals(VoiceRecorder.State.recording, recorder.state)
        clock += 1000
        recorder.togglePause()
        clock += 60_000
        // Stop also works while paused
        recorder.stop()
        assertEquals(VoiceRecorder.State.recorded, recorder.state)
        assertEquals(3.0, recorder.recording!!.duration, 0.0)
    }

    @Test
    fun anInterruptionKeepsWhatWasRecorded() {
        record()
        input.interrupt()
        assertEquals(VoiceRecorder.State.recorded, recorder.state)
        // Late or repeated ones change nothing
        val recording = recorder.recording
        input.interrupt()
        recorder.stop()
        assertSame(recording, recorder.recording)
        recorder.startSending()
        recorder.stop()
        assertEquals(VoiceRecorder.State.sending, recorder.state)
    }

    @Test
    fun tooShortOrEmptyRecordingsAreDroppedWithANotice() {
        record(200)
        recorder.stop()
        assertEquals(VoiceRecorder.State.tooShort, recorder.state)
        assertEquals("composer.voice.tooShort", recorder.state.problem)
        assertNull(recorder.recording)
        input.playable = false
        record()
        recorder.stop()
        assertEquals(VoiceRecorder.State.tooShort, recorder.state)
        assertEquals(emptyList<File>(), files)
        assertFalse(recorder.state.isOpen)
    }

    @Test
    fun aMicrophoneInUseLeavesNothingBehind() {
        input.starts = false
        recorder.start()
        assertEquals(VoiceRecorder.State.failed, recorder.state)
        assertEquals("composer.voice.failed", recorder.state.problem)
        assertEquals(emptyList<File>(), files)
        input.starts = true
        record()
        assertEquals(VoiceRecorder.State.recording, recorder.state)
    }

    @Test
    fun everyFailureIsToldOnce() {
        input.starts = false
        repeat(2) {
            recorder.start()
            assertEquals("composer.voice.failed", recorder.takeProblem())
            assertEquals(VoiceRecorder.State.idle, recorder.state)
            assertNull(recorder.takeProblem())
        }
        input.starts = true
        record()
        assertNull(recorder.takeProblem())
        assertEquals(VoiceRecorder.State.recording, recorder.state)
    }

    @Test
    fun sendingDeletesTheFileOnceItWent() {
        recorded()
        val sending = recorder.startSending()!!
        assertEquals(VoiceRecorder.State.sending, recorder.state)
        assertTrue(sending.file.exists())
        // A second tap sends nothing, and it can't be deleted or recorded over on its way
        assertNull(recorder.startSending())
        recorder.cancel()
        recorder.start()
        assertEquals(VoiceRecorder.State.sending, recorder.state)
        recorder.sendEnded(sending, sent = true)
        assertEquals(VoiceRecorder.State.idle, recorder.state)
        assertNull(recorder.recording)
        assertEquals(emptyList<File>(), files)
    }

    @Test
    fun aFailedSendLeavesTheRecordingToTryAgain() {
        val recording = recorded()
        recorder.sendEnded(recorder.startSending()!!, sent = false)
        assertEquals(VoiceRecorder.State.recorded, recorder.state)
        assertTrue(recording.file.exists())
        assertSame(recording, recorder.startSending())
    }

    @Test
    fun nothingIsSentWithoutARecordingThatWaits() {
        assertNull(recorder.startSending())
        record()
        assertNull(recorder.startSending())
        recorder.togglePause()
        assertNull(recorder.startSending())
    }

    @Test
    fun deletingWorksWhileRecordingAndAfter() {
        record()
        recorder.cancel()
        assertFalse(input.running)
        assertEquals(VoiceRecorder.State.idle, recorder.state)
        recorded()
        recorder.cancel()
        assertEquals(VoiceRecorder.State.idle, recorder.state)
        assertNull(recorder.recording)
        assertEquals(emptyList<File>(), files)
    }

    @Test
    fun leavingTheRoomDropsARunningOrWaitingRecording() {
        record()
        recorder.dispose()
        assertFalse(input.running)
        assertEquals(emptyList<File>(), files)
        recorded()
        recorder.dispose()
        assertEquals(VoiceRecorder.State.idle, recorder.state)
        assertNull(recorder.recording)
        assertEquals(emptyList<File>(), files)
    }

    @Test
    fun leavingTheRoomLetsASendFinish() {
        for (sent in listOf(true, false)) {
            recorded()
            val sending = recorder.startSending()!!
            recorder.dispose()
            assertTrue(sending.file.exists())
            assertEquals(VoiceRecorder.State.idle, recorder.state)
            recorder.sendEnded(sending, sent)
            assertFalse(sending.file.exists())
            assertEquals(VoiceRecorder.State.idle, recorder.state)
        }
    }

    @Test
    fun aLateSendDoesNotTouchTheNextRecording() {
        recorded()
        val sending = recorder.startSending()!!
        recorder.dispose()
        val next = recorded()
        recorder.sendEnded(sending, sent = false)
        assertEquals(VoiceRecorder.State.recorded, recorder.state)
        assertSame(next, recorder.recording)
        assertEquals(listOf(next.file), files)
    }

    @Test
    fun recordingPausesWhatPlays() {
        var paused = 0
        val owner = Any()
        AudioPlayback.claim(owner) { paused++ }
        recorder.start()
        assertEquals(1, paused)
        recorder.togglePause()
        AudioPlayback.claim(owner) { paused++ }
        recorder.togglePause()
        assertEquals(2, paused)
    }

    @Test
    fun strayFilesAreCleanedUp() {
        recorded()
        val other = folder.newFile("notes.m4a")
        VoiceRecorder.deleteFiles(folder.root)
        assertEquals(listOf(other), files)
        VoiceRecorder.deleteFiles(File(folder.root, "missing"))
    }

    @Test
    fun theTimeCountsDownWhileItPlays() {
        assertEquals(12, VoiceRecorder.shownSeconds(12.0, 0f, playing = false))
        assertEquals(9, VoiceRecorder.shownSeconds(12.0, 0.25f, playing = true))
        assertEquals(12, VoiceRecorder.shownSeconds(12.0, 0.25f, playing = false))
    }

    @Test
    fun onlyProblemsShowANotice() {
        val quiet = VoiceRecorder.State.entries.filter { it.problem == null }
        assertEquals(
            setOf(VoiceRecorder.State.denied, VoiceRecorder.State.failed, VoiceRecorder.State.tooShort),
            VoiceRecorder.State.entries.toSet() - quiet.toSet(),
        )
    }
}
