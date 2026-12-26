package chat.mudrix.android.ui.people

import org.junit.Assert.assertEquals
import org.junit.Test

class PermissionLabelKeysTest {
    @Test
    fun aRoomKeepsTheRoomWording() {
        assertEquals("room.settings.permissions.groups.profile", groupLabelKey("profile", false))
        assertEquals("room.settings.permissions.rows.change_avatar", rowLabelKey("change_avatar", false))
        assertEquals("room.settings.permissions.confirmMessage", confirmMessageKey(false))
    }

    @Test
    fun aSpaceNamesTheSpaceWhereTheRoomWordingNamesTheRoom() {
        assertEquals("space.settings.permissions.groups.profile", groupLabelKey("profile", true))
        assertEquals("space.settings.permissions.groups.settings", groupLabelKey("settings", true))
        for (id in listOf("change_avatar", "change_name", "change_alias", "change_join_rules")) {
            assertEquals("space.settings.permissions.rows.$id", rowLabelKey(id, true))
        }
        assertEquals("space.settings.permissions.confirmMessage", confirmMessageKey(true))
    }

    @Test
    fun aSpaceSharesTheWordingThatNamesNoRoom() {
        assertEquals("room.settings.permissions.groups.moderation", groupLabelKey("moderation", true))
        assertEquals("room.settings.permissions.rows.change_topic", rowLabelKey("change_topic", true))
        assertEquals("room.settings.permissions.rows.space_child", rowLabelKey("space_child", true))
    }
}
