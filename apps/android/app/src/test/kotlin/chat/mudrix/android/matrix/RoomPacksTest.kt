package chat.mudrix.android.matrix

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class RoomPacksTest {
    private val older = "im.ponies.room_emotes"
    private val final = "m.room.image_pack"

    private fun json(text: String) = Json.parseToJsonElement(text) as JsonObject
    private fun event(type: String, key: String, content: String) = listOf(JsonPrimitive(type), JsonPrimitive(key), json(content))

    @Test
    fun aPackUnderBothNamesIsOnePack() {
        val packs = RoomPacks.parse(
            listOf(
                event(final, "a", """{"pack":{"display_name":"Final","attribution":"me"},"images":{"cat":{"url":"mxc://s/old"},"dog":{"url":"mxc://s/dog"}}}"""),
                event(older, "a", """{"pack":{"display_name":"Older"},"images":{"cat":{"url":"mxc://s/cat"}}}"""),
                event(final, "b", """{"images":{"fox":{"url":"mxc://s/fox"}}}"""),
            ),
        ).toMap()
        assertEquals(setOf("a", "b"), packs.keys)
        assertEquals(
            json("""{"pack":{"display_name":"Older","attribution":"me"},"images":{"cat":{"url":"mxc://s/cat"},"dog":{"url":"mxc://s/dog"}}}"""),
            packs["a"],
        )
    }

    @Test
    fun aDeletedPackIsNotListed() {
        assertEquals(emptyList<Any>(), RoomPacks.parse(listOf(event(older, "a", "{}"), event(final, "a", """{"images":{}}"""))))
    }

    private fun save(server: MutableMap<String, JsonElement>, content: JsonObject, refuse: String? = null): List<String> {
        val sent = mutableListOf<String>()
        runBlocking {
            RoomPacks.save(content, current = { server[it] }, send = {
                if (it == refuse) error("M_FORBIDDEN")
                sent += it
                server[it] = content
            })
        }
        return sent
    }

    @Test
    fun bothNamesGetThePackAndTheDeletion() {
        val server = mutableMapOf<String, JsonElement>()
        val content = json("""{"images":{"cat":{"url":"mxc://s/cat"}}}""")
        assertEquals(listOf(older, final), save(server, content))
        assertEquals(emptyList<String>(), save(server, content))
        assertEquals(listOf(older, final), save(server, JsonObject(emptyMap())))
    }

    @Test
    fun savingAgainSendsOnlyTheNameThatFailed() {
        val server = mutableMapOf<String, JsonElement>()
        val content = json("""{"images":{}}""")
        assertThrows(IllegalStateException::class.java) { save(server, content, refuse = final) }
        assertEquals(listOf(final), save(server, content))
    }

    @Test
    fun leavingTheScreenDoesNotStopBetweenTheNames() = runBlocking {
        val sent = mutableListOf<String>()
        val save = launch(start = CoroutineStart.UNDISPATCHED) {
            RoomPacks.save(json("{}"), current = { null }, send = {
                yield()
                sent += it
            })
        }
        save.cancelAndJoin()
        assertEquals(listOf(older, final), sent)
    }
}
