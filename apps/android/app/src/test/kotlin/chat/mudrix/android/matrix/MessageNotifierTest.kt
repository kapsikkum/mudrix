package chat.mudrix.android.matrix

import chat.mudrix.core.NotificationKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        recent.forget("@a:x|!room:x")
        assertEquals(emptySet<Pair<String, Int>>(), recent.up(emptyList(), now = 1_300))
    }
}
