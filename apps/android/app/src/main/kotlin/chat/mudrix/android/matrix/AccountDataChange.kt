package chat.mudrix.android.matrix

import chat.mudrix.core.MudrixClient
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Changes of account data documents that are kept as one whole list (saved messages, reminders, GIF favourites,
 * private notes). A change reads the document from the server, edits its own entry and writes it back, one change at
 * a time per document. A read that fails throws before anything is written, so a short server problem can't turn the
 * list into an empty one.
 */
object AccountDataChange {
    private val locks = HashMap<String, Mutex>()

    private fun lockOf(type: String): Mutex = synchronized(locks) { locks.getOrPut(type) { Mutex() } }

    /** The content of the first of [types] the server has; an older name is read only when the newer one does not exist */
    suspend fun first(types: List<String>, read: suspend (String) -> JsonElement?): JsonElement? {
        for (type in types) read(type)?.let { return it }
        return null
    }

    /**
     * Reads, lets [edit] change the content (it returns the new content, or null when there is nothing to write) and
     * writes it under the first of [types]. Returns whether it wrote.
     */
    suspend fun change(
        types: List<String>,
        read: suspend (String) -> JsonElement?,
        write: suspend (String, JsonObject) -> Unit,
        edit: (JsonElement?) -> JsonObject?,
    ): Boolean = lockOf(types.first()).withLock {
        val next = edit(first(types, read)) ?: return@withLock false
        write(types.first(), next)
        true
    }
}

/** [AccountDataChange.change] on this client's account data */
suspend fun MudrixClient.changeAccountData(types: List<String>, change: (JsonElement?) -> JsonObject?): Boolean =
    AccountDataChange.change(types, { accountData(it) }, { type, content -> setAccountData(type, content) }, change)

/** What the server has under the first of [types] that exists; a failed read throws */
suspend fun MudrixClient.firstAccountData(types: List<String>): JsonElement? =
    AccountDataChange.first(types) { accountData(it) }
