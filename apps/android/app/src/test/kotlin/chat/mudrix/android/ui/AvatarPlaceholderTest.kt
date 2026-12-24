package chat.mudrix.android.ui

import org.junit.Assert.assertEquals
import org.junit.Test

/** The expected indexes come from the web's `avatarColorIndex` (apps/web/src/app/components/Avatar/avatarHue.ts) */
class AvatarPlaceholderTest {
    @Test
    fun colourIndexMatchesTheWeb() {
        assertEquals(5, avatarColorIndex("@alice:example.org"))
        assertEquals(7, avatarColorIndex("!room:example.org"))
        assertEquals(4, avatarColorIndex("Bob"))
        assertEquals(6, avatarColorIndex("?"))
        assertEquals(0, avatarColorIndex("\uD83D\uDE00x"))
    }

    @Test
    fun letterSkipsSigilsAndKeepsCharactersWhole() {
        assertEquals("A", avatarLetter("alice"))
        assertEquals("A", avatarLetter("@alice:example.org"))
        assertEquals("R", avatarLetter("#rust:example.org"))
        assertEquals("\uD83D\uDE00", avatarLetter("\uD83D\uDE00 party"))
        assertEquals("É", avatarLetter("élise"))
        assertEquals("?", avatarLetter(""))
        assertEquals("?", avatarLetter("@"))
    }
}
