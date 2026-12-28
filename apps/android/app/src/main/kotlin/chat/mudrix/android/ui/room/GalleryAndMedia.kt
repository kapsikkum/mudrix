package chat.mudrix.android.ui.room

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.drawable.Drawable
import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBarsIgnoringVisibility
import androidx.compose.foundation.layout.statusBarsIgnoringVisibility
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlinx.coroutines.flow.first
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.matrix.MediaVisibility
import chat.mudrix.android.matrix.HiddenMedia
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.android.media.FilePreview
import chat.mudrix.android.matrix.Emoji
import chat.mudrix.android.matrix.MediaFailure
import chat.mudrix.android.matrix.MediaLoader
import chat.mudrix.android.matrix.PacksStore
import chat.mudrix.android.matrix.RecentEmoji
import chat.mudrix.android.matrix.TimelineModel
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.composer.MediaPicker
import chat.mudrix.android.ui.composer.MediaPickerTab
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.SegmentedPicker
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.copyToClipboard
import chat.mudrix.android.ui.shimmer
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ

@Composable
fun SpoilerCover(reason: String) {
    val hint = tr("timeline.tapToReveal")
    Column(
        Modifier.padding(WZ.Space.space4).semantics { contentDescription = "$reason $hint" },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        if (reason.isNotEmpty()) {
            Text(
                reason,
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textPrimary,
                textAlign = TextAlign.Center,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(
            Modifier.background(theme.overlay, CircleShape).padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space2),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
        ) {
            PhIcon("eye-slash", size = WZ.SizeIcon.sm, tint = theme.textOnAccent)
            Text(tr("timeline.spoilerMedia"), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textOnAccent)
        }
    }
}

/** Several pictures (and videos) sent together, as one grid */
@Composable
fun GalleryGridView(
    items: List<ChatEntry>,
    isPrivateRoom: Boolean = true,
    /** "Hide media" from the message menu covers every picture until one is tapped */
    forceHidden: Boolean = false,
    onReveal: (() -> Unit)? = null,
    /** Bubble layout: the grid is clipped by the bubble, with tighter gaps */
    isBubble: Boolean = false,
) {
    var openIndex by remember { mutableStateOf<Int?>(null) }
    val galleryLongPress = LocalGalleryLongPress.current
    val viewerActions = LocalMediaViewerActions.current
    val mediaTimeline = LocalMediaTimeline.current
    val all = items.mapNotNull { entry ->
        when (val kind = entry.kind) {
            is ChatEntry.Kind.Image -> Triple(entry, kind.media, false)
            is ChatEntry.Kind.Video -> Triple(entry, kind.media, true)
            else -> null
        }
    }
    val visible = all.take(MAX_VISIBLE)
    val extra = all.size - visible.size
    GalleryLayout(
        visible.size + if (extra > 0) 1 else 0,
        gap = if (isBubble) WZ.Space.space1 else WZ.Space.space2,
        // The web's gallery is at most 400 wide
        Modifier
            .widthIn(max = 400.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(if (isBubble) 0.dp else WZ.Radius.lg))
            .semantics { contentDescription = L10n.format("timeline.photos", all.size) },
    ) { index, modifier ->
        val item = visible.getOrNull(index)
        // The bubble clips the whole grid with its own corners
        val shaped = modifier.clip(RoundedCornerShape(if (isBubble) 0.dp else WZ.Radius.md))
        if (item == null) {
            GalleryMoreTile(extra, shaped) { openIndex = MAX_VISIBLE }
        } else {
            val (entry, media, isVideo) = item
            // A long press opens the menu of the picture pressed, not the gallery's first
            val longPress = galleryLongPress?.let { { it(entry) } } ?: LocalMessageLongPress.current
            CompositionLocalProvider(LocalMessageLongPress provides longPress) {
                Box(shaped) {
                    GalleryTile(media, isVideo, entry.mediaSpoiler, isPrivateRoom, forceHidden, onReveal) { openIndex = index }
                }
            }
        }
    }
    openIndex?.let { start ->
        val viewerItems = all.map { (entry, media, isVideo) -> MediaViewerItem(media, entry, isVideo) }
        viewerItems.getOrNull(start)?.let { item ->
            RoomMediaViewer(
                mediaTimeline,
                item,
                viewerActions,
                fallback = viewerItems,
                saveAll = all.map { it.second }.takeIf { it.size > 1 },
                isPrivateRoom = isPrivateRoom,
            ) { openIndex = null }
        }
    }
}

private const val MAX_VISIBLE = 8

/**
 * The arrangement of a gallery's tiles: two columns of squares, three from five tiles. Three pictures are one tall
 * tile with two squares stacked beside it.
 */
@Composable
private fun GalleryLayout(count: Int, gap: Dp, modifier: Modifier = Modifier, tile: @Composable (Int, Modifier) -> Unit) {
    if (count == 3) {
        Row(modifier.aspectRatio(1f), horizontalArrangement = Arrangement.spacedBy(gap)) {
            tile(0, Modifier.weight(1f).fillMaxHeight())
            Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(gap)) {
                tile(1, Modifier.weight(1f).fillMaxWidth())
                tile(2, Modifier.weight(1f).fillMaxWidth())
            }
        }
        return
    }
    val columns = if (count >= 5) 3 else 2
    Column(modifier, verticalArrangement = Arrangement.spacedBy(gap)) {
        for (start in 0 until count step columns) {
            Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                for (index in start until start + columns) {
                    val square = Modifier.weight(1f).aspectRatio(1f)
                    if (index < count) tile(index, square) else Spacer(square)
                }
            }
        }
    }
}

/** The "+N" tile that closes a gallery with more pictures than the eight shown */
@Composable
private fun GalleryMoreTile(count: Int, modifier: Modifier, onOpen: () -> Unit) {
    Box(
        modifier.background(theme.fill).background(theme.overlay).messageTap(onClick = onOpen),
        contentAlignment = Alignment.Center,
    ) {
        Text("+$count", style = wizardFont(WZ.FontSize.lg, FontWeight.Bold), color = theme.textOnAccent)
    }
}

/** Set by a message row whose gallery pictures are separate events, so each one's long press opens its own menu */
internal val LocalGalleryLongPress = compositionLocalOf<((ChatEntry) -> Unit)?> { null }

@Composable
private fun GalleryTile(
    media: ChatEntry.MediaContent,
    isVideo: Boolean,
    spoiler: String?,
    isPrivateRoom: Boolean,
    forceHidden: Boolean = false,
    onReveal: (() -> Unit)? = null,
    onOpen: () -> Unit,
) {
    val loader = LocalMedia.current
    var image by remember(media.source) { mutableStateOf<Bitmap?>(null) }
    var failure by remember(media.source) { mutableStateOf<MediaFailure?>(null) }
    var revealed by remember { mutableStateOf(false) }
    val hidden = forceHidden || mediaHidden(revealed, spoiler, isPrivateRoom)
    LaunchedEffect(hidden, loader) {
        if (hidden || loader == null) return@LaunchedEffect
        // A video is only downloaded to be played
        val source = if (isVideo) media.thumbnail else media.thumbnail ?: media.source
        if (source != null) {
            loader.loadImage(source, 400)
                .onSuccess {
                    image = it
                    failure = null
                }
                .onFailure { failure = MediaFailure.of(it) }
        }
    }
    Box(
        Modifier.fillMaxSize().background(theme.fill).clipToBounds().messageTap {
            if (hidden) {
                revealed = true
                onReveal?.invoke()
            } else {
                onOpen()
            }
        },
        contentAlignment = Alignment.Center,
    ) {
        image?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize().imageFadeIn(), contentScale = ContentScale.Crop) }
        val failed = failure
        // The tile opens the viewer, which says what went wrong and can try again
        if (image == null && failed != null && !hidden) FailedPicture(failed, compact = true)
        if (hidden) {
            MaterialCover()
            PhIcon(if (spoiler != null) "eye-slash" else "eye", tint = theme.textPrimary)
        } else if (isVideo) {
            val play = tr("timeline.video.play")
            Box(
                Modifier.size(WZ.Space.space10).background(theme.overlay, CircleShape).semantics { contentDescription = play },
                contentAlignment = Alignment.Center,
            ) {
                PhIcon("play", PhWeight.fill, size = WZ.SizeIcon.md, tint = theme.textOnAccent)
            }
            media.duration?.takeIf { it > 0 }?.let {
                Text(
                    Formats.duration(it),
                    Modifier
                        .align(Alignment.BottomStart)
                        .padding(WZ.Space.space2)
                        .background(theme.overlay, CircleShape)
                        .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1),
                    style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold),
                    color = theme.textOnAccent,
                )
            }
        }
    }
}

/** One page of the full-screen viewer; [entry] is the message it belongs to, for the actions */
data class MediaViewerItem(
    val media: ChatEntry.MediaContent,
    val entry: ChatEntry? = null,
    val isVideo: Boolean = false,
    /** What the timeline already shows, kept up while the full-size picture loads */
    val placeholder: Bitmap? = null,
    val placeholderAnimated: Drawable? = null,
    val spoiler: String? = entry?.mediaSpoiler,
    /** Covered until tapped: a spoiler, media hidden from the message menu, or media this room doesn't show */
    val covered: Boolean = spoiler != null,
    val id: String = entry?.id ?: "${media.filename}|${media.source}",
)

/** Every picture and video of [entries], oldest first, with galleries taken apart */
internal fun roomMedia(entries: List<ChatEntry>): List<MediaViewerItem> {
    val result = mutableListOf<MediaViewerItem>()
    fun collect(entry: ChatEntry) {
        when (val kind = entry.kind) {
            is ChatEntry.Kind.Image -> if (entry.galleryItems.size >= 2) entry.galleryItems.forEach(::collect) else result += MediaViewerItem(kind.media, entry)
            is ChatEntry.Kind.Video -> result += MediaViewerItem(kind.media, entry, isVideo = true)
            is ChatEntry.Kind.Gallery -> kind.items.forEach(::collect)
            else -> {}
        }
    }
    entries.forEach(::collect)
    return result.distinctBy { it.id }
}

/** What the viewer can do with a picture's message; each one left null is not offered */
class MediaViewerActions(
    val reply: ((ChatEntry) -> Unit)? = null,
    val react: ((String, ChatEntry) -> Unit)? = null,
    val moreReactions: ((ChatEntry) -> Unit)? = null,
    val forward: ((ChatEntry) -> Unit)? = null,
    val showInChat: ((ChatEntry) -> Unit)? = null,
    val openAllMedia: (() -> Unit)? = null,
)

/** The actions of the room a picture is opened from */
internal val LocalMediaViewerActions = compositionLocalOf<MediaViewerActions?> { null }

/** The timeline a picture is opened from, so the viewer can page through all of the room's media */
internal val LocalMediaTimeline = compositionLocalOf<TimelineModel?> { null }

/**
 * Opens [start] among all pictures and videos of [model]'s timeline, loading older ones as you get near the oldest,
 * or among [fallback] when the picture isn't in that timeline. [saveAll] offers saving those files together.
 */
@Composable
fun RoomMediaViewer(
    model: TimelineModel?,
    start: MediaViewerItem,
    actions: MediaViewerActions?,
    fallback: List<MediaViewerItem> = listOf(start),
    saveAll: List<ChatEntry.MediaContent>? = null,
    isPrivateRoom: Boolean = true,
    onDismiss: () -> Unit,
) {
    val visibility = LocalPrefs.current.mediaVisibility
    val entries = model?.entries
    val all = remember(entries) { entries?.let(::roomMedia).orEmpty() }
    val found = all.any { it.id == start.id }
    val roomHides = when (visibility) {
        MediaVisibility.always -> false
        MediaVisibility.private -> !isPrivateRoom
        MediaVisibility.never -> true
    }
    val items = remember(all, found, start, fallback, roomHides) {
        if (!found) {
            fallback
        } else {
            all.map {
                if (it.id == start.id) {
                    it.copy(placeholder = start.placeholder, placeholderAnimated = start.placeholderAnimated)
                } else {
                    it.copy(covered = it.covered || roomHides || HiddenMedia.isHidden(it.entry?.eventId))
                }
            }
        }
    }
    val startIndex = remember { items.indexOfFirst { it.id == start.id }.coerceAtLeast(0) }
    val loadOlder: (suspend () -> Unit)? = if (found && model != null && !model.reachedStart) ({ model.paginateBackwards() }) else null
    MediaViewer(items, startIndex, actions, saveAll, loadOlder, onDismiss)
}

/** Swipes through pictures (and videos) full screen; with [actions], the picture's message can be replied to, reacted to and forwarded */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MediaViewer(
    items: List<MediaViewerItem>,
    startIndex: Int,
    actions: MediaViewerActions? = null,
    /** Files the top bar can save together into a folder; null hides the button */
    saveAll: List<ChatEntry.MediaContent>? = null,
    /** Loads older pictures in front of [items]; null when there are none to load */
    onLoadOlder: (suspend () -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val latestItems by rememberUpdatedState(items)
    val pager = rememberPagerState(initialPage = startIndex) { latestItems.size }
    var currentId by remember { mutableStateOf(items.getOrNull(startIndex)?.id) }
    // The picture you opened was already uncovered in the chat
    val revealed = remember { mutableStateMapOf<String, Boolean>().apply { currentId?.let { put(it, true) } } }
    val strip = rememberLazyListState(initialFirstVisibleItemIndex = startIndex)
    LaunchedEffect(pager) {
        snapshotFlow { pager.currentPage }.collect { page -> latestItems.getOrNull(page)?.let { currentId = it.id } }
    }
    // Older pictures arrive in front: stay on the one being looked at
    LaunchedEffect(items) {
        val index = items.indexOfFirst { it.id == currentId }
        if (index >= 0 && index != pager.currentPage) pager.scrollToPage(index)
    }
    if (onLoadOlder != null) {
        val loadOlder by rememberUpdatedState(onLoadOlder)
        val nearOldest by remember { derivedStateOf { pager.currentPage <= OLDER_THRESHOLD || strip.firstVisibleItemIndex <= OLDER_THRESHOLD } }
        LaunchedEffect(nearOldest, items.size) {
            if (!nearOldest) return@LaunchedEffect
            val before = items.size
            while (isActive && latestItems.size == before) {
                loadOlder()
                delay(150)
            }
        }
    }
    val loader = LocalMedia.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    // Android needs no storage permission to write into a folder the user picked
    val folderPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { folder ->
        if (folder == null || loader == null) return@rememberLauncherForActivityResult
        scope.launch {
            saving = true
            val files = saveAll.orEmpty()
            val failed = saveAllInto(context, loader, folder, files)
            saving = false
            CopyToast.show(
                if (failed > 0) {
                    L10n.format("mediaLightbox.saveAllFailed", failed.toString(), files.size.toString())
                } else {
                    // The tree's ID ends in the folder's path, such as `primary:Pictures/Trips`
                    val name = DocumentsContract.getTreeDocumentId(folder).substringAfterLast(':').substringAfterLast('/')
                    L10n.format("common.downloadSaved", name.ifEmpty { folder.lastPathSegment.orEmpty() })
                },
                if (failed > 0) CopyToast.Kind.error else CopyToast.Kind.success,
            )
        }
    }
    var zoomed by remember { mutableStateOf(false) }
    var dim by remember { mutableFloatStateOf(0f) }
    var bars by remember { mutableStateOf(true) }
    var menuFor by remember { mutableStateOf<Int?>(null) }
    var reacting by remember { mutableStateOf(false) }
    val entry = items.getOrNull(pager.currentPage)?.entry
    // The viewer closes first, so what the action opens is not hidden under it
    fun close(then: () -> Unit) {
        onDismiss()
        then()
    }
    FullScreenDialog(onDismiss, dark = true) {
        // The system bars come and go with the viewer's own bars
        val view = LocalView.current
        LaunchedEffect(bars) {
            val window = (view.parent as? DialogWindowProvider)?.window ?: return@LaunchedEffect
            WindowCompat.getInsetsController(window, view).apply {
                systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                if (bars) show(WindowInsetsCompat.Type.systemBars()) else hide(WindowInsetsCompat.Type.systemBars())
            }
        }
        // The black fades as a picture is dragged away; `dim` is read while drawing only
        Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.Black.copy(alpha = 1f - dim * 0.85f)) }) {
            HorizontalPager(
                pager,
                Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.navigationBarsIgnoringVisibility),
                // A zoomed picture is panned, not paged
                userScrollEnabled = !zoomed,
                key = { latestItems.getOrNull(it)?.id ?: it },
            ) { page ->
                val pageItem = latestItems.getOrNull(page) ?: return@HorizontalPager
                MediaPage(
                    pageItem,
                    covered = pageItem.covered && revealed[pageItem.id] != true,
                    onReveal = { revealed[pageItem.id] = true },
                    onZoomedChange = { if (page == pager.currentPage) zoomed = it },
                    onDismissDrag = { dim = it },
                    onDismiss = onDismiss,
                    onTap = { bars = !bars },
                    onLongPress = { menuFor = page },
                )
            }
            AnimatedVisibility(bars && dim < 0.05f, Modifier.align(Alignment.TopCenter), enter = fadeIn(), exit = fadeOut()) {
                Row(
                    Modifier.fillMaxWidth().background(Color.Black.copy(alpha = 0.55f))
                        .windowInsetsPadding(WindowInsets.statusBarsIgnoringVisibility).height(WZ.Space.space11)
                        .padding(horizontal = WZ.Space.space3),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BarTextButton(tr("common.done"), onDismiss)
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                        val page = if (items.size > 1) tr("timeline.pageIndicator", "${pager.currentPage + 1}", items.size) else null
                        if (entry != null) {
                            Text(
                                entry.senderName,
                                style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                                color = Color.White,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                listOfNotNull(Formats.abbreviatedDateTime(entry.timestamp), page).joinToString(" · "),
                                style = wizardFont(WZ.FontSize.xs),
                                color = Color.White.copy(alpha = 0.7f),
                                maxLines = 1,
                            )
                        } else if (page != null) {
                            Text(page, style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold), color = Color.White)
                        }
                    }
                    BarButton("dots-three", tr("common.more"), { menuFor = pager.currentPage }, weight = PhWeight.bold)
                    if (loader != null) {
                        BarButton("export", tr("desktopPicker.share"), {
                            val item = items.getOrNull(pager.currentPage) ?: return@BarButton
                            scope.launch {
                                val file = runCatching { loader.file(item.media.source, item.media.filename) }.getOrNull() ?: return@launch
                                shareFile(context, file, item.media.mimetype ?: if (item.isVideo) "video/*" else "image/*")
                            }
                        })
                    }
                }
            }
            val hasActions = entry != null && actions != null
            if (hasActions || items.size > 1) {
                AnimatedVisibility(bars && dim < 0.05f, Modifier.align(Alignment.BottomCenter), enter = fadeIn(), exit = fadeOut()) {
                    Column(
                        Modifier.fillMaxWidth().background(Color.Black.copy(alpha = 0.55f))
                            .windowInsetsPadding(WindowInsets.navigationBarsIgnoringVisibility),
                    ) {
                        if (items.size > 1) {
                            ThumbnailStrip(items, currentId, strip, onLoadOlder != null, revealed) { index ->
                                scope.launch { pager.animateScrollToPage(index) }
                            }
                        }
                        if (entry != null && actions != null) {
                            Row(
                                Modifier.fillMaxWidth().height(WZ.Space.space12)
                                    .padding(horizontal = WZ.Space.space3),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1),
                            ) {
                                val react = actions.react
                                if (entry.itemKey != null && react != null) {
                                    Box {
                                        BarButton("smiley", tr("timeline.react"), { reacting = true }, tint = Color.White)
                                        DropdownMenu(reacting, { reacting = false }, containerColor = theme.bgTertiary) {
                                            Row(
                                                Modifier.padding(horizontal = WZ.Space.space3),
                                                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1),
                                            ) {
                                                val recentEmoji = RecentEmoji.shared
                                                recentEmoji.quickReactions.forEach { emoji ->
                                                    val label = Emoji.labelOf(emoji)
                                                    Box(
                                                        Modifier.size(WZ.Space.space10).clip(CircleShape)
                                                            .clickable {
                                                                reacting = false
                                                                recentEmoji.use(emoji, label)
                                                                react(emoji, entry)
                                                            }
                                                            .semantics { contentDescription = label },
                                                        contentAlignment = Alignment.Center,
                                                    ) {
                                                        Text(emoji, fontSize = WZ.SizeIcon.xl.value.sp)
                                                    }
                                                }
                                            }
                                            val moreReactions = actions.moreReactions
                                            if (moreReactions != null) {
                                                DropdownMenuItem(
                                                    text = { Text(tr("timeline.addReaction"), style = wizardFont(WZ.FontSize.lg), color = theme.textPrimary) },
                                                    leadingIcon = { PhIcon("smiley", tint = theme.textPrimary) },
                                                    onClick = {
                                                        reacting = false
                                                        close { moreReactions(entry) }
                                                    },
                                                )
                                            }
                                        }
                                    }
                                }
                                val reply = actions.reply
                                if (entry.canBeRepliedTo && reply != null) {
                                    BarButton("arrow-bend-up-left", tr("timeline.reply"), { close { reply(entry) } }, tint = Color.White)
                                }
                                val forward = actions.forward
                                if (entry.eventId != null && forward != null) {
                                    BarButton("arrow-bend-up-right", tr("timeline.forward"), { close { forward(entry) } }, tint = Color.White)
                                }
                                Spacer(Modifier.weight(1f))
                                val showInChat = actions.showInChat
                                if (entry.eventId != null && showInChat != null) {
                                    BarButton("chat-circle", tr("timeline.showInChat"), { close { showInChat(entry) } }, tint = Color.White)
                                }
                                val openAllMedia = actions.openAllMedia
                                if (openAllMedia != null) {
                                    BarButton("images", tr("timeline.allMedia"), { close(openAllMedia) }, tint = Color.White)
                                }
                            }
                        }
                    }
                }
            }
        }
        menuFor?.let { index ->
            val item = items.getOrNull(index)
            if (item != null) {
                LocalMediaMenu(
                    item.media.source,
                    item.media.filename,
                    item.media.mimetype,
                    isImage = !item.isVideo,
                    saveAllLabel = saveAll?.let { if (saving) tr("mediaLightbox.savingAll") else L10n.format("mediaLightbox.saveAll", it.size) },
                    onSaveAll = { folderPicker.launch(null) }.takeUnless { saving },
                ) { menuFor = null }
            }
        }
    }
}

private const val OLDER_THRESHOLD = 3

/** Small previews of every page under the viewer, the current one centred and outlined */
@Composable
private fun ThumbnailStrip(
    items: List<MediaViewerItem>,
    currentId: String?,
    state: LazyListState,
    loadingOlder: Boolean,
    revealed: Map<String, Boolean>,
    onSelect: (Int) -> Unit,
) {
    val thumb = WZ.Space.space10
    val leading = if (loadingOlder) 1 else 0
    var centeredId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(currentId, items, leading) {
        val index = items.indexOfFirst { it.id == currentId }
        if (index < 0) return@LaunchedEffect
        snapshotFlow { state.layoutInfo.viewportSize.width }.first { it > 0 }
        if (centeredId == null || centeredId == currentId) state.scrollToItem(index + leading) else state.animateScrollToItem(index + leading)
        centeredId = currentId
    }
    BoxWithConstraints(Modifier.fillMaxWidth().padding(vertical = WZ.Space.space3)) {
        val side = ((maxWidth - thumb) / 2).coerceAtLeast(0.dp)
        LazyRow(
            Modifier.fillMaxWidth().height(thumb),
            state = state,
            contentPadding = PaddingValues(horizontal = side),
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (loadingOlder) {
                item(key = "loading") {
                    Box(Modifier.size(thumb), contentAlignment = Alignment.Center) {
                        Spinner(size = WZ.SizeIcon.sm, color = Color.White)
                    }
                }
            }
            itemsIndexed(items, key = { _, it -> it.id }) { index, item ->
                StripThumb(item, item.id == currentId, item.covered && revealed[item.id] != true, thumb) { onSelect(index) }
            }
        }
    }
}

@Composable
private fun StripThumb(item: MediaViewerItem, selected: Boolean, covered: Boolean, size: Dp, onClick: () -> Unit) {
    val loader = LocalMedia.current
    var image by remember(item.id) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(item.id, loader, covered) {
        if (covered) return@LaunchedEffect
        val media = item.media
        val source = if (item.isVideo) media.thumbnail else media.thumbnail ?: media.source
        if (loader != null && source != null) image = loader.image(source, 300)
    }
    val label = if (item.isVideo) tr("timeline.summary.video") else tr("timeline.photo")
    val shape = RoundedCornerShape(WZ.Radius.sm)
    Box(
        Modifier
            .size(size)
            .graphicsLayer { alpha = if (selected) 1f else 0.6f }
            .clip(shape)
            .background(Color.White.copy(alpha = 0.12f))
            .then(if (selected) Modifier.border(2.dp, Color.White, shape) else Modifier)
            .clickable(onClick = onClick)
            .semantics {
                contentDescription = label
                this.selected = selected
            },
        contentAlignment = Alignment.Center,
    ) {
        if (covered) {
            PhIcon("eye-slash", size = WZ.SizeIcon.sm, tint = Color.White)
        } else {
            image?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
            if (item.isVideo) {
                PhIcon("play", PhWeight.fill, size = WZ.SizeIcon.xs, tint = Color.White, modifier = Modifier.align(Alignment.BottomStart).padding(WZ.Space.space1))
            }
        }
    }
}

@Composable
private fun MediaPage(
    item: MediaViewerItem,
    /** Shows a cover instead of the picture, which isn't loaded until it's tapped */
    covered: Boolean,
    onReveal: () -> Unit,
    onZoomedChange: (Boolean) -> Unit,
    onDismissDrag: (Float) -> Unit,
    onDismiss: () -> Unit,
    onTap: () -> Unit,
    onLongPress: () -> Unit,
) {
    val media = item.media
    val isVideo = item.isVideo
    val loader = LocalMedia.current
    val scope = rememberCoroutineScope()
    var image by remember(media.source) { mutableStateOf<Bitmap?>(null) }
    var animated by remember(media.source) { mutableStateOf<Drawable?>(null) }
    var failure by remember(media.source) { mutableStateOf<MediaFailure?>(null) }
    var attempt by remember(media.source) { mutableIntStateOf(0) }
    var loadingVideo by remember { mutableStateOf(false) }
    var playing by remember { mutableStateOf<java.io.File?>(null) }
    LaunchedEffect(media.source, loader, attempt, covered) {
        if (loader == null || covered) return@LaunchedEffect
        if (isVideo) {
            media.thumbnail?.let { thumbnail -> loader.loadImage(thumbnail, 800).onSuccess { image = it } }
        } else {
            if (media.isAnimated) animated = loader.animated(media.source)
            loader.loadImage(media.source, null)
                .onSuccess { image = it }
                .onFailure { if (animated == null) failure = MediaFailure.of(it) }
        }
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val drawable = animated ?: item.placeholderAnimated
        val bitmap = image ?: item.placeholder
        val failed = failure.takeIf { bitmap == null && drawable == null }
        val zoomable = Modifier.fillMaxSize()
        when {
            covered -> Box(
                Modifier.fillMaxSize().background(theme.fill).clickable(interactionSource = null, indication = null, onClick = onReveal),
                contentAlignment = Alignment.Center,
            ) {
                MaterialCover()
                val spoiler = item.spoiler
                if (spoiler != null) {
                    SpoilerCover(spoiler)
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                        PhIcon("eye", tint = theme.textPrimary, size = WZ.SizeIcon.sm)
                        Text(tr("timeline.showMedia"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
                    }
                }
            }
            drawable != null -> ZoomableBox(zoomable, onZoomedChange, onDismissDrag, onDismiss, onTap, onLongPress) {
                AnimatedDrawable(drawable, fit = true, modifier = Modifier.fillMaxSize())
            }
            bitmap != null -> ZoomableBox(zoomable, onZoomedChange, onDismissDrag, onDismiss, onTap, onLongPress) {
                Image(bitmap.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
            }
            failed != null -> Box(
                Modifier.size(240.dp).clip(RoundedCornerShape(WZ.Radius.lg)).clickable {
                    failure = null
                    attempt += 1
                },
            ) { FailedPicture(failed) }
            // A video without a thumbnail shows just its play button
            !isVideo || media.thumbnail != null -> Spinner(color = theme.textOnAccent)
        }
        if (isVideo && !covered) {
            val label = tr("timeline.playVideo")
            Box(
                Modifier.size(WZ.SizeAvatar.xl).clip(CircleShape).background(theme.overlay)
                    .clickable {
                        if (loadingVideo || loader == null) return@clickable
                        scope.launch {
                            loadingVideo = true
                            playing = runCatching { loader.file(media.source, media.filename) }.getOrNull()
                            loadingVideo = false
                        }
                    }
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                PhIcon(if (loadingVideo) "hourglass" else "play", if (loadingVideo) PhWeight.regular else PhWeight.fill, size = WZ.SizeIcon.lg, tint = theme.textOnAccent)
            }
        }
    }
    playing?.let { VideoPlayer(it) { playing = null } }
}

private enum class MediaSection(val title: String) {
    media("timeline.mediaTabMedia"),
    docs("timeline.mediaTabDocs"),
    links("timeline.mediaTabLinks"),
}

/** A room's pictures, videos, files and links */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RoomMediaScreen(
    room: RoomSummary,
    client: MudrixClient,
    /** Replies to a picture in the chat; null where you can't post */
    onReply: ((ChatEntry) -> Unit)? = null,
    onShowInChat: ((ChatEntry) -> Unit)? = null,
    onBack: () -> Unit,
) {
    var section by remember { mutableStateOf(MediaSection.media) }
    val mediaModel = remember(room.id) {
        TimelineModel(client, room.id, onlyTypes = setOf(ChatEntry.ContentType.image, ChatEntry.ContentType.video))
    }
    val docsModel = remember(room.id) {
        TimelineModel(client, room.id, onlyTypes = setOf(ChatEntry.ContentType.file, ChatEntry.ContentType.audio))
    }
    val linksModel = remember(room.id) {
        TimelineModel(client, room.id, onlyTypes = setOf(ChatEntry.ContentType.text, ChatEntry.ContentType.notice, ChatEntry.ContentType.emote))
    }
    DisposableEffect(room.id) {
        onDispose {
            mediaModel.close()
            docsModel.close()
            linksModel.close()
        }
    }
    val model = when (section) {
        MediaSection.media -> mediaModel
        MediaSection.docs -> docsModel
        MediaSection.links -> linksModel
    }
    LaunchedEffect(section) { model.start() }
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    val reactionPacks = remember { PacksStore() }
    var reactingTo by remember { mutableStateOf<Pair<TimelineModel, ChatEntry>?>(null) }
    var forwarding by remember { mutableStateOf<ChatEntry?>(null) }
    var canPost by remember { mutableStateOf(false) }
    var canReact by remember { mutableStateOf(false) }
    LaunchedEffect(room.id) {
        runCatching { client.roomDetails(room.id) }.getOrNull()?.permissions?.let {
            canPost = it.sendMessages
            canReact = it.react
        }
    }
    fun actions(model: TimelineModel) = MediaViewerActions(
        reply = onReply.takeIf { canPost },
        react = if (canReact) { key, entry -> scope.launch { model.toggleReaction(key, entry) } } else null,
        moreReactions = if (canReact) { entry -> reactingTo = model to entry } else null,
        forward = { entry -> if (entry.eventId != null) forwarding = entry },
        showInChat = onShowInChat,
    )
    Column(Modifier.fillMaxSize().background(theme.bgSecondary)) {
        WizardTopBar(tr("timeline.mediaLinksAndDocs"), onBack = onBack)
        SegmentedPicker(
            MediaSection.entries.map { it to tr(it.title) },
            section,
            { section = it },
            Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
        )
        when (section) {
            MediaSection.media -> MediaGrid(mediaModel, actions(mediaModel))
            MediaSection.docs -> DocsList(docsModel, actions(docsModel))
            MediaSection.links -> LinksList(linksModel, actions(linksModel))
        }
    }
    forwarding?.let { entry -> entry.eventId?.let { ForwardSheet(room.id, it, entry.summary) { forwarding = null } } }
    reactingTo?.let { (model, entry) ->
        LaunchedEffect(entry.id) { reactionPacks.load(session, room.id) }
        MediaPicker(
            tab = MediaPickerTab.emoji,
            store = reactionPacks,
            onEmoji = { emoji, image -> scope.launch { model.toggleReaction(image?.url ?: emoji, entry) } },
            onSticker = {},
            onGif = {},
            onDismiss = { reactingTo = null },
            emojiOnly = true,
        )
    }
}

/** Long-press menu of one entry in the media tab: show it in the chat, share it, save it */
@Composable
private fun entryMenuItems(
    entry: ChatEntry,
    actions: MediaViewerActions,
    media: ChatEntry.MediaContent? = null,
    url: String? = null,
): List<MenuItem> {
    val context = LocalContext.current
    val loader = LocalMedia.current
    val scope = rememberCoroutineScope()
    fun withFile(media: ChatEntry.MediaContent, use: suspend (java.io.File) -> Unit) {
        val loader = loader ?: return
        scope.launch {
            val file = runCatching { loader.file(media.source, media.filename) }.getOrNull()
            if (file == null) CopyToast.show(L10n.format("common.somethingWentWrong"), CopyToast.Kind.error) else use(file)
        }
    }
    return buildList {
        val showInChat = actions.showInChat
        if (showInChat != null && entry.eventId != null) add(MenuItem(tr("timeline.showInChat"), "chat-circle") { showInChat(entry) })
        if (url != null) {
            add(MenuItem(tr("common.copyLink"), "copy") { copyToClipboard(url, L10n.format("timeline.linkCopied")) })
            add(MenuItem(tr("desktopPicker.share"), "export") { shareText(context, url) })
        }
        if (media != null && loader != null) {
            add(MenuItem(tr("desktopPicker.share"), "export") {
                withFile(media) { shareFile(context, it, media.mimetype ?: "*/*") }
            })
            if (canSaveToDownloads || media.mimetype.orEmpty().startsWith("image/")) {
                add(MenuItem(tr("common.download"), "download-simple") { withFile(media) { downloadMedia(context, media, it) } })
            }
        }
    }
}

private fun shareText(context: Context, text: String) {
    try {
        val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        context.startActivity(Intent.createChooser(intent, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: Exception) {
        CopyToast.show(L10n.format("common.somethingWentWrong"), CopyToast.Kind.error)
    }
}

/** Newest first, under a sticky heading per month */
@OptIn(ExperimentalFoundationApi::class)
private fun <T> LazyListScope.monthSections(items: List<T>, timestamp: (T) -> Instant, key: (T) -> Any, content: @Composable (T) -> Unit) {
    items.groupBy { Formats.monthYear(timestamp(it)) }.forEach { (month, group) ->
        stickyHeader(key = "month:$month") { MonthHeader(month) }
        items(group, key = key) { content(it) }
    }
}

@Composable
private fun MonthHeader(month: String) {
    Text(
        month,
        Modifier.fillMaxWidth().background(theme.bgSecondary).padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space2),
        style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
        color = theme.textMuted,
    )
}

@Composable
private fun LoadMoreFooter(model: TimelineModel, isEmpty: Boolean, emptyText: String, emptyIcon: String) {
    if (!model.reachedStart) {
        Box(Modifier.fillMaxWidth().padding(WZ.Space.space8), contentAlignment = Alignment.Center) {
            Spinner(color = theme.textMuted)
        }
        LoadOlderWhileShown(model)
    } else if (isEmpty) {
        EmptyState(tr(emptyText), emptyIcon, Modifier.padding(top = WZ.Space.space10))
    }
}

/** Keeps loading older history for as long as this stays on screen and there is more to load */
@Composable
private fun LoadOlderWhileShown(model: TimelineModel) {
    LaunchedEffect(model) {
        while (isActive && !model.reachedStart) {
            model.paginateBackwards()
            delay(150)
        }
    }
}

/** An icon, a title and an optional description in the middle of an empty page */
@Composable
internal fun EmptyState(title: String, icon: String, modifier: Modifier = Modifier, description: String? = null) {
    Column(
        modifier.fillMaxWidth().padding(horizontal = WZ.Space.space8),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        PhIcon(icon, size = WZ.SizeIcon.xxl, tint = theme.textMuted)
        Text(title, style = wizardFont(WZ.FontSize.xl, FontWeight.Bold), color = theme.textPrimary, textAlign = TextAlign.Center)
        if (description != null) {
            Text(description, style = wizardFont(WZ.FontSize.md), color = theme.textMuted, textAlign = TextAlign.Center)
        }
    }
}

/** How many empty tiles stand in for a room's pictures while the first of them load: four rows of three */
private const val PLACEHOLDER_TILES = 12

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MediaGrid(model: TimelineModel, actions: MediaViewerActions) {
    var openIndex by remember { mutableStateOf<Int?>(null) }
    val items = model.entries.asReversed().flatMap { it.parts }.mapNotNull { entry ->
        when (val kind = entry.kind) {
            is ChatEntry.Kind.Image -> Triple(entry, kind.media, false)
            is ChatEntry.Kind.Video -> Triple(entry, kind.media, true)
            else -> null
        }
    }
    // Newest first, under a heading per month
    val sections = items.indices.groupBy { Formats.monthYear(items[it].first.timestamp) }
    val loadingFirst = items.isEmpty() && !model.reachedStart
    val loadingLabel = tr("common.loading")
    // The footer below does the loading once there is something to show; until then it is done here,
    // so it never depends on a footer that the placeholder tiles could push off the screen
    if (loadingFirst) LoadOlderWhileShown(model)
    LazyVerticalGrid(
        GridCells.Fixed(3),
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(bottom = LocalBottomBarInset.current),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space1),
    ) {
        // Before the first pictures arrive the grid shows where they will be, not a spinner on an empty page
        if (loadingFirst) {
            items(PLACEHOLDER_TILES) { tile ->
                // The fill is drawn inside the shimmer so the sweep has something to light up; a screen reader
                // hears "Loading" once, on the first tile, not twelve times
                Box(
                    Modifier
                        .aspectRatio(1f)
                        .shimmer()
                        .background(theme.fill)
                        .then(
                            if (tile == 0) Modifier.semantics { contentDescription = loadingLabel }
                            else Modifier.clearAndSetSemantics {},
                        ),
                )
            }
        }
        sections.forEach { (month, indices) ->
            item(key = "month:$month", span = { GridItemSpan(maxLineSpan) }) { MonthHeader(month) }
            gridItems(indices, key = { items[it].first.id }) { index ->
                val (entry, media, isVideo) = items[index]
                var menu by remember { mutableStateOf(false) }
                Box(Modifier.aspectRatio(1f).combinedClickable(onLongClick = { menu = true }) { openIndex = index }) {
                    MediaThumb(media, isVideo)
                    WizardMenu(menu, { menu = false }, entryMenuItems(entry, actions, media))
                }
            }
        }
        if (!loadingFirst) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                LoadMoreFooter(model, items.isEmpty(), "timeline.noPhotosOrVideos", "images")
            }
        }
    }
    openIndex?.let { start ->
        val (entry, media, isVideo) = items.getOrNull(start) ?: return@let
        RoomMediaViewer(model, MediaViewerItem(media, entry, isVideo), actions) { openIndex = null }
    }
}

@Composable
private fun MediaThumb(media: ChatEntry.MediaContent, isVideo: Boolean) {
    val loader = LocalMedia.current
    var image by remember(media.source) { mutableStateOf<Bitmap?>(null) }
    var failure by remember(media.source) { mutableStateOf<MediaFailure?>(null) }
    val source = if (isVideo) media.thumbnail else media.thumbnail ?: media.source
    LaunchedEffect(media.source, loader) {
        if (loader == null || source == null) return@LaunchedEffect
        loader.loadImage(source, 300)
            .onSuccess { image = it }
            .onFailure { failure = MediaFailure.of(it) }
    }
    val shown = image
    val failed = failure
    val kind = if (isVideo) tr("timeline.summary.video") else tr("timeline.photo")
    // A failed tile is only an icon, so a screen reader is told what went wrong
    val label = when (failed) {
        null -> kind
        MediaFailure.Decrypt -> kind + ", " + tr("timeline.mediaDecryptFailed")
        else -> kind + ", " + tr("timeline.mediaLoadFailed")
    }
    Box(
        Modifier.fillMaxSize().background(theme.fill).clipToBounds().semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        when {
            shown != null -> Image(shown.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            failed != null -> FailedPicture(failed, compact = true)
            // Still loading: the sender's blurred preview, or what kind of thing is coming; a video with no
            // thumbnail to load stays as its icon
            else -> {
                Box(Modifier.fillMaxSize().then(if (source != null) Modifier.shimmer() else Modifier)) {
                    BlurhashPlaceholder(media.blurhash)
                }
                if (media.blurhash == null) {
                    PhIcon(
                        if (isVideo) "play" else "image",
                        weight = if (isVideo) PhWeight.fill else PhWeight.regular,
                        size = WZ.SizeIcon.lg,
                        tint = theme.textMuted,
                    )
                }
            }
        }
        if (isVideo) {
            Row(
                Modifier.align(Alignment.BottomStart).padding(WZ.Space.space2),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1),
            ) {
                PhIcon("video-camera", PhWeight.regular, size = WZ.SizeIcon.xs, tint = theme.textOnAccent)
                media.duration?.let {
                    Text(Formats.duration(it), style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold), color = theme.textOnAccent)
                }
            }
        }
    }
}

@Composable
private fun DocsList(model: TimelineModel, actions: MediaViewerActions) {
    val items = model.entries.asReversed().flatMap { it.parts }.mapNotNull { entry ->
        when (val kind = entry.kind) {
            is ChatEntry.Kind.File -> entry to kind.media
            is ChatEntry.Kind.Audio -> if (!kind.isVoice) entry to kind.media else null
            else -> null
        }
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = LocalBottomBarInset.current)) {
        monthSections(items, { it.first.timestamp }, { it.first.id }) { (entry, media) ->
            DocRow(entry, media, actions)
        }
        item { LoadMoreFooter(model, items.isEmpty(), "timeline.noDocuments", "file") }
    }
}

/** A file with its name, size and type; tapping previews it here or opens it in another app */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DocRow(entry: ChatEntry, media: ChatEntry.MediaContent, actions: MediaViewerActions) {
    val opener = rememberFileOpener()
    val loader = LocalMedia.current
    val scope = rememberCoroutineScope()
    val kind = remember(media.filename, media.mimetype) { FilePreview.kind(media.filename, media.mimetype) }
    var menu by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var preview by remember(media.source) { mutableStateOf<java.io.File?>(null) }
    preview?.let { file ->
        if (kind != null) {
            FilePreviewDialog(kind, file, media.filename, media.mimetype, onFallback = {
                preview = null
                opener.open(file, media.mimetype)
            }, onDismiss = { preview = null })
        }
    }
    val extension = media.filename.substringAfterLast('.', "").lowercase()
    val icon = if (media.mimetype.orEmpty().startsWith("audio/")) "music-note" else "file"
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .combinedClickable(onLongClick = { menu = true }) {
                    if (loader == null || loading) return@combinedClickable
                    scope.launch {
                        loading = true
                        val file = runCatching { loader.file(media.source, media.filename) }.getOrNull()
                        loading = false
                        if (file == null) {
                            CopyToast.show(L10n.format("common.somethingWentWrong"), CopyToast.Kind.error)
                        } else if (kind != null) {
                            preview = file
                        } else {
                            opener.open(file, media.mimetype)
                        }
                    }
                }
                .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        ) {
            Box(
                Modifier.size(WZ.Space.space12).background(theme.fill, RoundedCornerShape(WZ.Radius.lg)),
                contentAlignment = Alignment.Center,
            ) {
                if (loading) Spinner(size = WZ.SizeIcon.md) else PhIcon(icon, size = WZ.SizeIcon.lg, tint = theme.accent)
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
                Text(
                    media.filename,
                    style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                    color = theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                )
                Text(
                    listOfNotNull(media.size?.let { Formats.fileSize(it) }, extension.ifEmpty { null }).joinToString(" · "),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                    maxLines = 1,
                )
                Text(
                    "${entry.senderName} · ${Formats.abbreviatedDate(entry.timestamp)}",
                    style = wizardFont(WZ.FontSize.xs),
                    color = theme.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        WizardMenu(menu, { menu = false }, entryMenuItems(entry, actions, media))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LinksList(model: TimelineModel, actions: MediaViewerActions) {
    val uriHandler = LocalUriHandler.current
    val seen = HashSet<String>()
    val items = model.entries.asReversed().flatMap { entry ->
        val body = (entry.kind as? ChatEntry.Kind.Message)?.body ?: return@flatMap emptyList()
        MessageText.allWebURLs(entry.masked ?: body).mapNotNull { url ->
            val id = "${entry.id}|$url"
            if (seen.add(id)) Triple(id, url, entry) else null
        }
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = LocalBottomBarInset.current)) {
        monthSections(items, { it.third.timestamp }, { it.first }) { (_, url, entry) ->
            var menu by remember { mutableStateOf(false) }
            Box {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .combinedClickable(onLongClick = { menu = true }) { runCatching { uriHandler.openUri(url) } }
                        .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
                ) {
                    Box(
                        Modifier.size(WZ.Space.space12).background(theme.fill, RoundedCornerShape(WZ.Radius.lg)),
                        contentAlignment = Alignment.Center,
                    ) {
                        PhIcon("link-simple", PhWeight.regular, size = WZ.SizeIcon.lg, tint = theme.accent)
                    }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
                        Text(
                            android.net.Uri.parse(url).host?.removePrefix("www.") ?: url,
                            style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                            color = theme.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(url, style = wizardFont(WZ.FontSize.sm), color = theme.linkColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            "${entry.senderName} · ${Formats.abbreviatedDate(entry.timestamp)}",
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                WizardMenu(
                    menu,
                    { menu = false },
                    entryMenuItems(entry, actions, url = url),
                )
            }
        }
        item { LoadMoreFooter(model, items.isEmpty(), "timeline.noLinks", "link-simple") }
    }
}

/** Copies the full-size files into [folder] and returns how many could not be saved */
private suspend fun saveAllInto(context: Context, loader: MediaLoader, folder: Uri, items: List<ChatEntry.MediaContent>): Int {
    val resolver = context.contentResolver
    val parent = DocumentsContract.buildDocumentUriUsingTree(folder, DocumentsContract.getTreeDocumentId(folder))
    var failed = 0
    for (media in items) {
        val saved = runCatching {
            val file = loader.file(media.source, media.filename)
            withContext(Dispatchers.IO) {
                val target = DocumentsContract.createDocument(resolver, parent, media.mimetype ?: "application/octet-stream", media.filename)
                    ?: error("The folder did not take the file")
                resolver.openOutputStream(target)?.use { out -> file.inputStream().use { it.copyTo(out) } }
                    ?: error("The file could not be opened")
            }
        }
        if (saved.isFailure) failed += 1
    }
    return failed
}
