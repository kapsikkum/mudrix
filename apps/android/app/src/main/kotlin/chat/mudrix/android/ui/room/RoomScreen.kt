package chat.mudrix.android.ui.room

import android.net.Uri
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.TextLayoutResult
import chat.mudrix.android.ui.settings.ChatBackground
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import chat.mudrix.android.ui.A11y
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import kotlin.math.min
import kotlin.math.roundToInt
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.android.matrix.Emoji
import chat.mudrix.android.matrix.DisplayFormats
import chat.mudrix.android.matrix.EmojiOnlySize
import chat.mudrix.android.matrix.HiddenMedia
import chat.mudrix.android.matrix.MessageLayout
import chat.mudrix.android.matrix.MessageMention
import chat.mudrix.android.matrix.Shields
import chat.mudrix.android.matrix.hasHideableMedia
import chat.mudrix.android.matrix.mediaEventIds
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.PacksStore
import chat.mudrix.android.matrix.PendingUpload
import chat.mudrix.android.matrix.YouTubeEmbeds
import chat.mudrix.android.media.LinkEmbedMode
import chat.mudrix.android.media.YouTubeLink
import chat.mudrix.android.matrix.RecentEmoji
import chat.mudrix.android.matrix.ReminderPreset
import chat.mudrix.android.matrix.Reminders
import chat.mudrix.android.matrix.SavedMessages
import chat.mudrix.android.matrix.StickerPacks
import chat.mudrix.android.matrix.TimelineModel
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.matrix.mentionCount
import chat.mudrix.android.matrix.profile
import chat.mudrix.android.matrix.title
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.home.LocalNavigator
import chat.mudrix.android.ui.home.Route
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.readsAgainstLayout
import chat.mudrix.android.ui.rememberReducedMotion
import chat.mudrix.android.ui.shimmer
import chat.mudrix.android.ui.space.LocalRoomRoles
import chat.mudrix.android.ui.space.rememberRoomRoles
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.MentionBadge
import chat.mudrix.android.ui.WizardTextField
import chat.mudrix.android.ui.composer.ComposerOverlay
import chat.mudrix.android.ui.composer.ComposerSuggestions
import chat.mudrix.android.ui.composer.ComposerView
import chat.mudrix.android.ui.composer.MediaPicker
import chat.mudrix.android.ui.composer.MediaPickerTab
import chat.mudrix.android.ui.composer.PackThumb
import chat.mudrix.android.ui.copyToClipboard
import chat.mudrix.android.ui.cosmetics.CosmeticAvatar
import chat.mudrix.android.ui.home.LocalCalls
import chat.mudrix.android.ui.people.MembersScreen
import chat.mudrix.android.ui.people.RoomInfoSheet
import chat.mudrix.android.ui.people.SheetPage
import chat.mudrix.android.ui.people.UserProfileSheet
import chat.mudrix.android.ui.search.RoomSearchScreen
import chat.mudrix.android.ui.theme.nameColor
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.withNameColors
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.trPlural
import chat.mudrix.android.ui.voice.CallBar
import chat.mudrix.android.ui.voice.JoinCallBar
import chat.mudrix.android.ui.voice.floatingGlass
import chat.mudrix.android.ui.voice.rememberMemberProfile
import chat.mudrix.core.CallHistoryView
import chat.mudrix.core.CallOutcome
import chat.mudrix.core.Presence
import chat.mudrix.core.RichBlock
import chat.mudrix.core.RichSpan
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.ThreadUnread
import chat.mudrix.core.TimelineKind
import chat.mudrix.core.UnreadStart
import chat.mudrix.android.matrix.UnreadState
import chat.mudrix.android.ui.UnreadDot
import chat.mudrix.core.UserProfile
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ
import uniffi.mudrix_core_ffi.linkLabel

/** What a message row can do; null actions (settings preview, pinned list) make it read-only */
class MessageActions(
    val reply: (ChatEntry) -> Unit,
    val react: (String, ChatEntry) -> Unit,
    val moreReactions: (ChatEntry) -> Unit,
    /** Opens the reaction details of a message (a long press on one of its reactions) */
    val showReactions: ((ChatEntry) -> Unit)? = null,
    val edit: (ChatEntry) -> Unit,
    val delete: (ChatEntry) -> Unit,
    val vote: (String, ChatEntry) -> Unit,
    val endPoll: (ChatEntry) -> Unit,
    val stopLiveLocation: suspend () -> Unit = {},
    val roomId: String,
    val openProfile: (String) -> Unit,
    val openRoomLink: ((String) -> Unit)? = null,
    val pinnedIds: Set<String> = emptySet(),
    val canPin: Boolean = false,
    val canRedactOthers: Boolean = false,
    val canPost: Boolean = true,
    val canReact: Boolean = true,
    val canRedactOwn: Boolean = true,
    val togglePin: (ChatEntry) -> Unit = {},
    val report: (ChatEntry) -> Unit = {},
    val forward: (ChatEntry) -> Unit = {},
    val viewSource: (ChatEntry) -> Unit = {},
    val selectText: (String) -> Unit = {},
    val onEditHistory: (ChatEntry) -> Unit = {},
    val openThread: ((ChatEntry) -> Unit)? = null,
    /** Scrolls to a message by event id, e.g. the one a reply quotes */
    val jumpTo: ((String) -> Unit)? = null,
    /** Set only in unencrypted rooms */
    val linkPreviews: LinkPreviewLoader? = null,
    /** Decides whether an integration card looks its link up on its own (never in an encrypted room) */
    val isEncrypted: Boolean = true,
    val retry: () -> Unit = {},
    /** Opens the sticker pack a sticker came from */
    val stickerPack: (ChatEntry) -> Unit = {},
    /** Covers this message's media until it is shown again ("Hide media") */
    val hideMedia: (ChatEntry) -> Unit = {},
)

/** A room's timeline and composer, or with `threadRoot` one of its threads */
@Composable
fun RoomScreen(room: RoomSummary, client: MudrixClient, onBack: () -> Unit, threadRoot: String? = null) {
    val prefs = LocalPrefs.current
    val session = LocalSession.current
    val calls = LocalCalls.current
    val notifier = MessageNotifier.shared
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val timeline = remember(room.id, threadRoot) { TimelineModel(client, room.id, threadRoot, opensAtUnread = threadRoot == null, laidOutByCore = true) }
    val navigator = LocalNavigator.current
    var showThreads by remember { mutableStateOf(false) }
    val roomRoles = rememberRoomRoles(room.id)
    val listState = rememberLazyListState()

    var replyTo by remember { mutableStateOf<ChatEntry?>(null) }
    var editing by remember { mutableStateOf<ChatEntry?>(null) }
    var reactingTo by remember { mutableStateOf<ChatEntry?>(null) }
    var reactionDetailsId by remember { mutableStateOf<String?>(null) }
    val reactionPacks = remember { PacksStore() }
    var showInfo by remember { mutableStateOf(false) }
    var showMedia by remember { mutableStateOf(false) }
    var showJumpToDate by remember { mutableStateOf(false) }
    var showSearch by remember { mutableStateOf(false) }
    var showMembers by remember { mutableStateOf(false) }
    var editHistoryFor by remember { mutableStateOf<ChatEntry?>(null) }
    var canPin by remember { mutableStateOf(false) }
    var canRedactOthers by remember { mutableStateOf(false) }
    var canPost by remember { mutableStateOf(true) }
    var canReact by remember { mutableStateOf(true) }
    var canRedactOwn by remember { mutableStateOf(true) }
    var reporting by remember { mutableStateOf<ChatEntry?>(null) }
    var forwarding by remember { mutableStateOf<ChatEntry?>(null) }
    // Deleting asks first, like the web's confirm dialog: a stray tap on Delete must not redact a message
    var deleting by remember { mutableStateOf<ChatEntry?>(null) }
    var replacementRoom by remember { mutableStateOf<String?>(null) }
    var sourceText by remember { mutableStateOf<String?>(null) }
    var selectingText by remember { mutableStateOf<String?>(null) }
    var linkPreviews by remember { mutableStateOf<LinkPreviewLoader?>(null) }
    var profileUserId by remember { mutableStateOf<String?>(null) }
    var highlightedId by remember { mutableStateOf<String?>(null) }
    var unreadEventId by remember { mutableStateOf<String?>(null) }
    var lastReadId by remember { mutableStateOf<String?>(null) }
    // Seen or passed the line above the first unread message, so its bar has nothing left to offer
    var unreadSeen by remember { mutableStateOf(false) }
    var unreadRead by remember { mutableStateOf(false) }
    var unreadLineLeaving by remember { mutableStateOf(false) }
    var jumping by remember { mutableStateOf(false) }
    var stickerPack by remember { mutableStateOf<StickerPacks.Lookup.Found?>(null) }

    var positioned by remember { mutableStateOf(false) }
    var userScrolledAway by remember { mutableStateOf(false) }
    var newWhileAway by remember { mutableIntStateOf(0) }
    var farFromBottom by remember { mutableStateOf(false) }
    var loadingOlder by remember { mutableStateOf(false) }
    var loadingNewer by remember { mutableStateOf(false) }
    // Hidden until it has scrolled to the first unread message, so the bottom doesn't flash first
    var opening by remember { mutableStateOf(true) }
    val isDragged by listState.interactionSource.collectIsDraggedAsState()

    // Distance from the newest message, estimated from the visible rows (item 0 is the bottom anchor)
    val bottomGap by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val visible = info.visibleItemsInfo
            if (listState.firstVisibleItemIndex == 0) {
                listState.firstVisibleItemScrollOffset.toFloat()
            } else {
                val average = if (visible.isEmpty()) 0f else visible.sumOf { it.size }.toFloat() / visible.size
                listState.firstVisibleItemIndex * average + listState.firstVisibleItemScrollOffset
            }
        }
    }
    val viewport by remember { derivedStateOf { listState.layoutInfo.viewportSize.height.toFloat() } }
    val isAtBottom by remember { derivedStateOf { bottomGap < 80 * density.density } }
    val nearTop by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull() ?: return@derivedStateOf false
            last.index >= info.totalItemsCount - HISTORY_AHEAD
        }
    }
    val fillsScreen by remember { derivedStateOf { listState.canScrollForward || listState.canScrollBackward } }

    // Runs of three or more unreadable messages are one row unless the reader opened them
    val expandedFolds = UndecryptableFolds.expandedRooms
    // Runs of three or more joins, leaves and profile changes are one summary line unless opened
    var expandedMemberGroups by remember(room.id) { mutableStateOf(emptySet<String>()) }
    val shownEntries = remember(timeline.entries, expandedMemberGroups) { withoutCollapsedMembers(timeline.entries, expandedMemberGroups) }
    val timelineItems = remember(shownEntries, room.id in expandedFolds) { foldTimeline(shownEntries, room.id in expandedFolds) }
    val reversedItems = remember(timelineItems) { timelineItems.asReversed() }
    // A jump opens a run and then waits a frame, so it must look the row up in the newest rows
    val latestItems by rememberUpdatedState(timelineItems)
    val seenByLast = remember(timeline.entries) { seenByLastOwn(timeline.entries) }

    /** Index in the reversed list of an entry (0 is the bottom anchor, then the uploads) */
    fun listIndex(id: String): Int? {
        var index = latestItems.indexOfFirst { it.contains(id) }
        if (index < 0) {
            // Folded into a member summary: its summary line
            val group = timeline.entries.firstOrNull { it.id == id }?.memberGroup ?: return null
            index = latestItems.indexOfFirst { it.contains(group) }
        }
        return if (index < 0) null else 1 + timeline.uploads.size + latestItems.size - 1 - index
    }

    suspend fun scrollToNewest(animated: Boolean = true) {
        if (animated) listState.animateScrollToItem(0) else listState.scrollToItem(0)
    }

    /** Loads one page of older messages, and keeps going only while the chat is too short to fill the screen */
    fun loadOlder() {
        if (loadingOlder || timeline.reachedStart) return
        loadingOlder = true
        scope.launch {
            try {
                do {
                    timeline.paginateBackwards()
                    delay(80)
                } while (!fillsScreen && !timeline.reachedStart && !timeline.historyPaused)
            } finally {
                loadingOlder = false
            }
        }
    }

    /** Puts the row at the top of the screen */
    suspend fun scrollToTop(target: Int) {
        listState.scrollToItem(target)
        val item = listState.layoutInfo.visibleItemsInfo.firstOrNull { it.index == target }
        if (item != null) listState.scrollBy(-(viewport - item.size - item.offset - 16 * density.density).coerceAtLeast(0f))
    }

    /** The core opens the room at the first unread message (or at the bottom when there is none) */
    suspend fun openAtFirstUnread() {
        try {
            if (threadRoot != null) return
            unreadEventId = timeline.unreadStart?.eventId
            val id = timeline.openAt?.takeIf { !jumping } ?: return
            userScrolledAway = true
            delay(80)
            val target = listIndex(id) ?: return
            scrollToTop(target)
        } finally {
            opening = false
        }
    }

    fun isFirstUnread(entry: ChatEntry) = unreadEventId?.let(entry::shows) == true

    fun dismissUnreadLine() {
        unreadEventId = null
        unreadSeen = true
    }

    suspend fun jumpToUnread() {
        jumping = true
        try {
            val entry = timeline.showUnread()
            if (entry == null) {
                CopyToast.show(L10n.format("timeline.messageNotFound"), CopyToast.Kind.note)
                return
            }
            unreadEventId = entry.eventId
            userScrolledAway = true
            delay(100)
            scrollToTop(listIndex(entry.id) ?: return)
            unreadSeen = true
        } finally {
            jumping = false
        }
    }

    /** Loads newer messages while the room shows the ones around the read marker */
    fun loadNewer() {
        if (!positioned || opening || jumping || loadingNewer) return
        loadingNewer = true
        scope.launch {
            try {
                timeline.paginateForwards()
            } finally {
                loadingNewer = false
            }
        }
    }

    suspend fun jump(eventId: String) {
        timeline.start()
        withTimeoutOrNull(5000) { snapshotFlow { opening }.first { !it } }
        if (notifier.opensAtMessage(room.id) || timeline.entries.none { it.shows(eventId) }) timeline.goLive()
        val found = timeline.show(eventId)
        val entry = timeline.entries.firstOrNull { e -> e.eventId == eventId || e.galleryItems.any { it.eventId == eventId } }
        if (!found || entry == null) {
            CopyToast.show(L10n.format("timeline.messageNotFound"), CopyToast.Kind.note)
            return
        }
        timeline.unreadStart?.timestamp?.let { if (entry.timestamp.toEpochMilli() < it) unreadSeen = true }
        userScrolledAway = true
        entry.memberGroup?.let { expandedMemberGroups = expandedMemberGroups + it }
        // A message near the top of what's loaded gets older history above it, so it can be centred
        if (timeline.entries.indexOf(entry) < 15) timeline.paginateBackwards()
        delay(100)
        val target = listIndex(entry.id) ?: return
        listState.scrollToItem(target)
        val item = listState.layoutInfo.visibleItemsInfo.firstOrNull { it.index == target }
        // Centre it from where it actually landed (the end of the list can stop it short of the top)
        if (item != null) listState.animateScrollBy(item.offset - (viewport / 2 - item.size / 2f))
        highlightedId = entry.id
        delay(2000)
        highlightedId = null
    }

    fun startJump(eventId: String) {
        jumping = true
        scope.launch {
            try {
                jump(eventId)
            } finally {
                jumping = false
            }
            if (isAtBottom && !timeline.isLive) loadNewer()
        }
    }

    DisposableEffect(timeline) {
        notifier.clear(room.id)
        if (threadRoot == null) notifier.activeRoomId = room.id
        onDispose {
            if (threadRoot == null && notifier.activeRoomId == room.id) notifier.activeRoomId = null
            timeline.setTyping(false)
            timeline.close()
        }
    }
    LaunchedEffect(timeline) {
        timeline.start()
        // A room whose cached history has no message shows nothing to scroll, and positioning waits for a row: load a page
        delay(1_500)
        if (timeline.entries.isEmpty() && !timeline.reachedStart) loadOlder()
    }
    val audioPlaybacks = rememberAudioPlaybacks(timeline)
    // Looking at a thread marks its replies as seen (the unread dot in the inbox)
    if (threadRoot != null) LaunchedEffect(threadRoot, timeline.entries.size) { chat.mudrix.android.matrix.ThreadLastSeen.markSeen(threadRoot) }
    LaunchedEffect(room.id, room.isTombstoned) {
        replacementRoom = if (room.isTombstoned) runCatching { client.localRoomSettings(room.id) }.getOrNull()?.tombstone?.replacementRoom else null
    }
    LaunchedEffect(timeline) {
        val details = runCatching { client.roomDetails(room.id) }.getOrNull()
        if (details?.isEncrypted == false) linkPreviews = LinkPreviewLoader(client)
        details?.permissions?.let {
            canPin = it.pin
            canRedactOthers = it.redactOthers
            canPost = it.sendMessages
            canReact = it.react
            canRedactOwn = it.redactOwn
        }
    }
    LaunchedEffect(notifier.eventToFocus) {
        val (roomId, eventId) = notifier.eventToFocus ?: return@LaunchedEffect
        if (threadRoot != null || roomId != room.id) return@LaunchedEffect
        notifier.eventToFocus = null
        // Clearing the request restarts this effect, which would cancel a jump run inside it
        startJump(eventId)
    }
    LaunchedEffect(notifier.replyToFocus) {
        val (root, eventId) = notifier.replyToFocus ?: return@LaunchedEffect
        if (root != threadRoot) return@LaunchedEffect
        notifier.replyToFocus = null
        scope.launch {
            timeline.start()
            if (!timeline.isOutsideThread(eventId)) startJump(eventId)
        }
    }
    LaunchedEffect(timeline.entries.isEmpty()) {
        if (timeline.entries.isEmpty() || positioned) return@LaunchedEffect
        positioned = true
        openAtFirstUnread()
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val lifecycleState by lifecycle.currentStateAsState()
    val appActive = lifecycleState.isAtLeast(Lifecycle.State.STARTED)
    val isShown = appActive && !calls.showCallScreen && timeline.pagesOver == 0 &&
        !showInfo && !showMedia && !showSearch && !showThreads && !showMembers && !showJumpToDate
    // The newest message while it's on screen with nothing over the chat, which is when the room counts as read
    val readUpTo = timeline.entries.lastOrNull()?.id
        ?.takeIf { positioned && !opening && !jumping && isShown && isAtBottom && timeline.isLive }
    LaunchedEffect(readUpTo) {
        if (readUpTo == null) return@LaunchedEffect
        unreadRead = true
        lastReadId = timeline.entries.lastOrNull { it.eventId != null }?.eventId
        timeline.markAsRead(prefs.sendReadReceipts)
    }
    // The first message that arrived while you weren't reading gets the line
    val currentlyShown by rememberUpdatedState(isShown)
    LaunchedEffect(timeline) {
        if (threadRoot != null) return@LaunchedEffect
        snapshotFlow { timeline.entries }.collect { entries ->
            val away = !currentlyShown || !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) ||
                userScrolledAway || !timeline.isLive
            val read = lastReadId?.takeIf { away }?.let { id -> entries.indexOfLast { it.shows(id) } } ?: -1
            if (read < 0) return@collect
            val first = entries.drop(read + 1).firstOrNull { it.isContent && !it.isOwn && it.eventId != null } ?: return@collect
            lastReadId = null
            unreadRead = false
            unreadSeen = false
            unreadEventId = first.eventId
        }
    }
    // Once read, the line above the first unread message only stays for a moment more
    LaunchedEffect(unreadRead && unreadSeen, unreadEventId) {
        if (!unreadRead || !unreadSeen || unreadEventId == null) return@LaunchedEffect
        try {
            delay(UNREAD_LINE_STAYS_MS)
            unreadLineLeaving = true
            delay(WZ.MotionDuration.normal.toLong())
            unreadEventId = null
        } finally {
            unreadLineLeaving = false
        }
    }
    val unreadLine by remember(timeline) {
        derivedStateOf { unreadEventId?.let { id -> timeline.entries.firstOrNull { it.shows(id) } }?.let { listIndex(it.id) } }
    }
    LaunchedEffect(listState) {
        snapshotFlow {
            val line = unreadLine
            val oldest = listState.layoutInfo.visibleItemsInfo.lastOrNull()
            val top = listState.layoutInfo.viewportEndOffset
            !opening && !jumping && line != null && oldest != null &&
                (oldest.index > line || oldest.index == line && oldest.offset + oldest.size <= top)
        }.collect { if (it) unreadSeen = true }
    }
    val a11yView = androidx.compose.ui.platform.LocalView.current
    var previousLastId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(timeline.entries.lastOrNull()?.id) {
        val previous = previousLastId
        previousLastId = timeline.entries.lastOrNull()?.id
        if (timeline.entries.isEmpty() || !positioned) return@LaunchedEffect
        if (!timeline.isLive) {
            // Newer pages load below; Compose keeps the position by key, except when anchored at the bottom spacer
            if (listState.firstVisibleItemIndex == 0) previous?.let(::listIndex)?.let { listState.scrollToItem(it) }
            return@LaunchedEffect
        }
        // Unless you scrolled up to read, follow new messages; your own always bring you back down
        if (!userScrolledAway || timeline.entries.lastOrNull()?.isOwn == true) {
            newWhileAway = 0
            scrollToNewest()
        } else if (previous != null) {
            // The first load isn't an arrival, even though opening at the first unread counts as scrolled away
            newWhileAway += 1
        }
        // A screen reader hears a new message from someone else without having to look for it, but not the room opening
        if (previous == null) return@LaunchedEffect
        timeline.entries.lastOrNull()?.let { latest ->
            if (A11y.announcesMessage(latest.isOwn, isNew = true, isContent = latest.isContent)) {
                A11y.messageText(latest.senderName, latest.summary)?.let { A11y.announce(a11yView, it) }
            }
        }
    }
    LaunchedEffect(listState) {
        var dragStartGap: Float? = null
        snapshotFlow { listOf(bottomGap, if (isDragged) 1f else 0f, if (listState.isScrollInProgress) 1f else 0f) }.collect {
            val scrolling = isDragged || listState.isScrollInProgress
            if (isDragged && dragStartGap == null) dragStartGap = bottomGap
            if (!scrolling) dragStartGap = null
            farFromBottom = bottomGap > viewport
            if (isAtBottom || (!scrolling && bottomGap < 150 * density.density)) {
                newWhileAway = 0
                userScrolledAway = false
            } else if (scrolling) {
                val start = dragStartGap
                if (start != null && bottomGap - start > 150 * density.density) userScrolledAway = true
            }
            // Load history only while you're scrolling up to it (or the chat is too short to scroll)
            if (positioned && nearTop && (scrolling || !fillsScreen)) loadOlder()
            if (isAtBottom && !timeline.isLive) loadNewer()
        }
    }
    LaunchedEffect(positioned, fillsScreen, timeline.reachedStart) {
        if (positioned && !fillsScreen && !timeline.reachedStart && nearTop) loadOlder()
    }

    // One instance while nothing it reads changes, so rows that did not change are skipped when this screen recomposes
    val pinnedIds = timeline.pinnedIds
    // A sticker's pack is looked for in this room first, then the others, and only shown when it is public
    fun openStickerPack(entry: ChatEntry) {
        val media = (entry.kind as? ChatEntry.Kind.Sticker)?.media ?: return
        val url = StickerPacks.imageUrl(media.source) ?: return
        scope.launch {
            val others = session.roomList?.joinedRooms.orEmpty().map { it.id }
            when (val found = StickerPacks.find(client, url, StickerPacks.roomOrder(room.id, others))) {
                is StickerPacks.Lookup.Found -> stickerPack = found
                StickerPacks.Lookup.Unknown -> CopyToast.show(L10n.format("timeline.stickerPack.unknown"), CopyToast.Kind.note)
                StickerPacks.Lookup.NotPublic -> CopyToast.show(L10n.format("timeline.stickerPack.notPublic"), CopyToast.Kind.note)
            }
        }
    }
    val actions = remember(timeline, room.id, threadRoot, pinnedIds, canPin, canRedactOthers, canPost, canReact, canRedactOwn, linkPreviews, room.isEncrypted, navigator) {
        MessageActions(
        reply = {
            replyTo = it
            editing = null
        },
        react = { key, entry -> scope.launch { timeline.toggleReaction(key, entry) } },
        moreReactions = { reactingTo = it },
        showReactions = { reactionDetailsId = it.id },
        edit = {
            editing = it
            replyTo = null
        },
        delete = { entry -> deleting = entry },
        vote = { answer, entry -> scope.launch { timeline.vote(answer, entry) } },
        endPoll = { entry -> scope.launch { timeline.endPoll(entry) } },
        stopLiveLocation = timeline::stopLiveLocation,
        roomId = room.id,
        openProfile = { profileUserId = it },
        openRoomLink = { url -> RoomLinks.open(url, session.roomList, navigator, room.id) },
        pinnedIds = pinnedIds,
        canPin = canPin,
        canRedactOthers = canRedactOthers,
        canPost = canPost,
        canReact = canReact,
        canRedactOwn = canRedactOwn,
        togglePin = { entry -> scope.launch { timeline.togglePin(entry) } },
        report = { reporting = it },
        forward = { forwarding = it },
        viewSource = { entry -> scope.launch { sourceText = timeline.source(entry) } },
        selectText = { selectingText = it },
        onEditHistory = { entry -> editHistoryFor = entry },
        openThread = if (threadRoot != null) null else ({ entry -> entry.eventId?.let { navigator.push(Route.Thread(room.id, it)) } }),
        jumpTo = { eventId ->
            scope.launch {
                if (threadRoot != null && timeline.isOutsideThread(eventId)) {
                    // The room is under the thread, and scrolls to the message once it is back
                    onBack()
                    notifier.eventToFocus = room.id to eventId
                } else {
                    startJump(eventId)
                }
            }
        },
        linkPreviews = linkPreviews,
        isEncrypted = room.isEncrypted,
        retry = { timeline.retrySending() },
        stickerPack = { entry -> openStickerPack(entry) },
        hideMedia = { entry -> HiddenMedia.hide(entry.mediaEventIds()) },
        )
    }

    // What a picture opened from the timeline offers: reply, react and forward, its place in the chat and the room's media
    val viewerActions = remember(actions, room.id, canPost, canReact, threadRoot) {
        MediaViewerActions(
            reply = actions.reply.takeIf { canPost },
            react = actions.react.takeIf { canReact },
            moreReactions = actions.moreReactions.takeIf { canReact },
            forward = actions.forward,
            showInChat = if (threadRoot == null) { entry -> entry.eventId?.let { notifier.eventToFocus = room.id to it } } else null,
            openAllMedia = { showMedia = true },
        )
    }

    fun startCall(video: Boolean) {
        calls.showCallScreen = true
        if (calls.isInCall(room.id)) return
        calls.launchJoin(room, session, if (video) "video" else "audio", ring = true)
    }

    val joinCall: (() -> Unit)? = if (calls.isInCall(room.id)) {
        null
    } else {
        {
            if (!room.isVoice) calls.showCallScreen = true
            calls.launchJoin(room, session, intent = "audio")
        }
    }

    val composerOverlay = remember { ComposerOverlay() }
    // The threads with unread replies, read again when a thread or the room's unread counts change
    var threadUnreads by remember(room.id) { mutableStateOf(emptyMap<String, ThreadUnread>()) }
    val threadSignature = timeline.entries.mapNotNull { e -> e.thread?.let { "${e.id}|${it.replies}|${it.latestEventId}" } } +
        listOf("${room.unreadMessages}|${room.unreadMentions}|${room.unreadThreads}|$showThreads")
    suspend fun loadThreadUnreads() {
        runCatching { client.threadUnreads(room.id) }.onSuccess { list -> threadUnreads = list.associateBy { it.rootEventId } }
    }
    fun markThreadRead(root: String) {
        scope.launch {
            runCatching { client.timelineOf(room.id, TimelineKind.Thread(root)).markAsRead(!prefs.sendReadReceipts) }
            loadThreadUnreads()
        }
    }
    LaunchedEffect(threadSignature) {
        if (threadRoot != null) return@LaunchedEffect
        loadThreadUnreads()
    }
    Box(Modifier.fillMaxSize()) {
    ChatBackground(Modifier.matchParentSize())
    Column(Modifier.fillMaxSize()) {
        RoomTopBar(room, onBack, onShowInfo = { showInfo = true }, onCall = ::startCall,
            inCall = calls.isInCall(room.id),
            inThread = threadRoot != null, onShowThreads = { showThreads = true },
            onJumpToDate = { showJumpToDate = true }, onShowMedia = { showMedia = true }, onSearch = { showSearch = true },
            onShowMembers = { showMembers = true },
            threadsUnread = threadUnreads.values.fold(UnreadState()) { s, t -> s + UnreadState(t.unread > 0, t.mentions.toInt()) })
        LiveLocationBar(timeline.liveLocations, timeline::stopLiveLocation)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            CompositionLocalProvider(LocalRoomRoles provides roomRoles, LocalMediaViewerActions provides viewerActions, LocalMediaTimeline provides timeline, LocalThreadUnreads provides threadUnreads, LocalAudioPlaybacks provides audioPlaybacks) {
            LazyColumn(
                Modifier.fillMaxSize().alpha(if (positioned && opening) 0f else 1f),
                state = listState,
                reverseLayout = true,
                contentPadding = PaddingValues(top = WZ.Space.space4, bottom = WZ.Space.space4),
            ) {
                item(key = BOTTOM_ID) { Spacer(Modifier.height(0.dp)) }
                items(timeline.uploads.asReversed(), key = { "upload${it.id}" }) {
                    UploadingRow(
                        upload = it,
                        onRetry = { timeline.retryUpload(it.id) },
                        onCancel = { timeline.cancelUpload(it.id) },
                    )
                }
                items(reversedItems, key = { it.key }, contentType = { item -> (item as? TimelineItem.Single)?.entry?.kind?.let { it::class } ?: "fold" }) { item ->
                    when (item) {
                        is TimelineItem.Fold -> {
                            if (item.entries.any { isFirstUnread(it) }) NewMessagesDivider(unreadLineLeaving, ::dismissUnreadLine)
                            UndecryptableFoldRow(item.entries, room.id)
                        }
                        is TimelineItem.Single -> {
                            val entry = item.entry
                            Column(Modifier.fillMaxWidth()) {
                                if (isFirstUnread(entry)) NewMessagesDivider(unreadLineLeaving, ::dismissUnreadLine)
                                val summary = entry.memberSummary?.takeIf { entry.memberGroup == entry.id }
                                val expanded = summary == null || entry.id in expandedMemberGroups
                                if (summary != null) {
                                    MemberSummaryRow(summary, expanded) {
                                        expandedMemberGroups = if (expanded) expandedMemberGroups - entry.id else expandedMemberGroups + entry.id
                                    }
                                }
                                if (expanded) {
                                    HighlightBox(highlightedId == entry.id) {
                                        TimelineRow(entry, actions, room.isDirect, joinCall, seen = seenByLast?.takeIf { it.id == entry.id })
                                    }
                                }
                                if (item.collapsible) UndecryptableCollapseRow(room.id)
                            }
                        }
                    }
                }
                item(key = TOP_ID) {
                    if (timeline.reachedStart && threadRoot != null) {
                        Spacer(Modifier.height(0.dp))
                    } else if (timeline.reachedStart) {
                        TimelineStart(room)
                    } else if (timeline.historyPaused) {
                        UndecryptableHistoryNotice(timeline.isPaginating) { scope.launch { timeline.paginateBackwards(manual = true) } }
                    } else {
                        // Skeleton rows; history loads as they scroll into view
                        TimelinePlaceholder()
                    }
                }
            }
            }
            val callElsewhere = room.inCallElsewhere || room.callParticipants.any { it != session.userId }
            val showsCallBar = threadRoot == null && !calls.isInCall(room.id) && callElsewhere
            val showsUnreadBar = positioned && !opening && !jumping && !unreadSeen && timeline.unreadStart != null
            Column(Modifier.align(Alignment.TopCenter), horizontalAlignment = Alignment.CenterHorizontally) {
                if (showsCallBar) {
                    JoinCallBar(room, Modifier.padding(top = WZ.Space.space3))
                }
                androidx.compose.animation.AnimatedVisibility(
                    showsUnreadBar,
                    enter = slideInVertically { -it } + fadeIn(),
                    exit = slideOutVertically { -it } + fadeOut(),
                ) {
                    UnreadBar(
                        timeline.unreadStart,
                        onJump = { scope.launch { jumpToUnread() } },
                        onDismiss = {
                            unreadSeen = true
                            scope.launch { session.roomList?.markAsRead(listOf(room)) }
                        },
                    )
                }
                // Three bars at once would be too much
                if (!showsCallBar || !showsUnreadBar) {
                    FloatingDate(listState, reversedItems, headerOffset = 1 + timeline.uploads.size)
                }
            }
            androidx.compose.animation.AnimatedVisibility(
                !isAtBottom && (!timeline.isLive || (userScrolledAway && (farFromBottom || newWhileAway > 0))),
                Modifier.align(Alignment.BottomEnd).padding(end = WZ.Space.space5, bottom = WZ.Space.space4),
                enter = scaleIn(initialScale = 0.6f) + fadeIn(),
                exit = scaleOut(targetScale = 0.6f) + fadeOut(),
            ) {
                JumpToNewestButton(newWhileAway) {
                    newWhileAway = 0
                    userScrolledAway = false
                    scope.launch {
                        timeline.goLive()
                        scrollToNewest()
                    }
                }
            }
            ComposerSuggestions(
                composerOverlay,
                room,
                Modifier.align(Alignment.BottomCenter).padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space2),
            )
        }
        Column(
            Modifier.fillMaxWidth().padding(bottom = LocalBottomBarInset.current),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
        ) {
            if (threadRoot != null && timeline.reachedStart && timeline.entries.count { it.isContent } <= 1) {
                Text(
                    tr("timeline.threadEmpty"),
                    Modifier.fillMaxWidth(),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                    textAlign = TextAlign.Center,
                )
            }
            if (threadRoot == null) replacementRoom?.let { TombstoneBanner(room.id, it) }
            if (threadRoot == null && calls.isInCall) {
                CallBar(
                    onClick = {
                        val callRoom = calls.room
                        if (callRoom?.isVoice == true) navigator.openRoom(callRoom.id) else calls.showCallScreen = true
                    },
                    modifier = Modifier.padding(horizontal = WZ.Space.space5),
                )
            }
            chat.mudrix.android.ui.composer.IdentityWarning(room.id, client, room.isEncrypted)
            if (LocalSession.current.connectionLost) {
                OfflineStatus()
            } else if (prefs.typingIndicators && timeline.typingNames.isNotEmpty()) {
                TypingIndicator(timeline.typingNames, timeline.typingIds)
            }
            if (canPost) {
                ComposerView(
                    timeline = timeline,
                    room = room,
                    replyTo = replyTo,
                    onReplyToChange = { replyTo = it },
                    editing = editing,
                    onEditingChange = { editing = it },
                    onTyping = { typing -> if (prefs.typingIndicators) timeline.setTyping(typing) },
                    threadRoot = threadRoot,
                    overlay = composerOverlay,
                )
            } else {
                Text(
                    tr("timeline.cannotPost"),
                    Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
    }

    val mediaReply: (ChatEntry) -> Unit = { entry ->
        showMedia = false
        showInfo = false
        actions.reply(entry)
    }
    val mediaShowInChat: (ChatEntry) -> Unit = { entry ->
        showMedia = false
        showInfo = false
        entry.eventId?.let { notifier.eventToFocus = room.id to it }
    }
    if (showMedia) {
        FullScreenDialog({ showMedia = false }) {
            // The dialog has its own window, whose status bar icons follow the theme like the app's
            val window = (LocalView.current.parent as? DialogWindowProvider)?.window
            val lightBars = !theme.isDark
            LaunchedEffect(window, lightBars) {
                window?.let { WindowCompat.getInsetsController(it, it.decorView).isAppearanceLightStatusBars = lightBars }
            }
            RoomMediaScreen(
                room,
                client,
                onReply = if (canPost) mediaReply else null,
                onShowInChat = if (threadRoot == null) mediaShowInChat else null,
            ) { showMedia = false }
        }
    }
    if (showInfo) {
        RoomInfoSheet(
            room,
            client,
            onMediaReply = if (canPost) mediaReply else null,
            onDismiss = {
                showInfo = false
                scope.launch { timeline.loadPinned() }
            },
            onJump = { eventId ->
                showInfo = false
                scope.launch { timeline.loadPinned() }
                notifier.eventToFocus = eventId?.let { room.id to it }
            },
        )
    }
    if (showSearch) {
        WizardSheet(onDismiss = { showSearch = false }) {
            SheetPage {
                RoomSearchScreen(room, client, { eventId, root ->
                    showSearch = false
                    if (root == null) {
                        startJump(eventId)
                    } else {
                        notifier.replyToFocus = root to eventId
                        navigator.push(Route.Thread(room.id, root))
                    }
                }, { showSearch = false })
            }
        }
    }
    if (showMembers) {
        WizardSheet(onDismiss = { showMembers = false }) {
            SheetPage { MembersScreen(room.id) { showMembers = false } }
        }
    }
    if (showJumpToDate) {
        JumpToDateSheet(            client = client,
            roomId = room.id,
            onJump = { eventId ->
                showJumpToDate = false
                startJump(eventId)
            },
            onDismiss = { showJumpToDate = false },
        )
    }
    editHistoryFor?.eventId?.let { id ->
        EditHistorySheet(client = client, roomId = room.id, eventId = id, onDismiss = { editHistoryFor = null })
    }
    if (showThreads) {
        // The thread list shows senders' role colours like the timeline does
        CompositionLocalProvider(LocalRoomRoles provides roomRoles) {
            ThreadListSheet(room, client, threadUnreads, onDismiss = { showThreads = false }, onMarkRead = ::markThreadRead) { root ->
                showThreads = false
                navigator.push(Route.Thread(room.id, root))
            }
        }
    }
    forwarding?.let { entry -> entry.eventId?.let { ForwardSheet(room.id, it, entry.summary) { forwarding = null } } }
    sourceText?.let { SourceSheet(it) { sourceText = null } }
    selectingText?.let { SelectTextSheet(it) { selectingText = null } }
    stickerPack?.let { found ->
        StickerPackSheet(found.pack, onOpenRoom = { navigator.openRoom(it) }, onDismiss = { stickerPack = null })
    }
    reporting?.let { entry -> ReportDialog(onDismiss = { reporting = null }) { reason ->
        scope.launch { if (timeline.reportMessage(entry, reason)) CopyToast.show(L10n.format("timeline.reported")) }
    } }
    deleting?.let { entry ->
        ConfirmDialog(
            title = tr("timeline.deleteMessage"),
            confirmLabel = tr("common.delete"),
            message = tr("timeline.deleteMessageConfirm"),
            onConfirm = { scope.launch { timeline.redact(entry) } },
            onDismiss = { deleting = null },
        )
    }
    profileUserId?.let { UserProfileSheet(it, room.id, onDismiss = { profileUserId = null }) }
    reactionDetailsId?.let { id ->
        // Follows the live entry, so the sheet updates as reactions come and go
        val entry = timeline.entries.firstOrNull { it.id == id }
        if (entry == null || entry.reactions.isEmpty()) {
            LaunchedEffect(id) { reactionDetailsId = null }
        } else {
            ReactionDetailsSheet(
                reactions = entry.reactions,
                roomId = room.id,
                canReact = canReact,
                onToggle = { key -> scope.launch { timeline.toggleReaction(key, entry) } },
                onAdd = {
                    reactionDetailsId = null
                    reactingTo = entry
                },
                onDismiss = { reactionDetailsId = null },
            )
        }
    }
    reactingTo?.let { entry ->
        LaunchedEffect(entry.id) { reactionPacks.load(session, room.id) }
        MediaPicker(
            tab = MediaPickerTab.emoji,
            store = reactionPacks,
            onEmoji = { emoji, image -> scope.launch { timeline.toggleReaction(image?.url ?: emoji, entry) } },
            onSticker = {},
            onGif = {},
            onDismiss = { reactingTo = null },
            emojiOnly = true,
        )
    }
}

private const val BOTTOM_ID = "timeline-bottom"
private const val TOP_ID = "timeline-top"

/** Older messages load while this many are left above the screen, so a fling doesn't run into the end of them */
private const val HISTORY_AHEAD = 25
private const val UNREAD_LINE_STAYS_MS = 5_000L

/**
 * The chat header, flat on the header background: back (with the mentions waiting in other rooms), avatar, name
 * and subtitle, then call, search and more. Tapping the avatar, name or chevron opens the room info; a thread
 * shows its own title and the room name, without the info tap.
 */
@Composable
private fun RoomTopBar(
    room: RoomSummary,
    onBack: () -> Unit,
    onShowInfo: () -> Unit,
    onCall: (Boolean) -> Unit,
    inCall: Boolean,
    inThread: Boolean,
    onShowThreads: () -> Unit,
    onJumpToDate: () -> Unit,
    onShowMedia: () -> Unit,
    onSearch: () -> Unit,
    onShowMembers: () -> Unit,
    /** The room's threads together, for a dot on the menu that opens them */
    threadsUnread: UnreadState = UnreadState(),
) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val mentions = session.roomList?.mentionRooms.orEmpty().filter { it.id != room.id }.sumOf { it.mentionCount }
    val partnerId = room.dmUserId?.takeIf { room.isDirect && !inThread }
    var partner by remember(partnerId) { mutableStateOf<UserProfile?>(null) }
    LaunchedEffect(partnerId) { partner = partnerId?.let { session.profile(it) } }
    val name = if (inThread) tr("timeline.threadPanel") else room.title
    val status = partner?.customStatus?.takeIf { (it.expiresAt ?: Long.MAX_VALUE) > System.currentTimeMillis() }?.text
    val presence = if (!prefs.showPresenceDots) null else when (partner?.presence?.state) {
        Presence.online -> tr("presence.online")
        Presence.unavailable -> tr("presence.away")
        Presence.offline -> tr("presence.offline")
        else -> null
    }
    val subtitle = when {
        inThread -> room.displayName
        partnerId != null -> status ?: presence
        room.memberCount > 0 -> trPlural("room.settings.roles.memberCount", room.memberCount.toInt(), room.memberCount.toInt())
        else -> room.topic?.takeIf { it.isNotBlank() }
    }
    val hint = if (partnerId != null) tr("call.viewProfile") else tr("timeline.showsRoomSettingsMembers")
    val badge: (@Composable () -> Unit)? = if (mentions > 0) ({ MentionBadge(mentions) }) else null
    var profileUserId by remember { mutableStateOf<String?>(null) }
    Row(
        Modifier
            .fillMaxWidth()
            .background(theme.bgSecondary)
            .statusBarsPadding()
            .heightIn(min = WZ.Space.space11)
            .padding(horizontal = WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BarButton("arrow-left", tr("common.back"), onBack, tint = theme.textPrimary, badge = badge, badgeInset = WZ.Space.space0)
        Row(
            Modifier
                .weight(1f)
                .clickable(enabled = !inThread) {
                    if (partnerId != null) profileUserId = partnerId else onShowInfo()
                }
                .then(if (inThread) Modifier else Modifier.semantics { contentDescription = "${room.displayName}. $hint" })
                .padding(horizontal = WZ.Space.space2, vertical = WZ.Space.space1),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            when {
                partnerId != null -> CosmeticAvatar(
                    partnerId,
                    room.displayName,
                    partner?.avatarUrl ?: room.dmUserAvatar,
                    WZ.SizeAvatar.sm,
                    presence = partner?.presence?.state?.name,
                )
                prefs.showRoomAvatars || room.isDirect -> Avatar(room.displayName, room.avatarUrl ?: room.dmUserAvatar, WZ.SizeAvatar.sm, initial = !room.isDirect, id = room.avatarId)
            }
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                    Text(
                        name,
                        Modifier.weight(1f, fill = false),
                        fontStyle = if (room.isEmpty && !inThread) FontStyle.Italic else null,
                        style = wizardFont(WZ.FontSize.lg, FontWeight.Bold),
                        color = theme.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!inThread) PhIcon("caret-right", PhWeight.bold, size = WZ.SizeIcon.xs, tint = theme.textMuted)
                }
                subtitle?.let {
                    Text(it, style = wizardFont(WZ.FontSize.xs), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (!inThread) {
            Box {
                var callMenu by remember { mutableStateOf(false) }
                BarButton("phone", tr("call.startCall"), { callMenu = true }, enabled = !inCall)
                WizardMenu(
                    callMenu,
                    { callMenu = false },
                    listOf(
                        MenuItem(tr("timeline.voiceCall"), "phone") { onCall(false) },
                        MenuItem(tr("timeline.videoCall"), "video-camera") { onCall(true) },
                    ),
                )
            }
            BarButton("magnifying-glass", tr("common.search"), onSearch, tint = theme.textPrimary)
            Box {
                var moreMenu by remember { mutableStateOf(false) }
                BarButton(
                    "dots-three", tr("common.more"), { moreMenu = true }, weight = PhWeight.bold, tint = theme.textPrimary,
                    badge = if (threadsUnread.unread) ({ UnreadDot(threadsUnread.mention) }) else null,
                )
                WizardMenu(
                    moreMenu,
                    { moreMenu = false },
                    buildList<MenuItem> {
                        if (room.isDirect) add(MenuItem(tr("common.settings"), "gear") { onShowInfo() })
                        add(MenuItem(tr("common.members"), "users") { onShowMembers() })
                        add(MenuItem(tr("timeline.threads"), "chat-dots") { onShowThreads() })
                        add(MenuItem(tr("room.jumpToDate.title"), "calendar-blank") { onJumpToDate() })
                        add(MenuItem(tr("timeline.mediaLinksAndDocs"), "images") { onShowMedia() })
                    },
                )
            }
        }
    }
    profileUserId?.let { UserProfileSheet(it, room.id, onDismiss = { profileUserId = null }) }
}

/**
 * Back, the room title (left-aligned, tappable when `onShowInfo` is set) and the actions on the right, flat on the
 * header background. Shared with the voice room.
 */
@Composable
internal fun RoomHeader(
    room: RoomSummary,
    onBack: () -> Unit,
    onShowInfo: (() -> Unit)?,
    title: @Composable () -> Unit = { RoomTitle(room) },
    actions: @Composable RowScope.() -> Unit,
) {
    val hint = tr("timeline.showsRoomSettingsMembers")
    val session = LocalSession.current
    val mentions = session.roomList?.mentionRooms.orEmpty().filter { it.id != room.id }.sumOf { it.mentionCount }
    val badge: (@Composable () -> Unit)? = if (mentions > 0) ({ MentionBadge(mentions) }) else null
    Row(
        Modifier.fillMaxWidth().background(theme.bgSecondary).statusBarsPadding().height(WZ.Space.space12).padding(horizontal = WZ.Space.space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BarButton("arrow-left", tr("common.back"), onBack, tint = theme.textPrimary, badge = badge, badgeInset = WZ.Space.space0)
        Box(
            Modifier
                .weight(1f)
                .fillMaxHeight()
                .clickable(enabled = onShowInfo != null, onClick = { onShowInfo?.invoke() })
                .semantics { contentDescription = "${room.displayName}. $hint" }
                .padding(horizontal = WZ.Space.space4),
            contentAlignment = Alignment.CenterStart,
        ) {
            title()
        }
        Row(verticalAlignment = Alignment.CenterVertically, content = actions)
    }
}

@Composable
internal fun RoomTitle(room: RoomSummary, avatarSize: Dp = WZ.SizeIcon.xl, subtitle: (@Composable () -> Unit)? = null) {
    val prefs = LocalPrefs.current
    Column(horizontalAlignment = Alignment.Start) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            // A DM always shows the other person's picture
            if (prefs.showRoomAvatars || room.isDirect) {
                Avatar(room.displayName, room.avatarUrl ?: room.dmUserAvatar, avatarSize, initial = !room.isDirect, id = room.avatarId)
            } else {
                PhIcon(if (room.isVoice) "speaker-high" else "hash-straight", size = WZ.SizeIcon.xs, tint = theme.textMuted)
            }
            Column {
                Text(
                    room.title,
                    style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold),
                    fontStyle = if (room.isEmpty) FontStyle.Italic else null,
                    color = theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                subtitle?.invoke()
            }
        }
    }
}

/** "via account" after the name of a message sent with a persona; opens the account's profile */
@Composable
private fun PersonaVia(entry: ChatEntry, scale: Float, modifier: Modifier) {
    val account = entry.personaAccountName ?: return
    val label = tr("timeline.personaViaLabel", entry.sender)
    Text(
        tr("timeline.personaVia", account),
        style = wizardFont(WZ.FontSize.xs * scale),
        color = theme.textMuted,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier.semantics { contentDescription = label },
    )
}

private fun AnnotatedString.Builder.appendPersonaVia(via: String?, scale: Float, color: Color) {
    via ?: return
    append(" ")
    withStyle(SpanStyle(fontSize = WZ.FontSize.xs * scale, color = color)) { append(via) }
}

@Composable
private fun NewMessagesDivider(leaving: Boolean, onDismiss: () -> Unit) {
    val motion = WZ.MotionDuration.normal
    androidx.compose.animation.AnimatedVisibility(
        !leaving,
        exit = fadeOut(tween(motion)) + shrinkVertically(tween(motion)),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        ) {
            HorizontalDivider(Modifier.weight(1f), thickness = 1.dp, color = theme.accent)
            Text(
                tr("timeline.unreadMessages").uppercase(),
                style = wizardFont(WZ.FontSize.xs, FontWeight.Bold).copy(letterSpacing = 0.4.sp),
                color = theme.accent,
                maxLines = 1,
            )
            HorizontalDivider(Modifier.weight(1f), thickness = 1.dp, color = theme.accent)
            Box(
                Modifier
                    .size(16.dp)
                    .clip(CircleShape)
                    .background(theme.accent.copy(alpha = 0.8f))
                    .clickable(onClick = onDismiss)
                    .semantics { contentDescription = L10n.format("common.dismiss") },
                contentAlignment = Alignment.Center,
            ) {
                PhIcon("x", PhWeight.bold, size = 9.dp, tint = theme.textOnAccent)
            }
        }
    }
}

@Composable
private fun UnreadBar(start: UnreadStart?, onJump: () -> Unit, onDismiss: () -> Unit) {
    val count = start?.count?.toInt() ?: 0
    val jumpLabel = tr("timeline.jumpToUnread")
    val markRead = tr("common.markRead")
    Row(
        Modifier
            .padding(WZ.Space.space3)
            .shadow(4.dp, CircleShape)
            .clip(CircleShape)
            .background(theme.accent)
            .height(WZ.Space.space10),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier
                .fillMaxHeight()
                .clickable(onClickLabel = jumpLabel, onClick = onJump)
                .padding(start = WZ.Space.space6, end = WZ.Space.space3),
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PhIcon("arrow-up", size = WZ.SizeIcon.xs, tint = theme.textOnAccent)
            Text(
                when {
                    count == 0 -> tr("timeline.unreadMessages")
                    start?.more == true -> L10n.format("timeline.newMessagesOver", count)
                    else -> L10n.plural("inbox.newMessages", count, count)
                },
                style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                color = theme.textOnAccent,
                maxLines = 1,
            )
        }
        Box(
            Modifier
                .size(WZ.Space.space10)
                .clickable(onClick = onDismiss)
                .semantics { contentDescription = markRead },
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("x", size = WZ.SizeIcon.xs, tint = theme.textOnAccent)
        }
    }
}

@Composable
private fun dayText(day: Instant, weekday: Boolean = false): String = when {
    Formats.isToday(day) -> tr("timeline.dateToday")
    Formats.isYesterday(day) -> tr("timeline.dateYesterday")
    else -> Formats.longDate(day, weekday)
}

/** The day of the messages at the top, shown while you scroll */
@Composable
private fun FloatingDate(listState: LazyListState, reversedItems: List<TimelineItem>, headerOffset: Int) {
    val isDragged by listState.interactionSource.collectIsDraggedAsState()
    var scrolling by remember { mutableStateOf(false) }
    var bottom by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(listState) {
        snapshotFlow { isDragged to listState.isScrollInProgress }.collectLatest { (dragged, inProgress) ->
            if (dragged) {
                scrolling = true
            } else if (!inProgress) {
                delay(1000)
                scrolling = false
            }
        }
    }
    // What's behind the date doesn't count, so a date line passing it shows the same day
    val day by remember(listState, reversedItems, headerOffset) {
        derivedStateOf {
            val info = listState.layoutInfo
            info.visibleItemsInfo.asReversed().firstNotNullOfOrNull { item ->
                if (info.viewportEndOffset - item.offset <= bottom) return@firstNotNullOfOrNull null
                when (val entryItem = reversedItems.getOrNull(item.index - headerOffset)) {
                    is TimelineItem.Single -> entryItem.entry.timestamp
                    is TimelineItem.Fold -> entryItem.entries.firstOrNull()?.timestamp
                    null -> null
                }
            }
        }
    }
    var shownDay by remember { mutableStateOf<Instant?>(null) }
    day?.let { shownDay = it }
    Box(
        Modifier
            .padding(vertical = WZ.Space.space3)
            .onGloballyPositioned { bottom = it.positionInParent().y + it.size.height }
            .clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        Text(" ", Modifier.padding(vertical = WZ.Space.space2), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold))
        androidx.compose.animation.AnimatedVisibility(
            scrolling && shownDay != null && (listState.canScrollForward || listState.canScrollBackward),
            enter = fadeIn(),
            exit = fadeOut(),
        ) {
            Text(
                shownDay?.let { dayText(it, weekday = true) }.orEmpty(),
                Modifier.floatingGlass().padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space2),
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.textPrimary,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun JumpToNewestButton(newCount: Int, onClick: () -> Unit) {
    val haptics = LocalHapticFeedback.current
    LaunchedEffect(newCount) { if (newCount > 0) haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove) }
    val label = if (newCount > 0) L10n.format("timeline.jumpToNewestNew", newCount) else tr("timeline.jumpToNewest")
    Box(Modifier.padding(top = WZ.Space.space4)) {
        Box(
            Modifier
                .size(WZ.Space.space10)
                .shadow(4.dp, CircleShape)
                .clip(CircleShape)
                .background(theme.accent)
                .clickable(onClick = onClick)
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("caret-down", size = WZ.SizeIcon.sm, tint = theme.textOnAccent)
        }
        if (newCount > 0) {
            Text(
                if (newCount > 99) "99+" else "$newCount",
                Modifier
                    .align(Alignment.TopCenter)
                    .offset(y = -WZ.Space.space4)
                    .defaultMinSize(minWidth = WZ.Space.space7, minHeight = WZ.Space.space7)
                    .background(theme.textOnAccent, CircleShape)
                    .padding(horizontal = WZ.Space.space2, vertical = WZ.Space.space1),
                style = wizardFont(WZ.FontSize.xs, FontWeight.Bold),
                color = theme.accent,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun TimelinePlaceholder() {
    val label = tr("timeline.loadingOlderMessages")
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space5)
            .shimmer()
            .semantics { contentDescription = label },
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space6),
    ) {
        PlaceholderRow(0.55f, 0.35f)
        PlaceholderRow(0.7f, 0.5f)
        PlaceholderRow(0.45f, 0.6f)
    }
}

@Composable
private fun PlaceholderRow(first: Float, second: Float) {
    Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5)) {
        Box(Modifier.size(WZ.Space.space9).background(theme.fill, CircleShape))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
            Box(Modifier.fillMaxWidth(first).height(WZ.Space.space5).background(theme.fill, CircleShape))
            Box(Modifier.fillMaxWidth(second).height(WZ.Space.space5).background(theme.fill, CircleShape))
        }
    }
}

@Composable
private fun TimelineStart(room: RoomSummary) {
    Column(
        Modifier.fillMaxWidth().padding(start = WZ.Space.space6, end = WZ.Space.space6, top = WZ.Space.space9, bottom = WZ.Space.space5),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Avatar(room.displayName, room.avatarUrl, WZ.SizeAvatar.xl, modifier = Modifier.padding(bottom = WZ.Space.space2), initial = !room.isDirect, id = room.avatarId)
        Text(
            room.title,
            style = wizardFont(WZ.FontSize.xxl, FontWeight.Bold),
            fontStyle = if (room.isEmpty) FontStyle.Italic else null,
            color = theme.textPrimary,
            textAlign = TextAlign.Center,
        )
        Text(tr("timeline.thisIsTheStart"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted, textAlign = TextAlign.Center)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TimelineRow(entry: ChatEntry, actions: MessageActions, isPrivateRoom: Boolean, joinCall: (() -> Unit)?, seen: SeenBy? = null) {
    when (val kind = entry.kind) {
        is ChatEntry.Kind.DateDivider -> Row(
            Modifier.fillMaxWidth().padding(start = WZ.Space.space6, end = WZ.Space.space6, top = WZ.Space.space6, bottom = WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        ) {
            HorizontalDivider(Modifier.weight(1f), thickness = 1.dp, color = theme.border)
            Text(
                dayText(kind.date),
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.textMuted,
                maxLines = 1,
            )
            HorizontalDivider(Modifier.weight(1f), thickness = 1.dp, color = theme.border)
        }
        is ChatEntry.Kind.System -> Row(
            Modifier
                .fillMaxWidth()
                .then(
                    // Developer mode reads a state or member event's source with a long press
                    if (LocalPrefs.current.developerMode && entry.eventId != null) {
                        Modifier.combinedClickable(onLongClick = { actions.viewSource(entry) }, onClick = {})
                    } else {
                        Modifier
                    },
                )
                .padding(start = timelineTextStart(), end = WZ.Space.space6, top = WZ.Space.space1, bottom = WZ.Space.space1),
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            kind.userId?.let { userId ->
                Avatar(kind.name ?: userId, kind.avatarUrl, WZ.SizeAvatar.xs, id = userId, modifier = Modifier.clickable { actions.openProfile(userId) })
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                Text(
                    buildAnnotatedString {
                        append(kind.text)
                        kind.links.forEach { link ->
                            addLink(
                                LinkAnnotation.Clickable("profile", TextLinkStyles(SpanStyle(color = theme.textMuted, textDecoration = TextDecoration.None))) {
                                    actions.openProfile(link.userId)
                                },
                                link.start,
                                link.end,
                            )
                        }
                    },
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                )
                if (kind.previewUrls.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                        kind.previewUrls.forEach { url ->
                            PackThumb(url, Modifier.size(WZ.Space.space8))
                        }
                    }
                }
            }
        }
        is ChatEntry.Kind.Call -> CallRow(kind.call, actions.roomId, joinCall, actions.openProfile)
        else -> MessageRow(entry, actions, isPrivateRoom, seen = seen)
    }
}

/** Tints a row while it is the jumped-to one; only that row runs an animation */
@Composable
private fun HighlightBox(active: Boolean, content: @Composable () -> Unit) {
    var seen by remember { mutableStateOf(active) }
    if (active) seen = true
    val highlight = if (seen) {
        animateColorAsState(
            if (active) theme.accent.copy(alpha = 0.18f) else Color.Transparent,
            tween(if (active) WZ.MotionDuration.normal else 600),
            label = "highlight",
        )
    } else {
        null
    }
    // The tint is read while drawing, so the fade does not recompose the row
    Box(if (highlight != null) Modifier.drawBehind { drawRect(highlight.value) } else Modifier) { content() }
}

/** How long a finished call lasted, in words: "a few seconds", "5 minutes", "2 hours" */
private fun callDuration(milliseconds: Long): String {
    val minutes = Math.round(milliseconds / 60_000.0).toInt()
    return when {
        minutes < 1 -> L10n.format("call.event.fewSeconds")
        minutes < 60 -> L10n.plural("call.event.minutes", minutes, minutes)
        else -> Math.round(minutes / 60.0).toInt().let { L10n.plural("call.event.hours", it, it) }
    }
}

/** A call in the timeline, one line like a message: who started it, how it went, and Join while it's going on */
@Composable
private fun CallRow(call: CallHistoryView, roomId: String, joinCall: (() -> Unit)?, openProfile: (String) -> Unit) {
    val me = LocalSession.current.userId
    val profile = rememberMemberProfile(call.startedBy, roomId)
    val name = profile.name ?: call.participants.firstOrNull { it.userId == call.startedBy }?.displayName ?: call.startedBy
    val mine = call.startedBy == me
    val answered = call.outcome == CallOutcome.ongoing || call.outcome == CallOutcome.ended
    val endedAt = call.endedAt
    val line = when (call.outcome) {
        CallOutcome.ongoing -> if (mine) tr("call.event.startedYou") else tr("call.event.started", name)
        CallOutcome.ended -> if (call.partial || endedAt == null) {
            if (mine) tr("call.event.startedYou") else tr("call.event.started", name)
        } else {
            val duration = callDuration((endedAt - call.startedAt).coerceAtLeast(0))
            if (mine) tr("call.event.lastedYou", duration) else tr("call.event.lasted", name, duration)
        }
        CallOutcome.missed -> tr("call.event.missedFrom", name)
        CallOutcome.declined -> when {
            mine -> tr("call.event.declinedYours")
            me != null && me in call.declinedBy -> tr("call.event.declinedByYou", name)
            else -> tr("call.event.declinedOther", name)
        }
        CallOutcome.unanswered -> if (mine) tr("call.event.unansweredYours") else tr("call.event.unansweredOther", name)
    }.replace(Regex("</?name>"), "")
    // A role's colour replaces the name colour everyone gets by default, as on message senders
    val roomRoles = LocalRoomRoles.current
    val roleColor = remember(roomRoles, call.startedBy) { roomRoles.colorOf(call.startedBy) }
    val starterColor = roleColor ?: nameColor(call.startedBy)
    val time = Formats.time(java.time.Instant.ofEpochMilli(call.startedAt))
    val text = buildAnnotatedString {
        val start = if (mine) -1 else line.indexOf(name)
        if (start < 0) {
            append(line)
        } else {
            append(line.substring(0, start))
            val link = LinkAnnotation.Clickable(
                "profile",
                TextLinkStyles(SpanStyle(color = starterColor, fontWeight = FontWeight.SemiBold)),
            ) { openProfile(call.startedBy) }
            withLink(link) { append(name) }
            append(line.substring(start + name.length))
        }
        withStyle(SpanStyle(fontSize = WZ.FontSize.xs.value.sp)) {
            append("  ")
            append(time)
        }
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(WZ.SizeAvatar.md), contentAlignment = Alignment.Center) {
            PhIcon(
                if (!answered) "phone-x" else if (call.video) "video-camera" else "phone",
                if (answered) PhWeight.fill else PhWeight.regular,
                size = WZ.SizeIcon.md,
                tint = if (answered) theme.success else theme.danger,
            )
        }
        Text(text, Modifier.weight(1f), style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
        if (call.outcome == CallOutcome.ongoing && joinCall != null) {
            Text(
                tr("common.join"),
                Modifier
                    .clip(CircleShape)
                    .background(theme.success)
                    .clickable(onClick = joinCall)
                    .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space2),
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.textOnAccent,
                maxLines = 1,
            )
        }
    }
}

/** Bubble layout: who has read your last message, most recent first, and when; `id` is that message */
class SeenBy(val id: String, val userIds: List<String>, val readAt: Map<String, java.time.Instant>)

/** Your last sent message and everyone who has read it: a read receipt sits on the latest message a person has read */
private fun seenByLastOwn(entries: List<ChatEntry>): SeenBy? {
    val index = entries.indexOfLast { it.isOwn && it.isContent && !it.isSending && !it.sendFailed }
    if (index < 0) return null
    val later = entries.subList(index, entries.size)
    val readAt = HashMap<String, java.time.Instant>()
    later.forEach { readAt.putAll(it.readAt) }
    // Someone who posted after your message has seen it, like on the web
    val readers = (later.flatMap { it.readBy } + later.filter { !it.isOwn && it.isContent }.map { it.sender })
        .distinct()
        .sortedByDescending { readAt[it] ?: java.time.Instant.MIN }
    return SeenBy(entries[index].id, readers, readAt)
}

/** The modern and compact layouts' text size at the default chat size, as the web's `chatSize(0.95)` (about 15 sp); the chat size setting scales it */
private val MODERN_BODY_SIZE = 15.sp

/** How much a message grows while it is held */
private const val PRESS_GROWTH = 0.03f

/** The most a held message grows along its longer side, so a tall or wide one stays clear of its neighbours */
private val PRESS_GROWTH_MAX = 12.dp

/**
 * Draws the content grown by [progress] (0 to 1) from the side the message sits on, so it stays inside the screen.
 * Only the drawing grows: sizes and touch positions stay as they are, so holding a link or a picture works as before.
 * [progress] is read while drawing, so the row is not recomposed and a row at rest gets no layer.
 */
private fun Modifier.pressGrowth(fromRight: Boolean, progress: () -> Float): Modifier = drawWithContent {
    val shown = progress()
    if (shown == 0f) {
        drawContent()
    } else {
        val grown = 1f + shown * min(PRESS_GROWTH, PRESS_GROWTH_MAX.toPx() / size.maxDimension)
        scale(grown, grown, Offset(if (fromRight) size.width else 0f, size.height / 2)) { this@drawWithContent.drawContent() }
    }
}

/** What a message in the list of pinned messages can do; `unpin` is null without the right to */
class PinnedActions(val jump: (ChatEntry) -> Unit, val unpin: ((ChatEntry) -> Unit)?)

/** One message: avatar, name and time, content, link preview, reactions and read receipts */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun MessageRow(
    entry: ChatEntry,
    actions: MessageActions? = null,
    isPrivateRoom: Boolean = true,
    modifier: Modifier = Modifier,
    seen: SeenBy? = null,
    pinned: PinnedActions? = null,
) {
    val prefs = LocalPrefs.current
    val haptics = LocalHapticFeedback.current
    val density = LocalDensity.current
    val scale = prefs.chatScale
    val spacing = prefs.chatSpacing
    val isCompact = prefs.messageLayout == MessageLayout.compact
    val isBubble = prefs.messageLayout == MessageLayout.classic
    var showFailed by remember { mutableStateOf(false) }
    var showMenu by remember { mutableStateOf(false) }
    var showRemind by remember { mutableStateOf(false) }
    val roomRoles = LocalRoomRoles.current
    val roleColor = remember(roomRoles, entry.sender) { roomRoles.colorOf(entry.sender) }
    // "Hide media": this message's pictures or videos stay covered until they are shown again
    val mediaEventIds = entry.mediaEventIds()
    val hiddenMedia = HiddenMedia.allHidden(mediaEventIds)
    val scope = rememberCoroutineScope()
    // Read only in layout and draw lambdas, so dragging a row never recomposes it
    var menuLink by remember { mutableStateOf<String?>(null) }
    var swipe by remember { mutableFloatStateOf(0f) }
    val replyThreshold = 64f
    val isText = entry.kind is ChatEntry.Kind.Message || entry.kind is ChatEntry.Kind.Redacted || entry.kind is ChatEntry.Kind.Undecryptable
    // Bubble layout: your rows sit on the right without an avatar; your text bubbles are right-aligned.
    // With "Show my messages on the right" off they sit on the left like everyone else's, still in your colour
    val ownBubble = isBubble && entry.isOwn && prefs.alignOwnRight
    val ownTextBubble = ownBubble && isText
    // Bubble layout: a picture's time sits in the pill on the image, so the header does not repeat it
    val mediaBubble = isBubble && when (val kind = entry.kind) {
        is ChatEntry.Kind.Image, is ChatEntry.Kind.Video -> true
        is ChatEntry.Kind.Gallery -> kind.visual.isNotEmpty()
        else -> false
    }
    // The picture of a gallery whose menu is open; null for the whole message
    var menuEntry by remember { mutableStateOf<ChatEntry?>(null) }
    // Only timeline rows and pinned messages have the menu
    val longPress: (() -> Unit)? = if ((actions != null || pinned != null) && entry.isContent && entry.allowsActions) {
        {
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            menuEntry = null
            menuLink = null
            showMenu = true
        }
    } else {
        null
    }
    // Pictures sent one by one and shown as a gallery are separate messages, each with its own menu
    val galleryLongPress: ((ChatEntry) -> Unit)? = if (longPress != null && entry.galleryItems.size >= 2) {
        { image ->
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            menuEntry = image
            menuLink = null
            showMenu = true
        }
    } else {
        null
    }
    val linkLongPress: ((String) -> Unit)? = longPress?.let {
        { link ->
            it()
            menuLink = link
        }
    }
    // Without actions no click at all: a disabled one would still take the tap that opens a pinned message
    val openProfile = if (actions == null) Modifier else Modifier.clickable { actions.openProfile(entry.sender) }
    val canSwipe = actions?.canPost == true && entry.canBeRepliedTo && entry.itemKey != null
    var crossed by remember { mutableStateOf(false) }
    // A held message grows a little, and stays grown while its menu is open; not with motion reduced.
    // Not a gallery: each of its pictures is a message of its own, so the whole grid would point at the wrong one
    val grows = longPress != null && galleryLongPress == null && !rememberReducedMotion()
    // Neither is read while composing, so touching a row never recomposes it
    val touched = remember { mutableStateOf(false) }
    val growth = remember { Animatable(0f) }
    val menuOpen by rememberUpdatedState(showMenu)
    LaunchedEffect(grows) {
        if (!grows) {
            growth.snapTo(0f)
            return@LaunchedEffect
        }
        snapshotFlow { touched.value || menuOpen }.collectLatest { held ->
            // The delay keeps taps and scrolling from growing the message
            if (held) delay(WZ.MotionDuration.fast.toLong())
            growth.animateTo(if (held) 1f else 0f, tween(WZ.MotionDuration.normal))
        }
    }
    val growsFromRight = ownBubble == (LocalLayoutDirection.current == LayoutDirection.Ltr)

    CompositionLocalProvider(
        LocalMessageLongPress provides longPress,
        LocalGalleryLongPress provides galleryLongPress,
        LocalLinkLongPress provides linkLongPress,
    ) {
        Box(modifier.fillMaxWidth()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .offset { IntOffset((swipe * density.density).roundToInt(), 0) }
                    .then(
                        if (canSwipe) {
                            Modifier.draggable(
                                rememberDraggableState { delta ->
                                    val dx = delta / density.density
                                    swipe = (swipe + dx * 0.6f).coerceIn(-(replyThreshold + 20f), 0f)
                                    val over = swipe <= -replyThreshold
                                    if (over && !crossed) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    crossed = over
                                },
                                Orientation.Horizontal,
                                reverseDirection = LocalLayoutDirection.current == LayoutDirection.Rtl,
                                onDragStopped = {
                                    if (swipe <= -replyThreshold) actions?.reply?.invoke(entry)
                                    crossed = false
                                    scope.launch { animate(swipe, 0f, animationSpec = spring()) { value, _ -> swipe = value } }
                                },
                            )
                        } else {
                            Modifier
                        },
                    )
                    .combinedClickable(
                        interactionSource = null,
                        indication = if (pinned != null) LocalIndication.current else null,
                        enabled = longPress != null || pinned != null,
                        onClickLabel = if (pinned != null) tr("room.header.jumpToMessage") else null,
                        onLongClick = longPress,
                        onClick = { pinned?.jump?.invoke(entry) },
                    )
                    .padding(horizontal = WZ.Space.space6)
                    .padding(
                        top = (if (entry.isGrouped || isCompact) 1 else 6).dp * spacing,
                        bottom = (if (entry.isGrouped || isCompact) 1 else 2).dp * spacing,
                    ),
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
            ) {
                if (!isCompact && !ownBubble) {
                    // The avatar column is 24 dp in the bubble layout, with a 20 dp avatar centred in it
                    val column = if (isBubble) 24.dp else WZ.SizeAvatar.md
                    if (entry.isGrouped) {
                        Spacer(Modifier.width(column))
                    } else {
                        Box(Modifier.width(column), contentAlignment = Alignment.Center) {
                            chat.mudrix.android.ui.cosmetics.CosmeticAvatar(
                                entry.sender,
                                entry.senderName,
                                entry.senderAvatarUrl,
                                if (isBubble) WZ.SizeAvatar.xs else WZ.SizeAvatar.md,
                                modifier = Modifier.padding(top = WZ.Space.space1).then(openProfile),
                            )
                        }
                    }
                }
                Column(
                    Modifier.weight(1f).padding(end = if (ownBubble) WZ.Space.space6 else if (isBubble) 0.dp else WZ.Space.space5),
                    horizontalAlignment = if (ownBubble) Alignment.End else Alignment.Start,
                ) {
                    if (isCompact) {
                        if (entry.kind !is ChatEntry.Kind.Message) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                                Text(Formats.time(entry.timestamp), style = wizardFont(WZ.FontSize.xs * scale), color = theme.textMuted)
                                Text(
                                    entry.senderName,
                                    openProfile,
                                    style = wizardFont(WZ.FontSize.md * scale, FontWeight.SemiBold),
                                    color = roleColor ?: nameColor(entry.colorId),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                PersonaVia(entry, scale, openProfile)
                            }
                        }
                    } else if (!entry.isGrouped) {
                        Row(
                            // A small gap between the name and the text below it (the bubble frames its own)
                            Modifier.padding(bottom = if (isBubble) 0.dp else WZ.Space.space1),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                        ) {
                            Text(
                                entry.senderName,
                                Modifier.weight(1f, fill = false).then(openProfile),
                                style = wizardFont((if (isBubble) WZ.FontSize.sm else WZ.FontSize.md) * scale, FontWeight.SemiBold),
                                color = roleColor ?: nameColor(entry.colorId),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            PersonaVia(entry, scale, openProfile)
                            if (!mediaBubble && !(isBubble && isText)) Text(
                                Formats.time(entry.timestamp),
                                style = wizardFont((if (isBubble) WZ.FontSize.xs else WZ.FontSize.sm) * scale),
                                color = theme.textMuted,
                            )
                            val eventId = entry.eventId
                            if (eventId != null && actions?.pinnedIds?.contains(eventId) == true) {
                                PhIcon(
                                    "push-pin",
                                    size = WZ.SizeIcon.xs * scale,
                                    tint = theme.textMuted,
                                    contentDescription = tr("timeline.pinned"),
                                )
                            }
                        }
                    }
                    entry.replyTo?.let { quote ->
                        ReplyQuoteView(quote, end = ownBubble, bubble = isBubble, isPrivateRoom = isPrivateRoom, onJump = actions?.jumpTo?.let { jumpTo -> { jumpTo(quote.eventId) } })
                    }
                    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                        val sending = entry.isSending && !entry.sendFailed
                        val rowWarning = if (isBubble) null else bubbleWarning(entry)
                        Box(
                            Modifier
                                .weight(1f, fill = !ownTextBubble && rowWarning == null)
                                // On the content, not the row: holding the avatar, the name or a reaction opens something else
                                .pointerInput(grows) {
                                    if (!grows) return@pointerInput
                                    // Only watches: nothing is consumed, so scrolling, swiping to reply and the long press work as before
                                    awaitEachGesture {
                                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                                        touched.value = true
                                        try {
                                            do {
                                                val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id }
                                            } while (change?.pressed == true && (change.position - down.position).getDistance() <= viewConfiguration.touchSlop)
                                        } finally {
                                            touched.value = false
                                        }
                                    }
                                }
                                .pressGrowth(growsFromRight) { growth.value }
                                .alpha(if (sending && isText) 0.5f else 1f),
                            contentAlignment = if (ownBubble) Alignment.CenterEnd else Alignment.CenterStart,
                        ) {
                            ForwardedFrame(entry.isForwarded && entry.allowsActions, scale) {
                                MessageContent(
                                    entry,
                                    actions,
                                    isPrivateRoom,
                                    isText,
                                    hiddenMedia,
                                    onRevealMedia = { HiddenMedia.reveal(mediaEventIds) },
                                    alignEnd = ownBubble,
                                    warning = if (isBubble) bubbleWarning(entry) else null,
                                )
                            }
                            if (sending && !isText) UploadProgressRing(null)
                        }
                        // Modern and compact: like the web, only a real warning (unverified sender, sent in clear),
                        // small and after the message; the bubble layout draws its own inside the bubble
                        rowWarning?.let { WarningIcon(it, size = WZ.SizeIcon.xs * scale) }
                        if (entry.sendFailed) {
                            Box {
                                Box(Modifier.clip(CircleShape).clickable { showFailed = true }) {
                                    PhIcon("warning-circle", size = WZ.SizeIcon.md, tint = theme.danger, contentDescription = tr("timeline.notSent"))
                                }
                                if (showFailed) {
                                    MenuDialog(
                                        title = tr("timeline.notSentTitle"),
                                        onDismiss = { showFailed = false },
                                        options = listOf(
                                            tr("composer.voice.retry") to { actions?.retry?.invoke(); Unit },
                                        ),
                                        destructive = tr("common.delete") to { actions?.delete?.invoke(entry); Unit },
                                    )
                                }
                            }
                        }
                    }
                    val loader = actions?.linkPreviews
                    // Without the links inside spoilers: a card would give them away
                    val body = (entry.kind as? ChatEntry.Kind.Message)?.let { entry.masked ?: it.body }
                    // A GIF link is shown as the GIF itself, so no link preview card next to it (other links keep theirs)
                    val previewUrl = remember(body) {
                        if (body == null) null
                        else {
                            val gif = chat.mudrix.android.media.GifLink.find(body)
                            MessageText.firstPreviewURL(body)?.takeIf { first ->
                                when {
                                    gif == null -> true
                                    gif.bare -> false
                                    else -> first != gif.url
                                }
                            }
                        }
                    }
                    // Sender-attached previews (MSC4095) show in every room; the homeserver is only asked with a loader
                    val linkPreviewSetting = LocalPrefs.current.linkPreviews
                    val previewPick = remember(previewUrl, entry.linkPreviews, linkPreviewSetting, loader) {
                        previewUrl?.let { LinkPreviewPick.pick(linkPreviewSetting, loader != null, entry.linkPreviews, it) }
                    }
                    val youtube = remember(previewUrl) { previewUrl?.let { YouTubeLink.parse(chat.mudrix.android.media.LinkEmbeds.unwrapped(it)) } }
                    val embedMatch = remember(previewUrl) { previewUrl?.takeIf { youtube == null }?.let { chat.mudrix.android.media.LinkEmbeds.match(it) } }
                    if (previewUrl != null && youtube != null && LocalPrefs.current.youtubeEmbeds != YouTubeEmbeds.off) {
                        // Also in encrypted rooms, where the card is made without the homeserver's preview
                        YouTubeCard(previewUrl, youtube, loader)
                    } else if (previewUrl != null && embedMatch != null && LocalPrefs.current.linkEmbedMode(embedMatch.service) != LinkEmbedMode.off) {
                        // Cards come from embeds.now, so they load only once the service is allowed, in encrypted rooms too
                        EmbedsNowLink(embedMatch, LocalPrefs.current.linkEmbedMode(embedMatch.service)) {
                            previewPick?.let { LinkPreviewCard(it, loader) }
                        }
                    } else if (previewPick != null) {
                        LinkPreviewCard(previewPick, loader)
                    }
                    IntegrationCards(body, actions?.isEncrypted ?: true)
                    if (entry.reactions.isNotEmpty() && entry.allowsActions) {
                        ReactionsBar(
                            entry.reactions,
                            bubble = isBubble,
                            own = ownBubble,
                            onDetails = actions?.showReactions?.let { show -> { show(entry) } },
                            onAdd = actions?.takeIf { it.canReact }?.let { { it.moreReactions(entry) } },
                        ) { key ->
                            if (actions?.canReact == true) actions.react(key, entry)
                        }
                    }
                    val thread = entry.thread
                    val openThread = actions?.openThread
                    if (thread != null && thread.replies > 0 && actions != null && openThread != null) {
                        ThreadSummaryBadge(thread, actions.roomId, entry.eventId, bubble = isBubble) { openThread(entry) }
                    }
                    val roomId = actions?.roomId
                    // Bubble layout: only your last message shows who has read it
                    val readers = if (isBubble) seen?.userIds.orEmpty() else entry.readBy
                    if (readers.isNotEmpty() && roomId != null) {
                        Box(Modifier.fillMaxWidth(), contentAlignment = if (isBubble && !ownBubble) Alignment.CenterStart else Alignment.CenterEnd) {
                            ReadReceiptsView(roomId, readers, if (isBubble) seen?.readAt.orEmpty() else entry.readAt)
                        }
                    }
                }
            }
            if (showMenu) {
                // The row's scope: the menu's own would be cancelled when it closes, stopping a download midway
                MessageMenu(menuEntry ?: entry, menuLink, actions, scope, onDismiss = { showMenu = false }, onRemind = { showRemind = true }, pinned = pinned)
            }
            val remindId = (menuEntry ?: entry).eventId
            if (showRemind && actions != null && remindId != null) {
                RemindDialog(actions.roomId, remindId) { showRemind = false }
            }
        }
    }
}

/** Bubble layout: pictures, videos and files sit in a bubble-coloured frame, at most 90% of the column (and 620 dp) wide */
@Composable
private fun BubbleFrame(enabled: Boolean, own: Boolean, end: Boolean = own, content: @Composable () -> Unit) {
    if (!enabled) {
        content()
        return
    }
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = if (end) Alignment.CenterEnd else Alignment.CenterStart) {
        Column(
            Modifier
                .widthIn(max = minOf(maxWidth * 0.9f, 620.dp))
                .background(bubbleFill(own), RoundedCornerShape(WZ.Radius.xl))
                .padding(horizontal = 14.dp, vertical = WZ.Space.space4),
        ) {
            content()
        }
    }
}

/**
 * Bubble layout, pictures and videos: the media is the bubble. It fills the rounded shape edge to edge
 * (no inner padding), a caption sits under it inside the same shape with the usual padding, and the
 * time — with a warning when there is one — is Messenger's small translucent pill over the bottom-right
 * corner of the picture. A media-only message has no coloured frame of its own.
 */
@Composable
private fun BubbleMedia(
    enabled: Boolean,
    own: Boolean,
    timestamp: java.time.Instant,
    warning: BubbleWarning?,
    caption: (@Composable () -> Unit)?,
    end: Boolean = own,
    content: @Composable () -> Unit,
) {
    val scale = LocalPrefs.current.chatScale
    if (!enabled) {
        Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
            content()
            caption?.invoke()
        }
        return
    }
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = if (end) Alignment.CenterEnd else Alignment.CenterStart) {
        val shape = RoundedCornerShape(WZ.Radius.xl)
        MediaStack(
            Modifier
                .widthIn(max = minOf(maxWidth * 0.9f, 620.dp))
                .clip(shape)
                .then(if (caption != null) Modifier.background(bubbleFill(own)) else Modifier),
        ) {
            Box {
                content()
                Row(
                    Modifier
                        .align(Alignment.BottomEnd)
                        .padding(WZ.Space.space3)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.45f))
                        .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                ) {
                    warning?.let { WarningIcon(it, tint = Color.White, size = WZ.SizeIcon.xs * scale) }
                    Text(Formats.time(timestamp), style = wizardFont(WZ.FontSize.xs * scale), color = Color.White)
                }
            }
            caption?.let { Box(Modifier.padding(horizontal = 14.dp, vertical = WZ.Space.space3)) { it() } }
        }
    }
}

/**
 * A picture or video with its caption under it. The caption wraps at the media's width (or at
 * [MIN_CAPTION_WIDTH] when the media is narrower and the caption is long), so a captioned bubble
 * is as wide as its picture instead of stretching to the caption's length.
 */
@Composable
private fun MediaStack(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier) { measurables, constraints ->
        if (measurables.isEmpty()) return@Layout layout(0, 0) {}
        val media = measurables.first().measure(constraints.copy(minWidth = 0))
        val below = measurables.drop(1)
        val captionWidth = below.maxOfOrNull { it.maxIntrinsicWidth(Constraints.Infinity) } ?: 0
        val width = maxOf(media.width, minOf(captionWidth, MIN_CAPTION_WIDTH.roundToPx())).coerceAtMost(constraints.maxWidth)
        val placeables = listOf(media) + below.map { it.measure(Constraints(maxWidth = width)) }
        layout(width, placeables.sumOf { it.height }) {
            var y = 0
            placeables.forEach {
                it.place(0, y)
                y += it.height
            }
        }
    }
}

private val MIN_CAPTION_WIDTH = 200.dp

/**
 * What the bubble layout draws in a bubble by its time: a real warning only (an unverified/insecure
 * sender's device, or a message that could not be decrypted), never a grey "cannot vouch" shield
 */
private data class BubbleWarning(val icon: String, val tint: Color, val reason: String)

@Composable
private fun bubbleWarning(entry: ChatEntry): BubbleWarning? {
    val display = Shields.bubbleWarning(Shields.display(entry.shield))
    if (display != null) {
        val tint = when (display.kind) {
            Shields.Kind.Red -> theme.danger
            Shields.Kind.Warning -> theme.warningColor
            Shields.Kind.Grey -> theme.textMuted
        }
        return BubbleWarning("shield-warning", tint, L10n.format(display.reasonKey))
    }
    // A message that could not be decrypted is a real problem, though the core sends no shield for it
    if (entry.kind is ChatEntry.Kind.Undecryptable) return BubbleWarning("shield-warning", theme.textMuted, tr("timeline.waitingForThisMessage"))
    return null
}

/** The warning icon in a bubble's time row: tapping it repeats the reason */
@Composable
private fun WarningIcon(warning: BubbleWarning, tint: Color = warning.tint, size: androidx.compose.ui.unit.Dp = WZ.SizeIcon.xs) {
    Box(Modifier.size(size).clip(CircleShape).clickable { CopyToast.show(warning.reason, CopyToast.Kind.note) }) {
        PhIcon(warning.icon, size = size, tint = tint, contentDescription = warning.reason)
    }
}

@Composable
private fun MessageContent(
    entry: ChatEntry,
    actions: MessageActions?,
    isPrivateRoom: Boolean,
    isText: Boolean,
    hiddenMedia: Boolean = false,
    onRevealMedia: (() -> Unit)? = null,
    warning: BubbleWarning? = null,
    /** Bubble layout: the bubble sits on the right (your own messages, unless that is turned off) */
    alignEnd: Boolean = entry.isOwn,
) {
    val prefs = LocalPrefs.current
    val scale = prefs.chatScale
    val isClassic = prefs.messageLayout == MessageLayout.classic
    if (isText) {
        if (!isClassic) {
            TextContent(
                entry,
                linkOnAccent = false,
                onMention = actions?.openProfile,
                onRoomLink = actions?.openRoomLink,
                roomId = actions?.roomId,
            )
            return
        }
        // A message that is only emoji is the emoji itself: no bubble, no padding, just the large glyphs
        // on the side the bubble would take, with the time and reactions as usual
        val emojiBody = (entry.kind as? ChatEntry.Kind.Message)?.takeIf { !it.isEmote }?.body
        val jumbo = emojiBody != null &&
            prefs.emojiOnlySize != EmojiOnlySize.normal &&
            remember(emojiBody, entry.rich) { isOnlyEmoji(emojiBody, entry.rich) }
        // Bubble layout: at most 78% of the column (and 620 dp), your own text on the accent colour
        BoxWithConstraints(
            if (alignEnd) Modifier.fillMaxWidth() else Modifier,
            contentAlignment = if (alignEnd) Alignment.CenterEnd else Alignment.CenterStart,
        ) {
            Column(
                Modifier
                    .widthIn(max = minOf(maxWidth * 0.78f, 620.dp))
                    .then(
                        if (jumbo) Modifier else Modifier
                            .background(bubbleFill(entry.isOwn), RoundedCornerShape(WZ.Radius.xl))
                            .padding(horizontal = 14.dp, vertical = WZ.Space.space4),
                    ),
            ) {
                TextContent(
                    entry,
                    linkOnAccent = entry.isOwn && !jumbo,
                    bubble = true,
                    ownBubble = entry.isOwn && !jumbo,
                    onMention = actions?.openProfile,
                    onRoomLink = actions?.openRoomLink,
                    roomId = actions?.roomId,
                )
                // Every bubble carries its time in the same place, first of a run or not
                Row(
                    Modifier.align(Alignment.End).padding(top = WZ.Space.space1),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                ) {
                    warning?.let {
                        WarningIcon(
                            it,
                            tint = if (entry.isOwn && !jumbo) theme.textOnAccent.copy(alpha = 0.8f) else it.tint,
                            size = WZ.SizeIcon.xs * scale,
                        )
                    }
                    Text(
                        Formats.time(entry.timestamp),
                        style = wizardFont(WZ.FontSize.xs * scale),
                        color = if (jumbo) {
                            theme.textMuted
                        } else {
                            (if (entry.isOwn) theme.textOnAccent else theme.textPrimary).copy(alpha = 0.65f)
                        },
                    )
                }
            }
        }
        return
    }
    // A caption is drawn like a message; `onBubble` when it shares the coloured bubble of a picture
    val captionView: (String, Boolean) -> (@Composable () -> Unit) = { caption, onBubble ->
        {
            val onAccent = isClassic && entry.isOwn && onBubble
            TextContent(
                entry.copy(kind = ChatEntry.Kind.Message(caption, isEmote = false, isNotice = false), isEdited = false),
                linkOnAccent = onAccent,
                bubble = isClassic,
                ownBubble = onAccent,
                onMention = actions?.openProfile,
                onRoomLink = actions?.openRoomLink,
                roomId = actions?.roomId,
            )
        }
    }
    when (val kind = entry.kind) {
        is ChatEntry.Kind.Image -> BubbleMedia(isClassic, entry.isOwn, entry.timestamp, warning, kind.media.caption?.let { captionView(it, true) }, end = alignEnd) {
            if (entry.galleryItems.size >= 2) {
                GalleryGridView(entry.galleryItems, isPrivateRoom, hiddenMedia, onRevealMedia, isBubble = isClassic)
            } else {
                ImageMessageView(
                    kind.media,
                    entry,
                    isPrivateRoom = isPrivateRoom,
                    spoiler = entry.mediaSpoiler,
                    radius = if (isClassic) WZ.Radius.xl else 14.dp,
                    forceHidden = hiddenMedia,
                    onReveal = onRevealMedia,
                )
            }
        }
        is ChatEntry.Kind.Sticker -> ImageMessageView(
            kind.media,
            isSticker = true,
            isPrivateRoom = isPrivateRoom,
            onStickerTap = actions?.let { messageActions -> ({ messageActions.stickerPack(entry) }) },
        )
        is ChatEntry.Kind.Video -> BubbleMedia(isClassic, entry.isOwn, entry.timestamp, warning, kind.media.caption?.let { captionView(it, true) }, end = alignEnd) {
            VideoMessageView(
                kind.media,
                entry.mediaSpoiler,
                radius = if (isClassic) WZ.Radius.xl else WZ.Radius.lg,
                forceHidden = hiddenMedia,
                onReveal = onRevealMedia,
            )
        }
        is ChatEntry.Kind.Audio -> AudioMessageView(entry, kind.media, kind.isVoice, kind.waveform)
        is ChatEntry.Kind.File -> Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
            BubbleFrame(isClassic, entry.isOwn, end = alignEnd) { FileMessageView(kind.media, bubble = isClassic, ownBubble = isClassic && entry.isOwn) }
            kind.media.caption?.let { captionView(it, false)() }
        }
        is ChatEntry.Kind.Location -> LocationMessageView(kind.geoUri, kind.description)
        is ChatEntry.Kind.LiveLocation -> LiveLocationMessageView(kind.share, actions?.stopLiveLocation)
        is ChatEntry.Kind.Poll -> PollMessageView(
            kind.poll,
            entry.isOwn,
            onVote = { actions?.vote?.invoke(it, entry) },
            onEnd = { actions?.endPoll?.invoke(entry) },
        )
        is ChatEntry.Kind.Gallery -> {
            val visual = kind.visual
            val caption = kind.caption?.let { captionView(it, visual.isNotEmpty()) }
            Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                if (visual.isNotEmpty()) {
                    BubbleMedia(isClassic, entry.isOwn, entry.timestamp, warning, caption, end = alignEnd) {
                        val single = visual.singleOrNull()
                        val media = single?.kind
                        when {
                            media is ChatEntry.Kind.Image -> ImageMessageView(
                                media.media,
                                single,
                                isPrivateRoom = isPrivateRoom,
                                spoiler = single.mediaSpoiler,
                                radius = if (isClassic) WZ.Radius.xl else 14.dp,
                                forceHidden = hiddenMedia,
                                onReveal = onRevealMedia,
                            )
                            media is ChatEntry.Kind.Video -> VideoMessageView(
                                media.media,
                                single.mediaSpoiler,
                                radius = if (isClassic) WZ.Radius.xl else WZ.Radius.lg,
                                forceHidden = hiddenMedia,
                                onReveal = onRevealMedia,
                            )
                            else -> GalleryGridView(visual, isPrivateRoom, hiddenMedia, onRevealMedia, isBubble = isClassic)
                        }
                    }
                }
                kind.items.forEach { item ->
                    when (val file = item.kind) {
                        is ChatEntry.Kind.Audio -> AudioMessageView(item, file.media, file.isVoice, file.waveform)
                        is ChatEntry.Kind.File -> BubbleFrame(isClassic, entry.isOwn, end = alignEnd) {
                            FileMessageView(file.media, bubble = isClassic, ownBubble = isClassic && entry.isOwn)
                        }
                        else -> {}
                    }
                }
                if (visual.isEmpty()) caption?.invoke()
            }
        }
        else -> {}
    }
}

@Composable
private fun TextContent(
    entry: ChatEntry,
    linkOnAccent: Boolean,
    onMention: ((String) -> Unit)?,
    onRoomLink: ((String) -> Unit)? = null,
    roomId: String? = null,
    bubble: Boolean = false,
    ownBubble: Boolean = false,
) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val scale = prefs.chatScale
    var spoilersRevealed by remember { mutableStateOf(false) }
    val kindBody = (entry.kind as? ChatEntry.Kind.Message)?.takeIf { !it.isEmote }?.body
    val emojiOnlySize = if (kindBody != null && isOnlyEmoji(kindBody, entry.rich)) {
        when (prefs.emojiOnlySize) {
            EmojiOnlySize.normal -> null
            EmojiOnlySize.large -> 40f
            EmojiOnlySize.jumbo -> 56f
        }
    } else {
        null
    }
    val size = if (emojiOnlySize == null) (if (bubble) WZ.FontSize.md else MODERN_BODY_SIZE) * scale else (emojiOnlySize * scale).sp
    val textColor = if (ownBubble) theme.textOnAccent else theme.textPrimary
    val style = wizardFont(size).copy(
        lineHeight = if (bubble && emojiOnlySize == null) (23.5f * scale).sp else (size.value + 3 * scale + 4).sp,
        textDirection = TextDirection.Content,
    )
    // Text in the other direction than the layout takes the row, so it can line up on its own side
    val fillWidth = !bubble
    val rich = entry.rich
    val message = entry.kind as? ChatEntry.Kind.Message
    if (rich != null && message != null) {
        val kind = message
        val hint = if (entry.masked == null || spoilersRevealed) null else tr("timeline.containsASpoilerTap")
        Column(
            Modifier
                .then(if (fillWidth && rich.any { readsAgainstLayout(it.plainText) }) Modifier.fillMaxWidth() else Modifier)
                .then(if (entry.masked != null) Modifier.messageTap { spoilersRevealed = !spoilersRevealed } else Modifier)
                .then(if (hint != null) Modifier.clearAndSetSemantics { contentDescription = "${entry.masked} $hint" } else Modifier),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            if (prefs.messageLayout == MessageLayout.compact) {
                val personaVia = entry.personaAccountName?.let { tr("timeline.personaVia", it) }
                Text(
                    buildAnnotatedString {
                        withStyle(SpanStyle(fontSize = WZ.FontSize.xs * scale, color = theme.textMuted)) { append(Formats.time(entry.timestamp)) }
                        append("  ")
                        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = nameColor(entry.colorId))) { append(entry.senderName) }
                        appendPersonaVia(personaVia, scale, theme.textMuted)
                    },
                    style = style,
                )
            }
            RichBlocks(
                if (kind.isEmote) rich.prefixed("* ${entry.senderName} ") else rich,
                RichStyle(
                    text = if (kind.isEmote) style.copy(fontStyle = FontStyle.Italic) else style,
                    color = if (kind.isNotice) theme.textMuted else textColor,
                    linkColor = theme.linkColor,
                    mentionColors = MentionColors(theme.mention, if (linkOnAccent) theme.textOnAccent else theme.accent),
                    mentions = entry.mentions,
                    revealSpoilers = spoilersRevealed || entry.masked == null,
                    prettifyLinks = prefs.prettifyLinks,
                    scale = scale,
                    onMention = onMention,
                    onRoomLink = onRoomLink,
                    roomName = { link, text -> RoomLinks.knownName(link, text, session.roomList) },
                    codeBackground = theme.fill,
                    cover = theme.textMuted,
                ),
            )
            if (entry.isEdited) {
                Text(tr("timeline.edited"), style = wizardFont(WZ.FontSize.xs * scale), color = theme.textMuted)
            }
        }
        return
    }
    when (val kind = entry.kind) {
        is ChatEntry.Kind.Message -> {
            val linkColor = theme.linkColor
            val body = if (kind.isEmote) "* ${entry.senderName} ${kind.body}" else kind.body
            // Messages of only emoji are shown larger, like on the web
            val onlyEmoji = remember(body) { !kind.isEmote && DisplayFormats.isOnlyEmoji(body) }
            val emojiSize = if (onlyEmoji) {
                when (prefs.emojiOnlySize) {
                    EmojiOnlySize.normal -> null
                    EmojiOnlySize.large -> 40f
                    EmojiOnlySize.jumbo -> 56f
                }
            } else {
                null
            }
            val textStyle = if (emojiSize == null) style else wizardFont((emojiSize * scale).sp).copy(lineHeight = (emojiSize * scale * 1.2f).sp)
            val mutedColor = theme.textMuted
            // Link detection is regex work: once per message, not on every recomposition
            val mentionColors = MentionColors(theme.mention, if (linkOnAccent) theme.textOnAccent else theme.accent)
            val roomList = session.roomList
            // A room name the server answers later rebuilds the text with it
            val linkNamesVersion = roomList?.linkNames?.version
            val text = remember(body, prefs.prettifyLinks, linkColor, entry.mentions, mentionColors, onMention, onRoomLink, roomList, linkNamesVersion) {
                MessageText.attributed(
                    body,
                    prefs.prettifyLinks,
                    linkColor,
                    entry.mentions,
                    mentionColors,
                    onMention,
                    onRoomLink,
                    roomName = { link, text -> RoomLinks.knownName(link, text, roomList) },
                )
            }
            val edited = tr("timeline.edited")
            // Compact layout: every line starts with its time and sender, like an IRC log
            val compactPrefix = prefs.messageLayout == MessageLayout.compact && !bubble
            val compactTime = if (compactPrefix) Formats.time(entry.timestamp) else ""
            val compactNameColor = if (compactPrefix) nameColor(entry.colorId) else Color.Unspecified
            val personaVia = entry.personaAccountName?.takeIf { compactPrefix }?.let { tr("timeline.personaVia", it) }
            val full = remember(text, kind.isEmote, entry.isEdited, edited, scale, mutedColor, compactPrefix, compactTime, compactNameColor, entry.senderName, personaVia) {
                buildAnnotatedString {
                    if (compactPrefix) {
                        withStyle(SpanStyle(fontSize = WZ.FontSize.xs * scale, color = mutedColor)) { append(compactTime) }
                        append(" ")
                        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = compactNameColor)) { append(entry.senderName) }
                        appendPersonaVia(personaVia, scale, mutedColor)
                        append(" ")
                    }
                    withStyle(SpanStyle(fontStyle = if (kind.isEmote) FontStyle.Italic else FontStyle.Normal)) { append(text) }
                    if (entry.isEdited) {
                        append(" ")
                        withStyle(SpanStyle(fontSize = WZ.FontSize.xs * scale, color = mutedColor)) { append(edited) }
                    }
                }
            }
            // A body that is only a GIPHY or KLIPY link shows the GIF itself instead of the text
            GifLinkEmbed(if (kind.isEmote) "" else entry.masked ?: kind.body) {
                LinkText(
                    full,
                    if (fillWidth && readsAgainstLayout(body)) Modifier.fillMaxWidth() else Modifier,
                    style = textStyle,
                    color = if (kind.isNotice) theme.textMuted else textColor,
                )
            }
        }
        is ChatEntry.Kind.Redacted -> DeletedLabel("trash", tr("timeline.messageDeleted"), scale)
        is ChatEntry.Kind.Undecryptable -> UndecryptableContent(roomId, kind.reason) {
            DeletedLabel("lock", tr("timeline.waitingForThisMessage"), scale)
        }
        else -> {}
    }
}

/** What a formatted message's text needs besides its blocks */
internal data class RichStyle(
    val text: androidx.compose.ui.text.TextStyle,
    val color: Color,
    val linkColor: Color,
    val mentionColors: MentionColors,
    val mentions: List<MessageMention>,
    val revealSpoilers: Boolean,
    val prettifyLinks: Boolean,
    val scale: Float,
    val onMention: ((String) -> Unit)?,
    val onRoomLink: ((String) -> Unit)? = null,
    val roomName: (link: String, text: String) -> String? = { _, _ -> null },
    val codeBackground: Color,
    val cover: Color,
)

/** A formatted message as the web shows it: paragraphs, headings, quotes, lists and code blocks */
@Composable
internal fun RichBlocks(blocks: List<RichBlock>, style: RichStyle, horizontalAlignment: Alignment.Horizontal = Alignment.Start) {
    Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space3), horizontalAlignment = horizontalAlignment) {
        blocks.forEach { block ->
            // A block in the other direction than the layout lines up on the far side (centred stays centred)
            if (horizontalAlignment == Alignment.Start && readsAgainstLayout(block.plainText)) {
                val opposite = if (LocalLayoutDirection.current == LayoutDirection.Ltr) LayoutDirection.Rtl else LayoutDirection.Ltr
                val end = Modifier.align(Alignment.End)
                CompositionLocalProvider(LocalLayoutDirection provides opposite) { RichBlockView(block, style, end) }
            } else {
                RichBlockView(block, style)
            }
        }
    }
}

private fun List<RichBlock>.prefixed(prefix: String): List<RichBlock> {
    val span = RichSpan(prefix, bold = false, italic = false, strike = false, underline = false, code = false, spoiler = false)
    val first = firstOrNull() as? RichBlock.Paragraph ?: return listOf(RichBlock.Paragraph(listOf(span))) + this
    return listOf(RichBlock.Paragraph(listOf(span) + first.spans)) + drop(1)
}

/** The text a block's direction is read from: its own, or its first paragraph's */
private val RichBlock.plainText: String
    get() = when (this) {
        is RichBlock.Paragraph -> spans.joinToString("") { it.text }
        is RichBlock.Heading -> spans.joinToString("") { it.text }
        is RichBlock.Quote -> blocks.firstOrNull()?.plainText.orEmpty()
        is RichBlock.ItemList -> items.firstOrNull()?.firstOrNull()?.plainText.orEmpty()
        else -> ""
    }

@Composable
private fun RichBlockView(block: RichBlock, style: RichStyle, modifier: Modifier = Modifier) {
    when (block) {
        is RichBlock.Paragraph -> LinkText(
            richText(block.spans, style),
            modifier,
            style = style.text,
            color = style.color,
            inlineContent = emojiContent(block.spans),
        )
        is RichBlock.Heading -> {
            val size = when (block.level) {
                1L -> WZ.FontSize.xxl
                2L -> WZ.FontSize.xl
                else -> WZ.FontSize.lg
            } * style.scale
            LinkText(
                richText(block.spans, style),
                modifier,
                style = style.text.copy(fontSize = size, lineHeight = size * 1.3f, fontWeight = FontWeight.Bold),
                color = style.color,
                inlineContent = emojiContent(block.spans),
            )
        }
        is RichBlock.Quote -> Row(modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
            Box(Modifier.width(WZ.Space.space1).fillMaxHeight().clip(RoundedCornerShape(WZ.Radius.xs)).background(theme.border))
            RichBlocks(block.blocks, style.copy(color = theme.textSecondary))
        }
        is RichBlock.ItemList -> Column(modifier, verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
            block.items.forEachIndexed { index, item ->
                Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                    Text(if (block.ordered) "${block.start + index}." else "•", style = style.text, color = theme.textMuted)
                    Box(Modifier.weight(1f, fill = false)) { RichBlocks(item, style) }
                }
            }
        }
        is RichBlock.Code -> Column(
            Modifier
                .clip(RoundedCornerShape(WZ.Radius.md))
                .background(theme.fill)
                .horizontalScroll(rememberScrollState())
                .padding(WZ.Space.space4),
        ) {
            block.language?.let {
                Text(it, style = style.text.copy(fontSize = WZ.FontSize.xs * style.scale), color = theme.textMuted)
            }
            Text(
                block.text,
                style = style.text.copy(fontFamily = FontFamily.Monospace, fontSize = WZ.FontSize.md * style.scale),
                color = style.color,
                softWrap = false,
            )
        }
        RichBlock.Rule -> Box(Modifier.fillMaxWidth().height(WZ.BorderWidth.thin).background(theme.border))
    }
}

/** Whether a message is only emoji, its custom emoji included, so it can be shown large */
private fun isOnlyEmoji(body: String, rich: List<RichBlock>?): Boolean {
    val spans = (rich?.singleOrNull() as? RichBlock.Paragraph)?.spans
    if (spans == null || spans.none { it.emoticon != null }) return DisplayFormats.isOnlyEmoji(body)
    return spans.all { it.emoticon != null || it.text.isBlank() || DisplayFormats.isOnlyEmoji(it.text) }
}

/** One line of [text] with the custom emoji in [emotes] (":shortcode:" to image) drawn as their images */
@Composable
internal fun EmojiText(text: String, emotes: Map<String, String>, style: TextStyle, color: Color, modifier: Modifier = Modifier, maxLines: Int = Int.MAX_VALUE) {
    val annotated = remember(text, emotes) { buildAnnotatedString { appendWithEmotes(text, emotes) } }
    Text(annotated, modifier, style = style.copy(textDirection = TextDirection.Content), color = color, maxLines = maxLines, overflow = TextOverflow.Ellipsis, inlineContent = emojiContent(emotes.values))
}

/** Appends [text], putting the images of the shortcodes in [emotes] in place of their ":shortcode:" */
internal fun AnnotatedString.Builder.appendWithEmotes(text: String, emotes: Map<String, String>) {
    if (emotes.isEmpty()) {
        append(text)
        return
    }
    var plain = 0
    var from = 0
    while (from < text.length) {
        val match = emojiShortcode.find(text, from) ?: break
        val url = emotes[match.value]
        if (url == null) {
            // The closing colon may open the next shortcode
            from = match.range.last
            continue
        }
        append(text.substring(plain, match.range.first))
        appendInlineContent(url, match.value)
        plain = match.range.last + 1
        from = plain
    }
    append(text.substring(plain))
}

private val emojiShortcode = Regex(":[^\\s:]+:")

private fun emojiContent(spans: List<RichSpan>): Map<String, InlineTextContent> = emojiContent(spans.mapNotNull { it.emoticon })

/** Custom emoji images for [appendInlineContent], keyed by their URL; sized with the text around them */
internal fun emojiContent(urls: Collection<String>): Map<String, InlineTextContent> =
    urls.distinct().associateWith { url ->
        InlineTextContent(Placeholder(1.2.em, 1.2.em, PlaceholderVerticalAlign.Center)) {
            PackThumb(url, Modifier.fillMaxSize(), rounded = false)
        }
    }

/** Message text that opens the message menu on a long press: Compose would open the link under or near the finger instead */
@Composable
private fun LinkText(
    text: AnnotatedString,
    modifier: Modifier = Modifier,
    style: TextStyle,
    color: Color,
    inlineContent: Map<String, InlineTextContent> = emptyMap(),
) {
    val onLinkLongPress by rememberUpdatedState(LocalLinkLongPress.current)
    val onLongPress by rememberUpdatedState(LocalMessageLongPress.current)
    val shownText by rememberUpdatedState(text)
    val layout = remember { arrayOfNulls<TextLayoutResult>(1) }
    val pressable = onLinkLongPress != null && text.hasLinkAnnotations(0, text.length)
    Text(
        text,
        if (!pressable) modifier else modifier.pointerInput(Unit) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                val ended = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                    do {
                        val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id }
                    } while (change?.pressed == true && (change.position - down.position).getDistance() <= viewConfiguration.touchSlop)
                }
                if (ended != null) return@awaitEachGesture
                val pressed = layout[0]?.linkAt(down.position, shownText)
                val webLink = (pressed as? LinkAnnotation.Url)?.url?.takeIf(RoomLinks::isWeb)
                if (webLink != null) onLinkLongPress?.invoke(webLink) else if (pressed == null) onLongPress?.invoke() else return@awaitEachGesture
                do {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    event.changes.forEach { it.consume() }
                } while (event.changes.any { it.pressed })
            }
        },
        style = style,
        color = color,
        inlineContent = inlineContent,
        onTextLayout = { layout[0] = it },
    )
}

private fun TextLayoutResult.linkAt(position: Offset, text: AnnotatedString): LinkAnnotation? =
    text.getLinkAnnotations(0, text.length).firstOrNull { link ->
        (link.start until link.end).any { getBoundingBox(it).contains(position) }
    }?.item

/** Styled runs as one annotated string: bold, italic, strikethrough, code, links, mention pills, custom emoji and hidden spoilers */
private fun richText(spans: List<RichSpan>, style: RichStyle): AnnotatedString = buildAnnotatedString {
    val unstyled = mutableListOf<IntRange>()
    for (span in spans) {
        val start = length
        val decorations = listOfNotNull(
            if (span.strike) TextDecoration.LineThrough else null,
            if (span.underline) TextDecoration.Underline else null,
        )
        var spanStyle = SpanStyle(
            fontWeight = if (span.bold) FontWeight.Bold else null,
            fontStyle = if (span.italic) FontStyle.Italic else null,
            textDecoration = if (decorations.isEmpty()) null else TextDecoration.combine(decorations),
            fontFamily = if (span.code) FontFamily.Monospace else null,
            background = if (span.code) style.codeBackground else Color.Unspecified,
        )
        val hidden = span.spoiler && !style.revealSpoilers
        if (hidden) spanStyle = spanStyle.copy(color = Color.Transparent, background = style.cover)
        val mention = span.mention
        val link = span.link
        val emoticon = span.emoticon
        val roomPill = if (mention == null && link != null) RoomLinks.pillLabel(link, span.text, style.roomName(link, span.text)) else null
        when {
            hidden -> withStyle(spanStyle) { append(span.text) }
            emoticon != null -> appendInlineContent(emoticon, span.text)
            mention != null -> {
                val pill = TextLinkStyles(style.mentionColors.pill(style.mentions.any { it.userId == mention && it.isOwn }))
                val onMention = style.onMention
                pushLink(
                    if (onMention != null) {
                        LinkAnnotation.Clickable(mention, pill) { onMention(mention) }
                    } else {
                        LinkAnnotation.Url("https://matrix.to/#/$mention", pill)
                    },
                )
                append(span.text)
                pop()
            }
            link != null && roomPill != null -> {
                val pill = TextLinkStyles(style.mentionColors.pill(isOwn = false))
                val onRoomLink = style.onRoomLink
                pushLink(if (onRoomLink != null) LinkAnnotation.Clickable(link, pill) { onRoomLink(link) } else LinkAnnotation.Url(link, pill))
                append(roomPill)
                pop()
            }
            // A message link with its own text keeps the text but still opens in the app
            link != null && style.onRoomLink != null && RoomLinks.permalink(link) != null -> {
                val onRoomLink = style.onRoomLink
                pushLink(
                    LinkAnnotation.Clickable(link, TextLinkStyles(SpanStyle(color = style.linkColor, textDecoration = TextDecoration.Underline))) {
                        onRoomLink(link)
                    },
                )
                withStyle(spanStyle) { append(span.text) }
                pop()
            }
            link != null -> {
                // Same link treatment as the plain-text path: link colour plus an underline.
                pushLink(
                    LinkAnnotation.Url(
                        link,
                        TextLinkStyles(
                            SpanStyle(color = style.linkColor, textDecoration = TextDecoration.Underline)
                        )
                    )
                )
                // A link whose text is the link itself is shortened like in plain messages; other text stays
                val pretty = if (style.prettifyLinks) linkLabel(span.text, link) else null
                withStyle(spanStyle) { append(pretty ?: span.text) }
                pop()
            }
            span.code -> withStyle(spanStyle) { append(span.text) }
            else -> withStyle(spanStyle) { append(MessageText.attributed(span.text, style.prettifyLinks, style.linkColor, onRoomLink = style.onRoomLink)) }
        }
        if (span.code || span.spoiler) unstyled += start until length
    }
    pillRoomMentions(style.mentionColors.pill(isOwn = true), except = unstyled)
}

@Composable
private fun DeletedLabel(icon: String, text: String, scale: Float) {
    val lineHeight = WZ.FontSize.lg.value * scale + 3 * scale + 4
    val iconSize = 14f * scale
    val tint = theme.textMuted
    Box(Modifier.heightIn(min = lineHeight.dp), contentAlignment = Alignment.CenterStart) {
        Text(
            buildAnnotatedString {
                appendInlineContent("icon", " ")
                append(" ")
                append(text)
            },
            style = wizardFont(WZ.FontSize.sm * scale).copy(fontStyle = FontStyle.Italic),
            color = tint,
            inlineContent = mapOf(
                "icon" to InlineTextContent(Placeholder(iconSize.sp, iconSize.sp, PlaceholderVerticalAlign.TextCenter)) {
                    PhIcon(icon, size = iconSize.dp, tint = tint)
                },
            ),
        )
    }
}

@Composable
private fun UploadingRow(upload: PendingUpload, onRetry: () -> Unit, onCancel: () -> Unit) {
    val preview = upload.preview
    val width = preview?.width?.toFloat() ?: 260f
    val height = preview?.height?.toFloat() ?: 72f
    val scale = minOf(260f / maxOf(width, 1f), 320f / maxOf(height, 1f), 1f)
    val error = upload.error
    val label = error ?: L10n.format("timeline.uploading", upload.filename)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space1)
            .semantics(mergeDescendants = true) { contentDescription = label },
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        Spacer(Modifier.width(WZ.SizeAvatar.md))
        Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
            Box(
                Modifier
                    .size(maxOf(width * scale, 60f).dp, maxOf(height * scale, 60f).dp)
                    .clip(RoundedCornerShape(WZ.Radius.lg))
                    .background(theme.fill),
                contentAlignment = Alignment.Center,
            ) {
                if (preview != null) {
                    Image(preview.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                }
                if (error != null) {
                    Box(
                        Modifier.size(WZ.Space.space10).background(theme.overlay, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        PhIcon("warning-circle", size = WZ.SizeIcon.lg, tint = theme.danger, contentDescription = null)
                    }
                } else {
                    UploadProgressRing(upload.progress, upload.compressing)
                }
                if (upload.cancellable) {
                    Box(
                        Modifier
                            .align(Alignment.TopEnd)
                            .padding(WZ.Space.space2)
                            .clip(CircleShape)
                            .background(theme.overlay)
                            .clickable(role = Role.Button, onClick = onCancel),
                    ) {
                        PhIcon("x-circle", size = WZ.SizeIcon.lg, tint = theme.textOnAccent, contentDescription = tr("composer.cancelUpload"))
                    }
                }
            }
            if (error != null) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                ) {
                    Text(error, style = wizardFont(WZ.FontSize.xs), color = theme.danger, maxLines = 2, modifier = Modifier.weight(1f, fill = false))
                    Text(
                        tr("common.retry"),
                        style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold),
                        color = theme.accent,
                        modifier = Modifier.clickable(role = Role.Button, onClick = onRetry),
                    )
                    Text(
                        tr("composer.cancelUpload"),
                        style = wizardFont(WZ.FontSize.xs),
                        color = theme.textMuted,
                        modifier = Modifier.clickable(role = Role.Button, onClick = onCancel),
                    )
                }
            }
        }
    }
}

@Composable
private fun UploadProgressRing(progress: Float?, compressing: Boolean = false) {
    val label = if (compressing) L10n.format("composer.compressing", ((progress ?: 0f) * 100).toInt()) else tr("attachment.uploading")
    Box(
        Modifier.size(WZ.Space.space10).background(theme.overlay, CircleShape).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        if (progress != null) {
            androidx.compose.material3.CircularProgressIndicator(
                progress = { maxOf(progress, 0.03f) },
                modifier = Modifier.size(WZ.Space.space10),
                color = theme.textOnAccent,
                trackColor = theme.textOnAccent.copy(alpha = 0.3f),
                strokeWidth = WZ.BorderWidth.thick,
            )
        } else {
            androidx.compose.material3.CircularProgressIndicator(
                Modifier.size(WZ.SizeIcon.md),
                color = theme.textOnAccent,
                strokeWidth = WZ.BorderWidth.thick,
            )
        }
        if (compressing && progress != null) {
            Text("${(progress * 100).toInt()}", style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold), color = theme.textOnAccent)
        }
    }
}

private val invisibleCharacters = Regex("[\\p{Cc}\\p{Cf}]")

/** The long-press menu of a message, with quick reactions on top; [link] is the link that was pressed */
@Composable
private fun MessageMenu(
    entry: ChatEntry,
    link: String?,
    actions: MessageActions?,
    scope: CoroutineScope,
    onDismiss: () -> Unit,
    onRemind: () -> Unit,
    pinned: PinnedActions? = null,
) {
    val eventId = entry.eventId
    val session = LocalSession.current
    // A bottom sheet like the web's message sheet: the six quick reactions on top (yours lit), rows of at least 48 dp
    WizardSheet(onDismiss) {
      Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = WZ.Space.space4)) {
        fun run(action: () -> Unit) {
            onDismiss()
            action()
        }

        @Composable
        fun item(label: String, icon: String, destructive: Boolean = false, action: () -> Unit) {
            val color = if (destructive) theme.danger else theme.textPrimary
            Row(
                Modifier.fillMaxWidth().heightIn(min = WZ.Space.space11).clickable { run(action) }.padding(horizontal = WZ.Space.space6),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
            ) {
                PhIcon(icon, tint = color)
                Text(label, style = wizardFont(WZ.FontSize.lg), color = color)
            }
        }
        if (link != null) {
            val uriHandler = LocalUriHandler.current
            Text(
                link.replace(invisibleCharacters) { Uri.encode(it.value) },
                Modifier.padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
                style = wizardFont(WZ.FontSize.md),
                color = theme.textMuted,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
            item(tr("timeline.openLink"), "arrow-square-out") { runCatching { uriHandler.openUri(link) } }
            item(tr("timeline.copyLinkAddress"), "copy") { copyToClipboard(link, L10n.format("timeline.linkCopied")) }
            HorizontalDivider(color = theme.border)
        }
        if (pinned != null) {
            item(tr("room.header.jumpToMessage"), "chat-circle") { pinned.jump(entry) }
            pinned.unpin?.let { unpin -> item(tr("timeline.unpin"), "push-pin-slash") { unpin(entry) } }
        }
        if (actions != null && entry.itemKey != null) {
            if (actions.canReact) Row(
                Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space2),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                val recentEmoji = RecentEmoji.shared
                recentEmoji.quickReactions.forEach { emoji ->
                    val mine = entry.reactions.any { it.key == emoji && it.reactedByMe }
                    Box(
                        Modifier
                            .size(WZ.Space.space11)
                            .clip(CircleShape)
                            .background(if (mine) theme.accent.copy(alpha = 0.18f) else Color.Transparent)
                            .clickable {
                                run {
                                    recentEmoji.use(emoji, Emoji.labelOf(emoji))
                                    actions.react(emoji, entry)
                                }
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(emoji, fontSize = WZ.SizeIcon.xl.value.sp)
                    }
                }
            }
            if (actions.canReact) HorizontalDivider(color = theme.border)
            if (actions.canPost && entry.canBeRepliedTo) item(tr("timeline.reply"), "arrow-bend-up-left") { actions.reply(entry) }
            val openThread = actions.openThread
            if (actions.canPost && entry.canBeRepliedTo && openThread != null) item(tr("timeline.replyInThread"), "chat-dots") { openThread(entry) }
            if (actions.canReact) item(tr("timeline.addReaction"), "smiley") { actions.moreReactions(entry) }
            if (eventId != null && actions.canPin) {
                val pinned = eventId in actions.pinnedIds
                item(if (pinned) tr("timeline.unpin") else tr("timeline.pin"), if (pinned) "push-pin-slash" else "push-pin") {
                    actions.togglePin(entry)
                }
            }
            if (actions.canPost && entry.isOwn && entry.isEditable && entry.editableText != null) {
                item(tr("common.edit"), "pencil-simple") { actions.edit(entry) }
            }
            // No divider under an empty top group, e.g. in a read-only room
            if (actions.canReact || actions.canPost || (eventId != null && actions.canPin)) HorizontalDivider(color = theme.border)
        }
        val copyableText = entry.copyableText
        if (copyableText != null) {
            item(tr("timeline.copyText"), "copy") { copyToClipboard(copyableText) }
            if (actions != null) item(tr("timeline.selectText"), "text-aa") { actions.selectText(copyableText) }
        }
        val attachment = entry.attachment
        val loader = LocalMedia.current
        if (attachment != null && loader != null && (canSaveToDownloads || entry.kind is ChatEntry.Kind.Image)) {
            val context = LocalContext.current
            item(tr("common.download"), "download-simple") {
                scope.launch {
                    val file = runCatching { loader.file(attachment.source, attachment.filename) }.getOrNull()
                    if (file == null) CopyToast.show(L10n.format("common.somethingWentWrong"), CopyToast.Kind.error) else downloadMedia(context, attachment, file)
                }
            }
        }
        if (actions != null && eventId != null) {
            item(tr("timeline.copyMessageLink"), "link-simple") {
                copyToClipboard(RoomLinks.eventLink(actions.roomId, eventId, entry.sender), L10n.format("timeline.linkCopied"))
            }
            val isSaved = eventId in SavedMessages.shared.ids
            item(if (isSaved) tr("timeline.unsaveMessage") else tr("timeline.saveMessage"), "bookmark-simple") {
                val client = session.client ?: return@item
                scope.launch {
                    try {
                        val nowSaved = SavedMessages.shared.toggle(client, actions.roomId, eventId)
                        CopyToast.show(L10n.format(if (nowSaved) "timeline.messageSaved" else "timeline.messageUnsaved"))
                    } catch (e: Exception) {
                        CopyToast.show(L10n.format("timeline.saveFailed", e.message ?: ""), CopyToast.Kind.error)
                    }
                }
            }
            if (entry.canBeForwarded) {
                item(tr("timeline.forward"), "arrow-circle-right") { actions.forward(entry) }
            }
            val mediaIds = entry.mediaEventIds()
            if (entry.hasHideableMedia() && !HiddenMedia.allHidden(mediaIds)) {
                item(tr("timeline.hideMedia"), "eye-slash") { actions.hideMedia(entry) }
            }
            item(tr("timeline.remind.title"), "alarm", action = onRemind)
            if (entry.isEdited) item(tr("timeline.editHistory.open"), "clock-counter-clockwise") { actions.onEditHistory(entry) }
            if (LocalPrefs.current.developerMode) item(tr("timeline.viewSource"), "code") { actions.viewSource(entry) }
            val canDelete = if (entry.isOwn) actions.canRedactOwn || actions.canRedactOthers else actions.canRedactOthers
            if (!entry.isOwn || canDelete) HorizontalDivider(color = theme.border)
            if (!entry.isOwn) item(tr("timeline.report"), "flag", destructive = true) { actions.report(entry) }
            if (canDelete) item(tr("common.delete"), "trash", destructive = true) { actions.delete(entry) }
        }
      }
    }
}

/** "Remind me": in 20 minutes, 1 hour, 3 hours or tomorrow morning */
@Composable
private fun RemindDialog(roomId: String, eventId: String, onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    MenuDialog(
        tr("timeline.remind.title"),
        onDismiss,
        ReminderPreset.entries.map { preset ->
            L10n.format(preset.labelKey) to {
                val client = session.client
                if (client != null) {
                    scope.launch {
                        val at = Reminders.time(preset)
                        try {
                            Reminders.shared.add(client, roomId, eventId, at)
                            CopyToast.show(L10n.format("timeline.remind.set", java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(at)))
                        } catch (e: Exception) {
                            CopyToast.show(L10n.format("timeline.remind.failed", e.message ?: ""), CopyToast.Kind.error)
                        }
                    }
                }
            }
        },
    )
}

/** A titled list of choices */
@Composable
private fun MenuDialog(title: String, onDismiss: () -> Unit, options: List<Pair<String, () -> Unit>>, destructive: Pair<String, () -> Unit>? = null) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = theme.bgTertiary,
        title = { Text(title, style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold), color = theme.textPrimary) },
        text = {
            Column {
                options.forEach { (label, action) ->
                    TextButton(onClick = {
                        onDismiss()
                        action()
                    }, Modifier.fillMaxWidth()) {
                        Text(label, style = wizardFont(WZ.FontSize.lg), color = theme.control)
                    }
                }
                destructive?.let { (label, action) ->
                    TextButton(onClick = {
                        onDismiss()
                        action()
                    }, Modifier.fillMaxWidth()) {
                        Text(label, style = wizardFont(WZ.FontSize.lg), color = theme.danger)
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(tr("common.cancel"), style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold), color = theme.control) }
        },
    )
}

/** "Report message" with an optional reason */
@Composable
private fun ReportDialog(onDismiss: () -> Unit, onReport: (String?) -> Unit) {
    var reason by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = theme.bgTertiary,
        title = { Text(tr("timeline.reportMessage"), style = wizardFont(WZ.FontSize.xl, FontWeight.SemiBold), color = theme.textPrimary) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                Text(tr("timeline.yourHomeserverSAdmins"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
                WizardTextField(reason, { reason = it }, tr("common.reasonOptional"))
            }
        },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onReport(reason.ifEmpty { null })
            }) {
                Text(tr("timeline.reportShort"), style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold), color = theme.danger)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(tr("common.cancel"), style = wizardFont(WZ.FontSize.lg), color = theme.control) }
        },
    )
}

@Composable
private fun OfflineStatus() {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space8),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Spinner(size = WZ.SizeIcon.xs, color = theme.warningColor)
        Text(tr("banner.offline"), style = wizardFont(WZ.FontSize.sm, FontWeight.Medium), color = theme.warningColor, maxLines = 1)
    }
}

@Composable
private fun TypingIndicator(names: List<String>, ids: List<String>) {
    val colored = names.zip(ids).map { (name, id) -> name to nameColor(id) }
    Text(
        withNameColors(
            when (names.size) {
                1 -> tr("timeline.oneTyping", names[0])
                2 -> tr("timeline.twoTyping", names[0], names[1])
                else -> tr("timeline.typingMany")
            },
            colored,
        ),
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space8),
        style = wizardFont(WZ.FontSize.sm, FontWeight.Medium),
        color = theme.textMuted,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}
