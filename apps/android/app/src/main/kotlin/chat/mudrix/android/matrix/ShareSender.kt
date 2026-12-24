package chat.mudrix.android.matrix

import android.graphics.BitmapFactory
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.media.ImagePrep
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.core.AttachmentOptions

/** A file shared into the app, copied to the cache until it's sent */
data class SharedFile(
    val file: File,
    val name: String,
    val mimetype: String,
    val width: Long? = null,
    val height: Long? = null,
)

/** Sends what another app shared into Mudrix; the share screen runs in the app's own process */
object ShareSender {
    private val scope = MainScope()

    fun send(roomId: String, text: String?, files: List<SharedFile>) {
        scope.launch {
            val session = MudrixApplication.instance.session
            runCatching { session.restore() }
            var room = session.roomList?.room(roomId)
            repeat(40) {
                if (room != null) return@repeat
                delay(250)
                room = session.roomList?.room(roomId)
            }
            val summary = room ?: return@launch showFailed()
            val client = session.roomList?.client ?: return@launch showFailed()
            val timeline = runCatching { client.timeline(roomId) }.getOrNull() ?: return@launch showFailed()
            var failed = false
            for (shared in files) {
                val read = withContext(Dispatchers.IO) { runCatching { shared.file.readBytes() }.getOrNull() }
                if (read == null) {
                    failed = true
                    continue
                }
                // Photos lose their details and shrink as in the composer; a photo that cannot be cleaned is not sent
                val prefs = MudrixApplication.instance.prefs
                val options = ImagePrep.Options(prefs.photoStripMetadata, prefs.photoUploadSize.maxSide)
                var width = shared.width
                var height = shared.height
                var mimetype = shared.mimetype
                var name = shared.name
                var bytes = if (shared.mimetype.startsWith("image/")) {
                    val prepared = withContext(Dispatchers.Default) { runCatching { ImagePrep.prepare(read, options) } }
                    if (prepared.isFailure && options.stripMetadata) {
                        withContext(Dispatchers.IO) { shared.file.delete() }
                        failed = true
                        continue
                    }
                    (prepared.getOrNull() ?: read).also {
                        if (it !== read) {
                            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                            BitmapFactory.decodeByteArray(it, 0, it.size, bounds)
                            if (bounds.outWidth > 0) {
                                width = bounds.outWidth.toLong()
                                height = bounds.outHeight.toLong()
                            }
                        }
                    }
                } else {
                    read
                }
                // HEIC and other pictures not every client can show go as JPEG; one that can't be read goes as it is
                MediaMetadata.shareableImage(bytes, mimetype, name)?.let { image ->
                    bytes = image.data
                    mimetype = image.mimetype
                    name = image.filename
                    image.size?.let { (w, h) ->
                        width = w.toLong()
                        height = h.toLong()
                    }
                }
                val blurhash = if (mimetype.startsWith("image/")) MediaMetadata.blurhash(bytes) else null
                runCatching {
                    timeline.sendFile(
                        bytes,
                        AttachmentOptions(filename = name, mimetype = mimetype, width = width, height = height, blurhash = blurhash),
                    )
                }.onFailure { failed = true }
                withContext(Dispatchers.IO) { shared.file.delete() }
            }
            if (text != null) runCatching { timeline.sendText(text) }.onFailure { failed = true }
            if (failed) showFailed() else CopyToast.show(L10n.format("share.sentTo", summary.displayName))
        }
    }

    private fun showFailed() = CopyToast.show(L10n.format("timeline.sendFailedGeneric"))
}
