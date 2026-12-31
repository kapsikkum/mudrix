package chat.mudrix.android.ui.home

import chat.mudrix.core.CoreJson
import chat.mudrix.core.RoomSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LastChatTest {
    // From JSON, so a new field on RoomSummary doesn't need a change here
    private fun room(id: String, archived: Boolean = false) = CoreJson.decodeFromString<RoomSummary>(
        """
        {"id": "$id", "isDirect": false, "isInvite": false, "isFavourite": false,
         "unreadMessages": 0, "unreadMentions": 0, "unreadThreads": 0, "unreadNotifications": 0,
         "markedUnread": false, "isVoice": false, "isLowPriority": false, "isArchived": $archived,
         "isTombstoned": false, "isEncrypted": false, "memberCount": 2, "callParticipants": [],
         "inCall": false, "inCallElsewhere": false, "isSpace": false, "isKnocked": false,
         "isEmpty": false, "canPost": true}
        """,
    )

    private fun shown(vararg path: Route) = LastChat.shown(path.toList()) { it == "voice" }

    @Test
    fun `the open chat is the one to come back to`() {
        assertEquals("a", shown(Route.Room("a")))
        assertEquals("a", shown(Route.Space("s"), Route.Room("a")))
        assertEquals("a", shown(Route.Chat("a"), Route.Thread("a", "event")))
        assertEquals("b", shown(Route.Room("a"), Route.Chat("b")))
    }

    @Test
    fun `a list or a voice room's call page is not a chat`() {
        assertNull(shown())
        assertNull(shown(Route.Space("s")))
        assertNull(shown(Route.Room("voice")))
        assertEquals("voice", shown(Route.Room("voice"), Route.Chat("voice")))
    }

    @Test
    fun `a room that was left or archived is skipped`() {
        val joined = listOf(room("a"), room("old", archived = true))
        assertEquals("a", LastChat.toOpen("a", joined))
        assertNull(LastChat.toOpen("old", joined))
        assertNull(LastChat.toOpen("left", joined))
        assertNull(LastChat.toOpen(null, joined))
    }
}
