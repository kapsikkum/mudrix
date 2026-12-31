package chat.mudrix.android.ui.room

import android.graphics.Matrix
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import chat.mudrix.android.ui.DialogSystemBars
import chat.mudrix.android.ui.touchTarget
import chat.mudrix.android.ui.rememberReducedMotion
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.drawable.Animatable
import android.graphics.drawable.Drawable
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.view.View
import android.widget.ImageView
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import java.io.File
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.android.matrix.GifFavourites
import chat.mudrix.android.matrix.MediaFailure
import chat.mudrix.android.matrix.MediaMetadata
import chat.mudrix.android.matrix.MediaVisibility
import chat.mudrix.android.matrix.TimelineModel
import chat.mudrix.android.matrix.avatar
import chat.mudrix.android.matrix.memberProfile
import chat.mudrix.android.media.FilePreview
import chat.mudrix.android.media.FilePreviewKind
import chat.mudrix.android.media.TextFile
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.composer.PackThumb
import chat.mudrix.android.ui.space.LocalRoomRoles
import chat.mudrix.android.ui.theme.nameColor
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.trPlural
import chat.mudrix.core.MediaSource
import chat.mudrix.core.PersonaView
import chat.mudrix.core.ThreadSummaryView
import chat.mudrix.core.ThreadUnread
import chat.mudrix.android.ui.UnreadDot
import androidx.compose.runtime.compositionLocalOf
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.WithToasts

/** Whether media should start covered: spoilers always, otherwise by the "Show media" setting */
@Composable
internal fun mediaHidden(revealed: Boolean, spoiler: String?, isPrivateRoom: Boolean): Boolean {
    if (revealed) return false
    if (spoiler != null) return true
    return when (LocalPrefs.current.mediaVisibility) {
        MediaVisibility.always -> false
        MediaVisibility.private -> !isPrivateRoom
        MediaVisibility.never -> true
    }
}

/**
 * Fades a picture in the first time it is decoded, like the web's image fade; reduced motion shows it at once.
 * The first frame is transparent and the effect turns it on, so the animation actually runs.
 */
@Composable
internal fun Modifier.imageFadeIn(): Modifier {
    val reduceMotion = rememberReducedMotion()
    var appeared by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { appeared = true }
    val alpha by androidx.compose.animation.core.animateFloatAsState(
        targetValue = if (appeared) 1f else 0f,
        animationSpec = androidx.compose.animation.core.tween(if (reduceMotion) 0 else 180),
        label = "imageFade",
    )
    return this.graphicsLayer { this.alpha = alpha }
}

/** A frosted cover over hidden media */
@Composable
internal fun BoxScope.MaterialCover() {
    Box(Modifier.matchParentSize().background(theme.bgSecondary.copy(alpha = 0.82f)))
}

/** Taps that leave long presses to the message menu */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun Modifier.messageTap(
    interactionSource: MutableInteractionSource? = null,
    onClick: () -> Unit,
): Modifier = combinedClickable(
    interactionSource = interactionSource,
    indication = null,
    onLongClick = LocalMessageLongPress.current,
    onClick = onClick,
)

/**
 * A full-screen page over everything; [dark] is what is behind the status bar, black for media.
 * Opened from a message, it tells the chat that it's hidden, so nothing arriving there counts as read.
 */
@Composable
internal fun FullScreenDialog(onDismiss: () -> Unit, dark: Boolean = theme.isDark, content: @Composable () -> Unit) {
    val timeline = LocalMediaTimeline.current
    DisposableEffect(timeline) {
        timeline?.let { it.pagesOver++ }
        onDispose { timeline?.let { it.pagesOver-- } }
    }
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        DialogSystemBars(dark)
        WithToasts(Modifier.statusBarsPadding(), content)
    }
}

/** A `content://` URI other apps can read */
internal fun shareableUri(context: Context, file: File): Uri =
    FileProvider.getUriForFile(context, "${context.packageName}.files", file)

/**
 * Opens a downloaded file in another app. False when no installed app can open it: the system's chooser
 * would only say so and leave nothing to do, so the intent is started directly and the caller told.
 */
internal fun openFile(context: Context, file: File, mimetype: String?): Boolean {
    try {
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(shareableUri(context, file), mimetype ?: "*/*")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        return false
    } catch (_: Exception) {
        CopyToast.show(L10n.format("common.somethingWentWrong"), CopyToast.Kind.error)
    }
    return true
}

/** Opens files in other apps and keeps the one no installed app could open, see [rememberFileOpener] */
internal class FileOpener(private val context: Context) {
    var unopened by mutableStateOf<Pair<File, String?>?>(null)

    fun open(file: File, mimetype: String?) {
        if (openFile(context, file, mimetype)) return
        if (canSaveToDownloads || mimetype.orEmpty().startsWith("image/")) {
            unopened = file to mimetype
        } else {
            CopyToast.show(L10n.format("timeline.filePreview.noApp"), CopyToast.Kind.error)
        }
    }
}

/** A [FileOpener] that offers to save a file no installed app can open, instead of a dead end */
@Composable
internal fun rememberFileOpener(): FileOpener {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val opener = remember(context) { FileOpener(context) }
    opener.unopened?.let { (file, mimetype) ->
        ConfirmDialog(
            title = tr("timeline.filePreview.noApp"),
            confirmLabel = tr("common.download"),
            onConfirm = { scope.launch { saveFile(context, file, mimetype) } },
            onDismiss = { opener.unopened = null },
            destructive = false,
        )
    }
    return opener
}

internal fun shareFile(context: Context, file: File, mimetype: String) {
    try {
        val intent = Intent(Intent.ACTION_SEND)
            .setType(mimetype)
            .putExtra(Intent.EXTRA_STREAM, shareableUri(context, file))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(intent, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: Exception) {
        CopyToast.show(L10n.format("common.somethingWentWrong"), CopyToast.Kind.error)
    }
}

internal suspend fun saveToPhotos(context: Context, file: File, mimetype: String) {
    val saved = withContext(Dispatchers.IO) {
        saveShared(context, file, mimetype, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, Environment.DIRECTORY_PICTURES)
    }
    CopyToast.show(
        L10n.format(if (saved) "common.savedToPhotos" else "common.somethingWentWrong"),
        if (saved) CopyToast.Kind.success else CopyToast.Kind.error,
    )
}

/** Saving to the shared Downloads folder needs MediaStore.Downloads (Android 10+) */
val canSaveToDownloads get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

internal suspend fun saveToDownloads(context: Context, file: File, mimetype: String?) {
    val saved = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && withContext(Dispatchers.IO) {
        saveShared(context, file, mimetype ?: "application/octet-stream", MediaStore.Downloads.EXTERNAL_CONTENT_URI, Environment.DIRECTORY_DOWNLOADS)
    }
    CopyToast.show(
        if (saved) L10n.format("common.downloadSaved", "${Environment.DIRECTORY_DOWNLOADS}/Mudrix") else L10n.format("common.downloadFailed"),
        if (saved) CopyToast.Kind.success else CopyToast.Kind.error,
    )
}

/** Copies [file] into a shared folder; a copy that fails halfway leaves nothing behind */
private fun saveShared(context: Context, file: File, mimetype: String, collection: Uri, folder: String): Boolean {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
        put(MediaStore.MediaColumns.MIME_TYPE, mimetype)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/Mudrix")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
    }
    val target = runCatching { resolver.insert(collection, values) }.getOrNull() ?: return false
    return runCatching {
        val out = resolver.openOutputStream(target) ?: error("The file could not be opened")
        out.use { stream -> file.inputStream().use { it.copyTo(stream) } }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            resolver.update(target, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        }
    }.onFailure { runCatching { resolver.delete(target, null, null) } }.isSuccess
}

/** Pictures go to Photos, everything else to Downloads */
internal suspend fun downloadMedia(context: Context, media: ChatEntry.MediaContent, file: File) =
    saveFile(context, file, media.mimetype)

internal suspend fun saveFile(context: Context, file: File, mimetype: String?) {
    val type = mimetype.orEmpty()
    if (type.startsWith("image/")) saveToPhotos(context, file, type) else saveToDownloads(context, file, mimetype)
}

/** An [ImageView] that scales and places its picture the way Compose's `Image` does */
private class ScaledImageView(context: Context) : ImageView(context) {
    init {
        scaleType = ScaleType.MATRIX
    }

    private var contentScale: ContentScale = ContentScale.Fit
    private var alignment: Alignment = Alignment.Center
    private var direction = LayoutDirection.Ltr

    fun place(contentScale: ContentScale, alignment: Alignment, direction: LayoutDirection) {
        this.contentScale = contentScale
        this.alignment = alignment
        this.direction = direction
        place()
    }

    override fun setFrame(l: Int, t: Int, r: Int, b: Int): Boolean = super.setFrame(l, t, r, b).also { place() }

    private fun place() {
        val picture = drawable ?: return
        if (width == 0 || height == 0 || picture.intrinsicWidth <= 0 || picture.intrinsicHeight <= 0) return
        val factor = contentScale.computeScaleFactor(
            Size(picture.intrinsicWidth.toFloat(), picture.intrinsicHeight.toFloat()),
            Size(width.toFloat(), height.toFloat()),
        )
        val scaled = IntSize(
            (picture.intrinsicWidth * factor.scaleX).roundToInt(),
            (picture.intrinsicHeight * factor.scaleY).roundToInt(),
        )
        val offset = alignment.align(scaled, IntSize(width, height), direction)
        imageMatrix = Matrix().apply {
            setScale(factor.scaleX, factor.scaleY)
            postTranslate(offset.x.toFloat(), offset.y.toFloat())
        }
    }
}

/** Shows a playing GIF/WebP drawable */
@Composable
internal fun AnimatedDrawable(
    drawable: Drawable,
    fit: Boolean,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = if (fit) ContentScale.Fit else ContentScale.Crop,
    alignment: Alignment = Alignment.Center,
) {
    val direction = LocalLayoutDirection.current
    AndroidView(
        factory = { context ->
            ScaledImageView(context).apply {
                // A view that scrolls back into the list starts its animation again
                addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
                    override fun onViewAttachedToWindow(view: View) {
                        (this@apply.drawable as? Animatable)?.takeIf { !it.isRunning }?.start()
                    }

                    override fun onViewDetachedFromWindow(view: View) = Unit
                })
            }
        },
        // A view may draw past its edges, and a picture that fills its box is larger than it
        modifier = modifier.clipToBounds(),
        update = { view ->
            if (view.drawable !== drawable) {
                view.setImageDrawable(drawable)
                (drawable as? Animatable)?.start()
            }
            view.place(contentScale, alignment, direction)
        },
    )
}

@Composable
fun ImageMessageView(
    media: ChatEntry.MediaContent,
    /** The message the picture is in, for the viewer's reply, react and forward */
    entry: ChatEntry? = null,
    isSticker: Boolean = false,
    isPrivateRoom: Boolean = true,
    spoiler: String? = null,
    onStickerTap: (() -> Unit)? = null,
    radius: Dp = 14.dp,
    /** "Hide media" from the message menu covers this picture until it is tapped */
    forceHidden: Boolean = false,
    onReveal: (() -> Unit)? = null,
) {
    val prefs = LocalPrefs.current
    val loader = LocalMedia.current
    val animatesMedia = LocalAnimatesMedia.current
    val viewerActions = LocalMediaViewerActions.current
    val mediaTimeline = LocalMediaTimeline.current
    var revealed by remember { mutableStateOf(false) }
    var showViewer by remember { mutableStateOf(false) }
    val interaction = remember { MutableInteractionSource() }
    val holding by interaction.collectIsPressedAsState()
    val hidden = forceHidden || mediaHidden(revealed, spoiler, isPrivateRoom)
    val canAnimate = media.isAnimated || isSticker || media.mimetype in listOf("image/gif", "image/webp", "image/apng")
    val animate = canAnimate && (prefs.autoplayGifs || holding || animatesMedia)

    var image by remember(media.source) { mutableStateOf<Bitmap?>(null) }
    var animated by remember(media.source) { mutableStateOf<Drawable?>(null) }
    var failure by remember(media.source) { mutableStateOf<MediaFailure?>(null) }
    var attempt by remember(media.source) { mutableIntStateOf(0) }
    LaunchedEffect(animate, showViewer, hidden, loader, attempt) {
        if (hidden || loader == null) return@LaunchedEffect
        // The full-screen viewer plays a GIF even when the timeline shows it still
        if ((animate || showViewer && canAnimate) && animated == null) animated = loader.animated(media.source)
        if (image == null) {
            loader.loadImage(media.source, if (animate) null else 800)
                .onSuccess {
                    image = it
                    failure = null
                }
                .onFailure { if (animated == null) failure = MediaFailure.of(it) }
        }
    }

    val maxWidth = if (isSticker) 160f else 260f
    val maxHeight = if (isSticker) 160f else 320f
    val width = media.width ?: maxWidth
    val height = media.height ?: (maxWidth * 0.75f)
    val scale = minOf(maxWidth / maxOf(width, 1f), maxHeight / maxOf(height, 1f), 1f)
    val shape = RoundedCornerShape(if (isSticker) 0.dp else radius)

    Box(
        Modifier
            .size(maxOf(width * scale, 60f).dp, maxOf(height * scale, 60f).dp)
            .clip(shape)
            .messageTap(interaction) {
                when {
                    hidden -> {
                        revealed = true
                        onReveal?.invoke()
                    }
                    failure != null -> {
                        failure = null
                        attempt += 1
                    }
                    isSticker && onStickerTap != null -> onStickerTap()
                    else -> showViewer = true
                }
            }
            .semantics { contentDescription = media.body },
        contentAlignment = Alignment.Center,
    ) {
        val bitmap = image
        val drawable = animated
        val failed = failure
        val blur = if (hidden) Modifier.blur(24.dp) else Modifier
        when {
            animate && drawable != null && !hidden -> AnimatedDrawable(
                drawable,
                fit = isSticker,
                modifier = Modifier.fillMaxSize().imageFadeIn(),
            )
            bitmap != null -> Image(
                bitmap.asImageBitmap(),
                null,
                Modifier.fillMaxSize().then(blur).imageFadeIn(),
                contentScale = if (isSticker) ContentScale.Fit else ContentScale.Crop,
            )
            failed != null && !hidden -> FailedPicture(failed)
            else -> {
                BlurhashPlaceholder(media.blurhash.takeIf { !hidden })
                if (!hidden) Spinner(color = theme.textMuted)
            }
        }
        if (hidden) {
            MaterialCover()
            if (spoiler != null) {
                SpoilerCover(spoiler)
            } else {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                    PhIcon("eye", tint = theme.textPrimary, size = WZ.SizeIcon.sm)
                    Text(tr("timeline.showMedia"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
                }
            }
        } else if (media.isAnimated && !animate) {
            Text(
                tr("composer.gif"),
                Modifier
                    .align(Alignment.TopStart)
                    .padding(WZ.Space.space3)
                    .background(theme.overlay, RoundedCornerShape(WZ.Radius.md))
                    .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1),
                style = wizardFont(WZ.FontSize.xs, FontWeight.Bold),
                color = theme.textOnAccent,
            )
        }
        val gifUrl = GifFavourites.receivedGifUrl(media.mimetype, media.source)
        if (!hidden && gifUrl != null) GifFavouriteStar(gifUrl, Modifier.align(Alignment.TopEnd))
    }
    if (showViewer) {
        RoomMediaViewer(
            mediaTimeline.takeIf { !isSticker && entry != null },
            MediaViewerItem(media, entry, placeholder = image, placeholderAnimated = animated.takeIf { canAnimate }, spoiler = spoiler),
            viewerActions.takeIf { !isSticker },
            isPrivateRoom = isPrivateRoom,
        ) {
            showViewer = false
        }
    }
}

/** The sender's BlurHash, or a plain tile without one, while a picture or video loads */
@Composable
internal fun BlurhashPlaceholder(hash: String?) {
    val image by produceState<Bitmap?>(null, hash) { value = hash?.let { MediaMetadata.blurhashImage(it) } }
    Box(Modifier.fillMaxSize().background(theme.fill)) {
        image?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds) }
    }
}

/**
 * A picture that could not be loaded: a warning tile (a lock when it couldn't be decrypted) that says why; tapping it tries again.
 * [compact] leaves only the icon, for small tiles.
 */
@Composable
internal fun FailedPicture(failure: MediaFailure, modifier: Modifier = Modifier, compact: Boolean = false) {
    val decrypt = failure == MediaFailure.Decrypt
    Column(
        modifier.fillMaxSize().background(theme.fill).padding(WZ.Space.space4),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space2, Alignment.CenterVertically),
    ) {
        PhIcon(
            if (decrypt) "lock" else "warning-circle",
            size = if (compact) WZ.SizeIcon.md else WZ.SizeIcon.xl,
            tint = if (decrypt) theme.textMuted else theme.warningColor,
        )
        if (!compact) {
            Text(
                tr(if (decrypt) "timeline.mediaDecryptFailed" else "timeline.mediaLoadFailed"),
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
                textAlign = TextAlign.Center,
            )
            Text(tr("common.retry"), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.accent)
        }
    }
}

/** A started download is given up after this long */
private const val DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000L

@Composable
fun VideoMessageView(
    media: ChatEntry.MediaContent,
    spoiler: String? = null,
    radius: Dp = WZ.Radius.lg,
    /** "Hide media" from the message menu covers the video until it is tapped */
    forceHidden: Boolean = false,
    onReveal: (() -> Unit)? = null,
) {
    val loader = LocalMedia.current
    val scope = rememberCoroutineScope()
    var revealed by remember { mutableStateOf(false) }
    var thumbnail by remember(media.source) { mutableStateOf<Bitmap?>(null) }
    var loading by remember { mutableStateOf(false) }
    var playing by remember { mutableStateOf<File?>(null) }
    var download by remember { mutableStateOf<Job?>(null) }
    var progress by remember { mutableStateOf<Float?>(null) }
    val width = 260f
    val ratio = (media.height ?: 9f) / maxOf(media.width ?: 16f, 1f)
    LaunchedEffect(media.thumbnail, loader) {
        val source = media.thumbnail ?: return@LaunchedEffect
        thumbnail = loader?.image(source, 600)
    }
    val description = tr("timeline.summary.video")
    Box(
        Modifier
            .size(width.dp, minOf(width * ratio, 340f).dp)
            .clip(RoundedCornerShape(radius))
            .background(theme.fill)
            .messageTap {
                if (forceHidden && !revealed) {
                    revealed = true
                    onReveal?.invoke()
                } else if (spoiler != null && !revealed) {
                    revealed = true
                } else if (!loading && loader != null) {
                    // Nothing is downloaded until now; the video plays as soon as it is ready
                    download = scope.launch {
                        loading = true
                        progress = null
                        try {
                            // The core reports how much has arrived; a stalled download needs a cap
                            playing = withTimeout(DOWNLOAD_TIMEOUT_MS) {
                                loader.file(media.source, media.filename, media.size) { p ->
                                    val total = p.total ?: media.size
                                    progress = if (total != null && total > 0) (p.received.toFloat() / total).coerceIn(0f, 1f) else null
                                }
                            }
                        } catch (e: TimeoutCancellationException) {
                            CopyToast.show(L10n.format("timeline.video.downloadFailed", e.message ?: ""), CopyToast.Kind.error)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            CopyToast.show(L10n.format("timeline.video.downloadFailed", e.message ?: ""), CopyToast.Kind.error)
                        } finally {
                            loading = false
                        }
                    }
                }
            }
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        val covered = (forceHidden || spoiler != null) && !revealed
        if (thumbnail == null) BlurhashPlaceholder(media.blurhash.takeIf { !covered })
        thumbnail?.let {
            Image(
                it.asImageBitmap(),
                null,
                Modifier.fillMaxSize().then(if (covered) Modifier.blur(24.dp) else Modifier).imageFadeIn(),
                contentScale = ContentScale.Crop,
            )
        }
        when {
            covered -> {
                MaterialCover()
                if (spoiler != null) {
                    SpoilerCover(spoiler)
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                        PhIcon("eye", tint = theme.textPrimary, size = WZ.SizeIcon.sm)
                        Text(tr("timeline.showMedia"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
                    }
                }
            }
            loading -> {
                val shown = progress
                if (shown == null) {
                    Spinner(color = theme.textOnAccent)
                } else {
                    CircularProgressIndicator(
                        progress = { shown },
                        color = theme.textOnAccent,
                        trackColor = theme.overlay,
                        strokeWidth = 3.dp,
                        modifier = Modifier.size(WZ.Space.space11),
                    )
                    Text(
                        "${(shown * 100).toInt()}%",
                        style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                        color = theme.textOnAccent,
                    )
                }
                val cancel = tr("timeline.video.cancelDownload")
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(WZ.Space.space3)
                        .clip(CircleShape)
                        .background(theme.overlay)
                        .clickable { download?.cancel() }
                        .semantics { contentDescription = cancel },
                ) {
                    PhIcon("x-circle", size = WZ.SizeIcon.md, tint = theme.textOnAccent)
                }
            }
            else -> {
                val play = tr("timeline.video.play")
                Box(
                    Modifier.size(WZ.Space.space11).background(theme.overlay, CircleShape).semantics { contentDescription = play },
                    contentAlignment = Alignment.Center,
                ) {
                    PhIcon("play", PhWeight.fill, size = WZ.SizeIcon.lg, tint = theme.textOnAccent)
                }
            }
        }
        // Size and length, so a big video is known before it is downloaded
        val details = listOfNotNull(
            media.size?.let { Formats.fileSize(it) },
            media.duration?.takeIf { it > 0 }?.let { Formats.duration(it) },
        ).joinToString(" · ")
        if (details.isNotEmpty()) {
            Text(
                details,
                Modifier.align(Alignment.BottomEnd).padding(WZ.Space.space4)
                    .background(theme.overlay, CircleShape)
                    .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1),
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.textOnAccent,
            )
        }
    }
    playing?.let { file -> VideoPlayer(file) { playing = null } }
}

/** Plays a downloaded video full screen */
@Composable
fun VideoPlayer(file: File, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val player = remember(file) {
        AudioPlayback.pauseCurrent()
        ExoPlayer.Builder(context).build().apply {
            setMediaItem(MediaItem.fromUri(Uri.fromFile(file)))
            prepare()
            playWhenReady = true
        }
    }
    DisposableEffect(player) { onDispose { player.release() } }
    FullScreenDialog(onDismiss, dark = true) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView(
                factory = { PlayerView(it).apply { this.player = player } },
                modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding(),
            )
            Box(Modifier.statusBarsPadding().padding(WZ.Space.space3)) {
                BarTextButton(tr("common.done"), onDismiss)
            }
        }
    }
}

@Composable
fun FileMessageView(media: ChatEntry.MediaContent, bubble: Boolean = false, ownBubble: Boolean = false) {
    if (TextFile.showsCard(media.filename, media.mimetype, media.size)) {
        TextFileCard(media, bubble, ownBubble)
    } else {
        FileRow(media, bubble, ownBubble)
    }
}

@Composable
private fun FileRow(media: ChatEntry.MediaContent, bubble: Boolean, ownBubble: Boolean) {
    val loader = LocalMedia.current
    val opener = rememberFileOpener()
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(false) }
    val kind = remember(media.filename, media.mimetype) { FilePreview.kind(media.filename, media.mimetype) }
    var preview by remember(media.source) { mutableStateOf<File?>(null) }
    preview?.let { file ->
        if (kind != null) {
            FilePreviewDialog(kind, file, media.filename, media.mimetype, onFallback = {
                preview = null
                opener.open(file, media.mimetype)
            }, onDismiss = { preview = null })
        }
    }
    Row(
        Modifier
            .widthIn(max = WZ.Size.sidebar)
            .clip(RoundedCornerShape(if (bubble) WZ.Radius.sm else WZ.Radius.lg))
            .background(theme.fill)
            .messageTap {
                if (loader == null || loading) return@messageTap
                scope.launch {
                    loading = true
                    val file = runCatching { loader.file(media.source, media.filename) }.getOrNull()
                    loading = false
                    if (file == null) return@launch
                    if (kind != null) preview = file else opener.open(file, media.mimetype)
                }
            }
            .padding(WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        Box(
            Modifier.size(WZ.Space.space10).background(theme.accent.copy(alpha = 0.14f), RoundedCornerShape(WZ.Radius.lg)),
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("file", size = WZ.SizeIcon.lg, tint = theme.accent)
        }
        Column(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            Text(
                media.filename,
                style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                color = if (ownBubble) theme.textOnAccent else theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            media.size?.let {
                Text(Formats.fileSize(it), style = wizardFont(WZ.FontSize.sm), color = if (ownBubble) theme.textOnAccent.copy(alpha = 0.75f) else theme.textMuted)
            }
        }
        Spacer(Modifier.weight(0.001f))
        if (loading) Spinner(size = WZ.SizeIcon.md)
    }
}

/** The start of a small text file in a monospace card, with the whole file one tap away */
@Composable
private fun TextFileCard(media: ChatEntry.MediaContent, bubble: Boolean, ownBubble: Boolean) {
    val session = LocalSession.current
    val loader = LocalMedia.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var head by remember(media.source) { mutableStateOf<String?>(null) }
    var full by remember(media.source) { mutableStateOf<String?>(null) }
    var expanded by remember(media.source) { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }

    LaunchedEffect(media.source, session.client) {
        val client = session.client ?: return@LaunchedEffect
        head = withContext(Dispatchers.IO) {
            runCatching { client.mediaHead(media.source, TextFile.PREVIEW_BYTES.toLong()) }
                .getOrNull()?.let(TextFile::decodeHead)
        }
    }

    val opener = rememberFileOpener()

    /** Saves the file, as Download in the message menu does; before Android 10 only pictures can be saved */
    fun download() {
        if (loader == null || loading) return
        scope.launch {
            loading = true
            try {
                val file = runCatching { loader.file(media.source, media.filename) }.getOrNull()
                when {
                    file == null -> CopyToast.show(L10n.format("common.somethingWentWrong"), CopyToast.Kind.error)
                    canSaveToDownloads || media.mimetype.orEmpty().startsWith("image/") ->
                        downloadMedia(context, media, file)
                    else -> opener.open(file, media.mimetype)
                }
            } finally {
                loading = false
            }
        }
    }

    var previewFile by remember(media.source) { mutableStateOf<File?>(null) }
    previewFile?.let { file ->
        FilePreviewDialog(FilePreviewKind.text, file, media.filename, media.mimetype, onFallback = {
            previewFile = null
            opener.open(file, media.mimetype)
        }, onDismiss = { previewFile = null })
    }

    fun preview() {
        if (loader == null || loading) return
        scope.launch {
            loading = true
            val file = runCatching { loader.file(media.source, media.filename) }.getOrNull()
            loading = false
            if (file != null) previewFile = file
        }
    }

    fun toggle() {
        if (loading) return
        if (expanded) {
            expanded = false
            return
        }
        val size = media.size
        if (full != null || (size != null && size <= TextFile.PREVIEW_BYTES)) {
            expanded = true
            return
        }
        scope.launch {
            loading = true
            val text = withContext(Dispatchers.IO) {
                runCatching { loader?.file(media.source, media.filename)?.readText() }
                    .getOrNull()?.let(TextFile::clampForCard)
            }
            loading = false
            if (text != null) {
                full = text
                expanded = true
            }
        }
    }

    Column(
        Modifier
            .widthIn(max = WZ.Size.sidebar)
            .clip(RoundedCornerShape(if (bubble) WZ.Radius.sm else WZ.Radius.lg))
            .background(theme.fill)
            .padding(WZ.Space.space4),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .heightIn(max = if (expanded) 360.dp else 108.dp)
                .verticalScroll(rememberScrollState()),
        ) {
            Text(
                (if (expanded) full ?: head else head).orEmpty(),
                style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = WZ.FontSize.sm),
                color = if (ownBubble) theme.textOnAccent else theme.textPrimary,
                maxLines = if (expanded) Int.MAX_VALUE else 5,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
            Column(
                Modifier.weight(1f).clickable(onClickLabel = tr("timeline.filePreview.open")) { preview() },
                verticalArrangement = Arrangement.spacedBy(WZ.Space.space1),
            ) {
                Text(
                    media.filename,
                    style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                    color = if (ownBubble) theme.textOnAccent else theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                media.size?.let {
                    Text(Formats.fileSize(it), style = wizardFont(WZ.FontSize.sm), color = if (ownBubble) theme.textOnAccent.copy(alpha = 0.75f) else theme.textMuted)
                }
            }
            if (head != null) {
                Text(
                    tr(if (expanded) "common.collapse" else "common.expand"),
                    Modifier.clickable { toggle() },
                    style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                    color = if (ownBubble) theme.textOnAccent else theme.accent,
                    maxLines = 1,
                )
            }
            if (loading) {
                Spinner(size = WZ.SizeIcon.md)
            } else {
                PhIcon(
                    "download-simple",
                    tint = theme.textMuted,
                    contentDescription = tr("common.download"),
                    modifier = Modifier.clickable { download() },
                )
            }
        }
    }
}

/** Plays one audio file */
class AudioPlayback(private val scope: CoroutineScope) {
    var isPlaying by mutableStateOf(false)
        private set
    var isLoading by mutableStateOf(false)
        private set
    var progress by mutableFloatStateOf(0f)
        private set
    private var player: MediaPlayer? = null
    private var file: File? = null
    private var loading: Job? = null

    fun toggle(load: suspend () -> File?) {
        if (isPlaying) {
            pause()
            return
        }
        if (isLoading) return
        if (current?.first !== this) claim(this, ::pause)
        file?.let { return play(it) }
        isLoading = true
        loading = scope.launch {
            val loaded = load()
            ensureActive()
            isLoading = false
            file = loaded
            loaded?.let { play(it) }
        }
    }

    private fun play(file: File) {
        val player = player ?: runCatching {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                setDataSource(file.path)
                prepare()
                setOnCompletionListener {
                    progress = 0f
                    this@AudioPlayback.release()
                }
            }
        }.getOrNull()?.also { player = it } ?: return
        player.start()
        isPlaying = true
    }

    fun pause() {
        player?.pause()
        isPlaying = false
        loading?.cancel()
        isLoading = false
    }

    /** Called while playing to move the waveform along */
    fun tick() {
        val player = player ?: return
        if (isPlaying && player.duration > 0) progress = player.currentPosition.toFloat() / player.duration
    }

    fun release() {
        pause()
        player?.release()
        player = null
        release(this)
    }

    companion object {
        /** What plays now, and how to pause it */
        private var current: Pair<Any, () -> Unit>? = null

        /** Pauses whatever else plays: [owner] is next */
        fun claim(owner: Any, pause: () -> Unit) {
            if (current?.first !== owner) pauseCurrent()
            current = owner to pause
        }

        fun release(owner: Any) {
            if (current?.first === owner) current = null
        }

        fun pauseCurrent() {
            val playing = current
            current = null
            playing?.second?.invoke()
        }
    }
}

/** The audio of an open room. It lives here because the lazy timeline drops rows that scroll away. */
class AudioPlaybacks(private val scope: CoroutineScope) {
    private val playbacks = mutableMapOf<String, AudioPlayback>()

    fun of(entry: ChatEntry): AudioPlayback {
        val galleryIndex = entry.id.indexOf('#').let { if (it < 0) "" else entry.id.substring(it) }
        val key = entry.eventId?.plus(galleryIndex) ?: entry.id
        // While it was still sending, the message had no event ID
        return playbacks.getOrPut(key) { playbacks.remove(entry.id) ?: AudioPlayback(scope) }
    }

    fun stopDeleted(entries: List<ChatEntry>) {
        if (playbacks.isEmpty()) return
        val deleted = entries.mapNotNullTo(HashSet()) { e -> e.eventId.takeIf { e.kind is ChatEntry.Kind.Redacted } }
        playbacks.keys.filter { it.substringBefore('#') in deleted }.forEach { playbacks.remove(it)?.release() }
    }

    fun release() {
        playbacks.values.forEach { it.release() }
        playbacks.clear()
    }
}

internal val LocalAudioPlaybacks = compositionLocalOf<AudioPlaybacks?> { null }

@Composable
internal fun rememberAudioPlaybacks(timeline: TimelineModel): AudioPlaybacks {
    val scope = rememberCoroutineScope()
    val playbacks = remember(timeline) { AudioPlaybacks(scope) }
    DisposableEffect(playbacks) { onDispose { playbacks.release() } }
    LaunchedEffect(playbacks, timeline.entries) { playbacks.stopDeleted(timeline.entries) }
    return playbacks
}

@Composable
fun AudioMessageView(entry: ChatEntry, media: ChatEntry.MediaContent, isVoice: Boolean, waveform: List<Float>) {
    val loader = LocalMedia.current
    val scope = rememberCoroutineScope()
    val own = remember { AudioPlayback(scope) }
    val playback = LocalAudioPlaybacks.current?.of(entry) ?: own
    DisposableEffect(own) { onDispose { own.release() } }
    LaunchedEffect(playback, playback.isPlaying) {
        while (playback.isPlaying && isActive) {
            playback.tick()
            delay(50)
        }
    }
    Row(
        Modifier.background(theme.fill, CircleShape).padding(WZ.Space.space4).padding(end = WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        val label = if (playback.isPlaying) tr("voiceMessagePlayer.pause") else tr("voiceMessagePlayer.play")
        Box(
            Modifier.touchTarget().size(WZ.Space.space10).clip(CircleShape).background(theme.accent)
                .messageTap {
                    playback.toggle { runCatching { loader?.file(media.source, media.filename) }.getOrNull() }
                }
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            if (playback.isLoading) {
                Spinner(size = WZ.SizeIcon.sm, color = theme.textOnAccent)
            } else {
                PhIcon(if (playback.isPlaying) "pause" else "play", PhWeight.fill, size = WZ.SizeIcon.sm, tint = theme.textOnAccent)
            }
        }
        if (isVoice || waveform.isNotEmpty()) {
            WaveformView(
                if (waveform.isEmpty()) List(32) { 0.3f } else waveform,
                playback.progress,
                Modifier.size(WZ.SizeAvatar.xxl, WZ.Space.space8),
            )
        } else {
            Text(
                media.filename,
                Modifier.widthIn(max = WZ.SizeAvatar.xxl),
                style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        media.duration?.let {
            Text(Formats.duration(it), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
        }
    }
}

/** Loudness bars of a voice message, filled up to [progress] */
@Composable
fun WaveformView(samples: List<Float>, progress: Float = 0f, modifier: Modifier = Modifier) {
    val played = theme.accent
    val rest = theme.textMuted.copy(alpha = 0.6f)
    androidx.compose.foundation.Canvas(modifier) {
        val barWidth = WZ.Space.space1.toPx()
        val step = 4.dp.toPx()
        val count = maxOf((size.width / step).toInt(), 1)
        val bars = resample(samples, count)
        bars.forEachIndexed { index, value ->
            val height = maxOf(3.dp.toPx(), value * size.height)
            drawRoundRect(
                color = if (index.toFloat() / bars.size < progress) played else rest,
                topLeft = Offset(index * step, (size.height - height) / 2),
                size = Size(barWidth, height),
                cornerRadius = CornerRadius(barWidth / 2),
            )
        }
    }
}

internal fun resample(samples: List<Float>, count: Int): List<Float> {
    if (samples.isEmpty()) return List(count) { 0.1f }
    return (0 until count).map { index ->
        val start = index * samples.size / count
        val end = maxOf(start + 1, (index + 1) * samples.size / count)
        minOf(1f, samples.subList(start, minOf(end, samples.size)).maxOrNull() ?: 0f)
    }
}

/**
 * A shared location. Android has no built-in map view, so it shows a pin card that opens the
 * location in the user's maps app.
 */
@Composable
fun LocationMessageView(geoUri: String, description: String?) {
    val context = LocalContext.current
    val parts = geoUri.removePrefix("geo:").split(';').firstOrNull()?.split(',')?.mapNotNull { it.toDoubleOrNull() }.orEmpty()
    if (parts.size < 2) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            PhIcon("map-pin", tint = theme.textPrimary)
            Text(description ?: geoUri, style = wizardFont(WZ.FontSize.lg), color = theme.textPrimary)
        }
        return
    }
    val (lat, lon) = parts
    Column(
        Modifier
            .width(WZ.Size.sidebar)
            .clip(RoundedCornerShape(WZ.Radius.lg))
            .messageTap {
                val label = Uri.encode(description ?: "")
                val uri = Uri.parse("geo:$lat,$lon?q=$lat,$lon${if (label.isEmpty()) "" else "($label)"}")
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (_: ActivityNotFoundException) {
                    context.startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse("https://www.openstreetmap.org/?mlat=$lat&mlon=$lon#map=16/$lat/$lon"))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                }
            },
    ) {
        Box(
            Modifier.fillMaxWidth().height(WZ.SizeAvatar.xxl).background(theme.accent.copy(alpha = 0.10f)),
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                PhIcon("map-pin", PhWeight.fill, size = WZ.SizeIcon.xl, tint = theme.accent)
                Text(
                    String.format(java.util.Locale.ROOT, "%.5f, %.5f", lat, lon),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                )
            }
        }
        Row(
            Modifier.fillMaxWidth().background(theme.fill).padding(WZ.Space.space4),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            PhIcon("map-pin", tint = theme.textPrimary)
            Text(
                description ?: tr("timeline.location"),
                Modifier.weight(1f),
                style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            PhIcon("arrow-square-out", tint = theme.textMuted)
        }
    }
}

@Composable
fun PollMessageView(poll: ChatEntry.PollContent, isOwn: Boolean, onVote: (String) -> Unit, onEnd: () -> Unit) {
    val hasVoted = poll.answers.any { it.votedByMe }
    val showsResults = poll.hasEnded || (poll.isDisclosed && hasVoted)
    Column(
        Modifier.widthIn(max = WZ.Size.panel).background(theme.fill, RoundedCornerShape(WZ.Radius.xl)).padding(WZ.Space.space5),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            PhIcon("chart-bar-horizontal", tint = theme.textPrimary)
            Text(poll.question, style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold), color = theme.textPrimary)
        }
        poll.answers.forEach { answer ->
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(WZ.Radius.lg))
                    .background(theme.fill.copy(alpha = theme.fill.alpha * 0.6f))
                    .then(if (poll.hasEnded) Modifier else Modifier.messageTap { onVote(answer.id) })
                    .padding(WZ.Space.space4),
                verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                    PhIcon(
                        if (answer.votedByMe) "check-circle" else "circle",
                        if (answer.votedByMe) PhWeight.fill else PhWeight.regular,
                        tint = if (answer.votedByMe) theme.accent else theme.textMuted,
                    )
                    Text(answer.text, Modifier.weight(1f), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                    if (showsResults) {
                        Text("${answer.votes}", style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
                    }
                }
                if (showsResults) {
                    Box(Modifier.fillMaxWidth().height(WZ.Space.space3).clip(CircleShape).background(theme.fill)) {
                        Box(
                            Modifier.fillMaxHeight()
                                .fillMaxWidth(answer.votes.toFloat() / maxOf(poll.totalVotes, 1))
                                .clip(CircleShape)
                                .background(theme.accent),
                        )
                    }
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                when {
                    poll.hasEnded -> tr("timeline.finalResultsVotes", "${poll.totalVotes}")
                    showsResults || hasVoted -> tr("timeline.votes", "${poll.totalVotes}")
                    else -> tr("timeline.tapAnOptionTo")
                },
                Modifier.weight(1f),
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
            )
            if (isOwn && !poll.hasEnded) {
                Text(
                    tr("timeline.poll.end"),
                    Modifier.messageTap(onClick = onEnd),
                    style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                    color = theme.control,
                )
            }
        }
    }
}

/** The fill behind a bubble: yours a deep accent, others' a light tint of it on the raised surface */
@Composable
internal fun bubbleFill(own: Boolean): Color =
    if (own) lerp(Color.Black, theme.accent, 0.78f) else lerp(theme.bgTertiary, theme.accent, 0.14f)

/** A forwarded message: a bar down the side and "Forwarded" above it */
@Composable
fun ForwardedFrame(forwarded: Boolean, scale: Float = 1f, content: @Composable () -> Unit) {
    if (!forwarded) return content()
    Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
        Box(Modifier.width(WZ.Space.space1).fillMaxHeight().background(theme.accent, CircleShape))
        Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            ForwardedLabel(scale)
            content()
        }
    }
}

@Composable
private fun ForwardedLabel(scale: Float) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
        PhIcon("arrow-bend-up-right", tint = theme.textMuted, size = WZ.SizeIcon.xs * scale)
        Text(
            tr("timeline.forwardedLabel"),
            style = wizardFont(WZ.FontSize.sm * scale).copy(fontStyle = FontStyle.Italic),
            color = theme.textMuted,
        )
    }
}

/** A quoted message on one line: the sender's colour, then the text. Tapping it jumps to the original. */
@Composable
fun ReplyQuoteView(
    quote: ChatEntry.ReplyQuote,
    end: Boolean = false,
    bubble: Boolean = false,
    isPrivateRoom: Boolean = true,
    onJump: (() -> Unit)? = null,
) {
    val scale = LocalPrefs.current.chatScale
    val roles = LocalRoomRoles.current
    val bar = if (bubble) 2.dp else 3.dp
    val kind = quote.mediaKind
    val media = quote.media
    // A quoted picture or video stays covered the same way it would be in the timeline
    val visual = kind == ChatEntry.ReplyQuote.MediaKind.image || kind == ChatEntry.ReplyQuote.MediaKind.sticker || kind == ChatEntry.ReplyQuote.MediaKind.video
    val hidden = visual && mediaHidden(false, if (quote.spoiler) "" else null, isPrivateRoom)
    val text = when {
        quote.undecryptable -> tr("timeline.couldNotDecrypt")
        media != null && (kind == ChatEntry.ReplyQuote.MediaKind.image || kind == ChatEntry.ReplyQuote.MediaKind.video) -> media.caption ?: quote.text
        media != null && kind == ChatEntry.ReplyQuote.MediaKind.sticker -> media.body
        // Voice messages read "Voice message" rather than their file name
        kind == ChatEntry.ReplyQuote.MediaKind.audio -> quote.text
        media != null && kind != null -> media.filename
        else -> quote.text
    }
    Row(
        Modifier
            .then(if (end) Modifier else Modifier.fillMaxWidth())
            .height(IntrinsicSize.Min)
            .padding(bottom = WZ.Space.space2)
            .then(if (onJump != null) Modifier.clickable(onClick = onJump) else Modifier),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!end) Box(Modifier.width(bar).fillMaxHeight().background(theme.accent, RoundedCornerShape(2.dp)))
        if (kind != null && media != null) ReplyMediaTile(kind, media, hidden)
        Text(
            buildAnnotatedString {
                if (quote.senderName.isNotEmpty()) {
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = if (bubble) theme.textMuted else (roles.colorOf(quote.sender) ?: nameColor(quote.colorId)))) {
                        append(quote.senderName)
                    }
                    append(": ")
                }
                if (quote.undecryptable) {
                    withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(text) }
                } else {
                    appendWithEmotes(text.ifEmpty { tr("timeline.originalMessage") }, quote.emotes)
                }
            },
            style = wizardFont((if (bubble) WZ.FontSize.sm else WZ.FontSize.md) * scale),
            color = theme.textMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = if (end) TextAlign.End else TextAlign.Start,
            inlineContent = emojiContent(quote.emotes.values),
        )
        if (end) Box(Modifier.width(bar).fillMaxHeight().background(theme.accent, RoundedCornerShape(2.dp)))
    }
}

/** The quoted message's picture (or video thumbnail) as a small tile; an icon for audio, files and covered media */
@Composable
private fun ReplyMediaTile(kind: ChatEntry.ReplyQuote.MediaKind, media: ChatEntry.MediaContent, hidden: Boolean) {
    val loader = LocalMedia.current
    val sticker = kind == ChatEntry.ReplyQuote.MediaKind.sticker
    val source = when {
        hidden -> null
        kind == ChatEntry.ReplyQuote.MediaKind.image || sticker -> media.source
        kind == ChatEntry.ReplyQuote.MediaKind.video -> media.thumbnail
        else -> null
    }
    var thumb by remember(source) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(source, loader) {
        if (source != null && loader != null) thumb = loader.image(source, 96)
    }
    val shape = RoundedCornerShape(if (sticker) 0.dp else 4.dp)
    Box(Modifier.size(36.dp).clip(shape), contentAlignment = Alignment.Center) {
        val bitmap = thumb
        if (bitmap != null) {
            Image(bitmap.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = if (sticker) ContentScale.Fit else ContentScale.Crop)
        } else {
            Box(Modifier.fillMaxSize().background(theme.fill, shape))
            val icon = when {
                hidden -> "eye-slash"
                kind == ChatEntry.ReplyQuote.MediaKind.video -> "video-camera"
                kind == ChatEntry.ReplyQuote.MediaKind.audio -> "waveform"
                kind == ChatEntry.ReplyQuote.MediaKind.file -> "file"
                else -> "image"
            }
            PhIcon(icon, tint = theme.textMuted, size = WZ.SizeIcon.sm)
        }
    }
}

/** A reaction's emoji, or its custom image */
@Composable
fun ReactionGlyph(key: String, size: Dp = WZ.SizeIcon.sm) {
    if (key.startsWith("mxc://")) {
        PackThumb(key, Modifier.size(size * 1.2f))
    } else {
        Text(key, fontSize = size.value.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * The reaction chips under a message. A tap adds or removes your reaction, a long press opens the details ([onDetails]).
 * The last chip picks another reaction ([onAdd]).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ReactionsBar(
    reactions: List<ChatEntry.ReactionGroup>,
    bubble: Boolean = false,
    own: Boolean = false,
    onDetails: (() -> Unit)? = null,
    onAdd: (() -> Unit)? = null,
    onToggle: (String) -> Unit,
) {
    FlowRow(
        Modifier
            // Bubble layout: half the chip hangs off the bubble's bottom edge on the bubble's side (Messenger style);
            // 22dp is half of the 44dp touch box the chip is centred in
            .then(if (bubble) Modifier.offset(y = (-22).dp) else Modifier)
            .then(if (bubble && own) Modifier.fillMaxWidth() else Modifier),
        horizontalArrangement = if (bubble && own) {
            Arrangement.spacedBy(WZ.Space.space2, Alignment.End)
        } else {
            Arrangement.spacedBy(WZ.Space.space2)
        },
    ) {
        reactions.forEach { reaction ->
            val mine = reaction.reactedByMe
            // The chip is 30 dp tall but its touch area is 44 dp
            val messageLongPress = LocalMessageLongPress.current
            Box(
                Modifier
                    .heightIn(min = 44.dp)
                    .combinedClickable(
                        interactionSource = null,
                        indication = null,
                        onLongClickLabel = tr("timeline.reactions"),
                        onLongClick = onDetails ?: messageLongPress,
                        onClick = { onToggle(reaction.key) },
                    )
                    .semantics { contentDescription = "${reaction.key} ${reaction.count}" },
                contentAlignment = Alignment.Center,
            ) {
                ReactionChip(mine, bubble) {
                    ReactionGlyph(reaction.key, 18.dp)
                    Text(
                        "${reaction.count}",
                        style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                        color = if (mine) theme.textPrimary else theme.textMuted,
                    )
                }
            }
        }
        if (onAdd != null) {
            Box(
                Modifier
                    .heightIn(min = 44.dp)
                    .clickable(interactionSource = null, indication = null, onClick = onAdd),
                contentAlignment = Alignment.Center,
            ) {
                ReactionChip(mine = false, bubble) {
                    PhIcon("smiley", PhWeight.fill, size = 18.dp, tint = theme.textMuted, contentDescription = tr("timeline.addReaction"))
                }
            }
        }
    }
}

@Composable
private fun ReactionChip(mine: Boolean, bubble: Boolean, content: @Composable RowScope.() -> Unit) {
    val shape = RoundedCornerShape(WZ.Radius.md)
    Row(
        Modifier
            .height(30.dp)
            .clip(shape)
            // Over a bubble, its colour must not show through
            .then(if (bubble) Modifier.background(theme.bgPrimary) else Modifier)
            .background(if (mine) theme.accent.copy(alpha = 0.18f) else theme.fill)
            .border(WZ.BorderWidth.thin, if (mine) theme.accent else Color.Transparent, shape)
            .padding(horizontal = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        content = content,
    )
}

/**
 * Every reaction on a message: a row of pills (tap one to add or remove your reaction, "+" to pick another) and
 * everyone who reacted, you first; tapping your own row removes that reaction.
 */
@Composable
fun ReactionDetailsSheet(
    reactions: List<ChatEntry.ReactionGroup>,
    roomId: String,
    canReact: Boolean = true,
    onToggle: (String) -> Unit,
    onAdd: () -> Unit,
    onDismiss: () -> Unit,
) {
    val me = LocalSession.current.userId
    val total = reactions.sumOf { it.count }
    val reactors = reactions
        .flatMap { group -> group.senders.map { it to group.key } }
        .sortedBy { (userId, _) -> if (userId == me) 0 else 1 }
    WizardSheet(onDismiss) {
        Text(
            trPlural("timeline.reactionCount", total, total),
            Modifier.padding(horizontal = WZ.Space.space6).padding(bottom = WZ.Space.space5),
            style = wizardFont(WZ.FontSize.xl, FontWeight.Bold),
            color = theme.textPrimary,
        )
        Row(
            Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = WZ.Space.space6),
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            if (canReact) {
                ReactionPill(false, tr("timeline.addReaction"), true, onAdd) {
                    Box {
                        PhIcon("smiley", tint = theme.textMuted, size = WZ.SizeIcon.md)
                        PhIcon(
                            "plus",
                            PhWeight.bold,
                            size = WZ.SizeIcon.xs * 0.7f,
                            tint = theme.textMuted,
                            modifier = Modifier.align(Alignment.TopEnd).offset(x = WZ.Space.space2, y = -WZ.Space.space1),
                        )
                    }
                }
            }
            reactions.forEach { group ->
                ReactionPill(group.reactedByMe, "${group.key} ${group.count}", canReact, { onToggle(group.key) }) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                        ReactionGlyph(group.key, WZ.SizeIcon.md)
                        Text("${group.count}", style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold))
                    }
                }
            }
        }
        LazyColumn(
            Modifier.fillMaxWidth().heightIn(max = 560.dp).navigationBarsPadding().padding(top = WZ.Space.space4),
        ) {
            items(reactors, key = { (userId, key) -> "$userId\u0000$key" }) { (userId, key) ->
                ReactorRow(roomId, userId, key, isMe = userId == me) { if (canReact) onToggle(key) }
            }
        }
    }
}

@Composable
private fun ReactionPill(selected: Boolean, label: String, enabled: Boolean, onClick: () -> Unit, content: @Composable () -> Unit) {
    Box(
        Modifier
            .defaultMinSize(minWidth = WZ.Space.space12, minHeight = WZ.Space.space10)
            .clip(CircleShape)
            .background(if (selected) theme.accent.copy(alpha = 0.18f) else theme.fill)
            .border(WZ.BorderWidth.thin, if (selected) theme.accent else theme.border, CircleShape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = WZ.Space.space5)
            .semantics {
                contentDescription = label
                this.selected = selected
            },
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(LocalContentColor provides if (selected) theme.accent else theme.textPrimary) {
            content()
        }
    }
}

@Composable
private fun ReactorRow(roomId: String, userId: String, key: String, isMe: Boolean, onRemove: () -> Unit) {
    val session = LocalSession.current
    var name by remember(userId) { mutableStateOf<String?>(null) }
    LaunchedEffect(userId) { if (!isMe) name = session.memberProfile(userId, roomId).name }
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = isMe, onClick = onRemove)
            .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        ReceiptAvatar(roomId, userId, WZ.SizeAvatar.md)
        Column(Modifier.weight(1f)) {
            Text(
                if (isMe) tr("nav.you") else name ?: userId,
                style = wizardFont(WZ.FontSize.lg, FontWeight.Medium),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (isMe) {
                Text(tr("timeline.reactionTapToRemove"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1)
            }
        }
        ReactionGlyph(key, WZ.SizeIcon.lg)
    }
}

@Composable
fun ReadReceiptsView(roomId: String, userIds: List<String>, readAt: Map<String, java.time.Instant> = emptyMap(), modifier: Modifier = Modifier) {
    var showList by remember { mutableStateOf(false) }
    val label = L10n.format("timeline.seenBy", userIds.size)
    // Up to four faces; with more, three and a "+N" for the rest
    val visible = userIds.take(if (userIds.size > 4) 3 else 4)
    val overflow = userIds.size - visible.size
    Row(
        modifier
            .clickable { showList = true }
            .padding(vertical = WZ.Space.space1)
            .semantics { contentDescription = label },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(-WZ.Space.space2),
    ) {
        visible.forEach { userId ->
            Box(Modifier.border(WZ.BorderWidth.thin, theme.bgPrimary, CircleShape)) {
                ReceiptAvatar(roomId, userId, 16.dp)
            }
        }
        if (overflow > 0) {
            Text(
                "+$overflow",
                Modifier.padding(start = WZ.Space.space4),
                style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold),
                color = theme.textMuted,
            )
        }
    }
    if (showList) {
        WizardSheet({ showList = false }) {
            Text(
                tr("timeline.seenByTitle"),
                Modifier.fillMaxWidth().padding(bottom = WZ.Space.space4),
                style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold),
                color = theme.textPrimary,
                textAlign = TextAlign.Center,
            )
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 560.dp).navigationBarsPadding()) {
                items(userIds, key = { it }) { userId ->
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
                    ) {
                        ReceiptAvatar(roomId, userId, 32.dp)
                        ReceiptName(roomId, userId, Modifier.weight(1f))
                        readAt[userId]?.let { date ->
                            Text(
                                if (Formats.isToday(date)) Formats.time(date) else Formats.abbreviatedDateTime(date),
                                style = wizardFont(WZ.FontSize.sm),
                                color = theme.textMuted,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** The room's threads with unread replies, by root event id, for the dots on thread pills */
val LocalThreadUnreads = compositionLocalOf { emptyMap<String, ThreadUnread>() }

@Composable
fun ThreadSummaryBadge(thread: ThreadSummaryView, roomId: String, rootId: String?, bubble: Boolean = false, onOpen: () -> Unit) {
    val unread = rootId?.let { LocalThreadUnreads.current[it] }
    val latest = thread.latestSummary?.lineSequence()?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }
    val preview = when {
        thread.latestRedacted -> tr("timeline.messageDeleted")
        latest != null -> (thread.latestPersona?.displayName ?: thread.latestSenderName)?.let { "$it: $latest" } ?: latest
        thread.latestUndecryptable -> tr("timeline.couldNotDecrypt")
        else -> null
    }
    val hint = tr("timeline.openThread")
    Row(
        Modifier
            .padding(top = WZ.Space.space2)
            .then(if (bubble) Modifier.fillMaxWidth() else Modifier.widthIn(max = WZ.Size.panel))
            .clip(RoundedCornerShape(if (bubble) WZ.Radius.xl else WZ.Radius.lg))
            .background(theme.fill)
            .messageTap(onClick = onOpen)
            .semantics { onClick(label = hint) { onOpen(); true } }
            .padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        thread.latestSender?.let {
            Box {
                ReceiptAvatar(roomId, it, WZ.SizeAvatar.xs, thread.latestPersona)
                // Unread replies: an accent dot, red when one mentions the user
                if (unread != null) {
                    UnreadDot(
                        unread.mentions > 0,
                        Modifier
                            .align(Alignment.BottomEnd)
                            .offset(x = WZ.Space.space1, y = WZ.Space.space1)
                            .border(WZ.BorderWidth.thick, theme.fill, CircleShape),
                    )
                }
            }
        }
        Text(
            trPlural("timeline.threadReplies", thread.replies.toInt(), thread.replies.toInt()),
            style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
            color = theme.accent,
        )
        preview?.let {
            Text(
                it,
                Modifier.weight(1f, fill = false),
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        PhIcon("caret-right", size = WZ.SizeIcon.xs, tint = theme.textMuted, weight = PhWeight.bold)
    }
}

@Composable
private fun ReceiptAvatar(roomId: String, userId: String, size: Dp, persona: PersonaView? = null) {
    val session = LocalSession.current
    var name by remember(userId) { mutableStateOf<String?>(null) }
    var url by remember(userId) { mutableStateOf<String?>(null) }
    LaunchedEffect(userId) {
        val profile = session.memberProfile(userId, roomId)
        name = profile.name
        url = profile.avatarUrl
    }
    Avatar(persona?.displayName ?: name ?: userId, persona.avatar(url), size, id = userId)
}

@Composable
private fun ReceiptName(roomId: String, userId: String, modifier: Modifier = Modifier) {
    val session = LocalSession.current
    var name by remember(userId) { mutableStateOf<String?>(null) }
    LaunchedEffect(userId) { name = session.memberProfile(userId, roomId).name }
    Column(modifier) {
        Text(name ?: userId, style = wizardFont(WZ.FontSize.lg, FontWeight.Medium), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (name != null) {
            Text(userId, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
