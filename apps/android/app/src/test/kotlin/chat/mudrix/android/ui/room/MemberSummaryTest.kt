package chat.mudrix.android.ui.room

import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.core.MemberSummary
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Test

/** [withoutCollapsedMembers]: which rows show while runs of member events are folded */
class MemberSummaryTest {
    private val summary = MemberSummary(parts = emptyList(), count = 3)

    private fun entry(id: String, group: String? = null, head: Boolean = false) = ChatEntry(
        id = id,
        kind = ChatEntry.Kind.System(id),
        sender = "@a:x",
        senderName = "a",
        senderAvatarUrl = null,
        isOwn = false,
        timestamp = Instant.EPOCH,
        isSending = false,
        isEdited = false,
        memberGroup = group,
        memberSummary = if (head) summary else null,
    )

    private val entries = listOf(
        entry("t"),
        entry("1", "1", head = true),
        entry("2", "1"),
        entry("3", "1"),
        entry("u"),
    )

    @Test
    fun aFoldedRunShowsOnlyItsFirstRow() {
        assertEquals(listOf("t", "1", "u"), withoutCollapsedMembers(entries, emptySet()).map { it.id })
    }

    @Test
    fun anOpenedRunShowsEveryRow() {
        assertEquals(listOf("t", "1", "2", "3", "u"), withoutCollapsedMembers(entries, setOf("1")).map { it.id })
    }

    @Test
    fun rowsWhoseFirstRowIsMissingStillShow() {
        val rest = entries.filter { it.id != "1" }
        assertEquals(listOf("t", "2", "3", "u"), withoutCollapsedMembers(rest, emptySet()).map { it.id })
    }
}
