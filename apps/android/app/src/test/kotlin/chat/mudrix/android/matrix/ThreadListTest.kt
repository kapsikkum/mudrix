package chat.mudrix.android.matrix

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import chat.mudrix.core.ThreadInfo

class ThreadListTest {
    private fun thread(root: String, participated: Boolean, latest: Long?, root_ts: Long) = ThreadInfo(
        rootEventId = root,
        sender = "@a:example.org",
        body = root,
        title = root,
        preview = "",
        timestamp = root_ts,
        replies = 1,
        latestTimestamp = latest,
        participated = participated,
        redacted = false,
    )

    private val all = listOf(
        thread("a", participated = true, latest = 300, root_ts = 100),
        thread("b", participated = false, latest = 500, root_ts = 400),
        thread("c", participated = true, latest = null, root_ts = 200),
    )

    @Test
    fun allShowsEveryThreadNewestFirst() {
        assertEquals(listOf("b", "a", "c"), ThreadList.visible(all, ThreadFilter.all).map { it.rootEventId })
    }

    @Test
    fun myKeepsOnlyThreadsYouWroteIn() {
        assertEquals(listOf("a", "c"), ThreadList.visible(all, ThreadFilter.my).map { it.rootEventId })
    }

    @Test
    fun aThreadWithNoReplyYetSortsByItsRoot() {
        val sorted = ThreadList.visible(listOf(thread("old", true, null, 10), thread("new", true, null, 20)), ThreadFilter.all)
        assertEquals(listOf("new", "old"), sorted.map { it.rootEventId })
    }

    @Test
    fun newestSortsByTheRootNotTheLatestReply() {
        // a has the newest root, b the newest reply: activity and newest-first disagree
        assertEquals(listOf("b", "a", "c"), ThreadList.visible(all, ThreadFilter.all).map { it.rootEventId })
        assertEquals(listOf("b", "c", "a"), ThreadList.visible(all, ThreadFilter.all, ThreadSort.newest).map { it.rootEventId })
        assertEquals(500L, ThreadList.timeOf(all[1], ThreadSort.activity))
        assertEquals(400L, ThreadList.timeOf(all[1], ThreadSort.newest))
    }

    @Test
    fun eachFilterHasItsOwnLabels() {
        assertEquals("timeline.threadsAll", ThreadList.titleKey(ThreadFilter.all))
        assertEquals("timeline.threadsMy", ThreadList.titleKey(ThreadFilter.my))
        assertEquals("timeline.threadListEmpty", ThreadList.emptyKey(ThreadFilter.all))
        assertEquals("timeline.threadListEmptyMy", ThreadList.emptyKey(ThreadFilter.my))
        assertEquals(listOf(ThreadFilter.all, ThreadFilter.my), ThreadList.FILTERS)
    }

    @Test
    fun onlyMyIsAskedOfTheServer() {
        assertTrue(ThreadList.asksForMine(ThreadFilter.my))
        assertFalse(ThreadList.asksForMine(ThreadFilter.all))
    }

    @Test
    fun theInboxCapKeepsTheNewestRowsAcrossRooms() {
        val time = { thread: ThreadInfo -> ThreadList.timeOf(thread, ThreadSort.activity) }
        val rows = (1..60).map { thread("t$it", true, it.toLong(), 1) }
        val capped = ThreadList.newest(rows, 50, time)
        assertEquals(50, capped.size)
        assertEquals("t60", capped.first().rootEventId)
        assertEquals("t11", capped.last().rootEventId)
    }

    @Test
    fun newestFirstLoadsAheadUpToTheCap() {
        assertFalse(ThreadList.wantsMorePages(ThreadSort.activity, "c1", 1, false, 30))
        assertTrue(ThreadList.wantsMorePages(ThreadSort.newest, "c1", 1, false, 30))
        assertTrue(ThreadList.wantsMorePages(ThreadSort.newest, "c9", ThreadList.NEWEST_PAGE_CAP - 1, false, 270))
        assertFalse(ThreadList.wantsMorePages(ThreadSort.newest, "c10", ThreadList.NEWEST_PAGE_CAP, false, 300))
    }

    @Test
    fun loadingAheadStopsAtTheLastPageOnAFailureAndBeforeTheFirstPage() {
        assertFalse(ThreadList.wantsMorePages(ThreadSort.newest, null, 3, false, 90))
        assertFalse(ThreadList.wantsMorePages(ThreadSort.newest, "c1", 1, true, 30))
        assertFalse(ThreadList.wantsMorePages(ThreadSort.newest, null, 0, false, 0))
    }

    @Test
    fun anEmptyListWithMorePagesBehindItKeepsLoading() {
        assertTrue(ThreadList.wantsMorePages(ThreadSort.activity, "c1", 1, false, 0))
        assertFalse(ThreadList.wantsMorePages(ThreadSort.activity, "c2", 2, false, 1))
    }
}
