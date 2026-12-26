package chat.mudrix.android.ui.settings

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WhatsNewTest {
    @Test
    fun `stable and preview file names parse, with their language`() {
        assertEquals("26.12.20" to "", WhatsNew.parseFileName("26.12.20.md"))
        assertEquals("26.12.1" to "de", WhatsNew.parseFileName("26.12.1.de.md"))
        assertEquals("26.12.21-next.1" to "", WhatsNew.parseFileName("26.12.21-next.1.md"))
        assertEquals("26.12.21-next.1" to "de", WhatsNew.parseFileName("26.12.21-next.1.de.md"))
        assertEquals("26.12.21-next.10" to "", WhatsNew.parseFileName("26.12.21-next.10.md"))
    }

    @Test
    fun `files that are not notes do not parse`() {
        assertNull(WhatsNew.parseFileName("README.md"))
        assertNull(WhatsNew.parseFileName("26.12.md"))
        assertNull(WhatsNew.parseFileName("26.12.20.txt"))
        assertNull(WhatsNew.parseFileName("26.12.20.md.bak"))
    }

    @Test
    fun `preview numbers compare numerically and sort before the stable`() {
        assertTrue(WhatsNew.compareVersions("26.12.21-next.2", "26.12.21-next.10") < 0)
        assertTrue(WhatsNew.compareVersions("26.12.21-next.10", "26.12.21-next.2") > 0)
        assertTrue(WhatsNew.compareVersions("26.12.21-next.10", "26.12.21") < 0)
        assertTrue(WhatsNew.compareVersions("26.12.9", "26.12.20") < 0)
        assertEquals(0, WhatsNew.compareVersions("26.12.21-next.1", "26.12.21-next.1"))
    }

    @Test
    fun `a preview build shows its exact preview note, not a newer one`() {
        val available = listOf("26.12.20", "26.12.21-next.1", "26.12.21-next.10", "26.12.21")
        assertEquals("26.12.21-next.1", WhatsNew.selectVersion(available, "26.12.21-next.1"))
        assertEquals("26.12.21-next.10", WhatsNew.selectVersion(available, "26.12.21-next.10"))
    }

    @Test
    fun `a preview build without its exact note falls back to the last stable, never a newer preview`() {
        val available = listOf("26.12.20", "26.12.21-next.1", "26.12.21-next.10")
        assertEquals("26.12.20", WhatsNew.selectVersion(available, "26.12.21-next.2"))
        assertEquals("26.12.20", WhatsNew.selectVersion(available, "26.12.21-next.3"))
    }

    @Test
    fun `a stable build shows its stable note, never a preview or a newer version`() {
        val available = listOf("26.12.20", "26.12.21-next.1", "26.12.22")
        assertEquals("26.12.20", WhatsNew.selectVersion(available, "26.12.20"))
        // No stable note for this version yet: the last stable, not the preview leading up to it
        assertEquals("26.12.20", WhatsNew.selectVersion(available, "26.12.21"))
        assertNull(WhatsNew.selectVersion(listOf("26.12.21-next.1"), "26.12.19"))
    }

    @Test
    fun `a versionless build shows the newest stable, never a preview`() {
        val available = listOf("26.12.20", "26.12.21-next.1")
        assertEquals("26.12.20", WhatsNew.selectVersion(available, "0.0.0"))
        assertEquals("26.12.20", WhatsNew.selectVersion(available, ""))
    }

    private fun note(date: String?, body: String) =
        (if (date == null) "" else "---\ndate: $date\n---\n\n") + body

    @Test
    fun `the exact preview note wins, in the reader's language`() {
        val files = listOf(
            "26.12.20.md" to note("2026-12-20", "Stable twenty"),
            "26.12.21-next.1.md" to note("2026-12-26", "Preview one"),
            "26.12.21-next.1.de.md" to note("2026-12-26", "Vorschau eins"),
        )
        val german = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "de")
        assertEquals("26.12.21-next.1", german?.version)
        assertEquals("Vorschau eins", german?.markdown)
        assertEquals(LocalDate.of(2026, 12, 26), german?.date)
    }

    @Test
    fun `a language without a note falls back to the English note and its date`() {
        val files = listOf(
            "26.12.21-next.1.md" to note("2026-12-26", "Preview one"),
            "26.12.21-next.1.de.md" to note(null, "Vorschau eins"),
        )
        val french = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "fr")
        assertEquals("Preview one", french?.markdown)
        assertEquals(LocalDate.of(2026, 12, 26), french?.date)
        // A localized note without a date of its own takes the English note's date
        val german = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "de")
        assertEquals("Vorschau eins", german?.markdown)
        assertEquals(LocalDate.of(2026, 12, 26), german?.date)
    }

    @Test
    fun `a stable build never shows the preview note bundled beside it`() {
        val files = listOf(
            "26.12.20.md" to note("2026-12-20", "Stable twenty"),
            "26.12.21-next.1.md" to note("2026-12-26", "Preview one"),
        )
        val entry = WhatsNew.entryFromFiles(files, "26.12.20", "en")
        assertEquals("26.12.20", entry?.version)
        assertEquals("Stable twenty", entry?.markdown)
    }

    @Test
    fun `an exact preview only in another language falls back to the previous usable stable`() {
        val files = listOf(
            "26.12.20.md" to note("2026-12-20", "Stable twenty"),
            "26.12.21-next.1.fr.md" to note("2026-12-26", "Aperçu un"),
        )
        val entry = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "de")
        assertEquals("26.12.20", entry?.version)
        assertEquals("Stable twenty", entry?.markdown)
    }

    @Test
    fun `an empty localized note prefers the usable English note at the same version`() {
        val files = listOf(
            "26.12.21-next.1.md" to note("2026-12-26", "Preview one"),
            "26.12.21-next.1.de.md" to note("2026-12-26", ""),
        )
        val entry = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "de")
        assertEquals("26.12.21-next.1", entry?.version)
        assertEquals("Preview one", entry?.markdown)
        assertEquals(LocalDate.of(2026, 12, 26), entry?.date)
    }

    @Test
    fun `an exact preview with no usable body falls back to the previous usable stable`() {
        val files = listOf(
            "26.12.20.md" to note("2026-12-20", "Stable twenty"),
            "26.12.21-next.1.md" to note("2026-12-26", ""),
            "26.12.21-next.1.de.md" to note("2026-12-26", ""),
        )
        val entry = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "de")
        assertEquals("26.12.20", entry?.version)
        assertEquals("Stable twenty", entry?.markdown)
    }

    @Test
    fun `a version whose bodies are all empty is not selected over an older usable one`() {
        val files = listOf(
            "26.12.20.md" to note("2026-12-20", "Stable twenty"),
            "26.12.21.md" to note("2026-12-21", ""),
        )
        val entry = WhatsNew.entryFromFiles(files, "26.12.21", "en")
        assertEquals("26.12.20", entry?.version)
        assertEquals("Stable twenty", entry?.markdown)
    }

    @Test
    fun `no seen record yet, then the legacy record migrates into the per-version record`() {
        assertTrue(!WhatsNew.hasSeenRecord(null, null))
        assertTrue(!WhatsNew.hasSeenRecord("", ""))
        assertTrue(WhatsNew.hasSeenRecord("26.12.21-next.1", null))
        assertTrue(WhatsNew.hasSeenRecord(null, "26.12.20"))
        assertEquals(setOf("26.12.21-next.1"), WhatsNew.seenVersions("26.12.21-next.1", null))
        assertEquals(
            setOf("26.12.20", "26.12.21-next.1"),
            WhatsNew.seenVersions("26.12.21-next.1", "26.12.20"),
        )
        assertEquals(emptySet<String>(), WhatsNew.seenVersions(null, null))
    }

    @Test
    fun `marking a preview seen keeps the stable it falls back to already seen`() {
        // Read stable 26.12.20, then the 26.12.21-next.1 preview; a later next.2 build falls
        // back to the stable note, which must not be shown again
        var seen = WhatsNew.seenVersions("26.12.20", null)
        seen = WhatsNew.seenAfterMark(seen, "26.12.21-next.1")
        assertEquals(setOf("26.12.20", "26.12.21-next.1"), seen)
        val fallback = WhatsNew.selectVersion(listOf("26.12.20", "26.12.21-next.1"), "26.12.21-next.2")
        assertEquals("26.12.20", fallback)
        assertTrue(fallback in seen)
    }

    @Test
    fun `a legacy seen version is persisted into the history once, never on a first install`() {
        assertEquals("26.12.20", WhatsNew.migratedSeenVersions("26.12.20", null))
        assertEquals("26.12.20,26.12.21-next.1", WhatsNew.migratedSeenVersions("26.12.21-next.1", "26.12.20"))
        // Already in the history: nothing to write again
        assertNull(WhatsNew.migratedSeenVersions("26.12.20", "26.12.20,26.12.21-next.1"))
        // No legacy version (first install, or only the history exists): write nothing
        assertNull(WhatsNew.migratedSeenVersions(null, null))
        assertNull(WhatsNew.migratedSeenVersions("", ""))
        assertNull(WhatsNew.migratedSeenVersions(null, "26.12.20"))
    }

    @Test
    fun `an empty frontmatter is not a body`() {
        val files = listOf(
            "26.12.20.md" to note("2026-12-20", "Stable twenty"),
            "26.12.21-next.1.md" to "---\n---",
        )
        val entry = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "en")
        assertEquals("26.12.20", entry?.version)
        assertEquals("Stable twenty", entry?.markdown)
    }

    @Test
    fun `an empty frontmatter before a body is not kept in the body`() {
        val files = listOf("26.12.21-next.1.md" to "---\n---\nPreview one")
        val entry = WhatsNew.entryFromFiles(files, "26.12.21-next.1", "en")
        assertEquals("26.12.21-next.1", entry?.version)
        assertEquals("Preview one", entry?.markdown)
        assertNull(entry?.date)
    }
}
