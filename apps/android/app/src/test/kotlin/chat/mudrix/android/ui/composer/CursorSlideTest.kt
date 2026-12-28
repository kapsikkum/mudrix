package chat.mudrix.android.ui.composer

import org.junit.Assert.assertEquals
import org.junit.Test

class CursorSlideTest {
    private val wave = markedEmote("wave")
    private val emotes = setOf("wave")

    @Test
    fun plainTextKeepsItsOffsets() {
        assertEquals(3, typedOffset("hello", emptySet(), 3))
        assertEquals(5, typedOffset("hello", emotes, 9))
    }

    @Test
    fun aPickedEmojiCountsAsOneCharacter() {
        val text = "hi $wave there"
        // Shown as "hi", a space, the emoji's gap, then " there"
        assertEquals(3, typedOffset(text, emotes, 3))
        assertEquals(3 + wave.length, typedOffset(text, emotes, 4))
        assertEquals(3 + wave.length + 2, typedOffset(text, emotes, 6))
        assertEquals(text.length, typedOffset(text, emotes, 10))
    }

    @Test
    fun theCursorNeverLandsInsideAnEmoji() {
        val text = "$wave$wave!"
        assertEquals(0, typedOffset(text, emotes, 0))
        assertEquals(wave.length, typedOffset(text, emotes, 1))
        assertEquals(wave.length * 2, typedOffset(text, emotes, 2))
        assertEquals(text.length, typedOffset(text, emotes, 3))
    }

    @Test
    fun aMarkedShortcodeThatIsNotAPickedEmojiIsPlainText() {
        val text = "${markedEmote("other")} $wave"
        val other = markedEmote("other").length
        assertEquals(other + 1, typedOffset(text, emotes, other + 1))
        assertEquals(text.length, typedOffset(text, emotes, other + 2))
    }
}
