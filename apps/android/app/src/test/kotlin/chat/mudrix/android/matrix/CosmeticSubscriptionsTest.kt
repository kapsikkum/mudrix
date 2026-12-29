package chat.mudrix.android.matrix

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CosmeticSubscriptionsTest {
    private val types = CosmeticPacks.SUBSCRIPTION_TYPES

    private fun json(text: String) = Json.parseToJsonElement(text) as JsonObject

    private fun subscribe(roomId: String, key: String) = { rooms: Map<String, Map<String, JsonElement>> ->
        CosmeticPacks.withSubscription(rooms, roomId, key, true)
    }

    private class Server(val events: MutableMap<String, JsonElement?>, val failing: Set<String> = emptySet()) {
        val writes = mutableListOf<Pair<String, JsonObject>>()

        suspend fun read(type: String): JsonElement? {
            if (type in failing) throw IllegalStateException("server down")
            return events[type]
        }

        suspend fun write(type: String, content: JsonObject) {
            writes += type to content
            events[type] = content
        }
    }

    private fun update(server: Server, change: (Map<String, Map<String, JsonElement>>) -> Map<String, Map<String, JsonElement>>) =
        runBlocking { CosmeticPacks.readChangeWriteSubscriptions(types, server::read, server::write, change) }

    @Test
    fun aFailedReadOfEitherEventWritesNothing() {
        for (failing in types) {
            val server = Server(
                mutableMapOf(
                    types[0] to json("""{"rooms":{"!a:x":{"one":{}}}}"""),
                    types[1] to json("""{"rooms":{"!a:x":{"one":{}}}}"""),
                ),
                setOf(failing),
            )
            assertThrows(IllegalStateException::class.java) { update(server, subscribe("!b:x", "two")) }
            assertTrue(server.writes.isEmpty())
        }
    }

    @Test
    fun anEventThatIsNotAnObjectIsNeverOverwritten() {
        val server = Server(mutableMapOf(types[0] to json("""{"rooms":{}}"""), types[1] to kotlinx.serialization.json.JsonArray(emptyList())))
        assertThrows(IllegalStateException::class.java) { update(server, subscribe("!b:x", "two")) }
        assertTrue(server.writes.isEmpty())
    }

    @Test
    fun noEventYetIsAnEmptyList() {
        for (missing in listOf(null, JsonNull)) {
            val server = Server(mutableMapOf(types[0] to missing, types[1] to missing))
            val rooms = update(server, subscribe("!a:x", "one"))
            assertEquals(listOf("!a:x"), rooms.keys.toList())
            assertEquals(types.toSet(), server.writes.map { it.first }.toSet())
            for ((_, content) in server.writes) assertEquals(setOf("rooms"), content.keys)
        }
    }

    @Test
    fun theChangeIsAppliedToTheMergeOfBothEventsAndKeepsOtherFields() {
        val server = Server(
            mutableMapOf(
                types[0] to json("""{"rooms":{"!a:x":{"one":{"note":1}}},"org.example.extra":{"deep":[1]}}"""),
                types[1] to json("""{"rooms":{"!b:x":{"two":{}}}}"""),
            ),
        )
        update(server, subscribe("!c:x", "three"))
        val first = server.events[types[0]]!!.jsonObject
        val second = server.events[types[1]]!!.jsonObject
        assertEquals(json("""{"deep":[1]}"""), first["org.example.extra"])
        assertEquals(first["rooms"], second["rooms"])
        assertEquals(listOf("!a:x", "!b:x", "!c:x"), first["rooms"]!!.jsonObject.keys.toList())
        assertEquals(json("""{"note":1}"""), first["rooms"]!!.jsonObject["!a:x"]!!.jsonObject["one"])
    }

    @Test
    fun anEventThatDoesNotChangeIsNotWritten() {
        val same = json("""{"rooms":{"!a:x":{"one":{}}}}""")
        val server = Server(mutableMapOf(types[0] to same, types[1] to same))
        update(server, subscribe("!a:x", "one"))
        assertTrue(server.writes.isEmpty())
    }

    @Test
    fun unsubscribingTheLastPackDropsTheRoom() {
        val same = json("""{"rooms":{"!a:x":{"one":{}}}}""")
        val server = Server(mutableMapOf(types[0] to same, types[1] to same))
        val rooms = update(server) { CosmeticPacks.withSubscription(it, "!a:x", "one", false) }
        assertTrue(rooms.isEmpty())
        assertEquals(2, server.writes.size)
    }

    @Test
    fun cosmeticImagesAreToldFromEmojiByUsageThenByThePacksUsage() {
        val pack = json("""{"pack":{"usage":["emoticon","sticker"]},"images":{}}""")
        assertFalse(CosmeticPacks.isCosmeticImage(pack, json("""{"url":"mxc://x/a"}""")))
        assertFalse(CosmeticPacks.isCosmeticImage(pack, json("""{"url":"mxc://x/a","usage":["sticker"]}""")))
        for (usage in listOf("profile_decoration", "avatar_decoration", "avatar_frame", "profile_effect", "nameplate", "profile_frame")) {
            assertTrue(usage, CosmeticPacks.isCosmeticImage(pack, json("""{"url":"mxc://x/a","usage":["$usage"]}""")))
        }
        val cosmeticPack = json("""{"pack":{"usage":["nameplate"]}}""")
        assertTrue(CosmeticPacks.isCosmeticImage(cosmeticPack, json("""{"url":"mxc://x/a"}""")))
        assertFalse(CosmeticPacks.isCosmeticImage(cosmeticPack, json("""{"url":"mxc://x/a","usage":["emoticon"]}""")))
    }

    @Test
    fun withoutAPackOrUsageAnImageIsAnEmoji() {
        assertFalse(CosmeticPacks.isCosmeticImage(null, json("""{"url":"mxc://x/a"}""")))
        assertFalse(CosmeticPacks.isCosmeticImage(json("""{"pack":{}}"""), json("""{"url":"mxc://x/a","usage":[]}""")))
    }
}
