package chat.mudrix.android.matrix

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import chat.mudrix.core.Subscription
import chat.mudrix.core.MudrixClient

/**
 * Recently used emoji, kept in the `m.recent_emoji` account data like the web, so they're the
 * same on every device. The picker offers the most used first, and the quick reactions use the same ranking.
 */
class RecentEmoji private constructor() {
    /**
     * Element X writes entries with only `emoji` and a use count; the web adds a label and the
     * image of custom emoji. Either is read, and both fields are written.
     */
    @Serializable
    data class Entry(
        val emoji: String,
        val label: String? = null,
        val url: String? = null,
        val total: Long? = null,
    )

    private class Use(val emoji: String, val label: String, val url: String?)

    /** The stored entries, the latest use first */
    var entries by mutableStateOf<List<Entry>>(emptyList())
        private set

    /** The frequently used emoji, the most used first */
    val frequent: List<Entry>
        get() = RecentEmojiRanking.ranked(entries)

    private val scope = MainScope()
    private var client: MudrixClient? = null
    private val subscriptions = mutableListOf<Subscription>()
    private var saveJob: Job? = null
    /** Set while a pick is waiting to be written, so an older copy from the server doesn't undo it */
    private var unsaved = false
    /** Picks not written yet, oldest first; they are applied to the server's lists when written */
    private val pending = mutableListOf<Use>()
    private val saveLock = Mutex()
    /** Set when the Element list is behind the one just written */
    private var legacyOwed = false
    /** What the server last had under each key; the two are merged the way the web reads them */
    private var stored = emptyList<Entry>()
    private var legacy = emptyList<Entry>()

    val quickReactions: List<String>
        get() = (frequent.filter { it.url == null }.map { it.emoji } + DEFAULT_REACTIONS).distinct().take(QUICK_COUNT)

    fun start(client: MudrixClient) {
        this.client = client
        subscriptions += client.watchAccountData(EVENT_TYPE) { content -> scope.launch { applyStored(content) } }
        subscriptions += client.watchAccountData(LEGACY_EVENT_TYPE) { content -> scope.launch { applyLegacy(content) } }
        scope.launch {
            applyStored(runCatching { client.accountData(EVENT_TYPE) }.getOrNull())
            applyLegacy(runCatching { client.accountData(LEGACY_EVENT_TYPE) }.getOrNull())
        }
    }

    fun stop() {
        subscriptions.forEach { it.cancel() }
        subscriptions.clear()
        saveJob?.cancel()
        pending.clear()
        legacyOwed = false
        unsaved = false
        client = null
        stored = emptyList()
        legacy = emptyList()
        entries = emptyList()
    }

    fun use(emoji: String, label: String, url: String? = null) {
        entries = RecentEmojiRanking.use(entries, emoji, label, url)
        pending += Use(emoji, label, url)
        unsaved = true
        // Several picks in a row become one account data write
        saveJob?.cancel()
        saveJob = scope.launch {
            delay(1000)
            var retry = SAVE_RETRY_MIN
            while (true) {
                val client = client ?: return@launch
                if (runCatching { save(client) }.isSuccess) return@launch
                // The picks stay pending (not overwritten by the server's copy) and the write is tried again
                delay(retry)
                retry = (retry * 2).coerceAtMost(SAVE_RETRY_MAX)
            }
        }
    }

    /**
     * Applies the picks that are not saved yet to the lists the server has now and writes them. A read that fails
     * throws before anything is written, so a short server problem can't replace the lists with only the new picks.
     */
    private suspend fun save(client: MudrixClient) = saveLock.withLock {
        withContext(NonCancellable) {
            val uses = pending.toList()
            if (uses.isNotEmpty()) {
                val server = RecentEmojiRanking.merge(
                    decodeStored(client.accountData(EVENT_TYPE)),
                    decodeLegacy(client.accountData(LEGACY_EVENT_TYPE)),
                )
                val list = uses.fold(server) { acc, use -> RecentEmojiRanking.use(acc, use.emoji, use.label, use.url) }
                client.setAccountData(EVENT_TYPE, JsonObject(mapOf("recent_emoji" to json.encodeToJsonElement(list))))
                // Signing out meanwhile emptied the lists
                if (this@RecentEmoji.client !== client) return@withContext
                stored = list
                repeat(uses.size) { pending.removeAt(0) }
                legacyOwed = true
            }
            if (legacyOwed) {
                val legacyList = stored.filter { it.url == null }
                val legacyContent = JsonObject(
                    mapOf(
                        "recent_emoji" to JsonArray(
                            legacyList.map { JsonArray(listOf(JsonPrimitive(it.emoji), JsonPrimitive(RecentEmojiRanking.count(it)))) }
                        )
                    )
                )
                client.setAccountData(LEGACY_EVENT_TYPE, legacyContent)
                if (this@RecentEmoji.client !== client) return@withContext
                legacy = legacyList.map { Entry(it.emoji, total = RecentEmojiRanking.count(it)) }
                legacyOwed = false
            }
            unsaved = pending.isNotEmpty()
            refresh()
        }
    }

    private fun decodeStored(content: JsonElement?): List<Entry> = recentList(content).mapNotNull { item ->
        runCatching { json.decodeFromJsonElement(Entry.serializer(), item) }.getOrNull()
    }.filter { it.emoji.isNotEmpty() }

    private fun decodeLegacy(content: JsonElement?): List<Entry> = recentList(content).mapNotNull { parseLegacy(it) }

    private fun applyStored(content: JsonElement?) {
        stored = decodeStored(content)
        refresh()
    }

    private fun applyLegacy(content: JsonElement?) {
        legacy = decodeLegacy(content)
        refresh()
    }

    private fun refresh() {
        if (!unsaved) entries = RecentEmojiRanking.merge(stored, legacy)
    }

    /** Element's older `[emoji, count]` pairs */
    private fun parseLegacy(item: JsonElement): Entry? {
        val pair = item as? JsonArray ?: return null
        val emoji = (pair.getOrNull(0) as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (emoji.isNullOrEmpty()) return null
        return Entry(emoji, total = (pair.getOrNull(1) as? JsonPrimitive)?.longOrNull)
    }

    private fun recentList(content: JsonElement?): List<JsonElement> =
        (runCatching { content?.jsonObject?.get("recent_emoji") as? JsonArray }.getOrNull()).orEmpty()

    companion object {
        val shared = RecentEmoji()

        private const val EVENT_TYPE = "m.recent_emoji"
        private const val LEGACY_EVENT_TYPE = "io.element.recent_emoji"
        private const val QUICK_COUNT = 6
        private const val SAVE_RETRY_MIN = 5_000L
        private const val SAVE_RETRY_MAX = 60_000L
        private val DEFAULT_REACTIONS = listOf("👍", "❤️", "😂", "😮", "😢", "🎉")
        private val json = Json {
            ignoreUnknownKeys = true
            explicitNulls = false
        }
    }
}
