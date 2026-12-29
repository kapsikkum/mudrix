package chat.mudrix.android.matrix

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountDataChangeTest {
    private fun json(text: String) = Json.parseToJsonElement(text) as JsonObject

    private class Server(val events: MutableMap<String, JsonElement?>, var failReads: Int = 0, val slow: Boolean = false) {
        val log = mutableListOf<String>()

        suspend fun read(type: String): JsonElement? {
            log += "read $type"
            if (failReads > 0) {
                failReads -= 1
                throw IllegalStateException("server down")
            }
            if (slow) delay(20)
            return events[type]
        }

        suspend fun write(type: String, content: JsonObject) {
            log += "write $type"
            events[type] = content
        }
    }

    private fun change(server: Server, types: List<String>, edit: (JsonElement?) -> JsonObject?) =
        runBlocking { AccountDataChange.change(types, server::read, server::write, edit) }

    @Test
    fun aFailedReadWritesNothing() {
        val server = Server(mutableMapOf("a" to json("""{"items":[1,2]}""")), failReads = 1)
        assertThrows(IllegalStateException::class.java) { change(server, listOf("a")) { json("""{"items":[3]}""") } }
        assertEquals(listOf("read a"), server.log)
        assertEquals(json("""{"items":[1,2]}"""), server.events["a"])
    }

    @Test
    fun anOlderNameIsReadOnlyWhenTheServerHasNothingUnderTheFirst() {
        val server = Server(mutableMapOf("old" to json("""{"items":[1]}""")))
        var seen: JsonElement? = null
        assertTrue(change(server, listOf("new", "old")) { seen = it; json("""{"items":[1,2]}""") })
        assertEquals(json("""{"items":[1]}"""), seen)
        assertEquals(json("""{"items":[1,2]}"""), server.events["new"])

        val failing = Server(mutableMapOf("old" to json("""{"items":[1]}""")), failReads = 1)
        assertThrows(IllegalStateException::class.java) { change(failing, listOf("new", "old")) { json("{}") } }
        assertEquals(listOf("read new"), failing.log)
    }

    @Test
    fun aMissingDocumentIsHandedOverAsNothing() {
        val server = Server(mutableMapOf())
        var seen: JsonElement? = json("{}")
        change(server, listOf("a")) { seen = it; json("""{"items":[]}""") }
        assertNull(seen)
    }

    @Test
    fun nothingToWriteWritesNothing() {
        val server = Server(mutableMapOf("a" to json("""{"items":[]}""")))
        assertFalse(change(server, listOf("a")) { null })
        assertEquals(listOf("read a"), server.log)
    }

    @Test
    fun quickChangesRunOneAfterTheOtherAndNoneIsLost() {
        val server = Server(mutableMapOf(), slow = true)
        runBlocking {
            (1..3).map { n ->
                async {
                    AccountDataChange.change(listOf("a"), server::read, server::write) { content ->
                        val items = Reminders.parse(content) + Reminder("r$n", "!r:x", "\$e$n", n.toLong())
                        Reminders.toContent(items)
                    }
                }
            }.awaitAll()
        }
        assertEquals(listOf("r1", "r2", "r3"), Reminders.parse(server.events["a"]).map { it.id })
    }

    @Test
    fun aFailedChangeDoesNotBlockTheNextOne() {
        val server = Server(mutableMapOf("a" to json("""{"items":[]}""")), failReads = 1)
        assertThrows(IllegalStateException::class.java) { change(server, listOf("a")) { json("{}") } }
        assertTrue(change(server, listOf("a")) { json("""{"items":[1]}""") })
        assertEquals(json("""{"items":[1]}"""), server.events["a"])
    }
}
