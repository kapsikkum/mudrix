package chat.mudrix.android.matrix

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkReadTest {
    @Test
    fun `marking rooms read drops only their server mention counts`() {
        val mentions = mapOf("!a:x" to 2, "!b:x" to 1, "!c:x" to 4)
        assertEquals(mapOf("!b:x" to 1), mentions.withoutRooms(setOf("!a:x", "!c:x")))
        assertEquals(mentions, mentions.withoutRooms(setOf("!other:x")))
    }

    @Test
    fun `a read room clears notifications up to its latest message`() {
        assertTrue(isSeen(latestActivity = 1_000, notificationTs = 1_000))
        assertTrue(isSeen(latestActivity = 2_000, notificationTs = 1_000))
        assertFalse(isSeen(latestActivity = 999, notificationTs = 1_000))
    }

    @Test
    fun `a placeholder clears only once its room has synced past the push`() {
        val readAt = 10_000_000L
        val receivedAt = readAt + 10_000 // a new message pushed 10 s after the room was read
        // Cached summary unchanged since the read: still "read", latest activity from before the push
        assertFalse(isPlaceholderSeen(latestActivity = readAt, receivedAt = receivedAt))
        // Even activity right up to the push's arrival may be the pushed event itself, not yet read
        assertFalse(isPlaceholderSeen(latestActivity = receivedAt - 1, receivedAt = receivedAt))
        assertFalse(isPlaceholderSeen(latestActivity = receivedAt, receivedAt = receivedAt))
        // Sync delivered something after the push and the room is still read: the pushed event was read
        assertTrue(isPlaceholderSeen(latestActivity = receivedAt + 1, receivedAt = receivedAt))
    }
}
