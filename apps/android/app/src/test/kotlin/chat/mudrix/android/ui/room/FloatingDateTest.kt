package chat.mudrix.android.ui.room

import androidx.compose.foundation.lazy.LazyListItemInfo
import chat.mudrix.android.matrix.ChatEntry
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Collections
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** [topDay] and [followDrags]: which day the floating date shows, and when */
class FloatingDateTest {
    private class Row(override val key: Any, override val index: Int, override val offset: Int) : LazyListItemInfo {
        override val size = 100
    }

    private val older = Instant.parse("2026-12-30T23:30:00Z")
    private val newer = Instant.parse("2026-12-31T09:00:00Z")
    private val times = mapOf<Any, Instant>("divider" to newer, "old" to older, "new" to newer)

    /** Bottom to top like the reversed list: each row is 100 high, the top one may stick out */
    private fun rows(vararg keys: String, scrolled: Int = 0) = keys.mapIndexed { i, key -> Row(key, i, i * 100 - scrolled) }

    private fun day(rows: List<Row>, covered: Float = 0f, zone: ZoneId = ZoneOffset.UTC) = topDay(rows, 300, covered, times, zone)

    @Test
    fun theTopmostRowIsTheLastOfTheReversedList() {
        assertEquals(LocalDate.of(2026, 12, 30), day(rows("new", "divider", "old")))
    }

    @Test
    fun rowsHiddenBehindTheDateDontCount() {
        // The oldest row ends 30 below the top
        val rows = rows("new", "divider", "old", scrolled = -70)
        assertEquals(LocalDate.of(2026, 12, 30), day(rows, covered = 29f))
        assertEquals(LocalDate.of(2026, 12, 31), day(rows, covered = 30f))
    }

    @Test
    fun placeholdersAndUploadsArePassedOver() {
        assertEquals(LocalDate.of(2026, 12, 31), day(rows("upload1", "new", "timeline-top")))
        assertNull(day(rows("upload1", "timeline-top")))
        assertNull(day(emptyList()))
    }

    @Test
    fun theDayIsTheLocalOne() {
        assertEquals(LocalDate.of(2026, 12, 31), day(rows("new", "divider", "old"), zone = ZoneId.of("Europe/Berlin")))
    }

    @Test
    fun aFoldedRunHasTheTimeOfItsFirstMessage() {
        fun entry(id: String, time: Instant) = ChatEntry(
            id = id,
            kind = ChatEntry.Kind.System(id),
            sender = "@a:x",
            senderName = "a",
            senderAvatarUrl = null,
            isOwn = false,
            timestamp = time,
            isSending = false,
            isEdited = false,
        )
        val items = listOf(TimelineItem.Fold(listOf(entry("a", older), entry("b", newer))), TimelineItem.Single(entry("c", newer)))
        assertEquals(mapOf<Any, Instant>("fold-a" to older, "c" to newer), rowTimes(items))
    }

    private val dragged = MutableStateFlow(false)
    private val scrolling = MutableStateFlow(false)
    private val shown: MutableList<Boolean> = Collections.synchronizedList(mutableListOf())

    private fun following(block: suspend () -> Unit) = runBlocking {
        val job = launch { followDrags(dragged, scrolling, linger = 300) { shown += it } }
        delay(20)
        block()
        job.cancel()
    }

    @Test
    fun aScrollWithoutADragShowsNothing() = following {
        scrolling.value = true
        delay(50)
        scrolling.value = false
        delay(400)
        assertEquals(emptyList<Boolean>(), shown)
    }

    @Test
    fun theDateStaysThroughAFlingAndGoesAfterIt() = following {
        dragged.value = true
        scrolling.value = true
        delay(50)
        dragged.value = false
        scrolling.value = false
        delay(20)
        // The fling
        scrolling.value = true
        delay(600)
        assertEquals(listOf(true), shown)
        scrolling.value = false
        delay(600)
        assertEquals(listOf(true, false), shown)
    }

    @Test
    fun anAppScrollWhileTheDateLingersDoesNotKeepIt() = following {
        dragged.value = true
        scrolling.value = true
        delay(50)
        dragged.value = false
        scrolling.value = false
        delay(200)
        // A new message arrives
        scrolling.value = true
        delay(400)
        assertEquals(listOf(true, false), shown)
    }

    @Test
    fun draggingAgainKeepsTheDate() = following {
        dragged.value = true
        delay(50)
        dragged.value = false
        delay(200)
        dragged.value = true
        delay(500)
        assertEquals(listOf(true, true), shown)
    }
}
