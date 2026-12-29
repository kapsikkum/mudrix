package chat.mudrix.android.matrix

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Reads the cosmetic packs a room, a subscription or the account's own uploads hold, and keeps them for a while */
object CosmeticPackStore {
    private const val TTL_MS = 5 * 60_000L

    private class Entry(val at: Long, val packs: List<CosmeticPacks.Pack>)

    private val roomPacks = HashMap<String, Entry>()
    private val introByUrl = HashMap<String, String>()
    private val personalLock = Mutex()
    private val subscriptionLock = Mutex()
    private var introAt = 0L

    /** Drops what has been read, after a pack was subscribed to or edited */
    fun forget() {
        roomPacks.clear()
        introByUrl.clear()
        introAt = 0L
    }

    /** The cosmetic packs in one room or space (its own, not the spaces' it belongs to) */
    suspend fun roomPacks(
        session: MatrixSession,
        roomId: String,
        onError: (Throwable) -> Unit = {},
    ): List<CosmeticPacks.Pack> {
        roomPacks[roomId]?.takeIf { System.currentTimeMillis() - it.at < TTL_MS }?.let { return it.packs }
        val client = session.client ?: return emptyList()
        var failed = false
        val events = runCatching { client.stateEventsOfTypes(roomId, CosmeticPacks.ROOM_PACK_TYPES) }
            .onFailure { failed = true; onError(it) }
            .getOrDefault(emptyList())
        val packs = CosmeticPacks.parsePacks(roomId, CosmeticPacks.groupByStateKey(events))
        // A read that failed is not kept: the next look asks the server again instead of showing
        // "no packs" for the next five minutes.
        if (!failed) roomPacks[roomId] = Entry(System.currentTimeMillis(), packs)
        return packs
    }

    /** The account's own pack of uploaded decorations, effects and so on */
    suspend fun personal(session: MatrixSession): CosmeticPacks.Pack? {
        val content = session.accountDataJSON(CosmeticPacks.USER_PACK) ?: return null
        return CosmeticPacks.parsePack(null, "personal", listOf(content))
    }

    /** The subscription list, both event types read as one */
    suspend fun subscriptions(session: MatrixSession): Map<String, Map<String, JsonElement>> =
        CosmeticPacks.mergeSubscriptions(CosmeticPacks.SUBSCRIPTION_TYPES.map { session.accountDataJSON(it) })

    /** The packs this account is subscribed to, in subscription order */
    suspend fun subscribed(session: MatrixSession): List<CosmeticPacks.Pack> {
        val rooms = subscriptions(session)
        if (rooms.isEmpty()) return emptyList()
        val results = coroutineScope {
            rooms.entries.map { (roomId, keys) ->
                async {
                    var failed = 0
                    val found = roomPacks(session, roomId) { failed += 1 }
                        .filter { pack -> keys.containsKey(pack.stateKey) }
                    found to failed
                }
            }.awaitAll()
        }
        // Every subscribed room failed: a network or server problem, not "you have no packs".
        if (results.all { it.second > 0 }) error("could not read the rooms of your packs")
        return results.flatMap { it.first }
    }

    /** Every cosmetic pack in a joined room or space, for the picker */
    suspend fun discoverable(session: MatrixSession): List<CosmeticPacks.Pack> {
        val roomList = session.roomList ?: return emptyList()
        val ids = (roomList.joinedRooms.map { it.id } + roomList.spaces.map { it.id }).distinct()
        if (ids.isEmpty()) return emptyList()
        val results = coroutineScope {
            ids.map { id ->
                async {
                    var failed = 0
                    roomPacks(session, id) { failed += 1 } to failed
                }
            }.awaitAll()
        }
        if (results.all { it.second > 0 }) error("could not read the rooms of your packs")
        return results.flatMap { it.first }.sortedBy { it.displayName.lowercase() }
    }

    /**
     * Changes the subscription list. Both events are read from the server first and written back with the change, one
     * change at a time; a read that fails writes nothing.
     */
    suspend fun updateSubscriptions(
        session: MatrixSession,
        change: (Map<String, Map<String, JsonElement>>) -> Map<String, Map<String, JsonElement>>,
    ): Map<String, Map<String, JsonElement>> = subscriptionLock.withLock {
        val client = session.client ?: error("not signed in")
        try {
            CosmeticPacks.readChangeWriteSubscriptions(
                types = CosmeticPacks.SUBSCRIPTION_TYPES,
                read = { client.accountData(it) },
                write = { type, content -> client.setAccountData(type, content) },
                change = change,
            )
        } finally {
            // The just-picked packs are read again at once instead of after the cache expires.
            forget()
        }
    }

    /** What a new upload got: the `mxc://` URL for the profile field, its shortcode in the pack and the name it shows */
    class Uploaded(val url: String, val shortcode: String, val body: String, val content: JsonObject)

    /**
     * Uploads a file as a custom cosmetic of [kind]: the original bytes go to the media repo, and the personal pack
     * (`im.ponies.user_emotes`, the one the web uploads to) gets an entry with that kind's usage.
     * [fileName] names the upload. Nothing is written when the pack cannot be read.
     */
    suspend fun uploadPersonal(
        session: MatrixSession,
        kind: CosmeticKind,
        bytes: ByteArray,
        mimetype: String,
        fileName: String,
        numbered: Boolean = false,
    ): Uploaded {
        val client = session.client ?: error("not signed in")
        val url = client.uploadMedia(bytes, mimetype)
        var shortcode = ""
        var body = ""
        val content = updatePersonal(session) { existing ->
            val added = CosmeticUploads.withUpload(existing, kind, url, mimetype, bytes.size.toLong(), fileName, numbered)
            shortcode = added.shortcode
            body = added.body
            added.content
        }
        return Uploaded(url, shortcode, body, content)
    }

    /** Changes the name an upload is shown under; returns the pack as it is now */
    suspend fun renamePersonal(session: MatrixSession, shortcode: String, body: String): JsonObject =
        updatePersonal(session) { CosmeticUploads.renamed(it, shortcode, body) }

    /** Removes one upload from the personal pack; returns the pack as it is now */
    suspend fun deletePersonal(session: MatrixSession, shortcode: String): JsonObject =
        updatePersonal(session) { CosmeticUploads.without(it, shortcode) }

    /**
     * Reads the personal pack from the server, changes it and writes it back. One change runs at a time, and a read
     * that fails throws before anything is written. The emoji and sticker settings go through here too.
     */
    suspend fun updatePersonal(session: MatrixSession, change: (JsonObject?) -> JsonObject): JsonObject =
        personalLock.withLock {
            val client = session.client ?: error("not signed in")
            try {
                CosmeticUploads.readChangeWrite(
                    read = { client.accountData(CosmeticPacks.USER_PACK) },
                    write = { client.setAccountData(CosmeticPacks.USER_PACK, it) },
                    change = change,
                )
            } finally {
                forget()
            }
        }

    /** The personal pack as the server has it (null when there is none); a failed read throws */
    suspend fun readPersonal(session: MatrixSession): JsonObject? {
        val client = session.client ?: error("not signed in")
        return CosmeticUploads.existingOf(client.accountData(CosmeticPacks.USER_PACK))
    }

    /** The account's own uploaded cosmetics, of every kind; a failed read throws instead of looking like none */
    suspend fun uploads(session: MatrixSession): List<CosmeticPacks.Item> =
        CosmeticUploads.itemsOf(readPersonal(session))

    /** The one-shot image a pack effect opens with, looked up among the packs this account can see */
    suspend fun effectIntro(session: MatrixSession, mxc: String): String? {
        rebuildIntroIndex(session)
        return introByUrl[mxc]
    }

    private suspend fun rebuildIntroIndex(session: MatrixSession) {
        if (System.currentTimeMillis() - introAt < TTL_MS) return
        val subscribedPacks = runCatching { subscribed(session) }.getOrDefault(emptyList())
        val packs = listOfNotNull(personal(session)) + subscribedPacks
        introByUrl.clear()
        for (pack in packs) for (item in pack.items) item.intro?.let { introByUrl.putIfAbsent(item.url, it) }
        introAt = System.currentTimeMillis()
    }
}
