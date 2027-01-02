package chat.mudrix.android.ui.people

import chat.mudrix.core.HistoryReaders
import chat.mudrix.core.RoomDetails
import chat.mudrix.core.RoomPermissions
import chat.mudrix.core.RoomSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomInfoLiveDetailsTest {
    private fun makeRoom(
        name: String? = "Room",
        avatarUrl: String? = null,
        direct: Boolean = false,
        dmUserId: String? = null,
        dmUserAvatar: String? = null,
        isEncrypted: Boolean = false,
        isFavourite: Boolean = false,
        memberCount: Long = 2,
    ) = RoomSummary(
        id = "!room:example.org",
        name = name,
        avatarUrl = avatarUrl,
        isDirect = direct,
        isInvite = false,
        isFavourite = isFavourite,
        unreadMessages = 0,
        unreadMentions = 0,
        unreadThreads = 0,
        unreadNotifications = 0,
        markedUnread = false,
        isVoice = false,
        isLowPriority = false,
        isArchived = false,
        isTombstoned = false,
        isEncrypted = isEncrypted,
        dmUserId = dmUserId,
        memberCount = memberCount,
        callParticipants = emptyList(),
        inCall = false,
        inCallElsewhere = false,
        isSpace = false,
        isKnocked = false,
        dmUserAvatar = dmUserAvatar,
        isEmpty = false,
        canPost = true,
    )

    private fun makePermissions(
        changeName: Boolean = false,
        changeTopic: Boolean = false,
        changeAvatar: Boolean = false,
        invite: Boolean = false,
        pin: Boolean = false,
        manageWidgets: Boolean = false,
        enableEncryption: Boolean = false,
    ) = RoomPermissions(
        sendMessages = true,
        react = true,
        redactOwn = true,
        invite = invite,
        kick = false,
        ban = false,
        redactOthers = false,
        changeName = changeName,
        changeTopic = changeTopic,
        changeAvatar = changeAvatar,
        changePermissions = false,
        pin = pin,
        manageWidgets = manageWidgets,
        enableEncryption = enableEncryption,
    )

    private fun makeDetails(
        name: String? = null,
        topic: String? = null,
        avatarUrl: String? = null,
        canonicalAlias: String? = null,
        isEncrypted: Boolean = false,
        historyReaders: HistoryReaders = HistoryReaders.newMembers,
        isPublic: Boolean = false,
        isFavourite: Boolean = false,
        memberCount: Long = 2,
        pinnedEventIds: List<String> = emptyList(),
        permissions: RoomPermissions = makePermissions(),
    ) = RoomDetails(
        id = "!room:example.org",
        name = name,
        topic = topic,
        topicHtml = null,
        topicBlocks = emptyList(),
        avatarUrl = avatarUrl,
        canonicalAlias = canonicalAlias,
        isEncrypted = isEncrypted,
        historyReaders = historyReaders,
        isPublic = isPublic,
        isDirect = false,
        isSpace = false,
        isFavourite = isFavourite,
        memberCount = memberCount,
        pinnedEventIds = pinnedEventIds,
        ownPowerLevel = null,
        permissions = permissions,
    )

    @Test
    fun `live room details update the history chip and refreshable fields`() {
        val room = makeRoom()
        val before = roomInfoFields(
            makeDetails(name = "Old", historyReaders = HistoryReaders.newMembers, isEncrypted = false),
            room,
        )
        assertEquals(HistoryReaders.newMembers, before.historyReaders)
        assertFalse(before.encrypted)

        val after = roomInfoFields(
            makeDetails(
                name = "New",
                topic = "Topic",
                avatarUrl = "mxc://example.org/avatar",
                canonicalAlias = "#new:example.org",
                isEncrypted = true,
                historyReaders = HistoryReaders.anyone,
                isPublic = true,
                isFavourite = true,
                memberCount = 5,
                pinnedEventIds = listOf("\$a", "\$b"),
                permissions = makePermissions(
                    changeName = true,
                    changeTopic = true,
                    changeAvatar = true,
                    invite = true,
                    pin = true,
                    manageWidgets = true,
                    enableEncryption = true,
                ),
            ),
            room,
        )
        assertEquals("New", after.name)
        assertEquals("Topic", after.topic)
        assertEquals("mxc://example.org/avatar", after.avatarUrl)
        assertTrue(after.hasCustomAvatar)
        assertEquals("#new:example.org", after.alias)
        assertEquals(2, after.pinnedCount)
        assertTrue(after.isFavourite)
        assertEquals(5L, after.memberCount)
        assertTrue(after.encrypted)
        assertEquals(HistoryReaders.anyone, after.historyReaders)
        assertTrue(after.isPublic)
        val updatedPermissions = after.permissions!!
        assertTrue(updatedPermissions.changeName)
        assertTrue(updatedPermissions.changeTopic)
        assertTrue(updatedPermissions.changeAvatar)
        assertTrue(updatedPermissions.invite)
        assertTrue(updatedPermissions.pin)
        assertTrue(updatedPermissions.manageWidgets)
        assertTrue(updatedPermissions.enableEncryption)
    }

    @Test
    fun `missing details keep the room summary fallbacks and leave permissions unset`() {
        val room = makeRoom(
            name = "Fallback",
            avatarUrl = "mxc://example.org/room",
            isEncrypted = true,
            isFavourite = true,
            memberCount = 4,
        )
        val fields = roomInfoFields(null, room)
        assertEquals("Fallback", fields.name)
        assertEquals("mxc://example.org/room", fields.avatarUrl)
        assertFalse(fields.hasCustomAvatar)
        assertTrue(fields.encrypted)
        assertTrue(fields.isFavourite)
        assertEquals(4L, fields.memberCount)
        assertNull(fields.historyReaders)
        assertNull(fields.permissions)
    }

    @Test
    fun `direct chat avatars keep the partner fallback while custom avatars win`() {
        val room = makeRoom(direct = true, dmUserId = "@bob:example.org", dmUserAvatar = "mxc://example.org/bob")

        assertEquals("mxc://example.org/bob", roomInfoFields(null, room).avatarUrl)
        assertEquals("mxc://example.org/bob", roomInfoFields(makeDetails(), room).avatarUrl)
        assertEquals("mxc://example.org/profile", roomInfoFields(makeDetails(), room, partnerAvatar = "mxc://example.org/profile").avatarUrl)
        assertEquals("mxc://example.org/custom", roomInfoFields(makeDetails(avatarUrl = "mxc://example.org/custom"), room, partnerAvatar = "mxc://example.org/profile").avatarUrl)
        assertNull(roomInfoFields(makeDetails(), makeRoom()).avatarUrl)
    }
}
