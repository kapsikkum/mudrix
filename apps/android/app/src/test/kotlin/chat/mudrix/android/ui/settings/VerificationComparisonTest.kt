package chat.mudrix.android.ui.settings

import chat.mudrix.core.VerificationEmoji
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VerificationComparisonTest {
    private val emoji = VerificationEmoji("🐶", "Dog")

    @Test
    fun emojisAreUsedWhenPresent() {
        val comparison = verificationComparison(listOf(emoji), listOf(1000L, 2000L, 3000L))
        assertEquals(VerificationComparison.Emojis(listOf(emoji)), comparison)
        assertTrue(canConfirmVerification(listOf(emoji), listOf(1L, 2L, 3L)))
    }

    @Test
    fun numbersNeedThreeValuesInRange() {
        val comparison = verificationComparison(emptyList(), listOf(1234L, 5678L, 9012L))
        assertEquals(VerificationComparison.Numbers(listOf(1234L, 5678L, 9012L)), comparison)
        assertTrue(canConfirmVerification(emptyList(), listOf(1234L, 5678L, 9012L)))
        assertFalse(canConfirmVerification(emptyList(), listOf(1L, 2L, 3L)))
        assertFalse(canConfirmVerification(emptyList(), listOf(1234L, 5678L)))
        assertFalse(canConfirmVerification(emptyList(), listOf(999L, 1234L, 5678L)))
        assertFalse(canConfirmVerification(emptyList(), listOf(1234L, 5678L, 9192L)))
    }

    @Test
    fun nothingToCompareCannotBeConfirmed() {
        assertEquals(VerificationComparison.None, verificationComparison(emptyList(), emptyList()))
        assertFalse(canConfirmVerification(emptyList(), emptyList()))
    }
}
