package chat.mudrix.android.ui.room

import chat.mudrix.android.matrix.LinkPreviews
import chat.mudrix.core.UrlPreview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Link previews from untrusted messages: only a public https destination ever becomes a card */
class LinkPreviewTest {
    private fun preview(url: String) = UrlPreview(url = url, title = "Example")

    @Test
    fun aPublicHttpsPreviewBecomesACard() {
        val data = LinkPreviewData.of(preview("https://example.org"), "https://example.org")
        assertEquals("https://example.org", data?.url)
        assertEquals("example.org", data?.siteName)
    }

    @Test
    fun aNonWebOrPrivateDestinationNeverBecomesACard() {
        for (url in listOf(
            "intent:foo",
            "intent://example.org/#Intent;scheme=https;end",
            "tel:+123",
            "javascript:alert(1)",
            "http://example.org",
            "https://127.0.0.1/admin",
            "https://192.168.0.1/",
            "https://localhost/",
            "https://printer.local/",
            "https://user:pw@example.org/",
            "https://example.org:8443/",
        )) {
            assertNull("card wanted refused: $url", LinkPreviewData.of(preview(url), url))
            assertNull("card wanted refused: $url", LinkPreviewData.of(preview("https://example.org"), url))
        }
    }

    @Test
    fun pickDropsAttachedPreviewsWithUnsafeDestinations() {
        // The sender hid an intent: behind a real link in the body
        val attached = listOf(preview("intent:foo"))
        assertNull(LinkPreviewPick.pick(LinkPreviews.all, canFetch = false, attached, "https://example.org"))
        assertNull(LinkPreviewPick.pick(LinkPreviews.all, canFetch = true, attached, "https://example.org"))
        assertTrue(
            LinkPreviewPick.pick(
                LinkPreviews.all, canFetch = false,
                listOf(preview("https://example.org")), "https://example.org",
            ) is LinkPreviewPick.Attached,
        )
    }

    @Test
    fun pickOnlyFetchesPublicHttps() {
        assertNull(LinkPreviewPick.pick(LinkPreviews.unencrypted, canFetch = true, attached = null, firstUrl = "http://example.org"))
        assertNull(LinkPreviewPick.pick(LinkPreviews.unencrypted, canFetch = true, attached = null, firstUrl = "https://127.0.0.1/"))
        assertNull(LinkPreviewPick.pick(LinkPreviews.unencrypted, canFetch = true, attached = null, firstUrl = "https://user:pw@example.org/"))
        assertEquals(
            "https://example.org",
            LinkPreviewPick.pick(LinkPreviews.unencrypted, canFetch = true, attached = null, firstUrl = "https://example.org")?.url,
        )
    }
}
