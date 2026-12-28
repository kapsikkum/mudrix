package chat.mudrix.android.ui.room

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import java.net.URI
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.integrations.IntegrationNetwork
import chat.mudrix.android.matrix.LinkPreviews
import chat.mudrix.android.matrix.MediaMetadata
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.core.MediaSource
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.UrlPreview
import chat.mudrix.tokens.WZ

data class LinkPreviewData(
    val url: String,
    val title: String,
    val description: String?,
    val siteName: String,
    val imageUrl: String?,
    /** Where the picture is when the sender attached it encrypted (or as its own `mxc://`) */
    val imageSource: MediaSource? = null,
) {
    companion object {
        fun of(preview: UrlPreview, url: String): LinkPreviewData? {
            val title = preview.title?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            // A preview is untrusted data: its destination must be a public https address (the
            // web's rule) before a card is built from it, whatever the core already checked
            if (!IntegrationNetwork.isPublicHttpsUrl(url)) return null
            if (preview.url.isNotBlank() && !IntegrationNetwork.isPublicHttpsUrl(preview.url)) return null
            val host = (runCatching { URI(preview.url) }.getOrNull()?.host
                ?: runCatching { URI(url) }.getOrNull()?.host ?: "").removePrefix("www.")
            return LinkPreviewData(url, title, preview.description?.trim(), preview.siteName ?: host, preview.imageUrl, preview.imageSource)
        }
    }
}

/**
 * Fetches and caches link previews from the homeserver through the core. Only used in unencrypted
 * rooms, so the server never sees links from encrypted chats.
 */
class LinkPreviewLoader(val client: MudrixClient) {
    /** Call from the main thread */
    suspend fun preview(url: String): LinkPreviewData? {
        // Never point the homeserver at a plain-http, private or credentialled address
        if (!IntegrationNetwork.isPublicHttpsUrl(url)) return null
        if (cache.containsKey(url)) return cache[url]
        inFlight[url]?.let { return it.await() }
        val deferred = CompletableDeferred<LinkPreviewData?>()
        inFlight[url] = deferred
        val result = runCatching { client.urlPreview(url) }.getOrNull()?.let { LinkPreviewData.of(it, url) }
        inFlight.remove(url)
        cache[url] = result
        deferred.complete(result)
        return result
    }

    private companion object {
        val cache = HashMap<String, LinkPreviewData?>()
        val inFlight = HashMap<String, CompletableDeferred<LinkPreviewData?>>()
    }
}

/** Longest side kept when decoding a preview, so a small file cannot ask for a huge bitmap */
private const val MAX_PREVIEW_SIDE = 2048

/**
 * Loads a public https preview image through [IntegrationNetwork], so it gets the same rules as
 * every other third-party request: https only, no IP literals or local-looking names, only the one
 * host the preview named (and redirects may not leave it), a 5 MiB cap, a timeout, and no request
 * while streamer mode blocks passive traffic. Only the returned bytes are decoded. Anything else
 * (an `http` image, a local host, an answer that failed a rule) simply yields no image.
 */
internal suspend fun fetchPreviewImage(imageUrl: String, maxSide: Int = MAX_PREVIEW_SIDE): Bitmap? {
    val checked = IntegrationNetwork.checkPublicHttpsUrl(imageUrl) as? IntegrationNetwork.UrlCheck.Ok ?: return null
    val host = checked.host
    val result = IntegrationNetwork.fetch(
        IntegrationNetwork.Request(
            url = imageUrl,
            allow = listOf(host),
            expect = IntegrationNetwork.Expect.image,
            maxBytes = IntegrationNetwork.MAX_IMAGE_BYTES,
            passive = true,
        ),
    ) as? IntegrationNetwork.Success ?: return null
    return MediaMetadata.decodeImage(result.bytes, maxSide)
}

private fun decodePreviewImage(bytes: ByteArray): Bitmap? =
    MediaMetadata.decodeImage(bytes, MAX_PREVIEW_SIDE)

/** Where a message's preview card comes from */
sealed interface LinkPreviewPick {
    val url: String

    /** The sender attached it (MSC4095) */
    data class Attached(val data: LinkPreviewData) : LinkPreviewPick {
        override val url get() = data.url
    }

    /** Asked from the homeserver */
    data class Fetch(override val url: String) : LinkPreviewPick

    companion object {
        /**
         * Attached previews cost no privacy, so they show in every room; the homeserver is only
         * asked where [canFetch] (unencrypted rooms). An empty [attached] list means the sender
         * removed the preview.
         */
        fun pick(setting: LinkPreviews, canFetch: Boolean, attached: List<UrlPreview>?, firstUrl: String?): LinkPreviewPick? {
            if (setting == LinkPreviews.off) return null
            if (attached != null) {
                attached.firstNotNullOfOrNull { preview -> LinkPreviewData.of(preview, preview.url) }
                    ?.let { return Attached(it) }
                val asked = attached.firstOrNull()
                return if (canFetch && asked != null && IntegrationNetwork.isPublicHttpsUrl(asked.url)) Fetch(asked.url) else null
            }
            if (!canFetch) return null
            return firstUrl?.takeIf(IntegrationNetwork::isPublicHttpsUrl)?.let(::Fetch)
        }

        /** Whether messages sent with [setting] carry previews, once the room's encryption is known */
        fun attaches(setting: LinkPreviews, isEncrypted: Boolean?): Boolean {
            if (setting == LinkPreviews.off || isEncrypted == null) return false
            return !isEncrypted || setting == LinkPreviews.all
        }
    }
}

@Composable
fun LinkPreviewCard(pick: LinkPreviewPick, loader: LinkPreviewLoader?, onRemove: (() -> Unit)? = null) {
    val media = LocalMedia.current
    val uriHandler = LocalUriHandler.current
    var data by remember(pick) { mutableStateOf<LinkPreviewData?>(null) }
    var image by remember(pick) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(pick) {
        data = when (pick) {
            is LinkPreviewPick.Attached -> pick.data
            is LinkPreviewPick.Fetch -> loader?.preview(pick.url)
        }
        val source = data?.imageSource
        val imageUrl = data?.imageUrl
        image = when {
            source != null -> media?.image(source, 400)
            imageUrl == null -> null
            imageUrl.startsWith("mxc://") -> media?.thumbnail(imageUrl, 400)
            else -> withContext(Dispatchers.IO) { fetchPreviewImage(imageUrl) }
        }
    }
    val preview = data ?: return
    if (onRemove != null) {
        ComposerLinkPreview(preview, image, onRemove)
        return
    }
    val hint = tr("timeline.opensTheLink")
    Row(
        Modifier
            .padding(top = WZ.Space.space2)
            .widthIn(max = WZ.Size.panel)
            .height(IntrinsicSize.Min)
            .clip(RoundedCornerShape(WZ.Radius.lg))
            .background(theme.fill)
            .clickable { if (IntegrationNetwork.isPublicHttpsUrl(preview.url)) runCatching { uriHandler.openUri(preview.url) } }
            .semantics { contentDescription = "${preview.siteName} ${preview.title} $hint" }
            .padding(WZ.Space.space4),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Box(Modifier.width(WZ.Space.space1).fillMaxHeight().background(theme.linkColor, RoundedCornerShape(WZ.Radius.xs)))
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            Text(preview.siteName, style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
            Text(
                preview.title,
                style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                color = theme.linkColor,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            preview.description?.takeIf { it.isNotEmpty() }?.let {
                Text(it, style = wizardFont(WZ.FontSize.sm), color = theme.textSecondary, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
            image?.let {
                Image(
                    it.asImageBitmap(),
                    null,
                    Modifier
                        .padding(top = WZ.Space.space2)
                        .widthIn(max = WZ.Size.sidebar)
                        .heightIn(max = WZ.SizeAvatar.xxl)
                        .clip(RoundedCornerShape(WZ.Radius.md)),
                    contentScale = ContentScale.Crop,
                )
            }
        }
    }
}

@Composable
private fun ComposerLinkPreview(preview: LinkPreviewData, image: Bitmap?, onRemove: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(WZ.Radius.lg))
            .background(theme.fill)
            .padding(WZ.Space.space3),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        image?.let {
            Image(
                it.asImageBitmap(),
                null,
                Modifier.size(WZ.SizeAvatar.md).clip(RoundedCornerShape(WZ.Radius.md)),
                contentScale = ContentScale.Crop,
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            Text(
                preview.title,
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(preview.siteName, style = wizardFont(WZ.FontSize.xs), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        IconButton(onClick = onRemove) {
            PhIcon("x", size = WZ.SizeIcon.sm, tint = theme.textMuted, contentDescription = tr("composer.removeLinkPreview"))
        }
    }
}
