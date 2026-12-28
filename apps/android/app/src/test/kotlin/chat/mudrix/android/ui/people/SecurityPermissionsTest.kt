package chat.mudrix.android.ui.people

import org.junit.Assert.assertEquals
import org.junit.Test

class SecurityPermissionsTest {
    @Test
    fun nothingIsMissingForSomeoneWhoMayChangeEverything() {
        assertEquals(emptyList<String>(), missingSecurityPermissions(canJoinRules = true, canHistory = true, canPublish = true))
    }

    @Test
    fun namesEachPermissionAMemberLacks() {
        assertEquals(
            listOf("change_join_rules", "change_history_visibility", "change_alias"),
            missingSecurityPermissions(canJoinRules = false, canHistory = false, canPublish = false),
        )
    }

    @Test
    fun namesOnlyTheMissingOnes() {
        assertEquals(listOf("change_alias"), missingSecurityPermissions(canJoinRules = true, canHistory = true, canPublish = false))
    }
}
