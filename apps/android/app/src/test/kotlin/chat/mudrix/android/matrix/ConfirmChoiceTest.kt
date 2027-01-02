package chat.mudrix.android.matrix

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConfirmChoiceTest {
    private class FakeChoices {
        val stored = mutableMapOf<String, String>()
        var legacySkip: String? = null
        val book = ConfirmChoiceBook(
            readDevice = { stored[it] },
            writeDevice = { key, device -> stored[key] = device },
            removeKey = { stored.remove(it) },
            legacySkip = { legacySkip },
            clearLegacySkip = { legacySkip = null },
        )

        /** What the app sees after it reloads the signed-in account */
        fun choices(userId: String, deviceId: String) = book.readAll(userId, deviceId)
    }

    @Test
    fun choiceIsPerAccountAndDevice() {
        val choices = FakeChoices()
        choices.book.write(ConfirmChoice.skipped, "@alice:x", "alice-phone")
        choices.book.write(ConfirmChoice.bannerDismissed, "@alice:x", "alice-phone")

        assertTrue(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
        assertTrue(choices.book.read(ConfirmChoice.bannerDismissed, "@alice:x", "alice-phone"))
        // Another device of the same account asks again
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-new-phone"))
        assertFalse(choices.book.read(ConfirmChoice.bannerDismissed, "@alice:x", "alice-new-phone"))
        // Another account on the same device asks again
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@bob:x", "alice-phone"))
        assertFalse(choices.book.read(ConfirmChoice.bannerDismissed, "@bob:x", "alice-phone"))
        assertEquals(setOf(ConfirmChoice.skipped, ConfirmChoice.bannerDismissed), choices.choices("@alice:x", "alice-phone"))
    }

    @Test
    fun skippingOneAccountDoesNotOverwriteAnother() {
        val choices = FakeChoices()
        choices.book.write(ConfirmChoice.skipped, "@alice:x", "alice-phone")
        choices.book.write(ConfirmChoice.skipped, "@bob:x", "bob-phone")

        // Both keeps its own device; the second skip did not replace the first
        assertEquals(setOf(ConfirmChoice.skipped), choices.choices("@alice:x", "alice-phone"))
        assertEquals(setOf(ConfirmChoice.skipped), choices.choices("@bob:x", "bob-phone"))
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@bob:x", "alice-phone"))
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "bob-phone"))
    }

    @Test
    fun choicesOfOneKindDoNotLeakIntoTheOther() {
        val choices = FakeChoices()
        choices.book.write(ConfirmChoice.bannerDismissed, "@alice:x", "alice-phone")
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
        choices.book.write(ConfirmChoice.skipped, "@alice:x", "alice-phone")
        assertTrue(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
        assertTrue(choices.book.read(ConfirmChoice.bannerDismissed, "@alice:x", "alice-phone"))
    }

    @Test
    fun legacySkipMigratesOnlyForTheExactDeviceAndAccount() {
        val choices = FakeChoices()
        choices.legacySkip = "alice-phone"

        // A different device does not inherit the old skip, and the old value stays for the match
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-new-phone"))
        assertEquals("alice-phone", choices.legacySkip)

        // The account whose device matches adopts it and consumes the old unkeyed value
        assertTrue(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@bob:x", "alice-phone"))
        assertEquals("alice-phone", choices.stored[ConfirmChoiceBook.key(ConfirmChoice.skipped, "@alice:x")])
        assertEquals(null, choices.legacySkip)
        // A reload still remembers it for Alice on that device
        assertTrue(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
    }

    @Test
    fun legacySkipDoesNotMigrateToANewDeviceOrBlankDevice() {
        val choices = FakeChoices()
        choices.legacySkip = "alice-phone"
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-new-phone"))
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", ""))
        assertFalse(choices.book.read(ConfirmChoice.skipped, "", "alice-phone"))
        assertEquals("alice-phone", choices.legacySkip)

        choices.legacySkip = ""
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", ""))
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
    }

    @Test
    fun legacySkipNeverDismissesTheBanner() {
        val choices = FakeChoices()
        choices.legacySkip = "alice-phone"
        assertTrue(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
        // Migrating a skip must not claim the old global banner dismissal (or any banner choice)
        assertFalse(choices.book.read(ConfirmChoice.bannerDismissed, "@alice:x", "alice-phone"))
        assertEquals(setOf(ConfirmChoice.skipped), choices.choices("@alice:x", "alice-phone"))
    }

    @Test
    fun signOutClearsOnlyThatAccountsChoices() {
        val choices = FakeChoices()
        choices.book.write(ConfirmChoice.skipped, "@alice:x", "alice-phone")
        choices.book.write(ConfirmChoice.bannerDismissed, "@alice:x", "alice-phone")
        choices.book.write(ConfirmChoice.skipped, "@bob:x", "bob-phone")
        choices.legacySkip = "bob-phone"

        choices.book.forget("@alice:x", "alice-phone")
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
        assertFalse(choices.book.read(ConfirmChoice.bannerDismissed, "@alice:x", "alice-phone"))
        // Bob's choice and the old skip naming Bob's device survive Alice's sign-out
        assertTrue(choices.book.read(ConfirmChoice.skipped, "@bob:x", "bob-phone"))
        assertEquals("bob-phone", choices.legacySkip)

        choices.book.forget("@bob:x", "bob-phone")
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@bob:x", "bob-phone"))
        assertEquals(null, choices.legacySkip)
    }

    @Test
    fun storedChoiceForAnotherDeviceWinsOverLegacyMatch() {
        val choices = FakeChoices()
        choices.book.write(ConfirmChoice.skipped, "@alice:x", "alice-old-phone")
        choices.legacySkip = "alice-phone"
        // The keyed record says Alice skipped on a different device, so it must not fall back to legacy
        assertFalse(choices.book.read(ConfirmChoice.skipped, "@alice:x", "alice-phone"))
        assertEquals("alice-phone", choices.legacySkip)
    }

    @Test
    fun newSkipConsumesMatchingLegacyButKeepsAnotherDevicesLegacy() {
        val choices = FakeChoices()
        choices.legacySkip = "alice-phone"
        choices.book.write(ConfirmChoice.skipped, "@alice:x", "alice-phone")
        assertEquals(null, choices.legacySkip)

        choices.legacySkip = "alice-old-phone"
        choices.book.write(ConfirmChoice.skipped, "@bob:x", "bob-phone")
        assertEquals("alice-old-phone", choices.legacySkip)
    }
}
