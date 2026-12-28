package chat.mudrix.android.matrix

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Explore's server validation and slow-load rule (#408), matching iOS's `ExploreServerTests` */
class ExploreServerTest {
    @Test
    fun aServerAsTypedIsReducedToItsName() {
        assertEquals("matrix.org", ExploreServer.normalize("matrix.org"))
        assertEquals("matrix.org", ExploreServer.normalize(" https://Matrix.ORG "))
        assertEquals("example.org:8448", ExploreServer.normalize("https://Example.org:8448/path"))
        assertEquals("10.0.2.2:6167", ExploreServer.normalize("http://10.0.2.2:6167"))
        assertEquals("localhost", ExploreServer.normalize("localhost"))
        assertEquals("[::1]:8448", ExploreServer.normalize("[::1]:8448"))
    }

    @Test
    fun anythingElseIsNotAServer() {
        for (bad in listOf(
            "", "   ", "matrix", "matrix.", "matrix.o", "127.0.0", "300.1.1.1",
            "ftp://example.org", "exa mple.org", "user@example.org", "example.org:70000",
            "example.org:0", "example.org:", "-bad.example.org", "bad-.example.org",
            "example..org", "exam_ple.org", "::1",
        )) {
            assertNull(bad, ExploreServer.normalize(bad))
        }
    }

    @Test
    fun aWaitOnlyCountsAsLongWhenItHasProducedNothing() {
        assertFalse(ExploreServer.isTakingLong(loading = false, hasRooms = false, elapsedMs = 60_000))
        assertFalse(ExploreServer.isTakingLong(loading = true, hasRooms = true, elapsedMs = 60_000))
        assertFalse(ExploreServer.isTakingLong(loading = true, hasRooms = false, elapsedMs = 1_000))
        assertTrue(ExploreServer.isTakingLong(loading = true, hasRooms = false, elapsedMs = ExploreServer.TAKING_LONG_MS))
        assertTrue(ExploreServer.isTakingLong(loading = true, hasRooms = false, elapsedMs = 60_000))
    }
}
