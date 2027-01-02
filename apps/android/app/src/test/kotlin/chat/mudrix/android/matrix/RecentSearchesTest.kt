package chat.mudrix.android.matrix

import org.junit.Assert.assertEquals
import org.junit.Test

class RecentSearchesTest {
    @Test
    fun `the newest search comes first, without its spaces`() {
        assertEquals(listOf("tea", "milk"), withRecentSearch(listOf("milk"), " tea "))
    }

    @Test
    fun `searching again moves a search to the top instead of listing it twice`() {
        assertEquals(listOf("Tea", "milk"), withRecentSearch(listOf("milk", "tea"), "Tea"))
    }

    @Test
    fun `a single character isn't kept`() {
        assertEquals(listOf("milk"), withRecentSearch(listOf("milk"), "t "))
    }

    @Test
    fun `only the last eight are kept`() {
        val terms = (1..10).fold(emptyList<String>()) { terms, i -> withRecentSearch(terms, "term $i") }
        assertEquals((10 downTo 3).map { "term $it" }, terms)
    }
}
