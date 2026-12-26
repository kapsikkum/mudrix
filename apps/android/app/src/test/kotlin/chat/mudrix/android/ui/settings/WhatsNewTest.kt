package chat.mudrix.android.ui.settings

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which release note the What's new sheet shows, like web's `whatsNew.ts` */
class WhatsNewTest {
    @Test
    fun aFileNameCarriesTheVersionAndTheLanguage() {
        assertEquals("26.12.20" to "", WhatsNew.parseFileName("26.12.20.md"))
        assertEquals("26.12.1" to "de", WhatsNew.parseFileName("26.12.1.de.md"))
        assertEquals("26.12.21-next.1" to "", WhatsNew.parseFileName("26.12.21-next.1.md"))
        assertEquals("26.11.0-next.2" to "de", WhatsNew.parseFileName("26.11.0-next.2.de.md"))
    }

    @Test
    fun otherAssetsAreNoNotes() {
        assertNull(WhatsNew.parseFileName("emoji.json"))
        assertNull(WhatsNew.parseFileName("26.12.md"))
        assertNull(WhatsNew.parseFileName("notes.md"))
    }

    @Test
    fun aPreReleaseSitsBetweenTheLastStableAndItsOwn() {
        assertTrue(WhatsNew.compareVersions("26.12.20", "26.12.21-next.1") < 0)
        assertTrue(WhatsNew.compareVersions("26.12.21-next.1", "26.12.21") < 0)
        assertTrue(WhatsNew.compareVersions("26.12.21", "26.12.21-next.1") > 0)
        assertTrue(WhatsNew.compareVersions("26.12.21-next.1", "26.12.20") > 0)
    }

    @Test
    fun numbersCompareAsNumbers() {
        assertTrue(WhatsNew.compareVersions("26.12.9", "26.12.10") < 0)
        assertTrue(WhatsNew.compareVersions("26.9.30", "26.12.1") < 0)
        assertTrue(WhatsNew.compareVersions("26.12.21-next.2", "26.12.21-next.10") < 0)
        assertTrue(WhatsNew.compareVersions("26.12.21-next", "26.12.21-next.1") < 0)
        assertTrue(WhatsNew.compareVersions("26.12.21-alpha.3", "26.12.21-next.1") < 0)
    }

    @Test
    fun theSameVersionIsEqual() {
        assertEquals(0, WhatsNew.compareVersions("26.12.21", "26.12.21"))
        assertEquals(0, WhatsNew.compareVersions("26.12.21-next.1", "26.12.21-next.1"))
    }

    @Test
    fun aNewerPreviewWinsOverTheLastStable() {
        val entry = WhatsNew.select(mapOf("26.12.20.md" to "Stable", "26.12.21-next.1.md" to "Preview"), "en")
        assertEquals("26.12.21-next.1", entry?.version)
        assertEquals("Preview", entry?.markdown)
    }

    @Test
    fun aStableReleaseWinsOverItsOwnPreview() {
        val entry = WhatsNew.select(mapOf("26.12.21-next.1.md" to "Preview", "26.12.21.md" to "Stable"), "en")
        assertEquals("26.12.21", entry?.version)
        assertEquals("Stable", entry?.markdown)
    }

    @Test
    fun theNoteComesInTheLanguageOrTheDefault() {
        val files = mapOf(
            "26.12.21-next.1.md" to "---\ndate: 2026-12-20\n---\n\nHello",
            "26.12.21-next.1.de.md" to "Hallo",
        )
        val german = WhatsNew.select(files, "de")
        assertEquals("Hallo", german?.markdown)
        // The translation has no frontmatter of its own
        assertEquals(LocalDate.of(2026, 12, 20), german?.date)
        val french = WhatsNew.select(files, "fr")
        assertEquals("Hello", french?.markdown)
        assertEquals(LocalDate.of(2026, 12, 20), french?.date)
    }

    @Test
    fun aBlankNoteIsNoNote() {
        val entry = WhatsNew.select(mapOf("26.12.20.md" to "Stable", "26.12.21.md" to "  \n"), "en")
        assertEquals("26.12.20", entry?.version)
        assertNull(WhatsNew.select(mapOf("26.12.21.md" to ""), "en"))
        assertNull(WhatsNew.select(emptyMap(), "en"))
        assertNull(WhatsNew.select(mapOf("emoji.json" to "{}"), "en"))
    }

    @Test
    fun theFrontmatterIsNotPartOfTheNote() {
        val entry = WhatsNew.select(mapOf("26.12.21.md" to "---\ndate: \"2026-12-21\"\n---\n\n## New\n\n- A thing\n"), "en")
        assertEquals("## New\n\n- A thing", entry?.markdown)
        assertEquals(LocalDate.of(2026, 12, 21), entry?.date)
    }
}
