package chat.mudrix.android.matrix

import chat.mudrix.core.ThreadInfo

/** The Inbox thread list's All / My tabs, as the web's `ThreadListPanel` filter */
enum class ThreadFilter { all, my }

/** Thread list order: by latest reply, or by when the thread started */
enum class ThreadSort { activity, newest }

/** Which threads a filter shows, and the labels and empty text that go with it */
object ThreadList {
    val FILTERS = listOf(ThreadFilter.all, ThreadFilter.my)

    fun titleKey(filter: ThreadFilter): String =
        if (filter == ThreadFilter.my) "timeline.threadsMy" else "timeline.threadsAll"

    fun emptyKey(filter: ThreadFilter): String =
        if (filter == ThreadFilter.my) "timeline.threadListEmptyMy" else "timeline.threadListEmpty"

    /** The time a thread sorts (and is labelled) by: its latest reply's, or its root's when newest-first */
    fun timeOf(thread: ThreadInfo, sort: ThreadSort): Long =
        if (sort == ThreadSort.newest) thread.timestamp else thread.latestTimestamp ?: thread.timestamp

    /**
     * The threads a filter shows, newest first. "My" is the threads you started or wrote in (the core's
     * `participated`), and the order is by the latest reply, falling back to the root's own time,
     * unless newest-first puts the root's own time first.
     */
    fun visible(threads: List<ThreadInfo>, filter: ThreadFilter, sort: ThreadSort = ThreadSort.activity): List<ThreadInfo> =
        threads
            .filter { filter == ThreadFilter.all || it.participated }
            .sortedByDescending { timeOf(it, sort) }

    /**
     * Pages loaded in the background for newest-first. Pages come in activity order, so the newest
     * root can sit on any of them; ten pages (300 threads) is the most the sheet waits for.
     */
    const val NEWEST_PAGE_CAP = 10

    /**
     * Whether the sheet should fetch the next page by itself: newest-first needs every root (up to the
     * cap) before its top row is true, and an empty list with more pages behind it is not yet "no
     * threads". [pages] counts the pages loaded so far, so zero means the first one is still coming.
     */
    fun wantsMorePages(sort: ThreadSort, next: String?, pages: Int, failed: Boolean, count: Int): Boolean =
        next != null && !failed && pages in 1 until NEWEST_PAGE_CAP && (sort == ThreadSort.newest || count == 0)

    /** Whether the Inbox asks the server for the threads you took part in, rather than every thread to narrow itself */
    fun asksForMine(filter: ThreadFilter): Boolean = filter == ThreadFilter.my

    /** The [limit] newest rows across rooms. Rows come narrowed by the filter already, so the cap can't hide any of them */
    fun <T> newest(rows: List<T>, limit: Int, time: (T) -> Long): List<T> = rows.sortedByDescending(time).take(limit)
}
