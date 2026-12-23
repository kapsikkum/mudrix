package chat.mudrix.android.matrix

import android.graphics.Bitmap
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.util.LruCache
import java.io.File
import java.net.URLEncoder
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import chat.mudrix.android.MudrixApplication
import chat.mudrix.core.DownloadProgress
import chat.mudrix.core.MediaSource
import chat.mudrix.core.MudrixClient

/** Downloads (and decrypts) media through the core and keeps decoded images in memory */
class MediaLoader(val client: MudrixClient) {
    private val cache = object : LruCache<String, Bitmap>(64 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    private val animatedCache = LruCache<String, Drawable>(24)
    // Downloads run in the loader's own scope, so one that the first caller stops waiting for still finishes for the others
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val inFlight = HashMap<String, Deferred<Bitmap?>>()
    /** Media found not to be animated, so it isn't downloaded and decoded again only to learn that */
    private val stillImages = HashSet<String>()
    private val files = File(MudrixApplication.instance.cacheDir, "media")

    fun cachedThumbnail(key: String): Bitmap? = cache.get(key)

    fun store(image: Bitmap, key: String) {
        cache.put(key, image)
    }

    private val thumbnailSizes = HashMap<String, Int>()

    suspend fun thumbnail(url: String, size: Int = 96): Bitmap? {
        val pixels = standardSize(size)
        val cached = cache.get(url)
        if (cached != null && (thumbnailSizes[url] ?: 0) >= pixels) return cached
        val image = load("$url|$pixels", maxSide = pixels * 2) { it.thumbnail(url, pixels.toLong(), pixels.toLong(), if (pixels == 96) true else null) }
        if (image != null && (thumbnailSizes[url] ?: 0) < pixels) {
            // The bigger copy replaces the smaller one under the plain URL; no need to keep it twice
            cache.remove("$url|$pixels")
            store(image, url)
            thumbnailSizes[url] = pixels
        }
        return image ?: cache.get(url)
    }

    suspend fun image(source: MediaSource, thumbnailSize: Int?): Bitmap? =
        load("${key(source)}|${thumbnailSize ?: 0}", maxSide = thumbnailSize?.let { it * 2 } ?: MAX_FULL_SIDE) {
            it.media(source, thumbnailSize?.toLong(), thumbnailSize?.toLong())
        }

    /** A playing GIF/WebP (Android 9+), its frames at most [size] on the longer side; null if the image isn't animated */
    suspend fun animated(source: MediaSource, size: Int? = null): Drawable? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
        val key = key(source)
        if (key in stillImages) return null
        val cacheKey = "$key|${size ?: 0}"
        animatedCache.get(cacheKey)?.let { return it }
        val data = runCatching { client.media(source) }.getOrNull() ?: return null
        val drawable = withContext(Dispatchers.Default) {
            MediaMetadata.decodeDrawable(data, size)
        } ?: return null
        if (drawable !is AnimatedImageDrawable) {
            stillImages.add(key)
            return null
        }
        animatedCache.put(cacheKey, drawable)
        return drawable
    }

    /** The decrypted file on disk, e.g. to share or open in another app */
    suspend fun file(source: MediaSource, filename: String, sizeHint: Long? = null, onProgress: ((DownloadProgress) -> Unit)? = null): File {
        val folder = File(files, URLEncoder.encode(key(source), "UTF-8"))
        val file = File(folder, filename.replace('/', '-').trim().ifEmpty { "file" })
        if (file.exists()) return file
        val data = if (onProgress == null) {
            client.media(source)
        } else {
            // Cancelling the coroutine also stops the core's download, which would otherwise run on
            val token = UUID.randomUUID().toString()
            try {
                client.mediaDownload(source, sizeHint, token, onProgress)
            } catch (e: CancellationException) {
                withContext(NonCancellable) { runCatching { client.cancelMediaDownload(token) } }
                throw e
            }
        }
        withContext(Dispatchers.IO) {
            folder.mkdirs()
            file.writeBytes(data)
        }
        return file
    }

    private suspend fun load(key: String, maxSide: Int = MAX_FULL_SIDE, fetch: suspend (MudrixClient) -> ByteArray): Bitmap? {
        cache.get(key)?.let { return it }
        val pending = inFlight.getOrPut(key) {
            scope.async(start = CoroutineStart.LAZY) {
                try {
                    runCatching { fetch(client) }.getOrNull()
                        ?.let { data -> withContext(Dispatchers.Default) { decodeSampled(data, maxSide) } }
                        ?.also { store(it, key) }
                } finally {
                    inFlight.remove(key)
                }
            }
        }
        return pending.await()
    }

    companion object {
        /** Nothing is decoded larger than this on its longer side: a 48 MP photo would need ~190 MB and exceeds the GPU texture limit */
        const val MAX_FULL_SIDE = MediaMetadata.MAX_DECODED_SIZE

        /** The bitmap, decoded at a power-of-two fraction of its size so its longer side is near [maxSide] (and never over the full cap) */
        fun decodeSampled(data: ByteArray, maxSide: Int): Bitmap? =
            MediaMetadata.decodeImage(data, minOf(maxSide, MAX_FULL_SIDE))

        fun standardSize(size: Int): Int = listOf(96, 320, 640, 800).firstOrNull { it >= size } ?: 800

        fun key(source: MediaSource): String {
            val obj = source as? JsonObject ?: return source.toString()
            return obj["url"]?.jsonPrimitive?.content
                ?: (obj["file"] as? JsonObject)?.get("url")?.jsonPrimitive?.content
                ?: source.toString()
        }
    }
}
