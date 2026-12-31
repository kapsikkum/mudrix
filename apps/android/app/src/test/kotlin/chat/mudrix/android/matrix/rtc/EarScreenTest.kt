package chat.mudrix.android.matrix.rtc

import android.media.AudioDeviceInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EarScreenTest {
    private val inCall = MutableStateFlow(false)
    private val atEar = MutableStateFlow(true)
    private var held = false

    private fun following(block: suspend () -> Unit) = runBlocking {
        val job = launch(Dispatchers.Unconfined) { EarScreen.follow(inCall, atEar) { held = it } }
        block()
        job.cancelAndJoin()
    }

    @Test
    fun holdsOnlyInACall() = following {
        assertFalse(held)
        inCall.value = true
        assertTrue(held)
        inCall.value = false
        assertFalse(held)
        atEar.value = false
        atEar.value = true
        assertFalse(held)
    }

    @Test
    fun followsTheSoundDuringTheCall() = following {
        inCall.value = true
        atEar.value = false
        assertFalse(held)
        atEar.value = true
        assertTrue(held)
    }

    @Test
    fun letsGoWhenCancelled() {
        following {
            inCall.value = true
            assertTrue(held)
        }
        assertFalse(held)
    }

    @Test
    fun letsGoWhenTheRouteFails() = runBlocking {
        inCall.value = true
        val calls = mutableListOf<Boolean>()
        val failing = flow {
            emit(true)
            error("no audio")
        }
        assertTrue(runCatching { EarScreen.follow(inCall, failing) { calls += it } }.isFailure)
        assertEquals(listOf(true, false), calls)
    }

    @Test
    fun beforeAndroid12OnlyTheBareEarpieceCounts() {
        val phone = listOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
        fun atEar(hasEarpiece: Boolean = true, speaker: Boolean = false, bluetooth: Boolean = false, outputs: List<Int> = phone) =
            CallAudioRoutes.legacyAtEar(hasEarpiece, speaker, bluetooth, outputs)
        assertTrue(atEar())
        assertFalse(atEar(speaker = true))
        assertFalse(atEar(bluetooth = true))
        assertFalse(atEar(outputs = phone + AudioDeviceInfo.TYPE_WIRED_HEADSET))
        assertFalse(atEar(outputs = phone + AudioDeviceInfo.TYPE_USB_HEADSET))
        assertFalse(atEar(hasEarpiece = false))
    }
}
