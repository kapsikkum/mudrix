package chat.mudrix.android.ui.search

import chat.mudrix.core.MessageSearch
import chat.mudrix.core.SearchHit
import chat.mudrix.core.SearchReach
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageSearchTest {
    private val whole = SearchReach(partialRooms = 0, undecryptable = 0, serverFailed = false)

    private fun search(vararg ids: String, reach: SearchReach? = null) = MessageSearch(
        ids.map { SearchHit(roomId = "!r:x", eventId = it, sender = "@ann:x", body = it, timestamp = 1) },
        more = false,
        reach = reach,
    )

    private fun marked(text: String, query: String) = matchesOf(text, query).map { text.substring(it.first, it.last + 1) }

    private fun notes(reach: SearchReach) = reachNotes(reach, { "day $it" }, { key, args -> key + args.joinToString("", "(", ")") }, { key, count -> "$key $count" })

    @Test
    fun `a phrase is marked as one match, without regard to case and accents`() {
        assertEquals(listOf("Café au", "cafe AU"), marked("Café au lait, cafe AU soir", "cafe au"))
    }

    @Test
    fun `words apart from each other are marked one by one`() {
        assertEquals(listOf("tea", "green"), marked("tea that is green", "green  tea"))
        assertEquals(emptyList<String>(), marked("anything", " "))
    }

    @Test
    fun `every word is needed, in any order`() {
        assertTrue(hasEveryWord("Tea that is GREEN", "green tea"))
        assertFalse(hasEveryWord("Tea that is black", "green tea"))
    }

    @Test
    fun `a long message is cut around its first match, also when the words are apart`() {
        val body = "x".repeat(200) + " tea " + "y".repeat(100) + " green"
        val snippet = body.snippet("green tea", radius = 10)
        assertEquals("…" + "x".repeat(9) + " tea " + "y".repeat(9) + "…", snippet)
        assertEquals("short", "short".snippet("none"))
    }

    @Test
    fun `loading more keeps the list until the longer one is complete`() {
        val first = MessageResults().then("tea", 50, search("a", "b", reach = whole))
        assertFalse(first.isSearching("tea", 50))
        assertTrue(first.isSearching("tea", 100))
        val partial = first.then("tea", 100, search("a"))
        assertEquals(first, partial)
        val longer = partial.then("tea", 100, search("a", "b", "c", reach = whole))
        assertEquals(3, longer.found.hits.size)
        assertFalse(longer.isSearching("tea", 100))
    }

    @Test
    fun `another word shows its results as they come in`() {
        val tea = MessageResults().then("tea", 50, search("a", "b", reach = whole))
        val green = tea.then("green", 50, search("c"))
        assertEquals(listOf("c"), green.found.hits.map { it.eventId })
        assertTrue(green.isSearching("green", 50))
    }

    @Test
    fun `a search that covered everything says nothing`() {
        assertEquals(emptyList<String>(), notes(whole))
    }

    @Test
    fun `a search says what it could not look at`() {
        assertEquals(
            listOf("search.reach.serverFailed()", "search.reach.since(day 5) search.reach.inRoom()", "search.reach.undecryptable 2"),
            notes(SearchReach(partialRooms = 1, since = 5, undecryptable = 2, serverFailed = true)),
        )
        assertEquals(
            listOf("search.reach.unknown() search.reach.inRoom()"),
            notes(SearchReach(partialRooms = 3, undecryptable = 0, serverFailed = false)),
        )
    }

    @Test
    fun `a hit is named after its persona, then its sender`() {
        val hit = search("a").hits.single()
        assertEquals("ann", hit.displaySender)
        assertEquals("Ann", hit.copy(senderName = "Ann").displaySender)
    }
}
