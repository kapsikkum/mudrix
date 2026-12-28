package chat.mudrix.android.ui.composer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import chat.mudrix.android.matrix.notificationBelongsToAccount

class DraftStoreTest {
    @Test
    fun draftsAreScopedByAccount() {
        val alice = "@alice:example.org"
        val bob = "@bob:example.org"
        // The same room and thread address a different draft per account
        val aliceKey = DraftStore.scope(alice) + "|" + DraftStore.key("!room:example.org", "$root")
        val bobKey = DraftStore.scope(bob) + "|" + DraftStore.key("!room:example.org", "$root")
        assertFalse(aliceKey == bobKey)
        assertEquals(DraftStore.scope(alice), DraftStore.scope(alice))
        assertTrue(DraftStore.scope(alice).startsWith("user-"))

        // Clearing one account's drafts (its scope) leaves the other's untouched
        val drafts = mutableMapOf(aliceKey to "alice was here", bobKey to "bob was here")
        drafts.keys.filter { it.startsWith(DraftStore.scope(alice) + "|") }.forEach { drafts.remove(it) }
        assertEquals(mapOf(bobKey to "bob was here"), drafts)
    }

    @Test
    fun draftKeysCarryRoomAndThread() {
        assertEquals("draft.!room:x", DraftStore.key("!room:x"))
        assertEquals("draft.!room:x.${'$'}thread", DraftStore.key("!room:x", "\$thread"))
    }

    @Test
    fun legacyGlobalDraftsAreIdentifiedForRemoval() {
        val keys = setOf("draft.!room:x", "draft.!room:x.$thread", "gifConsent", "recentEmoji")
        assertEquals(setOf("draft.!room:x", "draft.!room:x.$thread"), DraftStore.legacyKeys(keys).toSet())
    }

    @Test
    fun notificationsBelongToTheirAccount() {
        val alice = "@alice:example.org"
        val bob = "@bob:example.org"
        assertTrue(notificationBelongsToAccount("$alice|!room:x", alice))
        assertTrue(notificationBelongsToAccount("summary|$alice", alice))
        assertTrue(notificationBelongsToAccount("reminder|$alice|${'$'}event", alice))
        assertTrue(notificationBelongsToAccount("unsent|$alice|!room:x", alice))
        assertFalse(notificationBelongsToAccount("$bob|!room:x", alice))
        assertFalse(notificationBelongsToAccount("reminder|$bob|${'$'}event", alice))
        assertFalse(notificationBelongsToAccount("unsent|$bob|!room:x", alice))
        assertFalse(notificationBelongsToAccount(null, alice))
        // Legacy tags name no account, so any purge takes them down
        assertTrue(notificationBelongsToAccount("reminder|${'$'}event", alice))
        assertTrue(notificationBelongsToAccount("unsent|!room:x", alice))
    }

    @Test
    fun voiceTempFilesAreRecognised() {
        assertTrue(VoiceRecorder.isVoiceFile("voice-0123-abcd.m4a"))
        assertFalse(VoiceRecorder.isVoiceFile("voice-0123"))
        assertFalse(VoiceRecorder.isVoiceFile("notes.m4a"))
        assertFalse(VoiceRecorder.isVoiceFile("media-0123.m4a"))
    }

    private companion object {
        const val root = "root"
        const val thread = "thread"
    }
}
