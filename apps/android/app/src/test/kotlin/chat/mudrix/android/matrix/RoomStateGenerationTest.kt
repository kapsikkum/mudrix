package chat.mudrix.android.matrix

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomStateGenerationTest {
    @Test
    fun `a fetch from before a stop or restart does not land in the new session`() {
        val generation = FetchGeneration()
        // A fetch launched against the old session's client
        val deferred = generation.value
        assertTrue(generation.isCurrent(deferred))

        // stop(), then start() for the next account: the old fetch's late result is stale
        generation.advance()
        assertFalse(generation.isCurrent(deferred))

        // A fetch launched in the new session is current until the next stop
        val fresh = generation.value
        assertTrue(generation.isCurrent(fresh))
        generation.advance()
        assertFalse(generation.isCurrent(fresh))
    }
}
