package chat.mudrix.android.matrix

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Which files of a send go together, and the gallery tag Mudrix puts on each image of a multi-image send so other clients show them as one set */
object GalleryTags {
    val KEY = Namespace.mudrixKey("gallery")
    private const val MAX_ID = 64

    /** More than this is sent as several galleries: the whole list has to fit in one event */
    private const val MAX_ITEMS = 10

    /** Shared by every image sent together */
    data class Tag(val id: String, val index: Int, val count: Int)

    /** A still picture (GIFs included) can be in a gallery; SVG and anything else cannot */
    fun isGalleryImage(mimetype: String): Boolean = mimetype.startsWith("image/") && mimetype != "image/svg+xml"

    /** Whether a file can be drawn in a gallery message: a picture or a video */
    fun isGalleryMedia(mimetype: String): Boolean = isGalleryImage(mimetype) || mimetype.startsWith("video/")

    /** The positions of the files each gallery message of a send holds; the other files are sent on their own */
    fun batches(mimeTypes: List<String>): List<List<Int>> =
        mimeTypes.indices.filter { isGalleryMedia(mimeTypes[it]) }.chunked(MAX_ITEMS).filter { it.size >= 2 }

    /** One tag per file, in order: the images of a send with two or more of them, null for the rest */
    fun plan(mimeTypes: List<String>, id: String): List<Tag?> {
        val images = mimeTypes.count(::isGalleryImage)
        if (images < 2 || id.isEmpty() || id.length > MAX_ID) return List(mimeTypes.size) { null }
        var index = 0
        return mimeTypes.map { if (isGalleryImage(it)) Tag(id, index++, images) else null }
    }

    /** The content key a tag is sent under, merged into the message */
    fun content(tag: Tag): JsonObject = buildJsonObject {
        put(KEY, buildJsonObject {
            put("id", tag.id)
            put("index", tag.index)
            put("count", tag.count)
        })
    }
}
