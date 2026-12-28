@file:OptIn(ExperimentalFoundationApi::class)

package chat.mudrix.android.ui.home

import chat.mudrix.android.ui.rememberReducedMotion
import android.content.Context
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.RailRoom
import chat.mudrix.android.matrix.RailSpace
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.SidebarSelection
import chat.mudrix.android.matrix.SpaceRail
import chat.mudrix.android.matrix.UnreadState
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.isStreamerModeActive
import chat.mudrix.android.ui.settings.AccountSwitchSheet
import chat.mudrix.android.ui.settings.SettingsPageId
import chat.mudrix.android.ui.settings.SettingsRequest
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.cosmetics.CosmeticAvatar
import chat.mudrix.android.ui.people.UserProfileSheet
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.tokens.WZ

private val railWidth = 72.dp

/** The width the rail and its border take beside the content */
internal val modernRailInset = railWidth + 1.dp

private val railSlotHeight = 56.dp
private val railAvatar = 44.dp
private val railCorner = 16.dp
private val railCornerSelected = 8.dp
private val railBadgeSize = 18.dp

// The mention count follows the system text size only this far, so the badge stays on the avatar's corner
private val railBadgeMaxFont = 16.dp

/** Which rail slot was last open, kept on this device so a restart returns to it */
internal object RailSelectionStore {
    private const val PREFS = "space_rail"

    fun load(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("selected", null)

    fun save(context: Context, spaceId: String?) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .apply { if (spaceId == null) remove("selected") else putString("selected", spaceId) }
            .apply()
    }
}

/** The rail's view of the joined spaces, in the order the classic list uses */
internal fun railSpaces(roomList: RoomListModel): List<RailSpace> =
    roomList.spaces.map { RailSpace(it.id, it.name, it.avatarUrl) }

private fun railRooms(roomList: RoomListModel): List<RailRoom> {
    val memberships = roomList.spaces.associate { it.id to (roomList.spaceRooms[it.id] ?: emptySet()) }
    return roomList.joinedRooms.filter { !it.isSpace }.map { room ->
        RailRoom(
            spaceIds = memberships.filterValues { room.id in it }.keys,
            unread = roomList.unreadStateOf(room).unread,
            mentions = roomList.mentionCountOf(room),
        )
    }
}

/** The rail's unread and mention totals for Home and each space, in rail order */
internal fun railSlots(roomList: RoomListModel) = SpaceRail.slots(railSpaces(roomList), railRooms(roomList))

/** The left rail: direct messages and the rooms outside spaces, every space as its avatar, then add and explore */
@Composable
internal fun SpaceRailBar(
    roomList: RoomListModel,
    selectedSpaceId: String?,
    homeSelected: Boolean,
    onHome: () -> Unit,
    onSpace: (String) -> Unit,
    onCreateSpace: () -> Unit,
    onExplore: () -> Unit,
    bottomInset: Dp,
    listState: LazyListState,
) {
    val slots = remember(roomList.spaces, roomList.spaceRooms, roomList.joinedRooms) { railSlots(roomList) }
    val scope = rememberCoroutineScope()
    val spaceIds = roomList.spaces.map { it.id }
    // The order a drag just asked for, shown until the saved order comes back (or the spaces change)
    var pendingOrder by remember { mutableStateOf<List<String>?>(null) }
    LaunchedEffect(spaceIds) {
        if (pendingOrder?.let { it == spaceIds || it.toSet() != spaceIds.toSet() } == true) pendingOrder = null
    }
    val order = pendingOrder ?: spaceIds
    val spacesById = roomList.spaces.associateBy { it.id }
    var dragging by remember { mutableStateOf<String?>(null) }
    var dragFrom by remember { mutableIntStateOf(0) }
    var dragDelta by remember { mutableFloatStateOf(0f) }
    var menuFor by remember { mutableStateOf<String?>(null) }
    val currentOrder by rememberUpdatedState(order)
    val haptics = LocalHapticFeedback.current
    val pitch = with(LocalDensity.current) { (railSlotHeight + WZ.Space.space2).toPx() }
    val dragTarget = if (dragging == null) dragFrom else (dragFrom + (dragDelta / pitch).roundToInt()).coerceIn(0, order.lastIndex)
    Column(
        Modifier
            .width(railWidth)
            .fillMaxHeight()
            .background(theme.bgSecondary)
            .statusBarsPadding(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.padding(top = WZ.Space.space4, bottom = WZ.Space.space2)) {
            RailSlotItem(
                label = tr("room.dm.directMessages"),
                selected = homeSelected,
                unread = slots.firstOrNull()?.unread == true,
                mentions = slots.firstOrNull()?.mentions ?: 0,
                onClick = onHome,
            ) {
                RailDmAvatar(homeSelected)
            }
        }
        Box(Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6).height(1.dp).background(theme.border))
        LazyColumn(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                // Long-press a space and drag it to move it in the rail; letting go saves the new order.
                // A long press without moving opens the space menu instead. One handler does both,
                // and it takes the gesture in the Initial pass once the press is long, so the item's
                // own click and the list's scrolling don't also act on it.
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        val y = down.position.y.toInt() + listState.layoutInfo.viewportStartOffset
                        val hit = listState.layoutInfo.visibleItemsInfo.firstOrNull { y in it.offset until it.offset + it.size }
                        val id = hit?.key as? String ?: return@awaitEachGesture
                        val from = currentOrder.indexOf(id)
                        if (from < 0) return@awaitEachGesture
                        awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        dragFrom = from
                        dragDelta = 0f
                        dragging = id
                        var released = false
                        while (true) {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (change.changedToUpIgnoreConsumed()) {
                                change.consume()
                                released = true
                                break
                            }
                            dragDelta += change.positionChange().y
                            change.consume()
                        }
                        val list = currentOrder
                        val to = (dragFrom + (dragDelta / pitch).roundToInt()).coerceIn(0, list.lastIndex)
                        val moved = abs(dragDelta) > pitch / 3
                        dragging = null
                        dragDelta = 0f
                        if (!released) return@awaitEachGesture
                        if (!moved) {
                            menuFor = id
                        } else if (to != dragFrom && list.getOrNull(dragFrom) == id) {
                            val reordered = list.toMutableList().apply { add(to, removeAt(dragFrom)) }
                            pendingOrder = reordered
                            scope.launch {
                                runCatching { roomList.client.moveSpace(id, to.toLong()) }
                                    .onFailure { pendingOrder = null }
                            }
                        }
                    }
                },
            state = listState,
            userScrollEnabled = dragging == null,
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(top = WZ.Space.space2, bottom = WZ.Space.space2 + bottomInset),
        ) {
            itemsIndexed(order.mapNotNull { spacesById[it] }, key = { _, space -> space.id }) { index, space ->
                val slot = slots.firstOrNull { it.space?.id == space.id }
                val isDragging = space.id == dragging
                val shift = when {
                    dragging == null || isDragging -> 0f
                    index in (dragFrom + 1)..dragTarget -> -pitch
                    index in dragTarget until dragFrom -> pitch
                    else -> 0f
                }
                val reduceMotion = rememberReducedMotion()
                val animatedShift by animateFloatAsState(
                    shift,
                    if (dragging == null || reduceMotion) snap() else tween(WZ.MotionDuration.fast),
                    label = "railShift",
                )
                RailSpaceItem(
                    spaceId = space.id,
                    name = space.name,
                    avatarUrl = space.avatarUrl,
                    selected = selectedSpaceId == space.id,
                    unread = slot?.unread == true,
                    mentions = slot?.mentions ?: 0,
                    menuOpen = menuFor == space.id,
                    onMenu = { open -> menuFor = if (open) space.id else null },
                    onOpen = { onSpace(space.id) },
                    onMarkRead = { roomList.markAsReadInBackground(roomList.rooms(SidebarSelection.Space(space.id))) },
                    modifier = Modifier
                        .zIndex(if (isDragging) 1f else 0f)
                        .graphicsLayer { translationY = if (isDragging) dragDelta else animatedShift },
                )
            }
            item { RailAddButton(onCreateSpace, onExplore) }
        }
    }
}

@Composable
private fun RailDmAvatar(selected: Boolean) {
    val shape = RoundedCornerShape(if (selected) railCornerSelected else railCorner)
    Box(
        Modifier
            .size(railAvatar)
            .clip(shape)
            .background(if (selected) theme.accent else theme.fill),
        contentAlignment = Alignment.Center,
    ) {
        PhIcon("chat-circle", if (selected) PhWeight.fill else PhWeight.regular, size = WZ.SizeIcon.lg, tint = if (selected) theme.textOnAccent else theme.textMuted)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun RailSpaceItem(
    spaceId: String,
    name: String,
    avatarUrl: String?,
    selected: Boolean,
    unread: Boolean,
    mentions: Int,
    menuOpen: Boolean,
    onMenu: (Boolean) -> Unit,
    onOpen: () -> Unit,
    onMarkRead: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val unreadState = UnreadState(unread, mentions)
    Box(modifier) {
        RailSlotItem(
            label = railLabel(name, unread, mentions),
            selected = selected,
            unread = unread,
            mentions = mentions,
            onClick = onOpen,
            // The rail's drag handler opens the menu on a long press; this is the spoken action
            accessibleLongClick = { onMenu(true) },
        ) {
            val reduceMotion = rememberReducedMotion()
            val radius by animateDpAsState(
                if (selected) railCornerSelected else railCorner,
                animationSpec = if (reduceMotion) androidx.compose.animation.core.snap() else spring(),
                label = "railShape",
            )
            Avatar(name, avatarUrl, railAvatar, cornerRadius = radius, initial = true, id = spaceId)
        }
        // The slot starts at the screen edge; the menu opens in line with the avatar, as the add button's does
        SpaceMenu(menuOpen, spaceId, unreadState, onMarkRead, offset = DpOffset((railWidth - railAvatar) / 2, 0.dp)) { onMenu(false) }
    }
}

/** A rail slot's spoken label: its name, then what is waiting in it */
internal fun railLabel(
    name: String,
    unread: Boolean,
    mentions: Int,
    format: (String, Array<out Any>) -> String = L10n::format,
): String = buildString {
    append(name)
    if (mentions > 0) {
        append(". ")
        append(
            if (mentions == 1) format("inbox.youWereMentioned", emptyArray())
            else format("inbox.youWereMentionedTimes", arrayOf(mentions)),
        )
    } else if (unread) {
        append(". ")
        append(format("timeline.unreadMessages", emptyArray()))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun RailSlotItem(
    label: String,
    selected: Boolean,
    unread: Boolean,
    mentions: Int,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
    accessibleLongClick: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    Box(
        Modifier
            .width(railWidth)
            .height(railSlotHeight)
            .semantics {
                contentDescription = label
                this.selected = selected
                role = Role.Tab
                if (accessibleLongClick != null) this.onLongClick(action = { accessibleLongClick(); true })
            }
            .combinedClickable(onClick = onClick, onLongClick = onLongClick),
    ) {
        if (selected) {
            Box(
                Modifier
                    .align(Alignment.CenterStart)
                    .width(4.dp)
                    .height(32.dp)
                    .clip(RoundedCornerShape(topEnd = 2.dp, bottomEnd = 2.dp))
                    .background(theme.accent),
            )
        } else if (unread) {
            Box(
                Modifier
                    .align(Alignment.CenterStart)
                    .width(4.dp)
                    .height(7.dp)
                    .clip(RoundedCornerShape(topEnd = 2.dp, bottomEnd = 2.dp))
                    .background(theme.textPrimary),
            )
        }
        Box(Modifier.align(Alignment.Center)) {
            content()
            SpaceRail.badge(mentions)?.let { text ->
                val density = LocalDensity.current
                val fontSize = with(density) { WZ.FontSize.xs.toDp().coerceAtMost(railBadgeMaxFont) }
                // Large system text makes the count taller than the badge was, so the badge grows with it, in both
                // directions so a single digit stays in a circle
                val badgeSize = maxOf(railBadgeSize, fontSize * 1.25f)
                Box(
                    Modifier
                        .align(Alignment.BottomEnd)
                        .offset(x = WZ.Space.space1, y = WZ.Space.space1)
                        .widthIn(min = badgeSize)
                        .heightIn(min = badgeSize)
                        .clip(CircleShape)
                        .background(theme.danger)
                        .border(2.dp, theme.bgSecondary, CircleShape)
                        .padding(horizontal = 3.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text,
                        style = wizardFont(with(density) { fontSize.toSp() }, FontWeight.Bold),
                        color = androidx.compose.ui.graphics.Color.White,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun RailAddButton(onCreateSpace: () -> Unit, onExplore: () -> Unit) {
    var menuOpen by remember { mutableStateOf(false) }
    val label = tr("space.addSpace")
    Box(Modifier.padding(vertical = WZ.Space.space3)) {
        Box(
            Modifier
                .size(railAvatar)
                .clip(RoundedCornerShape(WZ.Radius.lg))
                .background(theme.fill)
                .combinedClickable(onClick = { menuOpen = true })
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("plus", PhWeight.bold, size = WZ.SizeIcon.md, tint = theme.textMuted)
        }
        WizardMenu(
            menuOpen,
            { menuOpen = false },
            listOf(
                MenuItem(tr("space.addSpace"), "plus-circle") { onCreateSpace() },
                MenuItem(tr("explore.title"), "compass") { onExplore() },
            ),
        )
    }
}

/**
 * The floating dock over the whole width, rail included: the call bar and your card above the navigation bar.
 * It reports its height so the rail and the content can pad past it and their last items stay reachable.
 */
@Composable
internal fun ModernDock(
    modifier: Modifier,
    keyboardVisible: Boolean,
    onProfile: () -> Unit,
    onSettings: () -> Unit,
    onInset: (Dp) -> Unit,
    callBar: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    Column(
        modifier
            .fillMaxWidth()
            // Measured before the navigation-bar padding, so the reported height includes the inset the dock sits above
            .onSizeChanged { onInset(with(density) { it.height.toDp() }) }
            .navigationBarsPadding(),
    ) {
        callBar()
        if (!keyboardVisible) ModernUserPanel(onProfile, onSettings)
    }
}

/**
 * Your card in the dock: your avatar and status open your own profile (Settings is in there), a long press
 * switches accounts, the cog opens Settings
 */
@Composable
internal fun ModernUserPanel(onProfile: () -> Unit, onSettings: () -> Unit) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val name = session.displayName ?: session.userId ?: ""
    val presence = prefs.presenceChoice.presence(true)
    val status = session.customStatus?.takeIf { (it.expiresAt ?: Long.MAX_VALUE) > System.currentTimeMillis() }?.text
        ?: tr(
            when (presence) {
                chat.mudrix.core.Presence.online -> "presence.online"
                chat.mudrix.core.Presence.unavailable -> "presence.away"
                else -> "presence.offline"
            },
        )
    val settingsLabel = tr("common.settings")
    val switchLabel = tr("settings.accounts.switch")
    var accountSheet by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(16.dp)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = 8.dp, end = 8.dp, bottom = 8.dp)
            .shadow(6.dp, shape, clip = false)
            .background(theme.bgTertiary, shape)
            .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier
                .weight(1f)
                .combinedClickable(onClick = onProfile, onLongClick = { accountSheet = true }, onLongClickLabel = switchLabel)
                .padding(horizontal = WZ.Space.space2, vertical = WZ.Space.space1),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            CosmeticAvatar(session.userId, name, session.avatarUrl, WZ.SizeAvatar.md, presence = presence.name)
            Column(Modifier.weight(1f)) {
                Text(name, style = wizardFont(WZ.FontSize.md, FontWeight.Bold), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(status, style = wizardFont(WZ.FontSize.xs), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (isStreamerModeActive()) {
            val indicator = tr("settings.privacy.streamer.indicator")
            Box(
                Modifier
                    .size(WZ.Space.space11)
                    .clip(CircleShape)
                    .clickable(role = Role.Button) {
                        SettingsRequest.page = SettingsPageId.privacy
                        onSettings()
                    }
                    .semantics { contentDescription = indicator },
                contentAlignment = Alignment.Center,
            ) {
                PhIcon("eye-slash", size = WZ.SizeIcon.md, tint = theme.accent)
            }
        }
        Box(
            Modifier
                .size(WZ.Space.space11)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onSettings)
                .semantics { contentDescription = settingsLabel },
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("gear", size = WZ.SizeIcon.md, tint = theme.textMuted)
        }
    }
    if (accountSheet) AccountSwitchSheet(onDismiss = { accountSheet = false })
}

/** Your own profile as a full-screen page over the shell: no rail or dock, and back or close returns to the shell */
@Composable
internal fun OwnProfilePage(userId: String, onClose: () -> Unit, onOpenSettings: () -> Unit) {
    BackHandler(onBack = onClose)
    Box(Modifier.fillMaxSize().background(theme.bgPrimary)) {
        UserProfileSheet(userId, null, onDismiss = onClose, onOpenSettings = onOpenSettings, fullScreen = true)
        // On the same round shade as the menu button across, so it reads over any banner
        Box(
            Modifier.align(Alignment.TopStart).statusBarsPadding().padding(WZ.Space.space3)
                .clip(CircleShape).background(theme.bgPrimary.copy(alpha = 0.6f)),
        ) {
            BarButton("arrow-left", tr("common.back"), onClose, tint = theme.textPrimary)
        }
    }
}

/**
 * A screen that follows a finger to the right and goes back past a distance or velocity threshold, with
 * [underlay] showing through as the list peeks. A drag that the content takes first (a row or scroller that can still
 * move that way) is left to it.
 */
@Composable
internal fun SwipeBack(onBack: () -> Unit, underlay: @Composable () -> Unit, content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    val still = rememberReducedMotion()
    var offset by remember { mutableFloatStateOf(0f) }
    val scope = rememberCoroutineScope()
    val velocityThreshold = with(density) { 900.dp.toPx() }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val maxPx = with(density) { maxWidth.toPx() }
        val distanceThreshold = maxPx * 0.28f
        val peeking by remember { derivedStateOf { offset > 0f } }
        if (peeking) underlay()
        Box(
            Modifier
                .fillMaxSize()
                .drawBehind {
                    if (offset > 0f) drawRect(Color.Black.copy(alpha = 0.12f * (1f - offset / maxPx)))
                },
        )
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer { translationX = offset }
                .pointerInput(maxPx) {
                    awaitEachGesture {
                        // Main pass, after the content: a scroller or row that takes the drag first keeps it
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Main)
                        val tracker = VelocityTracker()
                        tracker.addPosition(down.uptimeMillis, down.position)
                        var last = down.position
                        var totalX = 0f
                        var totalY = 0f
                        var dragging = false
                        var giveUp = false
                        while (true) {
                            val event = awaitPointerEvent(PointerEventPass.Main)
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            val dx = change.position.x - last.x
                            val dy = change.position.y - last.y
                            last = change.position
                            tracker.addPosition(change.uptimeMillis, change.position)
                            if (!dragging) {
                                if (change.isConsumed) {
                                    giveUp = true
                                    break
                                }
                                totalX += dx
                                totalY += dy
                                if (totalX > viewConfiguration.touchSlop && totalX > abs(totalY)) {
                                    dragging = true
                                    // The chat is leaving over the list in the peek: its keyboard
                                    // goes too, instead of hovering over the list below (#420)
                                    keyboard?.hide()
                                    focusManager.clearFocus()
                                } else if (abs(totalX) > viewConfiguration.touchSlop || abs(totalY) > viewConfiguration.touchSlop) {
                                    giveUp = true
                                    break
                                }
                            }
                            if (dragging) {
                                offset = (offset + dx).coerceIn(0f, maxPx)
                                change.consume()
                            }
                            if (!change.pressed) break
                        }
                        if (dragging && !giveUp) {
                            val velocity = tracker.calculateVelocity().x
                            val goBack = offset >= distanceThreshold || velocity >= velocityThreshold
                            scope.launch {
                                if (goBack) {
                                    if (!still) Animatable(offset).animateTo(maxPx, tween(160)) { offset = value }
                                    onBack()
                                } else if (still) {
                                    offset = 0f
                                } else {
                                    Animatable(offset).animateTo(0f, spring()) { offset = value }
                                }
                            }
                        }
                    }
                },
        ) {
            content()
        }
    }
}
