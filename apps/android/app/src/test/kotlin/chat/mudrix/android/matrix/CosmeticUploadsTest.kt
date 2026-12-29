package chat.mudrix.android.matrix

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CosmeticUploadsTest {
    private fun json(text: String) = Json.parseToJsonElement(text) as JsonObject

    private fun bytes(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }

    private fun png(size: Int = 16) = ByteArray(size).also { bytes(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A).copyInto(it) }

    private val personalPack = """
        {"pack":{"display_name":"Mine","usage":["emoticon","sticker"],"attribution":"me"},
         "images":{
           "smile":{"url":"mxc://example.org/smile","body":"smile","info":{"mimetype":"image/png","w":32},"x.extra":{"keep":[1,2]}},
           "halo":{"url":"mxc://example.org/halo","usage":["profile_decoration"],"body":"Halo","mimetype":"image/png"}},
         "org.example.unknown":{"deep":{"deeper":true}}}
    """

    private fun serverRound(read: JsonElement?, change: (JsonObject?) -> JsonObject): Pair<JsonObject, List<JsonObject>> {
        val writes = mutableListOf<JsonObject>()
        val result = runBlocking {
            CosmeticUploads.readChangeWrite({ read }, { writes += it }, change)
        }
        return result to writes
    }

    private fun upload(existing: JsonObject?, name: String = "Sunset.png", kind: CosmeticKind = CosmeticKind.nameplate) =
        CosmeticUploads.withUpload(existing, kind, "mxc://example.org/new", "image/png", 1234L, name)

    @Test
    fun aFailedReadWritesNothing() {
        val writes = mutableListOf<JsonObject>()
        val failure = assertThrows(IllegalStateException::class.java) {
            runBlocking {
                CosmeticUploads.readChangeWrite(
                    read = { throw IllegalStateException("server down") },
                    write = { writes += it },
                    change = { upload(it).content },
                )
            }
        }
        assertEquals("server down", failure.message)
        assertTrue(writes.isEmpty())
    }

    @Test
    fun aPackThatIsNotAnObjectIsNeverOverwritten() {
        val writes = mutableListOf<JsonObject>()
        assertThrows(IllegalStateException::class.java) {
            runBlocking {
                CosmeticUploads.readChangeWrite({ JsonArray(emptyList()) }, { writes += it }, { upload(it).content })
            }
        }
        assertTrue(writes.isEmpty())
    }

    @Test
    fun imagesThatAreNotAnObjectAreNeverOverwritten() {
        val broken = json("""{"images":[1,2]}""")
        assertThrows(IllegalStateException::class.java) { upload(broken) }
        assertThrows(IllegalStateException::class.java) { CosmeticUploads.without(broken, "a") }
    }

    @Test
    fun noEventYetIsAnEmptyPackWithItsHeaderCreated() {
        for (missing in listOf(null, JsonNull)) {
            val (result, writes) = serverRound(missing) { upload(it).content }
            assertEquals(listOf(result), writes)
            val pack = result["pack"]!!.jsonObject
            assertEquals("personal", pack["display_name"]!!.jsonPrimitive.content)
            assertEquals(listOf("emoticon", "sticker"), pack["usage"]!!.jsonArray.map { it.jsonPrimitive.content })
            assertEquals(listOf("sunset"), result["images"]!!.jsonObject.keys.toList())
        }
    }

    @Test
    fun theUploadCarriesItsFieldsInsideTheImageNotAtTheTop() {
        val result = upload(null).content
        assertEquals(setOf("pack", "images"), result.keys)
        val image = result["images"]!!.jsonObject["sunset"]!!.jsonObject
        assertEquals("mxc://example.org/new", image["url"]!!.jsonPrimitive.content)
        assertEquals(listOf("nameplate"), image["usage"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals("Sunset", image["body"]!!.jsonPrimitive.content)
        assertEquals("image/png", image["mimetype"]!!.jsonPrimitive.content)
        assertEquals(1234L, image["info"]!!.jsonObject["size"]!!.jsonPrimitive.content.toLong())
    }

    @Test
    fun eachKindIsWrittenWithItsOwnUsage() {
        val usage = CosmeticPacks.KINDS.associateWith { kind ->
            upload(null, kind = kind).content["images"]!!.jsonObject["sunset"]!!.jsonObject["usage"]!!.jsonArray.map { it.jsonPrimitive.content }
        }
        assertEquals(listOf("profile_decoration"), usage[CosmeticKind.decoration])
        assertEquals(listOf("profile_effect"), usage[CosmeticKind.effect])
        assertEquals(listOf("nameplate"), usage[CosmeticKind.nameplate])
        assertEquals(listOf("profile_frame"), usage[CosmeticKind.profile_frame])
    }

    @Test
    fun anUploadIsReadBackAsItsKind() {
        for (kind in CosmeticPacks.KINDS) {
            val content = upload(json(personalPack), kind = kind).content
            val items = CosmeticPacks.parsePack(null, "personal", listOf(content))!!.items
            assertEquals(kind, items.single { it.shortcode == "sunset" }.kind)
            assertEquals("Sunset", items.single { it.shortcode == "sunset" }.name)
        }
    }

    @Test
    fun otherImagesAndUnknownFieldsStayExactlyAsTheyWere() {
        val existing = json(personalPack)
        val (result, writes) = serverRound(existing) { upload(it).content }
        assertEquals(1, writes.size)
        assertEquals(existing["pack"], result["pack"])
        assertEquals(existing["org.example.unknown"], result["org.example.unknown"])
        val images = result["images"]!!.jsonObject
        assertEquals(existing["images"]!!.jsonObject["smile"], images["smile"])
        assertEquals(existing["images"]!!.jsonObject["halo"], images["halo"])
        assertEquals(listOf("smile", "halo", "sunset"), images.keys.toList())
        assertEquals(setOf("pack", "images", "org.example.unknown"), result.keys)
    }

    @Test
    fun anExistingPackWithoutADisplayNameIsLeftAlone() {
        val existing = json("""{"pack":{"usage":["emoticon"]},"images":{}}""")
        assertEquals(existing["pack"], upload(existing).content["pack"])
    }

    @Test
    fun aPackObjectIsOnlyCreatedWhenThereIsNone() {
        val existing = json("""{"images":{"a":{"url":"mxc://example.org/a"}},"other":1}""")
        val result = upload(existing).content
        assertEquals("personal", result["pack"]!!.jsonObject["display_name"]!!.jsonPrimitive.content)
        assertEquals(JsonPrimitive(1), result["other"])
        assertTrue("a" in result["images"]!!.jsonObject)
    }

    @Test
    fun shortcodesAreUniqueWhateverIsInThePack() {
        var content: JsonObject? = null
        val codes = (1..3).map {
            val added = upload(content, name = "Sun Set.PNG")
            content = added.content
            added.shortcode
        }
        assertEquals(listOf("sun_set", "sun_set_2", "sun_set_3"), codes)
        assertEquals(3, content!!["images"]!!.jsonObject.size)
        // an emoji of the same name is not replaced either
        val withEmoji = json("""{"images":{"sunset":{"url":"mxc://example.org/emoji"}}}""")
        val added = upload(withEmoji)
        assertEquals("sunset_2", added.shortcode)
        assertEquals("mxc://example.org/emoji", added.content["images"]!!.jsonObject["sunset"]!!.jsonObject["url"]!!.jsonPrimitive.content)
    }

    @Test
    fun aNamelessUploadGetsANumberWhenItsNameIsTaken() {
        fun add(existing: JsonObject?) =
            CosmeticUploads.withUpload(existing, CosmeticKind.nameplate, "mxc://example.org/new", "image/png", 1L, "Nameplate", numbered = true)
        val first = add(null)
        val second = add(first.content)
        assertEquals(listOf("Nameplate", "Nameplate 2", "Nameplate 3"), listOf(first, second, add(second.content)).map { it.body })
    }

    @Test
    fun theBodyIsTheFileNameWithoutItsEnding() {
        assertEquals("Sunset", CosmeticUploads.bodyOf("Sunset.png", "x"))
        assertEquals("my.halo", CosmeticUploads.bodyOf("my.halo.gif", "x"))
        assertEquals("plain", CosmeticUploads.bodyOf("plain", "x"))
        assertEquals("x", CosmeticUploads.bodyOf(".webp", "x"))
        assertEquals("x", CosmeticUploads.bodyOf("   ", "x"))
        assertEquals("my.halo", upload(null, name = "my.halo.gif").content["images"]!!.jsonObject.values.single().jsonObject["body"]!!.jsonPrimitive.content)
    }

    @Test
    fun aFileNameWithNothingUsableFallsBackToTheKind() {
        val added = upload(null, name = "..png", kind = CosmeticKind.effect)
        assertEquals("effect", added.shortcode)
    }

    @Test
    fun renamingChangesOnlyTheBody() {
        val existing = json(personalPack)
        val (result, writes) = serverRound(existing) { CosmeticUploads.renamed(it, "halo", "Golden halo") }
        assertEquals(1, writes.size)
        val halo = result["images"]!!.jsonObject["halo"]!!.jsonObject
        assertEquals("Golden halo", halo["body"]!!.jsonPrimitive.content)
        val before = existing["images"]!!.jsonObject["halo"]!!.jsonObject
        assertEquals(before.keys, halo.keys)
        for (key in before.keys - "body") assertEquals(before[key], halo[key])
        assertEquals(existing["images"]!!.jsonObject["smile"], result["images"]!!.jsonObject["smile"])
        assertEquals(existing["pack"], result["pack"])
        assertEquals(existing["org.example.unknown"], result["org.example.unknown"])
        assertEquals(listOf("smile", "halo"), result["images"]!!.jsonObject.keys.toList())
    }

    @Test
    fun renamingSomethingThatIsGoneFailsWithoutWriting() {
        val writes = mutableListOf<JsonObject>()
        assertThrows(IllegalStateException::class.java) {
            runBlocking {
                CosmeticUploads.readChangeWrite({ json(personalPack) }, { writes += it }, { CosmeticUploads.renamed(it, "nope", "x") })
            }
        }
        assertTrue(writes.isEmpty())
    }

    @Test
    fun deletingRemovesOnlyThatImage() {
        val existing = json(personalPack)
        val (result, writes) = serverRound(existing) { CosmeticUploads.without(it, "halo") }
        assertEquals(1, writes.size)
        assertEquals(listOf("smile"), result["images"]!!.jsonObject.keys.toList())
        assertEquals(existing["images"]!!.jsonObject["smile"], result["images"]!!.jsonObject["smile"])
        assertEquals(existing["pack"], result["pack"])
        assertEquals(existing["org.example.unknown"], result["org.example.unknown"])
    }

    @Test
    fun deletingSomethingAlreadyGoneWritesNothing() {
        val existing = json(personalPack)
        val (result, writes) = serverRound(existing) { CosmeticUploads.without(it, "nope") }
        assertEquals(existing, result)
        assertTrue(writes.isEmpty())
    }

    @Test
    fun deletingFromNoPackFails() {
        assertThrows(IllegalStateException::class.java) { CosmeticUploads.without(null, "a") }
    }

    @Test
    fun twoChangesOneAfterTheOtherKeepBothUploads() {
        var stored: JsonObject? = null
        runBlocking {
            repeat(2) {
                CosmeticUploads.readChangeWrite({ stored }, { stored = it }, { existing -> upload(existing).content })
            }
        }
        assertEquals(listOf("sunset", "sunset_2"), stored!!["images"]!!.jsonObject.keys.toList())
    }

    @Test
    fun theTypeComesFromTheFirstBytes() {
        assertEquals("image/png", CosmeticUploads.detectMime(png()))
        assertEquals("image/gif", CosmeticUploads.detectMime("GIF89a".toByteArray() + ByteArray(10)))
        assertEquals("image/gif", CosmeticUploads.detectMime("GIF87a".toByteArray() + ByteArray(10)))
        assertEquals("image/webp", CosmeticUploads.detectMime("RIFF".toByteArray() + bytes(0x24, 0, 0, 0) + "WEBPVP8 ".toByteArray()))
    }

    @Test
    fun jpegAndOtherFilesAreRejected() {
        assertNull(CosmeticUploads.detectMime(bytes(0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 0x4A, 0x46, 0x49, 0x46, 0, 1)))
        assertNull(CosmeticUploads.detectMime("RIFF".toByteArray() + bytes(0x24, 0, 0, 0) + "WAVEfmt ".toByteArray()))
        assertNull(CosmeticUploads.detectMime("GIF90a".toByteArray()))
        assertNull(CosmeticUploads.detectMime("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".toByteArray()))
        assertNull(CosmeticUploads.detectMime(bytes(0x89, 0x50, 0x4E)))
        assertNull(CosmeticUploads.detectMime(ByteArray(0)))
    }

    @Test
    fun theNameOfTheFileDoesNotDecideTheType() {
        // detectMime only ever sees bytes, so a JPEG called photo.png is still a JPEG
        assertEquals(CosmeticUploads.Check.Unsupported, CosmeticUploads.check(CosmeticKind.decoration, bytes(0xFF, 0xD8, 0xFF, 0xE0)))
    }

    @Test
    fun theSizeLimitDependsOnTheKind() {
        assertEquals(10, CosmeticUploads.maxMb(CosmeticKind.decoration))
        assertEquals(10, CosmeticUploads.maxMb(CosmeticKind.nameplate))
        assertEquals(15, CosmeticUploads.maxMb(CosmeticKind.effect))
        assertEquals(15, CosmeticUploads.maxMb(CosmeticKind.profile_frame))
        val ten = 10 * 1024 * 1024
        val fifteen = 15 * 1024 * 1024
        assertFalse(CosmeticUploads.tooLarge(CosmeticKind.decoration, ten.toLong()))
        assertTrue(CosmeticUploads.tooLarge(CosmeticKind.decoration, ten + 1L))
        assertTrue(CosmeticUploads.tooLarge(CosmeticKind.nameplate, ten + 1L))
        assertFalse(CosmeticUploads.tooLarge(CosmeticKind.effect, ten + 1L))
        assertFalse(CosmeticUploads.tooLarge(CosmeticKind.profile_frame, fifteen.toLong()))
        assertTrue(CosmeticUploads.tooLarge(CosmeticKind.profile_frame, fifteen + 1L))
        assertEquals(CosmeticUploads.Check.Accepted("image/png"), CosmeticUploads.check(CosmeticKind.decoration, png(ten)))
        assertEquals(CosmeticUploads.Check.TooLarge(10), CosmeticUploads.check(CosmeticKind.decoration, png(ten + 1)))
        assertEquals(CosmeticUploads.Check.Accepted("image/png"), CosmeticUploads.check(CosmeticKind.effect, png(ten + 1)))
        assertEquals(CosmeticUploads.Check.TooLarge(15), CosmeticUploads.check(CosmeticKind.effect, png(fifteen + 1)))
    }

    @Test
    fun anEmojiTakesTheShortcodeItWasGivenWhenFree() {
        val existing = json(personalPack)
        val added = CosmeticUploads.withEmoji(existing, "wave", "mxc://example.org/wave", "image/gif")
        assertEquals("wave", added.shortcode)
        val image = added.content["images"]!!.jsonObject["wave"]!!.jsonObject
        assertEquals("wave", image["body"]!!.jsonPrimitive.content)
        assertEquals("image/gif", image["info"]!!.jsonObject["mimetype"]!!.jsonPrimitive.content)
        assertEquals(existing["pack"], added.content["pack"])
        assertEquals(existing["org.example.unknown"], added.content["org.example.unknown"])
    }

    @Test
    fun anEmojiReplacesAnEmojiOfTheSameName() {
        val added = CosmeticUploads.withEmoji(json(personalPack), "smile", "mxc://example.org/new", "image/png")
        assertEquals("smile", added.shortcode)
        assertEquals("mxc://example.org/new", added.content["images"]!!.jsonObject["smile"]!!.jsonObject["url"]!!.jsonPrimitive.content)
    }

    @Test
    fun anEmojiNeverReplacesACosmeticOfTheSameName() {
        val existing = json(personalPack)
        val added = CosmeticUploads.withEmoji(existing, "halo", "mxc://example.org/new", "image/png")
        assertEquals("halo_2", added.shortcode)
        val images = added.content["images"]!!.jsonObject
        assertEquals(existing["images"]!!.jsonObject["halo"], images["halo"])
        assertEquals("mxc://example.org/new", images["halo_2"]!!.jsonObject["url"]!!.jsonPrimitive.content)
        assertEquals("halo", images["halo_2"]!!.jsonObject["body"]!!.jsonPrimitive.content)
    }

    @Test
    fun theFreeShortcodeSkipsEverythingTaken() {
        val existing = json(
            """{"images":{"halo":{"url":"mxc://x/h","usage":["profile_decoration"]},"halo_2":{"url":"mxc://x/h2"}}}""",
        )
        assertEquals("halo_3", CosmeticUploads.withEmoji(existing, "halo", "mxc://x/new", "image/png").shortcode)
    }

    @Test
    fun anEmojiInAPackOfCosmeticsStillNeverReplacesOne() {
        val existing = json("""{"pack":{"usage":["nameplate"]},"images":{"plate":{"url":"mxc://x/p"}}}""")
        assertEquals("plate_2", CosmeticUploads.withEmoji(existing, "plate", "mxc://x/new", "image/png").shortcode)
    }
}
