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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import chat.mudrix.android.MudrixApplication
import chat.mudrix.core.DownloadProgress
import chat.mudrix.core.MediaSource
import chat.mudrix.core.MudrixClient

/** Why a picture could not be shown: it didn't arrive (or isn't a picture), or it arrived but couldn't be decrypted */
enum class MediaFailure {
    Load,
    Decrypt,
    ;

    companion object {
        private val decryptError = Regex("decrypt|missing a hash|encrypted attachment|encryption info", RegexOption.IGNORE_CASE)

        fun of(error: Throwable): MediaFailure =
            (error as? MediaLoadException)?.failure
                ?: if (decryptError.containsMatchIn(error.message ?: error.toString())) Decrypt else Load
    }
}

class MediaLoadException(val failure: MediaFailure) : Exception(failure.name)

/** Downloads (and decrypts) media through the core and keeps decoded images in memory */
class MediaLoader(val client: MudrixClient) {
    private val cache = object : LruCache<String, Bitmap>(64 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    // The bytes, not the drawables: one shared drawable only animates in the view that took it last
    private val animatedData = object : LruCache<String, ByteArray>(32 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ByteArray) = value.size
    }
    // Downloads run in the loader's own scope, so one that the first caller stops waiting for still finishes for the others
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val inFlight = HashMap<String, Deferred<Result<Bitmap>>>()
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
        val image = load("$url|$pixels", maxSide = pixels * 2) { it.thumbnail(url, pixels.toLong(), pixels.toLong(), if (pixels == 96) true else null) }.getOrNull()
        if (image != null && (thumbnailSizes[url] ?: 0) < pixels) {
            // The bigger copy replaces the smaller one under the plain URL; no need to keep it twice
            cache.remove("$url|$pixels")
            store(image, url)
            thumbnailSizes[url] = pixels
        }
        return image ?: cache.get(url)
    }

    suspend fun image(source: MediaSource, thumbnailSize: Int?): Bitmap? =
        loadImage(source, thumbnailSize).getOrNull()

    /** The picture, or why it couldn't be shown; a download that takes too long counts as failed (it goes on for whoever asks again) */
    suspend fun loadImage(source: MediaSource, thumbnailSize: Int?): Result<Bitmap> {
        val pending = pending("${key(source)}|${thumbnailSize ?: 0}", maxSide = thumbnailSize?.let { it * 2 } ?: MAX_FULL_SIDE) {
            it.media(source, thumbnailSize?.toLong(), thumbnailSize?.toLong())
        }
        return withTimeoutOrNull(IMAGE_TIMEOUT_MS) { pending.await() }
            ?: Result.failure(MediaLoadException(MediaFailure.Load))
    }

    /** A playing GIF/WebP (Android 9+), its frames at most [size] on the longer side; null if the image isn't animated */
    suspend fun animated(source: MediaSource, size: Int? = null): Drawable? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
        val key = key(source)
        if (key in stillImages) return null
        val data = animatedData.get(key) ?: runCatching { client.media(source) }.getOrNull() ?: return null
        // Each view gets its own drawable
        val drawable = withContext(Dispatchers.Default) {
            MediaMetadata.decodeDrawable(data, size)
        } ?: return null
        if (drawable !is AnimatedImageDrawable) {
            stillImages.add(key)
            return null
        }
        animatedData.put(key, data)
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

    private suspend fun load(key: String, maxSide: Int = MAX_FULL_SIDE, fetch: suspend (MudrixClient) -> ByteArray): Result<Bitmap> =
        pending(key, maxSide, fetch).await()

    private fun pending(key: String, maxSide: Int, fetch: suspend (MudrixClient) -> ByteArray): Deferred<Result<Bitmap>> {
        cache.get(key)?.let { return CompletableDeferred(Result.success(it)) }
        return inFlight.getOrPut(key) {
            scope.async(start = CoroutineStart.LAZY) {
                try {
                    runCatching { fetch(client) }
                        .mapCatching { data ->
                            withContext(Dispatchers.Default) { decodeSampled(data, maxSide) }
                                ?: throw MediaLoadException(MediaFailure.Load)
                        }
                        .onSuccess { store(it, key) }
                } finally {
                    inFlight.remove(key)
                }
            }
        }
    }

    companion object {
        /** How long a picture may take to arrive before it shows as failed */
        private const val IMAGE_TIMEOUT_MS = 30_000L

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
