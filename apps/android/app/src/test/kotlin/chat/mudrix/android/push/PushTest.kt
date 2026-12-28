package chat.mudrix.android.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushTest {
    private fun parse(json: String) = Push.parsePayload(json.toByteArray())

    @Test
    fun readsTheEventAndRoomOfAGatewayPayload() {
        val data = parse("""{"notification":{"event_id":"${'$'}e","room_id":"!r:x","counts":{"unread":3},"devices":[]}}""")
        assertEquals(mapOf("room_id" to "!r:x", "event_id" to "\$e", "unread" to "3"), data)
    }

    @Test
    fun theAccountIdNextToTheNotificationRoutesThePushToItsOwnAccount() {
        // The pusher's default payload puts `user_id` at the top level, next to `notification`:
        // a push for inactive account B must not fall back to the active account A in `handle`
        val data = parse(
            """{"notification":{"event_id":"${'$'}e","room_id":"!r:x","counts":{"unread":1}},"user_id":"@b:x"}""",
        )
        assertEquals("@b:x", data?.get("user_id"))
        assertEquals("!r:x", data?.get("room_id"))
        assertEquals("\$e", data?.get("event_id"))
    }

    @Test
    fun theAccountIdInsideTheNotificationIsReadToo() {
        val data = parse("""{"notification":{"event_id":"${'$'}e","room_id":"!r:x","user_id":"@b:x"}}""")
        assertEquals("@b:x", data?.get("user_id"))
    }

    @Test
    fun theTopLevelAccountIdWinsOverTheNotifications() {
        val data = parse("""{"user_id":"@b:x","notification":{"room_id":"!r:x","user_id":"@a:x"}}""")
        assertEquals("@b:x", data?.get("user_id"))
    }

    @Test
    fun aClearedBadgeForAnotherAccountStillCarriesItsId() {
        assertEquals(
            mapOf("user_id" to "@b:x", "unread" to "0"),
            parse("""{"user_id":"@b:x","notification":{"counts":{"unread":0}}}"""),
        )
    }

    @Test
    fun aClearedBadgeHasOnlyTheCount() {
        assertEquals(mapOf("unread" to "0"), parse("""{"notification":{"counts":{"unread":0}}}"""))
    }

    @Test
    fun otherBytesAreNotANotification() {
        assertNull(parse("not json"))
        assertNull(parse("""{"other":1}"""))
        assertNull(parse("""{"notification":{}}"""))
    }

    @Test
    fun anEventPushWithNothingUnreadIsAlreadyRead() {
        assertTrue(Push.isAllRead(mapOf("room_id" to "!r:x", "event_id" to "\$e", "unread" to "0")))
        assertTrue(Push.isAllRead(mapOf("unread" to "0")))
        assertFalse(Push.isAllRead(mapOf("room_id" to "!r:x", "event_id" to "\$e", "unread" to "1")))
        // Gateways that send no count can't tell, so the notification is shown
        assertFalse(Push.isAllRead(mapOf("room_id" to "!r:x", "event_id" to "\$e")))
    }
}
