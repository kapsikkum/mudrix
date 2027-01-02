package chat.mudrix.android.ui.home

import android.os.Process
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import chat.mudrix.android.ui.PredictiveBackStack
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import chat.mudrix.android.matrix.SessionStore
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.Spring
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.CallManager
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
import chat.mudrix.android.matrix.SpaceUpgrades
import chat.mudrix.android.matrix.UnreadState
import chat.mudrix.android.matrix.mentionCount
import chat.mudrix.android.matrix.unreadCount
import chat.mudrix.android.ui.composer.GIF_FAVOURITES_LEGACY_KEY
import chat.mudrix.android.ui.composer.composerDefaults
import chat.mudrix.android.ui.ConnectionBanner
import chat.mudrix.android.ui.CopyToastView
import chat.mudrix.android.ui.people.SpaceUpgradeResult
import chat.mudrix.android.ui.people.UserProfileSheet
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.MentionBadge
import chat.mudrix.android.ui.UnreadDot
import chat.mudrix.android.ui.room.RoomLinks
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

private val tabBarHeight = 80.dp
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
    /** The sender whose profile a tapped friend-request notification opens */
    var profileUserId by remember { mutableStateOf<String?>(null) }
    val context = androidx.compose.ui.platform.LocalContext.current
    var whatsNew by remember { mutableStateOf<chat.mudrix.android.ui.settings.WhatsNew.Entry?>(null) }
    LaunchedEffect(roomList.isLoaded) {
        if (roomList.isLoaded && whatsNew == null) whatsNew = chat.mudrix.android.ui.settings.WhatsNew.unseen(context)
    }
    var syncer by remember { mutableStateOf<SettingsSyncer?>(null) }
    val keyboardVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    // A voice room you aren't in opens as a sheet to join from, instead of a page
    var voiceSheet by remember { mutableStateOf<String?>(null) }

    // Kept with the activity: one rebuilt in the same process, after a language change for example, is no new start
    var startedIn by rememberSaveable { mutableIntStateOf(0) }
    var startupChat by remember {
        mutableStateOf(if (prefs.openLastChat && startedIn != Process.myPid()) prefs.lastChat(session.userId) else null)
    }
    var startupHandled by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { startedIn = Process.myPid() }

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

    /** Opens the thread over its room, where back leads */
    fun showThread(roomId: String, rootId: String) {
        show(roomId, chat = true)
        paths[tab] = paths[tab].orEmpty() + Route.Thread(roomId, rootId)
    }

    fun showSpace(spaceId: String) {
        tab = Tab.spaces
        paths[Tab.spaces] = listOf(Route.Space(spaceId))
        RailSelectionStore.save(context, spaceId)
    }

    // Joining an upgraded space's replacement leads there, with what this device keeps for the old one
    val replacedSpaces = remember(roomList.allSpaces) { SpaceUpgrades.replaced(roomList.allSpaces) }
    LaunchedEffect(replacedSpaces) {
        if (replacedSpaces.isEmpty()) return@LaunchedEffect
        paths.keys.toList().forEach { key ->
            paths[key] = paths[key].orEmpty().map { route -> (route as? Route.Space)?.let { replacedSpaces[it.id] }?.let(Route::Space) ?: route }
        }
        RailSelectionStore.load(context)?.let { replacedSpaces[it] }?.let { RailSelectionStore.save(context, it) }
        val lists = context.getSharedPreferences("room_list", android.content.Context.MODE_PRIVATE)
        for (name in listOf("collapsed", "expanded")) {
            val keys = lists.getStringSet(name, emptySet()).orEmpty()
            val followed = SpaceUpgrades.followKeys(keys, replacedSpaces)
            if (followed != keys) lists.edit().putStringSet(name, followed).apply()
        }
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

    val keyboard = LocalSoftwareKeyboardController.current
    val navigator = remember(tab) {
        Navigator(
            openRoom = { show(it) },
            openSpace = ::showSpace,
            push = { route ->
                val path = paths[tab].orEmpty()
                val opensSheet = route is Route.Room && opensVoiceSheet(route.id)
                if (!opensSheet && path.lastOrNull() != route) paths[tab] = path + route
            },
            // A committed pop is a room exit: the keyboard goes with the page being left,
            // at once, instead of hanging over the page underneath until the exit settles (#420)
            pop = {
                keyboard?.hide()
                paths[tab] = paths[tab].orEmpty().dropLast(1)
            },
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
        startupChat = null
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
        // and one for a thread reply its thread, over the room
        val opensChat = notifier.opensChat
        notifier.opensChat = false
        startupHandled = true
        if (thread != null) showThread(roomId, thread) else show(roomId, chat = opensChat)
    }
    // A tapped friend-request notification: the sender's profile, never the hidden friendship room.
    // Waits like a room tap for its account to be the open one and the room list to have loaded.
    LaunchedEffect(notifier.profileToOpen, notifier.accountToOpen, roomList.isLoaded) {
        val sender = notifier.profileToOpen ?: return@LaunchedEffect
        if (!roomList.isLoaded || notifier.accountToOpen != null) return@LaunchedEffect
        notifier.profileToOpen = null
        startupChat = null
        profileUserId = sender
    }
    LaunchedEffect(notifier.linkToOpen, notifier.accountToOpen, roomList.isLoaded) {
        val link = notifier.linkToOpen ?: return@LaunchedEffect
        if (!roomList.isLoaded || notifier.accountToOpen != null) return@LaunchedEffect
        notifier.linkToOpen = null
        startupChat = null
        startupHandled = true
        showCreateSpace = false
        showExplore = false
        showInbox = false
        ownProfile = false
        preview = null
        voiceSheet = null
        profileUserId = RoomLinks.userId(link)
        if (profileUserId == null) RoomLinks.open(link, roomList, navigator)
    }
    val totalUnread = roomList.joinedRooms.sumOf { it.unreadCount }
    LaunchedEffect(totalUnread) { notifier.updateBadge(totalUnread) }
    val readRooms = roomList.joinedRooms.filter { it.unreadCount == 0 && it.mentionCount == 0 }
        .map { "${it.id}|${it.latestEventTs ?: it.lastActivity}" }
    LaunchedEffect(readRooms) { notifier.clearRead(roomList.joinedRooms) }

    val openChat = LastChat.shown(paths[tab].orEmpty()) { roomList.room(it)?.isVoice == true }
    LaunchedEffect(openChat) { openChat?.let { prefs.saveLastChat(session.userId, it) } }

    // The last chat when the setting asks for it, else back to the space that was open when the app last closed, once
    // the spaces have loaded. A notification or share that opens the app comes first.
    LaunchedEffect(roomList.isLoaded, roomList.spacesLoaded, roomList.spaces) {
        if (startupHandled || !roomList.isLoaded) return@LaunchedEffect
        if (startupChat != null) {
            // The chat opens over its space
            if (!roomList.spacesLoaded) return@LaunchedEffect
            val chat = LastChat.toOpen(startupChat, roomList.joinedRooms)
            startupChat = null
            val opening = notifier.roomToOpen != null || notifier.profileToOpen != null || notifier.accountToOpen != null || notifier.linkToOpen != null
            // Something was opened while the spaces loaded
            val moved = tab != Tab.home || !paths[Tab.home].isNullOrEmpty()
            if (moved || (chat != null && !opening)) {
                startupHandled = true
                if (!moved && chat != null) show(chat, chat = true)
                return@LaunchedEffect
            }
        }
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
                // Chat pages still on screen, counting one that is sliding away after Back
                var chatPages by remember { mutableIntStateOf(0) }
                val selectedSpaceId = (top as? Route.Space)?.id
                val homeSelected = selectedSpaceId == null && tab != Tab.me
                // Chats and the You screen take the whole screen. The content always has the full width: the rail
                // stays in place underneath it, the pages beside the rail leave its width free (TabContent) and a
                // chat slides over it, so no page changes width during a slide. The dock sits on top of the content,
                // so it waits until the last chat page has gone before it comes back.
                val covered = chatOpen || chatPages > 0
                val showDock = !covered && tab != Tab.me
                val contentInset = if (tab == Tab.me) 0.dp else dockInset
                if (tab != Tab.me) {
                    // Nothing to read out or reach while a chat is over it
                    Row(Modifier.fillMaxHeight().then(if (covered) Modifier.clearAndSetSemantics {} else Modifier)) {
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
                CompositionLocalProvider(LocalBottomBarInset provides contentInset) {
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
                            onChatPage = { chatPages += it },
                        )
                    }
                }
                // Gone at once when a chat opens, so it never sits over the incoming room
                AnimatedVisibility(
                    showDock,
                    Modifier.align(Alignment.BottomCenter),
                    enter = riseIn(),
                    exit = ExitTransition.None,
                ) {
                    ModernDock(
                        Modifier,
                        keyboardVisible = keyboardVisible,
                        onProfile = { ownProfile = true },
                        onSettings = { openYou() },
                        onInset = { dockInset = it },
                    ) {
                        AnimatedVisibility(showsCallBar(tab), enter = riseIn(), exit = riseOut()) {
                            Box(Modifier.padding(bottom = WZ.Space.space2)) { callBar() }
                        }
                    }
                }
                // Without the dock the call bar stands alone, but not in the moment before the dock returns
                if (chatOpen || tab == Tab.me) {
                    Column(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = WZ.Space.space1)) {
                        AnimatedVisibility(showsCallBar(tab), enter = riseIn(), exit = riseOut()) {
                            callBar()
                        }
                    }
                }
            } else {
                val navBarInset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
                val inset = (if (showsIsland(tab)) tabBarHeight + navBarInset else 0.dp) + (if (showsCallBar(tab)) callBarHeight else 0.dp)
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
                    Modifier.align(Alignment.BottomCenter).then(if (showsIsland(tab)) Modifier else Modifier.navigationBarsPadding()),
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                ) {
                    AnimatedVisibility(showsCallBar(tab), enter = riseIn(), exit = riseOut()) {
                        callBar()
                    }
                    AnimatedVisibility(showsIsland(tab), enter = riseIn(), exit = riseOut()) {
                        TabBar(roomList, tab, ::select)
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
        SpaceUpgradeResult()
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
        if (showInbox) InboxSheet(
            roomList,
            { showInbox = false },
            onOpenRoom = { show(it) },
            onOpenMessage = { roomId, eventId ->
                notifier.eventToFocus = roomId to eventId
                show(roomId, chat = true)
            },
            onOpenSpace = ::showSpace,
            onOpenThread = ::showThread,
            onPreview = { preview = it },
        )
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
        profileUserId?.let { UserProfileSheet(it, null, onDismiss = { profileUserId = null }) }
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
    onChatPage: (Int) -> Unit = {},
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
        // Ends within a pixel, so the page that left is let go (and the dock comes back) without a long tail
        val settle = spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = IntOffset.VisibilityThreshold)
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
            val page: @Composable (Route?) -> Unit = { shown ->
                if (modernHeader) {
                    ModernPage(shown) { RouteView(tab, shown, roomList, onOpenInbox, onCreateSpace, onExplore, modernHeader) }
                } else {
                    RouteView(tab, shown, roomList, onOpenInbox, onCreateSpace, onExplore, modernHeader)
                }
            }
            if (route.isChatRoute()) {
                val chatPage by rememberUpdatedState(onChatPage)
                DisposableEffect(Unit) {
                    chatPage(1)
                    onDispose { chatPage(-1) }
                }
                SwipeBack(
                    onBack = navigator.pop,
                    underlay = { stateHolder.SaveableStateProvider("peek-$tab-$key") { page(previous) } },
                ) {
                    page(route)
                }
            } else {
                page(route)
            }
        }
    }
}

/**
 * A page in Modern. A chat fills the screen and covers the rail; the other pages sit beside the rail and above the
 * dock, also while a chat is opening or closing over them, so no page changes width during the slide.
 */
@Composable
private fun ModernPage(route: Route?, content: @Composable () -> Unit) {
    val chat = route.isChatRoute()
    val inset = if (chat) 0.dp else LocalBottomBarInset.current
    Box(if (chat) Modifier.fillMaxSize().background(theme.bgPrimary) else Modifier.padding(start = modernRailInset)) {
        CompositionLocalProvider(LocalBottomBarInset provides inset, content = content)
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

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TabBar(roomList: RoomListModel, selected: Tab, onSelect: (Tab) -> Unit) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    // A room in more than one space counts once
    val spacesUnread = roomList.spaces
        .flatMap { roomList.rooms(SidebarSelection.Space(it.id)) }
        .distinctBy { it.id }
        .fold(UnreadState()) { state, room -> state + roomList.unreadStateOf(room) }
    NavigationBar(containerColor = theme.bgSecondary, tonalElevation = 0.dp) {
        val homeUnread = roomList.unreadState(SidebarSelection.Home)
        val dmsUnread = roomList.unreadState(SidebarSelection.Dms)
        // Without its own tab, Home carries the direct messages and their unread dot
        if (prefs.mergeHomeAndDms) {
            val merged = homeUnread + dmsUnread
            TabItem(Tab.home, selected, tr("nav.home"), "house", merged, onSelect)
        } else {
            TabItem(Tab.home, selected, tr("nav.home"), "house", homeUnread, onSelect)
            TabItem(Tab.dms, selected, tr("search.switcher.prefixDms"), "chat-circle", dmsUnread, onSelect)
        }
        TabItem(Tab.spaces, selected, tr("room.settings.permissions.groups.spaces"), "stack", spacesUnread, onSelect)
        var accountSheet by remember { mutableStateOf(false) }
        val switchLabel = tr("settings.accounts.switch")
        NavigationBarItem(
            selected = selected == Tab.me,
            onClick = { onSelect(Tab.me) },
            icon = {
                // The avatar keeps the long press that opens the account switcher
                chat.mudrix.android.ui.cosmetics.CosmeticAvatar(
                    session.userId,
                    session.displayName ?: session.userId ?: "",
                    session.avatarUrl,
                    WZ.SizeIcon.lg,
                    // No clip or ripple: a decoration may stand out over the circle
                    modifier = Modifier
                        .combinedClickable(
                            interactionSource = null,
                            indication = null,
                            onClick = { onSelect(Tab.me) },
                            onLongClick = { accountSheet = true },
                            onLongClickLabel = switchLabel,
                        ),
                    presence = prefs.presenceChoice.presence(true).name,
                )
            },
            label = { Text(tr("nav.you"), style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold)) },
            colors = tabColors(),
        )
        if (accountSheet) AccountSwitchSheet(onDismiss = { accountSheet = false })
    }
}

@Composable
private fun tabColors() = NavigationBarItemDefaults.colors(
    selectedIconColor = theme.control,
    selectedTextColor = theme.control,
    indicatorColor = theme.control.copy(alpha = 0.14f),
    unselectedIconColor = theme.textMuted,
    unselectedTextColor = theme.textMuted,
)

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
    NavigationBarItem(
        selected = isSelected,
        onClick = { onSelect(tab) },
        icon = {
            Box {
                PhIcon(icon, if (isSelected) PhWeight.fill else PhWeight.regular, size = WZ.SizeIcon.lg)
                when {
                    unread.mention -> MentionBadge(unread.mentions, Modifier.align(Alignment.TopEnd).offset(x = WZ.Space.space6, y = -WZ.Space.space2))
                    unread.unread -> UnreadDot(modifier = Modifier.align(Alignment.TopEnd).offset(x = WZ.Space.space3))
                }
            }
        },
        label = { Text(title, style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold), maxLines = 1) },
        colors = tabColors(),
    )
}

