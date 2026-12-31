package chat.mudrix.android.matrix

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** A room's packs, each kept under the older and the final event name (MSC2545), as the web's `sendPackStateEvents` does */
object RoomPacks {
    private val saving = Mutex()

    private fun JsonObject.part(key: String) = this[key] as? JsonObject ?: JsonObject(emptyMap())

    /** One pack out of its state events: what an earlier one says wins, and a later one fills in what is missing */
    fun merge(contents: List<JsonObject>): JsonObject = contents.reduce { first, second ->
        val pack = JsonObject(second.part("pack") + first.part("pack"))
        val images = JsonObject(second.part("images") + first.part("images"))
        JsonObject(second + first + mapOf("pack" to pack, "images" to images))
    }

    /** The packs by state key; a deleted one has neither fields nor images left */
    fun parse(events: List<List<JsonElement>>): List<Pair<String, JsonObject>> =
        CosmeticPacks.groupByStateKey(events)
            .map { (key, contents) -> key to merge(contents) }
            .filter { (_, content) -> content.part("pack").isNotEmpty() || content.part("images").isNotEmpty() }

    /**
     * Writes [content] under every name that doesn't have it yet, so saving again after a failure sends only what is
     * missing. One save at a time, and leaving the screen doesn't stop it between the names.
     */
    suspend fun save(content: JsonObject, current: suspend (type: String) -> JsonElement?, send: suspend (type: String) -> Unit) = withContext(NonCancellable) {
        saving.withLock {
            for (type in CosmeticPacks.ROOM_PACK_TYPES) {
                if (current(type) != content) PackUpload.withRateLimitRetry { send(type) }
            }
        }
    }
}

suspend fun MatrixSession.roomPacks(roomId: String): List<Pair<String, JsonObject>> =
    RoomPacks.parse(runCatching { client?.stateEventsOfTypes(roomId, CosmeticPacks.ROOM_PACK_TYPES) }.getOrNull().orEmpty())

suspend fun MatrixSession.canEditRoomPacks(roomId: String): Boolean = CosmeticPacks.ROOM_PACK_TYPES.all { canSendState(it, roomId) }

/** Saves a pack, or empties it when [content] is empty */
suspend fun MatrixSession.saveRoomPack(roomId: String, key: String, content: JsonObject) = RoomPacks.save(
    content,
    current = { type -> runCatching { client?.stateEvent(roomId, type, key) }.getOrNull() },
    send = { type -> setStateEvent(type, key, content, roomId) },
)
