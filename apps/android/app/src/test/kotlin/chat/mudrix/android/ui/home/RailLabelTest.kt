package chat.mudrix.android.ui.home

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test

class RailLabelTest {
    private fun format(key: String, args: Array<out Any>): String =
        String.format(Locale.ENGLISH, when (key) {
            "inbox.youWereMentioned" -> "You were mentioned"
            "inbox.youWereMentionedTimes" -> "You were mentioned %1\$d times"
            "timeline.unreadMessages" -> "Unread messages"
            else -> error("Unexpected key: $key")
        }, *args)

    @Test
    fun mentionCountFormatsAsANumber() {
        assertEquals("Study group. You were mentioned 2 times", railLabel("Study group", true, 2, ::format))
    }

    @Test
    fun oneMentionUsesSingularGrammar() {
        assertEquals("Study group. You were mentioned", railLabel("Study group", true, 1, ::format))
    }

    @Test
    fun unreadWithoutMentionsUsesTheUnreadLabel() {
        assertEquals("Study group. Unread messages", railLabel("Study group", true, 0, ::format))
    }

    @Test
    fun readSpaceUsesOnlyItsName() {
        assertEquals("Study group", railLabel("Study group", false, 0, ::format))
    }
}
