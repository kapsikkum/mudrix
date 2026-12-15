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
    fun `a placeholder clears once its room is read past a little before the push came`() {
        val receivedAt = 10_000_000L
        val eventTs = receivedAt - 3_000 // sent a few seconds before the push arrived
        assertTrue(isSeen(latestActivity = eventTs, notificationTs = placeholderTs(receivedAt)))
        // An older message being read doesn't clear a push that came long after it
        assertFalse(isSeen(latestActivity = receivedAt - PLACEHOLDER_MARGIN_MS - 1, notificationTs = placeholderTs(receivedAt)))
    }
}
