package chat.mudrix.android.matrix

import chat.mudrix.core.NotificationKind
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
}
