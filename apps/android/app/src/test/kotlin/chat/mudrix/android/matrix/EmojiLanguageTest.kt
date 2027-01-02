package chat.mudrix.android.matrix

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test

class EmojiLanguageTest {
    private fun of(tag: String) = emojiLanguage(Locale.forLanguageTag(tag))

    @Test
    fun simplifiedChineseHasItsOwnNames() {
        for (tag in listOf("zh", "zh-CN", "zh-SG", "zh-Hans", "zh-Hans-CN", "zh-Hans-HK")) assertEquals(tag, "zh", of(tag))
    }

    @Test
    fun traditionalChineseKeepsTheEnglishNames() {
        for (tag in listOf("zh-TW", "zh-HK", "zh-MO", "zh-Hant", "zh-Hant-TW", "zh-Hant-HK")) assertEquals(tag, "en", of(tag))
    }

    @Test
    fun otherLanguagesAreTheirOwn() {
        assertEquals("de", of("de-AT"))
        assertEquals("pt", of("pt-BR"))
    }
}
