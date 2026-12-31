package chat.mudrix.android.matrix

import chat.mudrix.core.NotificationKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageNotifierTest {
    @Test
    fun `an ordinary message notification opens the chat, also in a voice room`() {
        // No mention, no focus: the tap still opens Route.Chat, not the voice join sheet
        assertTrue(notificationOpensChat(invite = false, eventId = "\$e"))
    }

    @Test
    fun `a mention or reminder opening at its event also opens the chat`() {
        assertTrue(notificationOpensChat(invite = false, eventId = "\$e"))
    }

    @Test
    fun `an invite opens the inbox, not the chat`() {
        assertFalse(notificationOpensChat(invite = true, eventId = "\$e"))
    }

    @Test
    fun `a notification without an event does not open the chat`() {
        assertFalse(notificationOpensChat(invite = false, eventId = null))
    }

    @Test
    fun `an action for another account uses its stored client, not the open account`() {
        // B's notification while A is open: restore B's client, never switch the open account to B
        assertTrue(actionUsesStoredClient(userId = "@b:x", activeUserId = "@a:x"))
        assertFalse(actionUsesStoredClient(userId = "@a:x", activeUserId = "@a:x"))
        assertFalse(actionUsesStoredClient(userId = null, activeUserId = "@a:x"))
        assertFalse(actionUsesStoredClient(userId = null, activeUserId = null))
    }

    @Test
    fun `the notification only comes down when the action worked`() {
        assertTrue(actionClearsNotification(succeeded = true))
        // A failed mark-read (offline, room never showed up) leaves the room unread and notified
        assertFalse(actionClearsNotification(succeeded = false))
    }

    @Test
    fun `a friend request is invite-like, an ordinary message is not`() {
        assertTrue(isInviteLikeNotification(NotificationKind.invite))
        assertTrue(isInviteLikeNotification(NotificationKind.friendRequest))
        assertFalse(isInviteLikeNotification(NotificationKind.message))
        assertFalse(isInviteLikeNotification(NotificationKind.image))
    }

    @Test
    fun `only a room message carries reply and mark-read actions`() {
        assertTrue(notificationHasMessageActions(NotificationKind.message))
        assertTrue(notificationHasMessageActions(NotificationKind.image))
        assertFalse(notificationHasMessageActions(NotificationKind.invite))
        assertFalse(notificationHasMessageActions(NotificationKind.friendRequest))
    }

    @Test
    fun `a room the user cannot post in offers no reply`() {
        assertTrue(notificationHasReply(NotificationKind.message, canPost = true))
        assertFalse(notificationHasReply(NotificationKind.message, canPost = false))
        assertFalse(notificationHasReply(NotificationKind.invite, canPost = true))
    }

    @Test
    fun `an invite-like push does not preload its event, a message does`() {
        assertTrue(notificationPreloadsEvent(NotificationKind.message))
        assertFalse(notificationPreloadsEvent(NotificationKind.invite))
        assertFalse(notificationPreloadsEvent(NotificationKind.friendRequest))
    }

    @Test
    fun `an invite-like text goes without the sender prefix a group message gets`() {
        // Group room message: "Alice: hello"; group friend request: the text already names Alice
        assertTrue(notificationPrefixesSender(NotificationKind.message, isDirect = false, hasRoomName = true))
        assertFalse(notificationPrefixesSender(NotificationKind.friendRequest, isDirect = false, hasRoomName = true))
        assertFalse(notificationPrefixesSender(NotificationKind.invite, isDirect = false, hasRoomName = true))
        assertFalse(notificationPrefixesSender(NotificationKind.message, isDirect = true, hasRoomName = true))
        assertFalse(notificationPrefixesSender(NotificationKind.message, isDirect = false, hasRoomName = false))
    }

    @Test
    fun `a notification counts as up right after it is posted and no longer right after it is cancelled`() {
        val old = "@a:x|!old:x" to 1
        val new = "@a:x|!new:x" to 1
        val recent = RecentNotifications(settleMs = 2_000)
        recent.posted(new, now = 1_000)
        recent.cancelled(old, now = 1_000)
        // Android still lists the cancelled one and not yet the new one
        assertEquals(setOf(new), recent.up(listOf(old), now = 1_100))
        // Later its list is right again: the new one was dismissed, the old one came back
        assertEquals(setOf(old), recent.up(listOf(old), now = 4_000))
    }

    @Test
    fun `posting again after a cancel, and a tapped notification`() {
        val room = "@a:x|!room:x" to 1
        val recent = RecentNotifications(settleMs = 2_000)
        recent.cancelled(room, now = 1_000)
        recent.posted(room, now = 1_100)
        assertEquals(setOf(room), recent.up(emptyList(), now = 1_200))
        recent.forget(room)
        assertEquals(emptySet<Pair<String, Int>>(), recent.up(emptyList(), now = 1_300))
    }

    @Test
    fun `a tapped notification is forgotten alone, not a new one under the same room tag`() {
        val tapped = "@a:x|!room:x" to 1
        val call = "@a:x|!room:x" to 7
        val recent = RecentNotifications(settleMs = 2_000)
        recent.posted(tapped, now = 1_000)
        recent.posted(call, now = 1_100)
        recent.forget(tapped)
        // Android does not list the new one yet; it must stay up so the summary stays too
        assertEquals(setOf(call), recent.up(emptyList(), now = 1_200))
    }

    @Test
    fun `a cancelled notification counts as cancelled only while Android may still list it`() {
        val room = "@a:x|!room:x" to 1
        val recent = RecentNotifications(settleMs = 2_000)
        assertFalse(recent.isCancelled(room, now = 1_000))
        recent.cancelled(room, now = 1_000)
        assertTrue(recent.isCancelled(room, now = 2_500))
        assertFalse(recent.isCancelled(room, now = 3_500))
        recent.cancelled(room, now = 4_000)
        recent.posted(room, now = 4_100)
        assertFalse(recent.isCancelled(room, now = 4_200))
    }

    @Test
    fun `a second message right after the first still finds the first while Android lists nothing`() {
        val conversations = RecentConversations<List<String>>(settleMs = 2_000)
        conversations.posted("@a:x|!room:x", listOf("\$one"), now = 1_000)
        assertEquals(listOf("\$one"), conversations.latest("@a:x|!room:x", now = 1_300))
        conversations.posted("@a:x|!room:x", listOf("\$one", "\$two"), now = 1_300)
        assertEquals(listOf("\$one", "\$two"), conversations.latest("@a:x|!room:x", now = 2_000))
        assertNull(conversations.latest("@a:x|!other:x", now = 2_000))
    }

    @Test
    fun `a recent conversation is dropped once Android has caught up, and when its notification is gone`() {
        val conversations = RecentConversations<String>(settleMs = 2_000)
        conversations.posted("@a:x|!room:x", "kept", now = 1_000)
        conversations.posted("@a:x|!gone:x", "cleared", now = 1_000)
        conversations.forget("@a:x|!gone:x")
        assertNull(conversations.latest("@a:x|!gone:x", now = 1_100))
        assertEquals("kept", conversations.latest("@a:x|!room:x", now = 3_000))
        assertNull(conversations.latest("@a:x|!room:x", now = 3_100))
    }

    @Test
    fun `recent conversations can be picked by tag, for a read room or a removed account`() {
        val conversations = RecentConversations<Long>(settleMs = 2_000)
        conversations.posted("@a:x|!one:x", 10L, now = 1_000)
        conversations.posted("@a:x|!two:x", 20L, now = 1_000)
        conversations.posted("@b:x|!one:x", 30L, now = 1_000)
        assertEquals(listOf("@b:x|!one:x"), conversations.tagsWhere(now = 1_100) { tag, _ -> tag.startsWith("@b:x|") })
        assertEquals(listOf("@a:x|!two:x"), conversations.tagsWhere(now = 1_100) { _, time -> time == 20L })
        assertEquals(emptyList<String>(), conversations.tagsWhere(now = 4_000) { _, _ -> true })
    }

    @Test
    fun `each notification of a room has a tap intent of its own`() {
        val room = "@a:x|!room:x"
        val codes = listOf(room to 1, room to "missed|!room:x".hashCode(), room to "ring|!room:x".hashCode(), "@b:x|!room:x" to 1, "@a:x|!other:x" to 1)
            .map { (tag, id) -> notificationRequestCode(tag, id) }
        assertEquals(codes.size, codes.toSet().size)
        // The same notification updated in place keeps its code, so its intent is refreshed rather than duplicated
        assertEquals(notificationRequestCode(room, 1), notificationRequestCode(room, 1))
    }
}
