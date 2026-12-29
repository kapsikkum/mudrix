package chat.mudrix.android.matrix

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * The person's own cosmetic uploads, kept in the personal pack (`im.ponies.user_emotes`) next to their emoji and
 * stickers. Everything here is pure: the pack is read, one image is changed and the whole thing is written back, so
 * nothing else in the event (other images, unknown fields) is ever lost.
 */
object CosmeticUploads {
    private const val BYTES_PER_MB = 1024L * 1024L
    private const val SHORTCODE_ROOM = 8
    private const val PACK_NAME = "personal"

    private val PNG = intArrayOf(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
    private val GIF = "GIF8".toByteArray(Charsets.US_ASCII)
    private val RIFF = "RIFF".toByteArray(Charsets.US_ASCII)
    private val WEBP = "WEBP".toByteArray(Charsets.US_ASCII)

    /** The largest file a kind accepts, in MB */
    fun maxMb(kind: CosmeticKind): Int = when (kind) {
        CosmeticKind.decoration, CosmeticKind.nameplate -> 10
        CosmeticKind.effect, CosmeticKind.profile_frame -> 15
    }

    fun tooLarge(kind: CosmeticKind, size: Long): Boolean = size > maxMb(kind) * BYTES_PER_MB

    /** The usage an upload of [kind] is written with */
    fun usageOf(kind: CosmeticKind): List<String> = when (kind) {
        CosmeticKind.decoration -> listOf("profile_decoration")
        CosmeticKind.effect -> listOf("profile_effect")
        CosmeticKind.nameplate -> listOf("nameplate")
        CosmeticKind.profile_frame -> listOf("profile_frame")
    }

    /** The type of a PNG (also APNG), GIF or WebP file from its first bytes; null for anything else, JPEG included */
    fun detectMime(bytes: ByteArray): String? = when {
        bytes.size >= PNG.size && PNG.indices.all { (bytes[it].toInt() and 0xFF) == PNG[it] } -> "image/png"
        bytes.size >= 6 && bytes.startsWith(GIF, 0) && (bytes[4] == '7'.code.toByte() || bytes[4] == '9'.code.toByte()) &&
            bytes[5] == 'a'.code.toByte() -> "image/gif"
        bytes.size >= 12 && bytes.startsWith(RIFF, 0) && bytes.startsWith(WEBP, 8) -> "image/webp"
        else -> null
    }

    private fun ByteArray.startsWith(prefix: ByteArray, offset: Int): Boolean =
        size >= offset + prefix.size && prefix.indices.all { this[offset + it] == prefix[it] }

    /** What a picked file may be used for */
    sealed interface Check {
        data class Accepted(val mimetype: String) : Check

        object Unsupported : Check

        data class TooLarge(val mb: Int) : Check
    }

    fun check(kind: CosmeticKind, bytes: ByteArray): Check {
        val mimetype = detectMime(bytes) ?: return Check.Unsupported
        if (tooLarge(kind, bytes.size.toLong())) return Check.TooLarge(maxMb(kind))
        return Check.Accepted(mimetype)
    }

    /** The file name without its ending, which is what an upload is called */
    fun bodyOf(fileName: String, fallback: String): String =
        fileName.trim().replace(Regex("\\.[^.]+$"), "").trim().ifEmpty { fallback }

    /** The cosmetics in a personal pack, of every kind */
    fun itemsOf(content: JsonObject?): List<CosmeticPacks.Item> =
        CosmeticPacks.parsePack(null, "personal", listOf(content))?.items.orEmpty()

    /** The pack content with an upload in it, and the shortcode the upload got */
    class Added(val content: JsonObject, val shortcode: String, val body: String = shortcode)

    /**
     * [existing] with one upload added; the pack and every other image stay as they are. With [numbered], a name that
     * is taken gets a number.
     */
    fun withUpload(
        existing: JsonObject?,
        kind: CosmeticKind,
        url: String,
        mimetype: String,
        size: Long,
        fileName: String,
        numbered: Boolean = false,
    ): Added {
        val images = imagesOf(existing)
        val name = bodyOf(fileName, kind.name)
        val taken = images.values.mapNotNull { ((it as? JsonObject)?.get("body") as? JsonPrimitive)?.contentOrNull }.toSet()
        val body = if (!numbered || name !in taken) name else generateSequence(2) { it + 1 }.map { "$name $it" }.first { it !in taken }
        val base = PackUpload.shortcodeFromFile(fileName, kind.name).take(PackUpload.MAX_SHORTCODE - SHORTCODE_ROOM)
        val shortcode = PackUpload.uniqueShortcode(base, images.keys.toMutableSet())
        val info = linkedMapOf<String, JsonElement>(
            "mimetype" to JsonPrimitive(mimetype),
            "size" to JsonPrimitive(size),
        )
        val image = linkedMapOf<String, JsonElement>(
            "url" to JsonPrimitive(url),
            "usage" to JsonArray(usageOf(kind).map { JsonPrimitive(it) }),
            "body" to JsonPrimitive(body),
            "mimetype" to JsonPrimitive(mimetype),
            "info" to JsonObject(info),
        )
        return Added(withImage(existing, shortcode, JsonObject(image)), shortcode, body)
    }

    /** [existing] with the image under [shortcode] added or replaced; a missing `pack` object is created */
    fun withImage(existing: JsonObject?, shortcode: String, image: JsonObject): JsonObject {
        val fields = LinkedHashMap<String, JsonElement>(existing.orEmpty())
        if (existing?.get("pack") !is JsonObject) {
            fields["pack"] = JsonObject(
                linkedMapOf<String, JsonElement>(
                    "display_name" to JsonPrimitive(PACK_NAME),
                    "usage" to JsonArray(listOf(JsonPrimitive("emoticon"), JsonPrimitive("sticker"))),
                ),
            )
        }
        val images = LinkedHashMap<String, JsonElement>(imagesOf(existing))
        images[shortcode] = image
        fields["images"] = JsonObject(images)
        return JsonObject(fields)
    }

    /**
     * [existing] with an emoji or sticker added under [wanted], which replaces an emoji of that name. A cosmetic with
     * that name is never replaced: the emoji gets a free shortcode instead.
     */
    fun withEmoji(existing: JsonObject?, wanted: String, url: String, mimetype: String): Added {
        val images = imagesOf(existing)
        val shortcode = if (images[wanted]?.let { CosmeticPacks.isCosmeticImage(existing, it) } == true) {
            PackUpload.uniqueShortcode(wanted, images.keys.toMutableSet())
        } else {
            wanted
        }
        val image = linkedMapOf<String, JsonElement>(
            "url" to JsonPrimitive(url),
            "body" to JsonPrimitive(wanted),
            "info" to JsonObject(linkedMapOf<String, JsonElement>("mimetype" to JsonPrimitive(mimetype))),
        )
        return Added(withImage(existing, shortcode, JsonObject(image)), shortcode)
    }

    /** [existing] with the name of one image changed; nothing else in it is touched */
    fun renamed(existing: JsonObject?, shortcode: String, body: String): JsonObject {
        val images = imagesOf(existing)
        val image = images[shortcode] as? JsonObject ?: throw IllegalStateException("no such upload: $shortcode")
        val renamedImage = LinkedHashMap<String, JsonElement>(image)
        renamedImage["body"] = JsonPrimitive(body)
        val nextImages = LinkedHashMap<String, JsonElement>(images)
        nextImages[shortcode] = JsonObject(renamedImage)
        val fields = LinkedHashMap<String, JsonElement>(existing.orEmpty())
        fields["images"] = JsonObject(nextImages)
        return JsonObject(fields)
    }

    /** [existing] without one image; an image that is already gone leaves it as it is */
    fun without(existing: JsonObject?, shortcode: String): JsonObject {
        val images = imagesOf(existing)
        if (existing == null) throw IllegalStateException("no such upload: $shortcode")
        if (shortcode !in images) return existing
        val nextImages = LinkedHashMap<String, JsonElement>(images)
        nextImages.remove(shortcode)
        val fields = LinkedHashMap<String, JsonElement>(existing)
        fields["images"] = JsonObject(nextImages)
        return JsonObject(fields)
    }

    /** The images of a pack; a pack with no `images` has none, but one that is not an object is not touched */
    private fun imagesOf(content: JsonObject?): Map<String, JsonElement> = when (val images = content?.get("images")) {
        null, is JsonNull -> emptyMap()
        is JsonObject -> images
        else -> throw IllegalStateException("the personal pack has images that are not an object")
    }

    /** The pack as read: null when there is no event yet, an error when it is something else than an object */
    fun existingOf(read: JsonElement?): JsonObject? = when (read) {
        null, is JsonNull -> null
        is JsonObject -> read
        else -> throw IllegalStateException("the personal pack is not an object")
    }

    /**
     * Reads the pack, changes it and writes it back. A read that fails throws before anything is written: only an
     * event that does not exist (`read` gives null) counts as an empty pack. A change that leaves the pack as it was
     * writes nothing.
     */
    suspend fun readChangeWrite(
        read: suspend () -> JsonElement?,
        write: suspend (JsonObject) -> Unit,
        change: (JsonObject?) -> JsonObject,
    ): JsonObject {
        val existing = existingOf(read())
        val next = change(existing)
        if (existing == null || next != existing) write(next)
        return next
    }
}
