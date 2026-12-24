package chat.mudrix.android.ui.home

import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import chat.mudrix.android.ui.PredictiveBackStack
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import chat.mudrix.android.matrix.SessionStore
import androidx.activity.compose.BackHandler
import chat.mudrix.android.ui.expressiveClickable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.animation.core.snap
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.CallManager
import chat.mudrix.android.matrix.ListeningSharing
import chat.mudrix.android.matrix.GifFavourites
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.NavigationStyle
import chat.mudrix.android.matrix.RecentEmoji
import chat.mudrix.android.matrix.MudrixRoomStates
import chat.mudrix.android.matrix.Reminders
import chat.mudrix.android.matrix.VoiceMoves
import chat.mudrix.android.ui.space.LocalSpaceGraph
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import chat.mudrix.android.ui.riseIn
import chat.mudrix.android.ui.riseOut
import chat.mudrix.android.ui.rememberReducedMotion
import chat.mudrix.android.matrix.SavedMessages
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.ensureMudrixUserFlag
import chat.mudrix.android.matrix.SettingsSyncer
import chat.mudrix.android.matrix.SidebarSelection
import chat.mudrix.android.matrix.SpaceRail
import chat.mudrix.android.matrix.UnreadState
import chat.mudrix.android.matrix.mentionCount
import chat.mudrix.android.matrix.unreadCount
import chat.mudrix.android.ui.composer.GIF_FAVOURITES_LEGACY_KEY
import chat.mudrix.android.ui.composer.composerDefaults
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.ConnectionBanner
import chat.mudrix.android.ui.CopyToastView
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.MentionBadge
import chat.mudrix.android.ui.UnreadDot
import chat.mudrix.android.ui.room.RoomScreen
import chat.mudrix.android.ui.settings.AccountSwitchSheet
import chat.mudrix.android.ui.settings.SettingsScreen
import chat.mudrix.android.ui.settings.VerificationRequests
import chat.mudrix.android.ui.settings.VerificationSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.voice.CallBar
import chat.mudrix.android.ui.voice.CallErrorBanner
import chat.mudrix.android.ui.voice.DMCallScreen
import chat.mudrix.android.ui.voice.IncomingCallBanner
import chat.mudrix.android.ui.voice.VoiceRoomScreen
import chat.mudrix.android.ui.voice.VoiceRoomSheet
import chat.mudrix.tokens.WZ

enum class Tab { home, dms, spaces, me }

sealed interface Route {
    /** A room: its voice view for voice rooms, otherwise the chat */
    data class Room(val id: String) : Route
    data class Space(val id: String) : Route
    /** A voice room's text chat */
    data class Chat(val id: String) : Route
    data class Thread(val roomId: String, val rootEventId: String) : Route
}

/** Opens rooms and spaces from anywhere in the main screen (inbox, search, links, notifications) */
class Navigator(
    val openRoom: (String) -> Unit,
    val openSpace: (String) -> Unit,
    val push: (Route) -> Unit,
    val pop: () -> Unit,
    /** Shows a room or space the user isn't in, to join from */
    val preview: (RoomPreviewRequest) -> Unit,
)

val LocalNavigator = staticCompositionLocalOf<Navigator> { error("no navigator") }
val LocalCalls = staticCompositionLocalOf<CallManager> { error("no call manager") }
val LocalNotifier = staticCompositionLocalOf<MessageNotifier> { error("no notifier") }

private val islandHeight = WZ.Size.tabBar + WZ.Space.space5 + WZ.Space.space1
private val callBarHeight = WZ.Size.callControl + WZ.Space.space5

@Composable
fun MainScreen(roomList: RoomListModel) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val modern = prefs.navigationStyle == NavigationStyle.rail
    val calls = remember { CallManager.shared }
    val notifier = remember { MessageNotifier.shared }

    var tab by remember { mutableStateOf(Tab.home) }
    // The tab You was opened from, so closing You returns there with its rail selection (kept in paths)
    var youFrom by remember { mutableStateOf(Tab.home) }
    val paths = remember { mutableStateMapOf<Tab, List<Route>>() }
    var showInbox by remember { mutableStateOf(false) }
    var ownProfile by remember { mutableStateOf(false) }
    val railListState = rememberLazyListState()
    var showCreateSpace by remember { mutableStateOf(false) }
    var showExplore by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<RoomPreviewRequest?>(null) }
    val context = androidx.compose.ui.platform.LocalContext.current
    var whatsNew by remember { mutableStateOf<chat.mudrix.android.ui.settings.WhatsNew.Entry?>(null) }
    LaunchedEffect(roomList.isLoaded) {
        if (roomList.isLoaded && whatsNew == null) whatsNew = chat.mudrix.android.ui.settings.WhatsNew.unseen(context)
    }
    var syncer by remember { mutableStateOf<SettingsSyncer?>(null) }
    val keyboardVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    // A voice room you aren't in opens as a sheet to join from, instead of a page
    var voiceSheet by remember { mutableStateOf<String?>(null) }

    fun opensVoiceSheet(roomId: String): Boolean {
        if (roomList.room(roomId)?.isVoice != true || calls.isInCall(roomId)) return false
        voiceSheet = roomId
        return true
    }

    fun show(roomId: String, chat: Boolean = false, sheet: Boolean = true) {
        if (sheet && !chat && opensVoiceSheet(roomId)) return
        val route = if (chat) Route.Chat(roomId) else Route.Room(roomId)
        val room = roomList.room(roomId)
        val space = roomList.spaceContaining(roomId)
        // The Modern rail has no DM-only pane, and neither does Classic with direct messages shown in Home
        val dmTab = if (modern || prefs.mergeHomeAndDms) Tab.home else Tab.dms
        when {
            room?.isDirect == true -> {
                tab = dmTab
                paths[dmTab] = listOf(route)
            }
            space != null -> {
                tab = Tab.spaces
                paths[Tab.spaces] = listOf(Route.Space(space.id), route)
            }
            else -> {
                tab = Tab.home
                paths[Tab.home] = listOf(route)
            }
        }
    }

    fun showSpace(spaceId: String) {
        tab = Tab.spaces
        paths[Tab.spaces] = listOf(Route.Space(spaceId))
        RailSelectionStore.save(context, spaceId)
    }

    fun select(item: Tab) {
        if (item == tab) paths[item] = emptyList() else tab = item
    }

    // Turning on direct messages in Home removes the DMs tab
    LaunchedEffect(prefs.mergeHomeAndDms) {
        if (prefs.mergeHomeAndDms && tab == Tab.dms) tab = Tab.home
    }

    fun openYou() {
        if (tab == Tab.me) return
        youFrom = tab
        tab = Tab.me
    }

    fun closeYou() {
        tab = youFrom
    }

    fun showsIsland(item: Tab) = !keyboardVisible && paths[item].orEmpty().none { it is Route.Room || it is Route.Chat || it is Route.Thread }

    // Inside chats the bar sits above the composer instead (RoomScreen); another voice room's lobby still shows it
    fun showsCallBar(item: Tab): Boolean {
        val callRoom = calls.room ?: return false
        if (!calls.isInCall || keyboardVisible) return false
        return when (val top = paths[item]?.lastOrNull()) {
            is Route.Room -> top.id != callRoom.id && roomList.room(top.id)?.isVoice == true
            else -> paths[item].orEmpty().none { it is Route.Room || it is Route.Chat || it is Route.Thread }
        }
    }

    // Inside chats the offline status sits above the composer instead (RoomScreen)
    fun showsConnectionBanner(item: Tab) = when (val route = paths[item]?.lastOrNull()) {
        is Route.Chat, is Route.Thread -> false
        is Route.Room -> roomList.room(route.id)?.isVoice ?: true
        else -> true
    }

    val navigator = remember(tab) {
        Navigator(
            openRoom = { show(it) },
            openSpace = ::showSpace,
            push = { route -> if (!(route is Route.Room && opensVoiceSheet(route.id))) paths[tab] = paths[tab].orEmpty() + route },
            pop = { paths[tab] = paths[tab].orEmpty().dropLast(1) },
            preview = { preview = it },
        )
    }

    LaunchedEffect(session.userId, session.avatarUrl, session.media) {
        val userId = session.userId ?: return@LaunchedEffect
        val url = session.avatarUrl
        if (url == null) {
            SessionStore.saveAvatar(null, userId)
        } else {
            session.media?.thumbnail(url)?.let { withContext(Dispatchers.IO) { SessionStore.saveAvatar(it, userId) } }
        }
    }

    val recentRooms = roomList.joinedRooms.take(8)
    LaunchedEffect(recentRooms, session.media) {
        val userId = session.userId ?: return@LaunchedEffect
        if (roomList.isLoaded) chat.mudrix.android.matrix.ShareShortcuts.publish(context, userId, recentRooms, session.media)
    }

    LaunchedEffect(session.client) {
        val client = session.client ?: return@LaunchedEffect
        syncer = SettingsSyncer(client, prefs, this).also { it.start() }
        notifier.start(roomList, prefs)
        calls.watchIncoming(client)
        RecentEmoji.shared.start(client)
        VerificationRequests.shared.start(client)
        SavedMessages.shared.start(client)
        GifFavourites.shared.start(
            client,
            legacyRaw = composerDefaults.getString(GIF_FAVOURITES_LEGACY_KEY, null),
            clearLegacy = { composerDefaults.edit().remove(GIF_FAVOURITES_LEGACY_KEY).apply() },
        )
        Reminders.shared.start(client)
        MudrixRoomStates.shared.start(client)
        VoiceMoves.start(client, calls, session, roomList)
    }
    LaunchedEffect(session.client) {
        if (session.client != null) session.ensureMudrixUserFlag()
    }
    LaunchedEffect(session.client, prefs.shareListening) {
        if (session.client != null && prefs.shareListening) ListeningSharing.start(session) else ListeningSharing.stop()
    }
    // Also when another device changes the setting
    LaunchedEffect(session.client, prefs.showPresence, prefs.presenceChoice) {
        if (session.client != null) session.applyPresence(prefs.showPresence, prefs.presenceChoice)
    }
    // Also runs when the activity is recreated (rotation), so calls end on sign-out instead (MatrixSession)
    DisposableEffect(Unit) {
        onDispose {
            notifier.stop()
            RecentEmoji.shared.stop()
            VerificationRequests.shared.stop()
            SavedMessages.shared.stop()
            GifFavourites.shared.stop()
            Reminders.shared.stop()
            MudrixRoomStates.shared.stop()
            VoiceMoves.stop()
            syncer?.stop()
        }
    }
    LaunchedEffect(notifier.roomToOpen, notifier.accountToOpen, roomList.isLoaded) {
        val roomId = notifier.roomToOpen ?: return@LaunchedEffect
        if (!roomList.isLoaded || notifier.accountToOpen != null) return@LaunchedEffect
        notifier.roomToOpen = null
        showCreateSpace = false
        showExplore = false
        ownProfile = false
        val thread = notifier.threadToOpen
        notifier.threadToOpen = null
        val invite = notifier.inviteToOpen
        notifier.inviteToOpen = false
        // An invite opens the inbox, on its invites, with its preview to accept or decline it from
        if (invite || roomList.invites.any { it.id == roomId }) {
            showInbox = true
            preview = RoomPreviewRequest(roomId)
            return@LaunchedEffect
        }
        showInbox = false
        preview = null
        // A notification for a message opens the chat, also in a voice room
        show(roomId, chat = thread != null || notifier.eventToFocus?.first == roomId)
        // A thread reply's notification opens its thread, over the room
        if (thread != null) paths[tab] = paths[tab].orEmpty() + Route.Thread(roomId, thread)
    }
    val totalUnread = roomList.joinedRooms.sumOf { it.unreadCount }
    LaunchedEffect(totalUnread) { notifier.updateBadge(totalUnread) }
    val readRooms = roomList.joinedRooms.filter { it.unreadCount == 0 && it.mentionCount == 0 }
        .map { "${it.id}|${it.latestEventTs ?: it.lastActivity}" }
    LaunchedEffect(readRooms) { notifier.clearRead(roomList.joinedRooms) }

    // Back to the space that was open when the app last closed, once the spaces have loaded
    var startupHandled by remember { mutableStateOf(false) }
    LaunchedEffect(roomList.isLoaded, roomList.spaces) {
        if (startupHandled || !roomList.isLoaded) return@LaunchedEffect
        if (modern && roomList.spaces.isEmpty()) return@LaunchedEffect
        startupHandled = true
        if (!modern) return@LaunchedEffect
        val target = SpaceRail.selected(RailSelectionStore.load(context), railSpaces(roomList)) ?: return@LaunchedEffect
        showSpace(target.id)
    }

    // Other pops follow the back gesture (PredictiveBackStack); leaving a space's root in Modern also goes Home
    val leavingSpaceRoot = modern && tab == Tab.spaces && paths[tab].orEmpty().size == 1 && paths[tab]?.lastOrNull() is Route.Space
    BackHandler(enabled = leavingSpaceRoot) {
        paths[tab] = emptyList()
        tab = Tab.home
        RailSelectionStore.save(context, null)
    }
    BackHandler(enabled = paths[tab].orEmpty().isEmpty() && tab != Tab.home) {
        if (modern && tab == Tab.me) closeYou() else tab = Tab.home
    }

    val stateHolder = rememberSaveableStateHolder()
    CompositionLocalProvider(
        LocalNavigator provides navigator,
        LocalCalls provides calls,
        LocalNotifier provides notifier,
        LocalSpaceGraph provides roomList.graph,
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .background(theme.bgPrimary)
                // Only the sides: the pages draw their own background behind the status bar
                .then(if (modern) Modifier.windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)) else Modifier),
        ) {
            val path = paths[tab].orEmpty()
            val top = path.lastOrNull()
            val chatOpen = top is Route.Room || top is Route.Chat || top is Route.Thread
            val callBar: @Composable () -> Unit = {
                CallBar(
                    onClick = {
                        val room = calls.room
                        if (room?.isVoice == true) show(room.id) else calls.showCallScreen = true
                    },
                    modifier = Modifier.padding(horizontal = WZ.Space.space6),
                )
            }
            if (modern) {
                var dockInset by remember { mutableStateOf(0.dp) }
                val selectedSpaceId = (top as? Route.Space)?.id
                val homeSelected = selectedSpaceId == null && tab != Tab.me
                // Chats and the You screen take the whole screen: no rail, no dock. The rail and dock come and go
                // around the content, which stays composed in one place so its push and pop slides keep running
                val showShell = !chatOpen && tab != Tab.me
                val contentInset = if (showShell) dockInset else 0.dp
                Row(Modifier.fillMaxSize()) {
                    Row(Modifier.fillMaxHeight()) {
                        if (showShell) {
                            SpaceRailBar(
                                roomList,
                                selectedSpaceId = selectedSpaceId,
                                homeSelected = homeSelected,
                                onHome = {
                                    select(Tab.home)
                                    RailSelectionStore.save(context, null)
                                },
                                onSpace = ::showSpace,
                                onCreateSpace = { showCreateSpace = true },
                                onExplore = { showExplore = true },
                                bottomInset = dockInset,
                                listState = railListState,
                            )
                            Box(Modifier.width(1.dp).fillMaxHeight().background(theme.border))
                        }
                    }
                    Column(Modifier.weight(1f)) {
                        CompositionLocalProvider(LocalBottomBarInset provides contentInset) {
                            Box(Modifier.weight(1f)) {
                                stateHolder.SaveableStateProvider(tab) {
                                    TabContent(
                                        tab,
                                        path,
                                        roomList,
                                        onOpenInbox = { showInbox = true },
                                        onCreateSpace = { showCreateSpace = true },
                                        onExplore = { showExplore = true },
                                        onCloseYou = ::closeYou,
                                        backEnabled = !leavingSpaceRoot,
                                    )
                                }
                            }
                        }
                    }
                }
                if (showShell) {
                    ModernDock(
                        Modifier.align(Alignment.BottomCenter),
                        keyboardVisible = keyboardVisible,
                        onProfile = { ownProfile = true },
                        onSettings = { openYou() },
                        onInset = { dockInset = it },
                    ) {
                        AnimatedVisibility(showsCallBar(tab), enter = riseIn(), exit = riseOut()) {
                            Box(Modifier.padding(bottom = WZ.Space.space2)) { callBar() }
                        }
                    }
                } else {
                    Column(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = WZ.Space.space1)) {
                        AnimatedVisibility(showsCallBar(tab), enter = riseIn(), exit = riseOut()) {
                            callBar()
                        }
                    }
                }
            } else {
                val inset = (if (showsIsland(tab)) islandHeight else 0.dp) + (if (showsCallBar(tab)) callBarHeight else 0.dp)
                CompositionLocalProvider(LocalBottomBarInset provides inset) {
                    stateHolder.SaveableStateProvider(tab) {
                        TabContent(
                            tab,
                            path,
                            roomList,
                            onOpenInbox = { showInbox = true },
                            onCreateSpace = { showCreateSpace = true },
                            onExplore = { showExplore = true },
                        )
                    }
                }

                Column(
                    Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = WZ.Space.space1),
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                ) {
                    AnimatedVisibility(showsCallBar(tab), enter = riseIn(), exit = riseOut()) {
                        callBar()
                    }
                    AnimatedVisibility(showsIsland(tab), enter = riseIn(), exit = riseOut()) {
                        TabIsland(roomList, tab, ::select, Modifier.padding(horizontal = WZ.Space.space6))
                    }
                }
            }

            session.userId?.takeIf { ownProfile }?.let { userId ->
                OwnProfilePage(userId, onClose = { ownProfile = false }, onOpenSettings = {
                    ownProfile = false
                    openYou()
                })
            }
            Column(
                Modifier.align(Alignment.TopCenter).statusBarsPadding(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
            ) {
                ConnectionBanner(visible = showsConnectionBanner(tab))
                CopyToastView(Modifier.padding(top = WZ.Space.space2))
                IncomingCallBanner(Modifier.padding(top = WZ.Space.space2))
                CallErrorBanner(Modifier.padding(top = WZ.Space.space2))
                chat.mudrix.android.ui.voice.AloneNotice(Modifier.padding(top = WZ.Space.space2), show = !calls.showCallScreen)
            }
        }

        if (calls.showCallScreen) DMCallScreen(onDismiss = { calls.showCallScreen = false }, onOpenChat = { show(it) })
        whatsNew?.let { entry ->
            chat.mudrix.android.ui.settings.WhatsNewSheet(entry) {
                chat.mudrix.android.ui.settings.WhatsNew.markSeen(context, entry)
                whatsNew = null
            }
        }
        voiceSheet?.let { id ->
            VoiceRoomSheet(
                id,
                onDismiss = { voiceSheet = null },
                onOpenCall = { if (tab == Tab.me) show(id, sheet = false) else paths[tab] = paths[tab].orEmpty() + Route.Room(id) },
                onOpenChat = { if (tab == Tab.me) show(id, chat = true) else navigator.push(Route.Chat(id)) },
            )
        }
        if (showInbox) InboxSheet(roomList, { showInbox = false }, onOpenRoom = { show(it) }, onOpenSpace = ::showSpace, onPreview = { preview = it })
        if (showCreateSpace) CreateSpaceSheet({ showCreateSpace = false }, onCreated = ::showSpace, onPreview = { preview = it })
        if (showExplore) {
            ExploreSheet(roomList, { showExplore = false }, onPreview = { preview = it }) { roomId ->
                if (roomList.room(roomId) != null) show(roomId) else showSpace(roomId)
            }
        }
        preview?.let { request ->
            RoomPreviewSheet(request, roomList, onDismiss = { preview = null }) { id, isSpace ->
                showInbox = false
                showExplore = false
                if (isSpace) showSpace(id) else show(id)
            }
        }
        VerificationRequests.shared.presented?.let { model ->
            VerificationSheet(model) { VerificationRequests.shared.presented = null }
        }
    }
}

private fun Route?.isChatRoute() = this is Route.Room || this is Route.Chat || this is Route.Thread

@Composable
private fun TabContent(
    tab: Tab,
    path: List<Route>,
    roomList: RoomListModel,
    onOpenInbox: () -> Unit,
    onCreateSpace: () -> Unit,
    onExplore: () -> Unit,
    onCloseYou: () -> Unit = {},
    backEnabled: Boolean = true,
) {
    val modernHeader = LocalPrefs.current.navigationStyle == NavigationStyle.rail
    if (tab == Tab.me) {
        // Modern has no rail to go back to, so the You screen gets a Done button
        if (modernHeader) SettingsScreen(isTab = false, onDismiss = onCloseYou) else SettingsScreen(isTab = true)
        return
    }
    val navigator = LocalNavigator.current
    val stateHolder = rememberSaveableStateHolder()
    val reducedMotion = rememberReducedMotion()
    PredictiveBackStack(path, navigator.pop, "navigation", enabled = backEnabled, transitionSpec = { dragging ->
        val chat = initialState.lastOrNull().isChatRoute() || targetState.lastOrNull().isChatRoute()
        // Swapping one conversation for another is not a push: a short crossfade with the panes
        // barely shifting reads as a switch, where a full slide reads as going somewhere new.
        val switchingRooms = initialState.lastOrNull().isChatRoute() && targetState.lastOrNull().isChatRoute()
        val settle = spring<IntOffset>(stiffness = Spring.StiffnessMediumLow)
        // Seeking a spring runs ahead of the finger, so a back gesture gets a linear slide
        val linear = tween<IntOffset>(300, easing = LinearEasing)
        when {
            reducedMotion -> EnterTransition.None togetherWith ExitTransition.None
            // Rail switches swap in place; only moving into or out of a chat slides
            modernHeader && !chat -> fadeIn(tween(120)) togetherWith fadeOut(tween(120))
            switchingRooms -> (fadeIn(tween(180, easing = FastOutSlowInEasing)) +
                slideInHorizontally(animationSpec = settle) { it / 8 }) togetherWith
                (fadeOut(tween(140, easing = FastOutSlowInEasing)) +
                    slideOutHorizontally(animationSpec = tween(140, easing = FastOutSlowInEasing)) { -it / 8 })
            targetState.size >= initialState.size -> slideInHorizontally(animationSpec = settle) { it } togetherWith
                slideOutHorizontally(animationSpec = tween(220, easing = FastOutSlowInEasing)) { -it / 3 }
            // The page underneath stays below the one sliding away
            else -> (slideInHorizontally(animationSpec = if (dragging) linear else settle) { -it / 3 } togetherWith
                slideOutHorizontally(animationSpec = if (dragging) linear else tween(220, easing = FastOutSlowInEasing)) { it })
                .apply { targetContentZIndex = -1f }
        }
    }) { stack ->
        val route = stack.lastOrNull()
        val key = route?.toString() ?: "root-$tab"
        stateHolder.SaveableStateProvider(key) {
            val previous = stack.getOrNull(stack.lastIndex - 1)
            val isChat = route is Route.Room || route is Route.Chat || route is Route.Thread
            if (isChat) {
                SwipeBack(
                    onBack = navigator.pop,
                    underlay = {
                        stateHolder.SaveableStateProvider("peek-$tab-$key") {
                            RouteView(tab, previous, roomList, onOpenInbox, onCreateSpace, onExplore, modernHeader)
                        }
                    },
                ) {
                    RouteView(tab, route, roomList, onOpenInbox, onCreateSpace, onExplore, modernHeader)
                }
            } else {
                RouteView(tab, route, roomList, onOpenInbox, onCreateSpace, onExplore, modernHeader)
            }
        }
    }
}

@Composable
private fun RouteView(
    tab: Tab,
    route: Route?,
    roomList: RoomListModel,
    onOpenInbox: () -> Unit,
    onCreateSpace: () -> Unit,
    onExplore: () -> Unit,
    modernHeader: Boolean,
) {
    val navigator = LocalNavigator.current
    when (route) {
        null -> when (tab) {
            Tab.home -> RoomListScreen(roomList, SidebarSelection.Home, onOpenInbox, onCreateSpace, onExplore, modernHeader)
            Tab.dms -> RoomListScreen(roomList, SidebarSelection.Dms, onOpenInbox, modernHeader = modernHeader)
            else -> SpacesScreen(roomList, onCreateSpace = onCreateSpace, onExplore = onExplore)
        }
        is Route.Space -> RoomListScreen(roomList, SidebarSelection.Space(route.id), null, modernHeader = modernHeader)
        is Route.Room, is Route.Chat -> {
            val id = if (route is Route.Room) route.id else (route as Route.Chat).id
            val room = roomList.room(id)
            // A room that never arrives (left elsewhere, or an old address) shows its preview instead
            if (room == null) {
                LaunchedEffect(id, roomList.isLoaded) {
                    if (!roomList.isLoaded) return@LaunchedEffect
                    delay(5000)
                    navigator.pop()
                    navigator.preview(RoomPreviewRequest(id))
                }
            }
            when {
                room == null -> Box(Modifier.fillMaxSize().background(theme.bgPrimary), contentAlignment = Alignment.Center) { Spinner() }
                room.isVoice && route is Route.Room -> VoiceRoomScreen(
                    room,
                    onBack = navigator.pop,
                    onOpenChat = { navigator.push(Route.Chat(id)) },
                    onShowPreview = { navigator.push(Route.Room(id)) },
                )
                else -> RoomScreen(room, roomList.client, onBack = navigator.pop)
            }
        }
        is Route.Thread -> {
            val room = roomList.room(route.roomId)
            if (room == null) {
                Box(Modifier.fillMaxSize().background(theme.bgPrimary), contentAlignment = Alignment.Center) { Spinner() }
            } else {
                RoomScreen(room, roomList.client, onBack = navigator.pop, threadRoot = route.rootEventId)
            }
        }
    }
}

@Composable
private fun TabIsland(roomList: RoomListModel, selected: Tab, onSelect: (Tab) -> Unit, modifier: Modifier = Modifier) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    // A room in more than one space counts once
    val spacesUnread = roomList.spaces
        .flatMap { roomList.rooms(SidebarSelection.Space(it.id)) }
        .distinctBy { it.id }
        .fold(UnreadState()) { state, room -> state + roomList.unreadStateOf(room) }
    Surface(modifier.fillMaxWidth(), shape = CircleShape, color = theme.bgTertiary.copy(alpha = 0.96f), shadowElevation = 8.dp) {
        BoxWithConstraints(Modifier.padding(WZ.Space.space2)) {
            // Without its own tab, Home carries the direct messages and their unread dot
            val tabs = if (prefs.mergeHomeAndDms) Tab.entries - Tab.dms else Tab.entries
            val itemWidth = maxWidth / tabs.size
            val reducedMotion = chat.mudrix.android.ui.rememberReducedMotion()
            val indicator by animateDpAsState(
                itemWidth * tabs.indexOf(selected).coerceAtLeast(0),
                if (reducedMotion) snap() else spring(dampingRatio = Spring.DampingRatioLowBouncy, stiffness = Spring.StiffnessMediumLow),
                label = "tab",
            )
            Box(Modifier.matchParentSize()) {
                Box(
                    Modifier
                        .offset(x = indicator)
                        .width(itemWidth)
                        .fillMaxHeight()
                        .clip(CircleShape)
                        .background(theme.accent.copy(alpha = 0.14f)),
                )
            }
            Row {
                val homeUnread = roomList.unreadState(SidebarSelection.Home)
                val dmsUnread = roomList.unreadState(SidebarSelection.Dms)
                if (prefs.mergeHomeAndDms) {
                    val merged = homeUnread + dmsUnread
                    TabItem(Tab.home, selected, tr("nav.home"), "house", merged, onSelect)
                } else {
                    TabItem(Tab.home, selected, tr("nav.home"), "house", homeUnread, onSelect)
                    TabItem(Tab.dms, selected, tr("search.switcher.prefixDms"), "chat-circle", dmsUnread, onSelect)
                }
                TabItem(Tab.spaces, selected, tr("room.settings.permissions.groups.spaces"), "stack", spacesUnread, onSelect)
                val isSelected = selected == Tab.me
                val youLabel = tr("nav.you")
                var accountSheet by remember { mutableStateOf(false) }
                Column(
                    Modifier
                        .weight(1f)
                        .heightIn(min = WZ.Space.space11)
                        .clip(CircleShape)
                        .expressiveClickable(
                            { onSelect(Tab.me) },
                            role = Role.Tab,
                            pressedScale = 0.92f,
                            onLongClick = { accountSheet = true },
                            onLongClickLabel = tr("settings.accounts.switch"),
                        )
                        .semantics { contentDescription = youLabel }
                        .padding(vertical = WZ.Space.space2),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    chat.mudrix.android.ui.cosmetics.CosmeticAvatar(
                        session.userId,
                        session.displayName ?: session.userId ?: "",
                        session.avatarUrl,
                        WZ.SizeIcon.xl,
                        modifier = Modifier.border(WZ.BorderWidth.thick, if (isSelected) theme.accent else androidx.compose.ui.graphics.Color.Transparent, CircleShape),
                        presence = prefs.presenceChoice.presence(true).name,
                    )
                }
                if (accountSheet) AccountSwitchSheet(onDismiss = { accountSheet = false })
            }
        }
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.TabItem(
    tab: Tab,
    selected: Tab,
    title: String,
    icon: String,
    unread: UnreadState,
    onSelect: (Tab) -> Unit,
) {
    val isSelected = selected == tab
    val color by animateColorAsState(if (isSelected) theme.accent else theme.textMuted, label = "tabColor")
    Column(
        Modifier
            .weight(1f)
            .heightIn(min = WZ.Space.space11)
            .clip(CircleShape)
            .expressiveClickable({ onSelect(tab) }, role = Role.Tab, pressedScale = 0.92f)
            .padding(vertical = WZ.Space.space2),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space1),
    ) {
        Box {
            PhIcon(icon, if (isSelected) PhWeight.fill else PhWeight.regular, size = WZ.SizeIcon.lg, tint = color)
            when {
                unread.mention -> MentionBadge(unread.mentions, Modifier.align(Alignment.TopEnd).offset(x = WZ.Space.space6, y = -WZ.Space.space2))
                unread.unread -> UnreadDot(modifier = Modifier.align(Alignment.TopEnd).offset(x = WZ.Space.space3))
            }
        }
        Text(title, style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold), color = color, maxLines = 1)
    }
}

