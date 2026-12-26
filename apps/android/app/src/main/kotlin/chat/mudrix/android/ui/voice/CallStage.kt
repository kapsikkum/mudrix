package chat.mudrix.android.ui.voice

import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.room.RoomTitle
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.track.VideoTrack
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import livekit.org.webrtc.RendererCommon
import livekit.org.webrtc.VideoSink
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.CallManager
import chat.mudrix.android.matrix.CallParticipantInfo
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.matrix.rtc.CallTimer
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardSwitch
import chat.mudrix.android.ui.cosmetics.CosmeticAvatar
import chat.mudrix.android.ui.rememberReducedMotion
import chat.mudrix.android.ui.unless
import chat.mudrix.android.ui.space.LocalRoomRoles
import chat.mudrix.android.ui.space.rememberRoomRoles
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.trPlural
import chat.mudrix.core.RoomSummary
import chat.mudrix.tokens.WZ
import io.livekit.android.room.Room as LiveKitRoom

internal sealed interface StageTile {
    val key: String
    val isStage: Boolean get() = this !is Person

    data class Person(val participant: CallParticipantInfo) : StageTile {
        override val key: String get() = participant.identity
    }

    data class Screen(val participant: CallParticipantInfo) : StageTile {
        override val key: String get() = "${participant.identity}:screen"
    }

    data object Watch : StageTile {
        override val key: String get() = "watch-together"
    }
}

private enum class StageLayout { Calling, OneOnOne, Grid, Spotlight }

private enum class PipCorner { TopStart, TopEnd, BottomStart, BottomEnd }

internal enum class TileStyle { Full, Pip, Tile, Focused, Strip }

private data class StageInsets(val top: Dp, val bottom: Dp, val start: Dp, val end: Dp)

private val Gap = WZ.Space.space4
private const val AUTO_HIDE_MILLIS = 5000L

/**
 * The call itself: one other person full screen with you in a corner, a grid, or one tile in
 * focus with the rest in a strip; screen shares and Watch Together only once you choose to watch
 */
@Composable
fun InCallView(
    room: RoomSummary,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    onMinimize: (() -> Unit)? = null,
    onOpenChat: (() -> Unit)? = null,
    onShowInfo: (() -> Unit)? = null,
) {
    val calls = CallManager.shared
    val density = LocalDensity.current
    val direction = LocalLayoutDirection.current
    val reducedMotion = rememberReducedMotion()
    var pinned by rememberSaveable { mutableStateOf<String?>(null) }
    var preferred by rememberSaveable { mutableStateOf<StageLayout?>(null) }
    var lastSpeaker by remember { mutableStateOf<String?>(null) }
    var swapped by rememberSaveable { mutableStateOf(false) }
    var corner by rememberSaveable { mutableStateOf(PipCorner.BottomEnd) }
    var miniCorner by rememberSaveable { mutableStateOf(PipCorner.BottomStart) }
    var chromeVisible by remember { mutableStateOf(true) }
    var chromeTouches by remember { mutableIntStateOf(0) }
    var headerHeight by remember { mutableStateOf(0.dp) }
    var controlsHeight by remember { mutableStateOf(0.dp) }
    var volumeFor by remember { mutableStateOf<String?>(null) }
    // Decorations and role colours on the tiles come from the room's space, like the timeline's
    val roomRoles = rememberRoomRoles(room.id)
    var controlsBusy by remember { mutableStateOf(false) }
    var tileMenuOpen by remember { mutableStateOf(false) }

    val local = calls.participants.firstOrNull { it.isLocal }
    val others = calls.participants.filter { !it.isLocal }
    val watch = calls.watch
    val watchState = watch?.state
    val watchingNow = watchState != null && watch.watchingVideoId == watchState.videoId
    val watchActive = watchState != null && (watchingNow || !watch.inviteHidden)
    val tiles = buildList {
        calls.participants.forEach { add(StageTile.Person(it)) }
        calls.participants.filter { it.screenShared }.forEach { add(StageTile.Screen(it)) }
    }
    val hasStage = tiles.any { it.isStage } || watchActive
    val layout = when {
        others.isEmpty() && !hasStage && !room.isVoice -> StageLayout.Calling
        preferred == StageLayout.Grid -> StageLayout.Grid
        preferred == StageLayout.Spotlight -> StageLayout.Spotlight
        others.size == 1 && !hasStage && pinned == null -> StageLayout.OneOnOne
        pinned != null || hasStage -> StageLayout.Spotlight
        else -> StageLayout.Grid
    }
    val focused = focusedTile(tiles, pinned, watchingNow, lastSpeaker, watchActive)
    val watchFocused = layout == StageLayout.Spotlight && focused == StageTile.Watch
    val watchedScreen = (focused as? StageTile.Screen)?.participant?.takeIf { layout == StageLayout.Spotlight && !it.isLocal && it.watchingScreen }
    val fullscreen = rememberScreenFullscreen(watchedScreen != null)
    val busy = controlsBusy || tileMenuOpen || volumeFor != null || WatchQueueUi.open
    val canHide = fullscreen.active ||
        layout == StageLayout.OneOnOne && (if (swapped) local?.cameraTrack else others.firstOrNull()?.cameraTrack) != null
    val chrome = chromeVisible || !canHide
    val showToggle = (layout == StageLayout.Grid || layout == StageLayout.Spotlight) && tiles.size + (if (watchActive) 1 else 0) > 1
    val speaker = others.firstOrNull { it.speaking }?.identity

    LaunchedEffect(chromeVisible, canHide, chromeTouches, busy) {
        if (!canHide || !chromeVisible || busy) return@LaunchedEffect
        delay(AUTO_HIDE_MILLIS)
        chromeVisible = false
    }
    LaunchedEffect(canHide) { if (!canHide) chromeVisible = true }
    LaunchedEffect(fullscreen.active) { if (!busy) chromeVisible = !fullscreen.active }
    SystemBars(hidden = fullscreen.active && !chrome)
    BackHandler(enabled = fullscreen.active, onBack = fullscreen.exit)
    LaunchedEffect(speaker) { if (speaker != null) lastSpeaker = speaker }
    LaunchedEffect(hasStage) {
        if (!hasStage) {
            preferred = null
            if (pinned?.endsWith(":screen") == true || pinned == StageTile.Watch.key) pinned = null
        }
    }
    LaunchedEffect(watchingNow) {
        if (watchingNow) {
            pinned = StageTile.Watch.key
            preferred = null
        }
    }
    LaunchedEffect(watchState == null) { if (watchState == null) WatchQueueUi.open = false }
    val keys = tiles.map { it.key } + listOfNotNull(StageTile.Watch.key.takeIf { watchActive })
    LaunchedEffect(keys) { if (pinned != null && pinned !in keys) pinned = null }

    val safe = WindowInsets.safeDrawing.asPaddingValues()
    val insets = StageInsets(
        top = safe.calculateTopPadding() + if (chrome) headerHeight else 0.dp,
        bottom = safe.calculateBottomPadding() + if (chrome) controlsHeight else 0.dp,
        start = safe.calculateStartPadding(direction),
        end = safe.calculateEndPadding(direction),
    )

    val cutout = WindowInsets.displayCutout.asPaddingValues()
    val stageInsets = if (fullscreen.active) {
        StageInsets(top = 0.dp, bottom = 0.dp, start = cutout.calculateStartPadding(direction), end = cutout.calculateEndPadding(direction))
    } else {
        insets
    }

    fun select(tile: StageTile) {
        pinned = tile.key
        preferred = null
    }

    fun focusWatch() = select(StageTile.Watch)

    val tileContent: @Composable (StageTile, TileStyle, Modifier, () -> Unit) -> Unit = { tile, style, tileModifier, onTap ->
        when (tile) {
            is StageTile.Person -> PersonTile(
                room.id,
                tile.participant,
                style,
                tileModifier,
                onTap = onTap,
                onVolume = { volumeFor = tile.participant.userId },
            )
            is StageTile.Screen -> ScreenTile(
                room.id,
                tile.participant,
                compact = style == TileStyle.Strip,
                modifier = tileModifier,
                fullscreen = fullscreen.takeIf { style == TileStyle.Focused },
                chrome = chrome,
                bottomInset = if (fullscreen.active) safe.calculateBottomPadding() else 0.dp,
                onMenu = { tileMenuOpen = it },
                onTap = when {
                    style != TileStyle.Focused -> onTap
                    fullscreen.active -> ({ chromeVisible = !chromeVisible })
                    else -> ({})
                },
                onWatch = {
                    calls.setWatchingScreen(tile.participant.identity, true)
                    pinned = tile.key
                    preferred = null
                },
            )
            StageTile.Watch -> if (watch != null) WatchStageTile(watch, room, tileModifier)
        }
    }

    CompositionLocalProvider(LocalRoomRoles provides roomRoles) {
    BoxWithConstraints(modifier.fillMaxSize().background(if (fullscreen.active) Color.Black else theme.bgSecondary)) {
        val size = maxWidth to maxHeight
        when (layout) {
            StageLayout.Calling -> CallingView(room, local, insets)
            StageLayout.OneOnOne -> {
                val remote = others.firstOrNull()
                val main = if (swapped) local else remote
                val pip = if (swapped) remote else local
                Box(Modifier.fillMaxSize()) {
                    if (main != null) {
                        key(main.identity) {
                            PersonTile(
                                room.id,
                                main,
                                TileStyle.Full,
                                Modifier.fillMaxSize(),
                                insets = insets,
                                onTap = { chromeVisible = !chromeVisible },
                                onVolume = { volumeFor = main.userId },
                            )
                        }
                    }
                    AnimatedVisibility(
                        pip != null,
                        enter = (fadeIn() + scaleIn(initialScale = 0.6f)).unless(reducedMotion),
                        exit = (fadeOut() + scaleOut(targetScale = 0.6f)).unless(reducedMotion),
                    ) {
                        var last by remember { mutableStateOf(pip) }
                        if (pip != null) last = pip
                        last?.let { shown ->
                            FloatingPip(size.first, size.second, insets, corner, onCorner = { corner = it }) {
                                key(shown.identity) {
                                    PersonTile(room.id, shown, TileStyle.Pip, Modifier.fillMaxSize(), onTap = { swapped = !swapped }, onVolume = {})
                                }
                            }
                        }
                    }
                }
            }
            StageLayout.Grid -> StageGrid(tiles, size.first, size.second, insets, tileContent, ::select)
            StageLayout.Spotlight -> StageSpotlight(
                tiles,
                focused,
                size.first,
                size.second,
                stageInsets,
                fullscreen.active,
                tileContent,
                onSelect = ::select,
                onUnfocus = {
                    pinned = null
                    preferred = StageLayout.Grid
                },
            )
        }
        if (watch != null && watchActive && !watchFocused && (layout == StageLayout.Grid || layout == StageLayout.Spotlight)) {
            val miniWidth = minOf(WatchMiniWidth, size.first - insets.start - insets.end - WZ.Space.space5 * 2)
            FloatingPip(
                size.first,
                size.second,
                insets,
                miniCorner,
                onCorner = { miniCorner = it },
                pipSize = DpSize(miniWidth, WatchMiniBarHeight + WatchMiniVideoHeight),
                dragHandleOnly = true,
            ) { handle ->
                WatchMini(watch, room, handle, onFocus = ::focusWatch)
            }
        }
        if (calls.state == CallManager.State.Joining && layout != StageLayout.Calling) {
            // A pill under the header, not a card in the middle: there it sat on top of the avatar.
            Row(
                Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = insets.top + WZ.Space.space3)
                    .clip(RoundedCornerShape(WZ.Radius.pill))
                    .background(theme.bgTertiary)
                    .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            ) {
                Spinner(size = WZ.SizeIcon.sm)
                Text(tr("call.statusConnecting"), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
            }
        }

        AnimatedVisibility(
            chrome,
            Modifier.align(Alignment.TopCenter),
            enter = (fadeIn() + slideInVertically { -it / 3 }).unless(reducedMotion),
            exit = (fadeOut() + slideOutVertically { -it / 3 }).unless(reducedMotion),
        ) {
            StageHeader(
                room = room,
                onBack = onBack,
                onMinimize = onMinimize,
                onOpenChat = onOpenChat,
                onShowInfo = onShowInfo,
                toggle = if (showToggle) layout == StageLayout.Spotlight else null,
                onToggle = {
                    if (layout == StageLayout.Spotlight) {
                        pinned = null
                        preferred = StageLayout.Grid
                    } else {
                        preferred = StageLayout.Spotlight
                    }
                },
                modifier = Modifier
                    .then(if (fullscreen.active) Modifier.background(theme.bgSecondary.copy(alpha = 0.85f)) else Modifier)
                    .padding(top = safe.calculateTopPadding(), start = insets.start, end = insets.end)
                    .onSizeChanged { headerHeight = with(density) { it.height.toDp() } },
            )
        }
        AnimatedVisibility(
            chrome,
            Modifier.align(Alignment.BottomCenter),
            enter = (fadeIn() + slideInVertically { it / 3 }).unless(reducedMotion),
            exit = (fadeOut() + slideOutVertically { it / 3 }).unless(reducedMotion),
        ) {
            CallControls(
                onOpenChat = onOpenChat,
                watchFocused = watchFocused,
                onFocusWatch = ::focusWatch,
                onInteraction = { chromeTouches++ },
                onBusy = { controlsBusy = it },
                modifier = Modifier
                    .padding(bottom = safe.calculateBottomPadding())
                    .onSizeChanged { controlsHeight = with(density) { it.height.toDp() } }
                    .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
            )
        }
        AloneNotice(Modifier.align(Alignment.TopCenter).padding(top = insets.top + WZ.Space.space3))
    }
    }
    volumeFor?.let { userId ->
        WizardSheet(onDismiss = { volumeFor = null }) { VolumeSheet(room.id, userId) }
    }
    if (WatchQueueUi.open && watch != null && watchState != null) {
        WatchQueueSheet(watch, room.id, onDismiss = { WatchQueueUi.open = false })
    }
}

/** Whether the Watch Together queue sheet is open; the stage, its controls and the start sheet all open it */
internal object WatchQueueUi {
    var open by mutableStateOf(false)
}

@Composable
internal fun TileMenuButton(modifier: Modifier = Modifier, onOpen: (Boolean) -> Unit = {}, menu: @Composable ColumnScope.(close: () -> Unit) -> Unit) {
    var open by remember { mutableStateOf(false) }
    DisposableEffect(open) {
        onOpen(open)
        onDispose { onOpen(false) }
    }
    val label = tr("common.moreOptions")
    Box(modifier) {
        Box(
            Modifier
                .size(28.dp)
                .clip(CircleShape)
                .background(Color.Black.copy(alpha = 0.6f))
                .clickable { open = true }
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("dots-three-vertical", PhWeight.bold, size = 16.dp, tint = Color.White)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = theme.bgTertiary) {
            menu { open = false }
        }
    }
}

private fun focusedTile(tiles: List<StageTile>, pinned: String?, watchingNow: Boolean, lastSpeaker: String?, watchActive: Boolean): StageTile? {
    if (watchActive && pinned == StageTile.Watch.key) return StageTile.Watch
    tiles.firstOrNull { it.key == pinned }?.let { return it }
    if (watchingNow && watchActive) return StageTile.Watch
    val screens = tiles.filterIsInstance<StageTile.Screen>()
    (screens.firstOrNull { !it.participant.isLocal && it.participant.watchingScreen }
        ?: screens.firstOrNull { !it.participant.isLocal }
        ?: screens.firstOrNull())?.let { return it }
    if (watchActive) return StageTile.Watch
    val people = tiles.filterIsInstance<StageTile.Person>()
    return people.firstOrNull { !it.participant.isLocal && it.participant.identity == lastSpeaker }
        ?: people.firstOrNull { !it.participant.isLocal }
        ?: tiles.firstOrNull()
}

@Composable
private fun StageHeader(
    room: RoomSummary,
    onBack: (() -> Unit)?,
    onMinimize: (() -> Unit)?,
    onOpenChat: (() -> Unit)?,
    onShowInfo: (() -> Unit)?,
    toggle: Boolean?,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val calls = CallManager.shared
    val hint = tr("timeline.showsRoomSettingsMembers")
    Column(modifier.fillMaxWidth().padding(horizontal = WZ.Space.space2)) {
        Row(Modifier.height(WZ.Space.space12), verticalAlignment = Alignment.CenterVertically) {
            when {
                onMinimize != null -> BarButton("caret-down", tr("call.minimize"), onMinimize, tint = theme.textPrimary)
                onBack != null -> BarButton("arrow-left", tr("common.back"), onBack, tint = theme.textPrimary)
            }
            Box(
                Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(WZ.Radius.md))
                    .clickable(enabled = onShowInfo != null, onClick = { onShowInfo?.invoke() })
                    .semantics { contentDescription = "${room.displayName}. $hint" }
                    .padding(horizontal = WZ.Space.space4),
            ) {
                val started = calls.callStartedAt()?.takeIf { calls.state == CallManager.State.Joined }
                RoomTitle(room, avatarSize = WZ.SizeAvatar.md, subtitle = started?.let { { CallTimerText(it) } })
            }
            if (toggle != null) {
                BarButton(
                    if (toggle) "squares-four" else "presentation",
                    tr(if (toggle) "call.switchToGrid" else "call.switchToSpotlight"),
                    onToggle,
                    tint = theme.textPrimary,
                )
            }
            if (onOpenChat != null) BarButton("chat-text", tr("room.openChat"), onOpenChat, tint = theme.textPrimary)
        }
        if (calls.reconnecting) {
            IconLabel(
                tr("call.statusReconnecting"),
                "wifi-slash",
                color = theme.warningColor,
                size = WZ.FontSize.sm,
                weight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.CenterHorizontally).padding(top = WZ.Space.space2),
            )
        }
    }
}

@Composable
private fun CallTimerText(startedAt: Long) {
    val elapsed by produceState(System.currentTimeMillis() - startedAt, startedAt) {
        while (true) {
            value = System.currentTimeMillis() - startedAt
            delay(1000)
        }
    }
    Text(CallTimer.format(elapsed), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1)
}

@Composable
private fun StageGrid(
    tiles: List<StageTile>,
    width: Dp,
    height: Dp,
    insets: StageInsets,
    tileContent: @Composable (StageTile, TileStyle, Modifier, () -> Unit) -> Unit,
    onSelect: (StageTile) -> Unit,
) {
    val areaW = (width - insets.start - insets.end - Gap * 2).coerceAtLeast(1.dp)
    val areaH = (height - insets.top - insets.bottom - Gap * 2).coerceAtLeast(1.dp)
    val landscape = areaW > areaH
    var columns = 1
    var bestWidth = 0f
    if (tiles.size > 1) {
        val aspect = if (landscape) 16f / 9f else 3f / 4f
        for (c in 1..tiles.size) {
            val rows = ceil(tiles.size / c.toFloat()).toInt()
            val byWidth = (areaW.value - Gap.value * (c - 1)) / c
            val byHeight = (areaH.value - Gap.value * (rows - 1)) / rows * aspect
            val w = min(byWidth, byHeight)
            if (w > bestWidth) {
                bestWidth = w
                columns = c
            }
        }
    } else {
        bestWidth = areaW.value
    }
    val scroll = bestWidth < 96f
    if (scroll) {
        LazyVerticalGrid(
            columns = GridCells.Fixed(if (landscape) 4 else 2),
            modifier = Modifier.fillMaxSize().padding(start = insets.start, end = insets.end),
            contentPadding = PaddingValues(start = Gap, end = Gap, top = insets.top + Gap, bottom = insets.bottom + Gap),
            horizontalArrangement = Arrangement.spacedBy(Gap),
            verticalArrangement = Arrangement.spacedBy(Gap),
        ) {
            items(tiles, key = { it.key }) { tile ->
                tileContent(tile, TileStyle.Tile, Modifier.fillMaxWidth().aspectRatio(3f / 4f).animateItem()) { onSelect(tile) }
            }
        }
    } else {
        Column(
            Modifier
                .fillMaxSize()
                .padding(top = insets.top, bottom = insets.bottom, start = insets.start, end = insets.end)
                .padding(Gap),
            verticalArrangement = Arrangement.spacedBy(Gap),
        ) {
            tiles.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(Gap)) {
                    row.forEach { tile ->
                        key(tile.key) {
                            tileContent(tile, TileStyle.Tile, Modifier.weight(1f).fillMaxHeight()) { onSelect(tile) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StageSpotlight(
    tiles: List<StageTile>,
    focused: StageTile?,
    width: Dp,
    height: Dp,
    insets: StageInsets,
    fullscreen: Boolean,
    tileContent: @Composable (StageTile, TileStyle, Modifier, () -> Unit) -> Unit,
    onSelect: (StageTile) -> Unit,
    onUnfocus: () -> Unit,
) {
    val rest = if (fullscreen) emptyList() else tiles.filter { it.key != focused?.key }
    val reducedMotion = rememberReducedMotion()
    val landscape = !fullscreen && width - insets.start - insets.end > height - insets.top - insets.bottom
    val outer = Modifier
        .fillMaxSize()
        .padding(top = insets.top, bottom = insets.bottom, start = insets.start, end = insets.end)
        .padding(if (fullscreen) 0.dp else Gap)
    val main: @Composable (Modifier) -> Unit = { mainModifier ->
        AnimatedContent(
            focused,
            mainModifier,
            contentKey = { it?.key },
            transitionSpec = {
                // The one YouTube player moves between places, so Watch Together never fades in or out
                if (initialState == StageTile.Watch || targetState == StageTile.Watch) {
                    EnterTransition.None togetherWith ExitTransition.None
                } else {
                    fadeIn(tween(WZ.MotionDuration.slow)).unless(reducedMotion) togetherWith fadeOut(tween(WZ.MotionDuration.slow)).unless(reducedMotion)
                }
            },
            label = "focus",
        ) { tile ->
            if (tile == StageTile.Watch && transition.targetState != EnterExitState.Visible) return@AnimatedContent
            if (tile != null) {
                tileContent(tile, TileStyle.Focused, Modifier.fillMaxSize()) { if (tile is StageTile.Person) onUnfocus() }
            }
        }
    }
    val stripSpace = when {
        rest.isEmpty() -> Modifier
        landscape -> Modifier.padding(end = 168.dp + Gap)
        else -> Modifier.padding(bottom = 128.dp + Gap)
    }
    Box(outer) {
        main(Modifier.fillMaxSize().then(stripSpace))
        if (rest.isEmpty()) return@Box
        if (landscape) {
            LazyColumn(
                Modifier.align(Alignment.CenterEnd).width(168.dp).fillMaxHeight(),
                verticalArrangement = Arrangement.spacedBy(Gap, Alignment.CenterVertically),
            ) {
                items(rest, key = { it.key }) { tile ->
                    tileContent(tile, TileStyle.Strip, Modifier.fillMaxWidth().height(96.dp).animateItem()) { onSelect(tile) }
                }
            }
        } else {
            LazyRow(
                Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(128.dp),
                horizontalArrangement = Arrangement.spacedBy(Gap, Alignment.CenterHorizontally),
            ) {
                items(rest, key = { it.key }) { tile ->
                    tileContent(tile, TileStyle.Strip, Modifier.width(96.dp).fillMaxHeight().animateItem()) { onSelect(tile) }
                }
            }
        }
    }
}

@Composable
private fun FloatingPip(
    width: Dp,
    height: Dp,
    insets: StageInsets,
    corner: PipCorner,
    onCorner: (PipCorner) -> Unit,
    pipSize: DpSize? = null,
    dragHandleOnly: Boolean = false,
    content: @Composable (dragHandle: Modifier) -> Unit,
) {
    val density = LocalDensity.current
    // The offset counts from the start side, so a drag moves the other way in right-to-left
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val reducedMotion = rememberReducedMotion()
    val short = min(max(width.value, height.value) * 0.17f, 132f).dp
    val long = short * 3 / 2
    val landscape = width > height
    val pipW = pipSize?.width ?: if (landscape) long else short
    val pipH = pipSize?.height ?: if (landscape) short else long
    val margin = WZ.Space.space5
    fun target(c: PipCorner): Offset = with(density) {
        val start = c == PipCorner.TopStart || c == PipCorner.BottomStart
        val top = c == PipCorner.TopStart || c == PipCorner.TopEnd
        val x = if (start) insets.start + margin else width - insets.end - margin - pipW
        val y = if (top) insets.top + margin else height - insets.bottom - margin - pipH
        Offset(x.toPx(), y.coerceAtLeast(0.dp).toPx())
    }
    val offset = remember { Animatable(target(corner), Offset.VectorConverter) }
    var dragging by remember { mutableStateOf(false) }
    var lastDelta by remember { mutableStateOf(Offset.Zero) }
    val goal = target(corner)
    LaunchedEffect(goal) {
        if (dragging) return@LaunchedEffect
        if (reducedMotion) offset.snapTo(goal) else offset.animateTo(goal, spring(dampingRatio = 0.75f, stiffness = Spring.StiffnessMediumLow))
    }
    val drag = Modifier.pointerInput(width, height, insets, pipW, pipH, rtl) {
            detectDragGestures(
                onDragStart = { dragging = true },
                onDrag = { change, amount ->
                    change.consume()
                    val delta = if (rtl) amount.copy(x = -amount.x) else amount
                    lastDelta = delta
                    scope.launch { offset.snapTo(offset.value + delta) }
                },
                onDragEnd = {
                    val projected = offset.value + lastDelta * 12f
                    val centerX = projected.x + with(density) { pipW.toPx() } / 2
                    val centerY = projected.y + with(density) { pipH.toPx() } / 2
                    val left = centerX < with(density) { width.toPx() } / 2
                    val up = centerY < with(density) { height.toPx() } / 2
                    val next = if (up) {
                        if (left) PipCorner.TopStart else PipCorner.TopEnd
                    } else {
                        if (left) PipCorner.BottomStart else PipCorner.BottomEnd
                    }
                    dragging = false
                    if (next != corner) haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    onCorner(next)
                    scope.launch {
                        if (reducedMotion) {
                            offset.snapTo(target(next))
                        } else {
                            offset.animateTo(target(next), spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMediumLow))
                        }
                    }
                },
                onDragCancel = {
                    dragging = false
                    scope.launch {
                        if (reducedMotion) {
                            offset.snapTo(target(corner))
                        } else {
                            offset.animateTo(target(corner), spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMediumLow))
                        }
                    }
                },
            )
    }
    Box(
        Modifier
            .offset { IntOffset(offset.value.x.roundToInt(), offset.value.y.roundToInt()) }
            .size(pipW, pipH)
            .shadow(12.dp, RoundedCornerShape(WZ.Radius.xl))
            .clip(RoundedCornerShape(WZ.Radius.xl))
            .then(if (dragHandleOnly) Modifier else drag),
    ) {
        content(if (dragHandleOnly) drag else Modifier)
    }
}

@Composable
internal fun Backdrop(name: String, avatarUrl: String?, modifier: Modifier = Modifier, id: String? = null) {
    BoxWithConstraints(modifier.fillMaxSize().background(theme.bgTertiary), contentAlignment = Alignment.Center) {
        Avatar(name, avatarUrl, min(max(maxWidth.value, maxHeight.value), 1200f).dp, modifier = Modifier.blur(60.dp).alpha(0.55f), id = id)
        Box(Modifier.fillMaxSize().background(theme.bgTertiary.copy(alpha = 0.5f)))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PersonTile(
    roomId: String,
    participant: CallParticipantInfo,
    style: TileStyle,
    modifier: Modifier = Modifier,
    insets: StageInsets? = null,
    onTap: () -> Unit,
    onVolume: () -> Unit,
) {
    val calls = CallManager.shared
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val profile = rememberMemberProfile(participant.userId, roomId)
    val name = participant.displayName ?: profile.name ?: participant.userId
    val avatarUrl = participant.avatarUrl ?: profile.avatarUrl
    val label = if (participant.isOwnOtherDevice) tr("call.ownOtherDevice", name) else name
    val roleColor = LocalRoomRoles.current.colorOf(participant.userId) ?: theme.textPrimary
    val shape = RoundedCornerShape(if (style == TileStyle.Full) 0.dp else WZ.Radius.xl)
    val ring by animateColorAsState(
        if (participant.speaking && style != TileStyle.Full && style != TileStyle.Pip) theme.success else Color.Transparent,
        tween(WZ.MotionDuration.fast),
        label = "speaking",
    )
    val remote = !participant.isLocal && !participant.isOwnOtherDevice
    var showMenu by remember { mutableStateOf(false) }
    var moveTargets by remember(roomId, participant.userId) { mutableStateOf(emptyList<RoomSummary>()) }
    var showMove by remember { mutableStateOf(false) }
    LaunchedEffect(showMenu) {
        if (showMenu) moveTargets = voiceMoveTargets(session, roomId, participant.userId)
    }
    val camera = participant.cameraTrack
    var lastCamera by remember { mutableStateOf(camera) }
    if (camera != null) lastCamera = camera
    val small = style == TileStyle.Strip || style == TileStyle.Pip
    val badgePadding = if (small) WZ.Space.space3 else WZ.Space.space4
    val badgeSize = if (small) WZ.Space.space8 else WZ.Space.space9
    // Your own live camera gets a button to switch between the front and back camera
    val canFlip = participant.isLocal && camera != null && !participant.cameraMuted && style != TileStyle.Strip && style != TileStyle.Full
    val avatarSize = when (style) {
        TileStyle.Full -> WZ.SizeAvatar.xxl
        TileStyle.Focused -> WZ.SizeAvatar.xl
        TileStyle.Tile -> WZ.SizeAvatar.lg
        TileStyle.Pip, TileStyle.Strip -> WZ.SizeAvatar.md
    }

    Box(
        modifier
            .clip(shape)
            .border(WZ.BorderWidth.thick, ring, shape)
            .combinedClickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onTap,
                onLongClick = if (remote && style != TileStyle.Pip) ({ showMenu = true }) else null,
            )
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Backdrop(label, avatarUrl, id = participant.userId)
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        ) {
            val halo by animateColorAsState(
                if (participant.speaking && style == TileStyle.Full) theme.success else Color.Transparent,
                tween(WZ.MotionDuration.fast),
                label = "halo",
            )
            Box(Modifier.border(WZ.BorderWidth.thick, halo, CircleShape).padding(WZ.Space.space3)) {
                CosmeticAvatar(
                    participant.userId,
                    label,
                    avatarUrl,
                    avatarSize,
                    // Not alpha(): its layer would cut off a decoration that reaches past the picture
                    modifier = Modifier.graphicsLayer {
                        alpha = if (participant.connected) 1f else 0.5f
                        compositingStrategy = CompositingStrategy.ModulateAlpha
                    },
                    animateDecoration = true,
                )
            }
            if (style == TileStyle.Full) {
                Row(
                    Modifier.padding(horizontal = WZ.Space.space8),
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (participant.micMuted) PhIcon("microphone-slash", PhWeight.regular, size = WZ.SizeIcon.sm, tint = theme.danger)
                    Text(label, style = wizardFont(WZ.FontSize.xxl, FontWeight.Bold), color = roleColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        AnimatedVisibility(camera != null, Modifier.fillMaxSize(), enter = fadeIn(tween(WZ.MotionDuration.slow)), exit = fadeOut(tween(WZ.MotionDuration.slow))) {
            lastCamera?.let { track ->
                CallVideoView(
                    track,
                    participant.connection,
                    fill = true,
                    mirror = participant.isLocal && !calls.cameraBack,
                    Modifier.fillMaxSize().alpha(if (participant.cameraMuted) 0.55f else 1f),
                )
            }
        }
        if (camera != null && participant.cameraMuted) {
            // Camera off: the last frame stays as a still picture, marked with a camera-off badge
            Box(
                Modifier
                    .align(Alignment.TopStart)
                    .padding(top = insets?.top ?: 0.dp, start = insets?.start ?: 0.dp)
                    .padding(if (style == TileStyle.Full) WZ.Space.space6 else badgePadding)
                    .size(badgeSize)
                    .clip(CircleShape)
                    .background(theme.bgTertiary.copy(alpha = 0.85f)),
                contentAlignment = Alignment.Center,
            ) {
                PhIcon(
                    "video-camera-slash",
                    size = if (small) WZ.SizeIcon.xs else WZ.SizeIcon.sm,
                    tint = theme.textPrimary,
                    contentDescription = tr("call.cameraOff"),
                )
            }
        }
        if (prefs.showCallReactions) {
            val reducedMotion = rememberReducedMotion()
            AnimatedContent(
                participant.reaction,
                transitionSpec = {
                    if (reducedMotion) {
                        androidx.compose.animation.EnterTransition.None togetherWith androidx.compose.animation.ExitTransition.None
                    } else {
                        (scaleIn(spring()) + fadeIn()) togetherWith (scaleOut() + fadeOut())
                    }
                },
                label = "reaction",
            ) { reaction ->
                if (reaction != null) Text(reaction, fontSize = (if (small) WZ.SizeIcon.xl else WZ.SizeIcon.xxl).value.sp)
            }
        }
        if (participant.handRaised) {
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = insets?.top ?: 0.dp, end = insets?.end ?: 0.dp)
                    .padding(if (style == TileStyle.Full) WZ.Space.space6 else WZ.Space.space3)
                    .size(badgeSize)
                    .clip(CircleShape)
                    .background(theme.bgTertiary.copy(alpha = 0.85f)),
                contentAlignment = Alignment.Center,
            ) {
                Text("🖐️", fontSize = (if (small) WZ.SizeIcon.xs else WZ.SizeIcon.md).value.sp)
            }
        }
        if (style == TileStyle.Tile || style == TileStyle.Focused || style == TileStyle.Strip) {
            NameLabel(participant, label, roleColor, compact = style == TileStyle.Strip, Modifier.align(Alignment.BottomStart))
        } else if (style == TileStyle.Pip && participant.micMuted) {
            Box(
                Modifier
                    .align(Alignment.BottomStart)
                    .padding(WZ.Space.space3)
                    .size(WZ.Space.space8)
                    .clip(CircleShape)
                    .background(theme.danger),
                contentAlignment = Alignment.Center,
            ) {
                PhIcon("microphone-slash", PhWeight.regular, size = WZ.SizeIcon.xs, tint = theme.textOnAccent)
            }
        }
        if (canFlip) {
            val switchLabel = tr("call.switchCamera")
            Box(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(badgePadding)
                    .size(badgeSize)
                    .clip(CircleShape)
                    .background(theme.bgTertiary.copy(alpha = 0.85f))
                    .clickable(onClickLabel = switchLabel) { calls.flipCamera() }
                    .semantics { contentDescription = switchLabel },
                contentAlignment = Alignment.Center,
            ) {
                PhIcon("camera-rotate", size = if (small) WZ.SizeIcon.xs else WZ.SizeIcon.md, tint = theme.textPrimary)
            }
        }
        if (participant.keyMissing && style != TileStyle.Pip && style != TileStyle.Strip) {
            val keyHint = tr(if (participant.isLocal) "call.keyMissingSelfHint" else "call.keyMissingHint")
            Row(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(bottom = insets?.bottom ?: 0.dp, end = insets?.end ?: 0.dp)
                    .padding(if (style == TileStyle.Full) WZ.Space.space6 else WZ.Space.space4)
                    // Sits above the camera switch when there are both
                    .padding(bottom = if (canFlip) WZ.Space.space9 + WZ.Space.space2 else 0.dp)
                    .clip(CircleShape)
                    .background(theme.warningColor.copy(alpha = 0.9f))
                    .semantics { contentDescription = keyHint }
                    .padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space2),
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PhIcon("lock-key", PhWeight.bold, size = WZ.SizeIcon.xs, tint = theme.bgPrimary)
                Text(
                    tr("call.keyMissing"),
                    style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold),
                    color = theme.bgPrimary,
                    maxLines = 1,
                )
            }
        }
        WizardMenu(
            showMenu,
            { showMenu = false },
            buildList {
                add(
                    if (participant.locallyMuted) {
                        MenuItem(tr("call.unmuteForMe"), "speaker-high") { calls.toggleLocalMute(participant.userId) }
                    } else {
                        MenuItem(tr("call.muteForMe"), "speaker-slash") { calls.toggleLocalMute(participant.userId) }
                    },
                )
                add(MenuItem(tr("call.volume"), "sliders") { onVolume() })
                if (participant.userId in prefs.soundboardMutedUsers) {
                    add(MenuItem(tr("soundboard.person.unmute"), "bell") { prefs.soundboardMutedUsers = prefs.soundboardMutedUsers - participant.userId })
                } else {
                    add(MenuItem(tr("soundboard.person.mute"), "bell-slash") { prefs.soundboardMutedUsers = prefs.soundboardMutedUsers + participant.userId })
                }
                if (moveTargets.isNotEmpty()) add(MenuItem(tr("room.settings.channels.moveTo"), "arrow-circle-right") { showMove = true })
            },
        )
        if (showMove) VoiceMoveDialog(roomId, participant.userId, moveTargets) { showMove = false }
    }
}

@Composable
private fun NameLabel(participant: CallParticipantInfo, label: String, color: Color, compact: Boolean, modifier: Modifier = Modifier) {
    Row(
        modifier
            .padding(if (compact) WZ.Space.space3 else WZ.Space.space4)
            .clip(CircleShape)
            .background(theme.bgTertiary.copy(alpha = 0.85f))
            .padding(horizontal = if (compact) WZ.Space.space3 else WZ.Space.space4, vertical = WZ.Space.space2),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (participant.micMuted || participant.locallyMuted) {
            PhIcon(
                if (participant.locallyMuted) "speaker-slash" else "microphone-slash",
                PhWeight.fill,
                size = WZ.SizeIcon.xs,
                tint = theme.danger,
            )
        }
        Text(
            label,
            Modifier.weight(1f, fill = false),
            style = wizardFont(if (compact) WZ.FontSize.xs else WZ.FontSize.sm, FontWeight.SemiBold),
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (!participant.connected) Spinner(size = WZ.SizeIcon.xs)
    }
}

@Composable
private fun ScreenTile(
    roomId: String,
    participant: CallParticipantInfo,
    compact: Boolean,
    modifier: Modifier = Modifier,
    fullscreen: ScreenFullscreen?,
    chrome: Boolean,
    bottomInset: Dp,
    onMenu: (Boolean) -> Unit,
    onTap: () -> Unit,
    onWatch: () -> Unit,
) {
    val calls = CallManager.shared
    val profile = rememberMemberProfile(participant.userId, roomId)
    val name = participant.displayName ?: profile.name ?: participant.userId
    val avatarUrl = participant.avatarUrl ?: profile.avatarUrl
    val watching = !participant.isLocal && participant.watchingScreen
    val full = fullscreen?.active == true
    Box(
        modifier
            .clip(RoundedCornerShape(if (full) 0.dp else WZ.Radius.xl))
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onTap,
            ),
        contentAlignment = Alignment.Center,
    ) {
        when {
            participant.isLocal && !calls.showOwnScreen -> {
                Backdrop(name, avatarUrl, id = participant.userId)
                Column(
                    Modifier.padding(WZ.Space.space6),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                ) {
                    PhIcon("monitor-arrow-up", size = if (compact) WZ.SizeIcon.md else WZ.SizeIcon.xl, tint = theme.textPrimary)
                    if (!compact) {
                        Text(tr("call.ownScreenHidden"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary, textAlign = TextAlign.Center)
                    }
                }
            }
            !participant.watchingScreen -> {
                Backdrop(name, avatarUrl, id = participant.userId)
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(WZ.Space.space5)) {
                    if (!compact) Avatar(name, avatarUrl, WZ.SizeAvatar.lg, id = participant.userId)
                    val watchLabel = tr("call.watchStream")
                    Row(
                        Modifier
                            .clip(CircleShape)
                            .background(theme.accent)
                            .clickable(onClick = onWatch)
                            .semantics { contentDescription = watchLabel }
                            .padding(
                                horizontal = if (compact) WZ.Space.space4 else WZ.Space.space6,
                                vertical = if (compact) WZ.Space.space3 else WZ.Space.space4,
                            ),
                        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PhIcon("eye", size = WZ.SizeIcon.sm, tint = theme.textOnAccent)
                        if (!compact) Text(watchLabel, style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textOnAccent)
                    }
                }
            }
            else -> {
                Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
                    val track = participant.screenTrack
                    if (track != null) {
                        CallVideoView(track, participant.connection, fill = false, mirror = false, Modifier.fillMaxSize())
                    } else {
                        Spinner(color = Color.White)
                    }
                }
            }
        }
        // On your own share: how many people are watching it
        val watchers = participant.screenWatchers.size
        if (!full && participant.isLocal && watchers > 0) {
            val watchersLabel = trPlural("call.streamViewers", watchers, watchers)
            Row(
                Modifier
                    .align(Alignment.TopStart)
                    .padding(if (compact) WZ.Space.space3 else WZ.Space.space4)
                    .clip(CircleShape)
                    .background(theme.bgTertiary.copy(alpha = 0.85f))
                    .clearAndSetSemantics { contentDescription = watchersLabel }
                    .padding(horizontal = if (compact) WZ.Space.space3 else WZ.Space.space4, vertical = WZ.Space.space2),
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PhIcon("eye", size = WZ.SizeIcon.xs, tint = theme.textPrimary)
                Text("$watchers", style = wizardFont(if (compact) WZ.FontSize.xs else WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textPrimary)
            }
        }
        if (!compact && !full) {
            IconLabel(
                tr("call.userScreen", name),
                "monitor-arrow-up",
                color = LocalRoomRoles.current.colorOf(participant.userId) ?: theme.textPrimary,
                size = WZ.FontSize.sm,
                weight = FontWeight.SemiBold,
                iconTint = theme.textPrimary,
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(WZ.Space.space4)
                    .clip(CircleShape)
                    .background(theme.bgTertiary.copy(alpha = 0.85f))
                    .padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space2),
            )
        }
        if (!compact && (participant.isLocal || watching)) {
            AnimatedVisibility(
                !full || chrome,
                Modifier.align(Alignment.BottomEnd).padding(WZ.Space.space4).padding(bottom = bottomInset),
                enter = fadeIn(),
                exit = fadeOut(),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                    if (watching && fullscreen != null) {
                        if (full) {
                            FullscreenButton("corners-in", tr("common.exitFullscreen"), fullscreen.exit)
                        } else {
                            fullscreen.enter?.let { FullscreenButton("corners-out", tr("common.fullscreen"), it) }
                        }
                    }
                    TileMenuButton(onOpen = onMenu) { close -> ScreenMenu(participant, watching, close) }
                }
            }
        }
    }
}

@Composable
private fun FullscreenButton(icon: String, label: String, onClick: () -> Unit) {
    Box(
        Modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(Color.Black.copy(alpha = 0.6f))
            .clickable(onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(icon, size = 16.dp, tint = Color.White)
    }
}

@Composable
private fun ScreenMenu(participant: CallParticipantInfo, watching: Boolean, close: () -> Unit) {
    val calls = CallManager.shared
    if (participant.isLocal) {
        MenuRow(
            tr("call.showOwnScreen"),
            "monitor",
            trailing = {
                WizardSwitch(calls.showOwnScreen, { calls.showOwnScreen = it })
            },
        ) { calls.showOwnScreen = !calls.showOwnScreen }
        HorizontalDivider(color = theme.border)
        MenuRow(tr("call.stopShare"), "monitor-arrow-up", color = theme.danger) {
            close()
            if (calls.screenSharing) calls.toggleScreenShare()
        }
        return
    }
    if (watching && participant.screenAudio) {
        val streamVolume = tr("call.streamVolume")
        Row(
            Modifier.padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space2),
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PhIcon("speaker-high", PhWeight.regular, tint = theme.textPrimary)
            Slider(
                value = participant.streamVolume.toFloat(),
                onValueChange = { calls.setStreamVolume(it.toDouble(), participant.userId) },
                valueRange = 0f..1f,
                modifier = Modifier.width(180.dp).semantics { contentDescription = streamVolume },
                colors = SliderDefaults.colors(thumbColor = theme.accent, activeTrackColor = theme.accent, inactiveTrackColor = theme.fill),
            )
        }
        HorizontalDivider(color = theme.border)
    }
    if (watching) {
        MenuRow(tr("call.stopWatching"), "eye-slash") {
            close()
            calls.setWatchingScreen(participant.identity, false)
        }
    }
}

/** Ringing the other person or waiting for them; your camera fills the screen meanwhile */
@Composable
private fun CallingView(room: RoomSummary, local: CallParticipantInfo?, insets: StageInsets) {
    val calls = CallManager.shared
    val other = rememberMemberProfile(room.dmUserId, room.id)
    val name = other.name ?: room.dmUserId ?: room.displayName
    val avatar = other.avatarUrl ?: room.avatarUrl
    val camera = local?.cameraTrack
    var lastCamera by remember { mutableStateOf(camera) }
    if (camera != null) lastCamera = camera
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Backdrop(name, avatar, id = room.avatarId)
        AnimatedVisibility(camera != null, Modifier.fillMaxSize(), enter = fadeIn(), exit = fadeOut()) {
            Box(Modifier.fillMaxSize()) {
                lastCamera?.let { track ->
                    CallVideoView(track, local?.connection, fill = true, mirror = !calls.cameraBack, Modifier.fillMaxSize())
                }
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.35f)))
            }
        }
        val onVideo = camera != null
        Column(
            Modifier
                .padding(top = insets.top, bottom = insets.bottom, start = insets.start, end = insets.end)
                .padding(WZ.Space.space8),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space6),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Avatar(name, avatar, WZ.SizeAvatar.xxl, id = room.avatarId)
                if (calls.ring == CallManager.RingState.ringing && !rememberReducedMotion()) {
                    val pulse = rememberInfiniteTransition(label = "pulse")
                    val progress by pulse.animateFloat(0f, 1f, infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Restart), label = "ring")
                    Box(
                        Modifier
                            .size(WZ.SizeAvatar.xxl)
                            .scale(1f + 0.35f * progress)
                            .alpha(0.9f * (1f - progress))
                            .border(WZ.BorderWidth.thick, theme.success, CircleShape),
                    )
                }
            }
            Text(name, style = wizardFont(WZ.FontSize.xxl, FontWeight.Bold), color = if (onVideo) Color.White else theme.textPrimary, textAlign = TextAlign.Center)
            val status = when (calls.ring) {
                CallManager.RingState.ringing -> tr("call.ringing")
                CallManager.RingState.declined -> tr("call.event.declined")
                CallManager.RingState.unanswered -> tr("call.event.unanswered")
                null -> tr(if (calls.state == CallManager.State.Joining) "call.statusConnecting" else "call.waitingForThem")
            }
            Text(
                status,
                style = wizardFont(WZ.FontSize.lg),
                color = when {
                    calls.ring == CallManager.RingState.declined -> theme.danger
                    onVideo -> Color.White.copy(alpha = 0.85f)
                    else -> theme.textSecondary
                },
                textAlign = TextAlign.Center,
            )
            if (calls.ring == CallManager.RingState.declined || calls.ring == CallManager.RingState.unanswered) {
                LabelButton(tr("call.callAgain"), "phone-outgoing", { calls.ringAgain() }, Modifier.widthIn(max = WZ.Size.sidebar))
            }
        }
    }
}

@Composable
private fun VolumeSheet(roomId: String, userId: String) {
    val calls = CallManager.shared
    val profile = rememberMemberProfile(userId, roomId)
    val participant = calls.participants.firstOrNull { it.userId == userId }
    val volume = participant?.volume ?: 1.0

    Column(
        Modifier.fillMaxWidth().navigationBarsPadding().padding(WZ.Space.space8),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space6),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5), verticalAlignment = Alignment.CenterVertically) {
            Avatar(profile.name ?: userId, profile.avatarUrl, WZ.SizeAvatar.md, id = userId)
            Text(
                profile.name ?: userId,
                style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(tr("call.volume"), style = wizardFont(WZ.FontSize.md, FontWeight.Medium), color = theme.textPrimary)
                Spacer(Modifier.weight(1f))
                Text("${Math.round(volume * 100)}%", style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4), verticalAlignment = Alignment.CenterVertically) {
                PhIcon("speaker-none", tint = theme.textMuted)
                Slider(
                    value = volume.toFloat(),
                    onValueChange = { calls.setVolume(it.toDouble(), userId) },
                    valueRange = 0f..2f,
                    modifier = Modifier.weight(1f),
                    colors = SliderDefaults.colors(thumbColor = theme.accent, activeTrackColor = theme.accent, inactiveTrackColor = theme.fill),
                )
                PhIcon("speaker-high", PhWeight.regular, tint = theme.textMuted)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(tr("call.muteForMe"), Modifier.weight(1f), style = wizardFont(WZ.FontSize.md, FontWeight.Medium), color = theme.textPrimary)
            WizardSwitch(participant?.locallyMuted ?: false, { calls.toggleLocalMute(userId) })
        }
    }
}

/** A LiveKit video track */
@Composable
internal fun CallVideoView(track: VideoTrack, connection: LiveKitRoom?, fill: Boolean, mirror: Boolean, modifier: Modifier = Modifier) {
    val room = connection ?: return
    if (fill) {
        VideoSurface(track, room, fill = true, mirror, modifier)
        return
    }
    // A TextureView stretched to its box crops the picture, so a fitted video gets a box of the frame's shape
    var aspect by remember(track) { mutableStateOf<Float?>(null) }
    DisposableEffect(track) {
        val main = Handler(Looper.getMainLooper())
        val sink = VideoSink { frame ->
            val width = frame.rotatedWidth
            val height = frame.rotatedHeight
            if (width > 0 && height > 0) {
                val next = width.toFloat() / height
                main.post { if (aspect != next) aspect = next }
            }
        }
        runCatching { track.addRenderer(sink) }
        onDispose { runCatching { track.removeRenderer(sink) } }
    }
    Box(modifier, contentAlignment = Alignment.Center) {
        VideoSurface(track, room, fill = false, mirror, aspect?.let { Modifier.aspectRatio(it) } ?: Modifier.fillMaxSize())
    }
}

@Composable
private fun VideoSurface(track: VideoTrack, room: LiveKitRoom, fill: Boolean, mirror: Boolean, modifier: Modifier) {
    key(room) {
        val attached = remember { arrayOfNulls<VideoTrack>(1) }
        AndroidView(
            factory = { context ->
                TextureViewRenderer(context).also { view ->
                    runCatching { room.initVideoRenderer(view) }.onFailure { Log.w("WZCALL", "video view setup failed", it) }
                }
            },
            update = { view ->
                view.setScalingType(if (fill) RendererCommon.ScalingType.SCALE_ASPECT_FILL else RendererCommon.ScalingType.SCALE_ASPECT_FIT)
                view.setMirror(mirror)
                if (attached[0] !== track) {
                    runCatching {
                        attached[0]?.removeRenderer(view)
                        track.addRenderer(view)
                    }.onFailure { Log.w("WZCALL", "attaching video failed", it) }
                    attached[0] = track
                }
            },
            onRelease = { view ->
                runCatching {
                    attached[0]?.removeRenderer(view)
                    view.release()
                }
                attached[0] = null
            },
            modifier = modifier,
        )
    }
}
