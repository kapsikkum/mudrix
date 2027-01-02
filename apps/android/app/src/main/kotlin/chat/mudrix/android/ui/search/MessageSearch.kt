package chat.mudrix.android.ui.search

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import java.text.Normalizer
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import chat.mudrix.android.matrix.TimelineModel.Companion.localpart
import chat.mudrix.core.MessageSearch
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.SearchHit
import chat.mudrix.core.SearchReach

internal const val SEARCH_PAGE = 50L
private const val TYPING_PAUSE_MS = 400L

/** Folds case and accents one character at a time, so indices match the original text */
internal fun fold(text: String): String = buildString(text.length) {
    for (c in text) append(Normalizer.normalize(c.toString(), Normalizer.Form.NFD).first().lowercaseChar())
}

private val spaces = Regex("\\s+")

private fun words(query: String) = fold(query).split(spaces).filter { it.isNotEmpty() }

/** Whether the text has every word of `query`, in any order, also inside other words */
internal fun hasEveryWord(text: String, query: String): Boolean = fold(text).let { folded -> words(query).all { it in folded } }

/** Where `query` is in the text, or each of its words when they are apart */
internal fun matchesOf(text: String, query: String): List<IntRange> {
    val haystack = fold(text)
    fun all(needle: String) = generateSequence(haystack.indexOf(needle)) { haystack.indexOf(needle, it + needle.length) }
        .takeWhile { it >= 0 }
        .map { it until it + needle.length }
        .toList()
    val phrase = fold(query.trim())
    if (phrase.isEmpty()) return emptyList()
    return all(phrase).ifEmpty { words(query).flatMap(::all).sortedBy { it.first } }
}

/** The part of the text around the first match of `query` */
fun String.snippet(query: String, radius: Int = 60): String {
    val match = matchesOf(this, query).firstOrNull() ?: return take(radius * 2)
    val start = maxOf(0, match.first - radius)
    val end = minOf(length, match.last + 1 + radius)
    var piece = substring(start, end).replace("\n", " ")
    if (start > 0) piece = "…$piece"
    if (end < length) piece += "…"
    return piece
}

internal val SearchHit.displaySender: String get() = persona?.displayName ?: senderName ?: localpart(sender)

/** What a search for messages has found so far */
internal data class MessageResults(
    val term: String = "",
    val limit: Long = 0,
    val found: MessageSearch = MessageSearch(emptyList(), more = false),
) {
    /** Searching again for the same words keeps the list as it is until the new one is complete */
    fun then(term: String, limit: Long, found: MessageSearch): MessageResults =
        if (this.term == term && this.found.reach != null && found.reach == null) this else MessageResults(term, limit, found)

    fun isSearching(term: String, limit: Long) = this.term != term || this.limit != limit || found.reach == null
}

/** What a finished search could not look at; nothing if it covered everything */
internal fun reachNotes(
    reach: SearchReach,
    date: (Long) -> String,
    text: (key: String, args: Array<Any>) -> String,
    plural: (key: String, count: Int) -> String,
): List<String> = buildList {
    if (reach.serverFailed) add(text("search.reach.serverFailed", emptyArray()))
    if (reach.partialRooms > 0) {
        val older = reach.since?.let { text("search.reach.since", arrayOf(date(it))) } ?: text("search.reach.unknown", emptyArray())
        add(older + " " + text("search.reach.inRoom", emptyArray()))
    }
    if (reach.undecryptable > 0) add(plural("search.reach.undecryptable", reach.undecryptable.toInt()))
}

/**
 * Searches the messages on this device, encrypted rooms included, and the server's for unencrypted rooms; in every
 * room without [roomId]. An empty [term] finds nothing. A new term, limit or [pass] stops the search that is running.
 */
@Composable
internal fun rememberMessageSearch(client: MudrixClient?, term: String, roomId: String? = null, limit: Long = SEARCH_PAGE, pass: Any? = null): MessageResults {
    var results by remember(client, roomId) { mutableStateOf(MessageResults()) }
    LaunchedEffect(client, term, roomId, limit, pass) {
        if (client == null || term.isEmpty()) {
            results = MessageResults()
            return@LaunchedEffect
        }
        if (results.term != term) delay(TYPING_PAUSE_MS)
        var current = true
        val search = client.watchMessageSearch(term, roomId, limit) { found ->
            if (current) results = results.then(term, limit, found)
        }
        try {
            awaitCancellation()
        } finally {
            current = false
            search.cancel()
        }
    }
    return if (results.term == term) results else MessageResults()
}
