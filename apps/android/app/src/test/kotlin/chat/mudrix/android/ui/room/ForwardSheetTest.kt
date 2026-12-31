package chat.mudrix.android.ui.room

import chat.mudrix.core.RoomSummary
import org.junit.Assert.assertEquals
import org.junit.Test

class ForwardSheetTest {
    private fun room(id: String, canPost: Boolean) = RoomSummary(
        id = id,
        name = id,
        isDirect = false,
        isInvite = false,
        isFavourite = false,
        unreadMessages = 0,
        unreadMentions = 0,
        unreadThreads = 0,
        unreadNotifications = 0,
        markedUnread = false,
        isVoice = false,
        isLowPriority = false,
        isArchived = false,
        isTombstoned = false,
        isEncrypted = false,
        memberCount = 2,
        callParticipants = emptyList(),
        inCall = false,
        inCallElsewhere = false,
        isSpace = false,
        isKnocked = false,
        isEmpty = false,
        canPost = canPost,
    )

    @Test
    fun `a room the user cannot post in is listed but not sent to`() {
        val rooms = listOf(room("open", canPost = true), room("announcements", canPost = false))
        assertEquals(listOf("open", "announcements"), forwardTargets(rooms, "").map { it.id })
        // Picked before the permission changed; a room missing from the list counts as allowed
        assertEquals(listOf("open", "unknown"), forwardSelection(listOf("open", "announcements", "unknown"), rooms))
    }
}
