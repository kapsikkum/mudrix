package chat.mudrix.android.ui.people

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.matrix.memberProfile
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardSwitch
import chat.mudrix.android.ui.home.LocalNavigator
import chat.mudrix.android.ui.home.Route
import chat.mudrix.android.ui.room.PinnedMessagesScreen
import chat.mudrix.android.ui.room.RoomMediaScreen
import chat.mudrix.android.ui.search.RoomSearchScreen
import chat.mudrix.android.ui.settings.CopyRow as SettingsCopyRow
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.tr
import chat.mudrix.core.HistoryReaders
import chat.mudrix.core.RichBlock
import chat.mudrix.core.RoomDetails
import chat.mudrix.core.RoomPermissions
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ

/** Pages pushed inside room info and space settings */
internal sealed interface PeoplePage {
    data class Members(val roomId: String) : PeoplePage
    data class Roles(val roomId: String) : PeoplePage
    data class Packs(val roomId: String) : PeoplePage
    data class UploadPack(val roomId: String) : PeoplePage
    data class PackEditor(val roomId: String, val key: String, val content: JsonObject, val canEdit: Boolean) : PeoplePage
    data object Search : PeoplePage
    data object Media : PeoplePage
    data class Pinned(val canPin: Boolean) : PeoplePage
    data class Widgets(val canManage: Boolean) : PeoplePage
    data object Bridges : PeoplePage
    data class SpaceRoles(val spaceId: String) : PeoplePage
    data class Channels(val spaceId: String) : PeoplePage
    data class SpaceOverview(val spaceId: String) : PeoplePage
    data class AuditLog(val roomId: String) : PeoplePage
    data class General(val roomId: String) : PeoplePage
    data object Edit : PeoplePage
}

/** The pages shared by room info and space settings; false for pages the caller shows itself */
@Composable
internal fun SharedPage(page: PeoplePage, push: (PeoplePage) -> Unit, pop: () -> Unit): Boolean {
    when (page) {
        is PeoplePage.Members -> MembersScreen(page.roomId, pop)
        is PeoplePage.Roles -> RolesPermissionsScreen(page.roomId, pop)
        is PeoplePage.Packs -> RoomPacksScreen(page.roomId, pop, onUploadPack = { push(PeoplePage.UploadPack(page.roomId)) }) { key, content, canEdit ->
            push(PeoplePage.PackEditor(page.roomId, key, content, canEdit))
        }
        is PeoplePage.UploadPack -> UploadPackScreen(page.roomId, pop)
        is PeoplePage.PackEditor -> PackEditorScreen(page.roomId, page.key, page.content, page.canEdit, pop)
        is PeoplePage.SpaceRoles -> SpaceRolesScreen(page.spaceId, pop)
        is PeoplePage.AuditLog -> AuditLogScreen(page.roomId, pop)
        is PeoplePage.General -> RoomGeneralScreen(page.roomId, pop)
        else -> return false
    }
    return true
}

/** The parts of a room's details that the room info header and settings show */
internal data class RoomInfoFields(
    val name: String,
    val topic: String,
    val topicBlocks: List<RichBlock>,
    val avatarUrl: String?,
    val hasCustomAvatar: Boolean,
    val alias: String?,
    val pinnedCount: Int,
    val isFavourite: Boolean,
    val memberCount: Long,
    val encrypted: Boolean,
    val historyReaders: HistoryReaders?,
    val permissions: RoomPermissions?,
    val isPublic: Boolean,
)

/** Maps [details] onto the room info screen, falling back to the room summary before details load */
internal fun roomInfoFields(
    details: RoomDetails?,
    room: RoomSummary,
    partnerAvatar: String? = null,
): RoomInfoFields {
    val custom = details?.avatarUrl
    val avatarUrl = when {
        custom != null -> custom
        room.isDirect && room.dmUserId != null -> partnerAvatar ?: room.dmUserAvatar
        details == null -> room.avatarUrl
        else -> null
    }
    return RoomInfoFields(
        name = details?.name ?: room.name ?: "",
        topic = details?.topic ?: "",
        topicBlocks = details?.topicBlocks.orEmpty(),
        avatarUrl = avatarUrl,
        hasCustomAvatar = custom != null,
        alias = details?.canonicalAlias,
        pinnedCount = details?.pinnedEventIds?.size ?: 0,
        isFavourite = details?.isFavourite ?: room.isFavourite,
        memberCount = details?.memberCount ?: room.memberCount,
        encrypted = details?.isEncrypted ?: room.isEncrypted,
        historyReaders = details?.historyReaders,
        permissions = details?.permissions,
        isPublic = details?.isPublic ?: false,
    )
}

/** Room details and settings; `onJump` closes it and opens the room's chat, at a message if there is one */
@Composable
fun RoomInfoSheet(
    room: RoomSummary,
    client: MudrixClient,
    onDismiss: () -> Unit,
    /** Replies to a picture from the room's media; null where you can't post */
    onMediaReply: ((ChatEntry) -> Unit)? = null,
    onJump: (String?) -> Unit,
) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val navigator = LocalNavigator.current
    val scope = rememberCoroutineScope()
    var stack by remember { mutableStateOf(listOf<PeoplePage>()) }
    var name by remember { mutableStateOf("") }
    var topic by remember { mutableStateOf("") }
    var topicBlocks by remember { mutableStateOf(emptyList<RichBlock>()) }
    var avatarUrl by remember { mutableStateOf<String?>(null) }
    var hasCustomAvatar by remember { mutableStateOf(false) }
    var memberCount by remember { mutableStateOf(0L) }
    var encrypted by remember { mutableStateOf(false) }
    var historyReaders by remember { mutableStateOf<HistoryReaders?>(null) }
    var isFavourite by remember { mutableStateOf(false) }
    var alias by remember { mutableStateOf<String?>(null) }
    var canEditName by remember { mutableStateOf(false) }
    var canEditTopic by remember { mutableStateOf(false) }
    var canEditAvatar by remember { mutableStateOf(false) }
    var canInvite by remember { mutableStateOf(false) }
    var canPin by remember { mutableStateOf(false) }
    var canManageWidgets by remember { mutableStateOf(false) }
    var canEnableEncryption by remember { mutableStateOf(false) }
    var isPublic by remember { mutableStateOf(false) }
    var confirmEncryption by remember { mutableStateOf(false) }
    var bridges by remember { mutableStateOf<List<RoomBridge>>(emptyList()) }
    var pinnedCount by remember { mutableStateOf(0) }
    var showInvite by remember { mutableStateOf(false) }
    var confirmLeave by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var reloads by remember { mutableIntStateOf(0) }
    var partnerAvatar by remember(room.id) { mutableStateOf<String?>(null) }
    val currentRoom by rememberUpdatedState(room)

    fun applyInfo(info: RoomDetails?) {
        val fields = roomInfoFields(info, currentRoom, partnerAvatar)
        name = fields.name
        topic = fields.topic
        topicBlocks = fields.topicBlocks
        avatarUrl = fields.avatarUrl
        hasCustomAvatar = fields.hasCustomAvatar
        alias = fields.alias
        pinnedCount = fields.pinnedCount
        isFavourite = fields.isFavourite
        memberCount = fields.memberCount
        encrypted = fields.encrypted
        historyReaders = fields.historyReaders
        fields.permissions?.let { permissions ->
            canEditName = permissions.changeName
            canEditTopic = permissions.changeTopic
            canEditAvatar = permissions.changeAvatar
            canInvite = permissions.invite
            canPin = permissions.pin
            canManageWidgets = permissions.manageWidgets
            canEnableEncryption = permissions.enableEncryption
        }
        isPublic = fields.isPublic
    }

    // Coming back from a page refreshes the counts
    LaunchedEffect(reloads, stack.isEmpty()) {
        if (stack.isNotEmpty()) return@LaunchedEffect
        val info = runCatching { client.roomDetails(room.id) }.getOrNull()
        val partner = room.dmUserId
        if (room.isDirect && partner != null && info?.avatarUrl == null) {
            partnerAvatar = session.memberProfile(partner, room.id).avatarUrl
        }
        applyInfo(info)
        bridges = loadBridges(session, room.id)
    }

    // Room state and membership changes (e.g. history visibility set from another device) update the open sheet
    DisposableEffect(room.id, client) {
        var active = true
        var partnerLoading = false
        val subscription = client.watchRoomDetails(room.id) { info ->
            if (active) {
                applyInfo(info)
                val partner = currentRoom.dmUserId
                if (info.avatarUrl == null && currentRoom.isDirect && partner != null &&
                    partnerAvatar == null && !partnerLoading
                ) {
                    partnerLoading = true
                    scope.launch {
                        val avatar = session.memberProfile(partner, currentRoom.id).avatarUrl
                        if (!active) return@launch
                        partnerLoading = false
                        partnerAvatar = avatar
                        if (!hasCustomAvatar) avatarUrl = avatar ?: currentRoom.dmUserAvatar
                    }
                }
            }
        }
        onDispose {
            active = false
            subscription.cancel()
        }
    }

    val push = { page: PeoplePage -> if (stack.lastOrNull() != page) stack = stack + page }
    val pop = { stack = stack.dropLast(1) }

    WizardSheet(onDismiss) {
        CompositionLocalProvider(LocalCloseParents provides onDismiss) {
            BackHandler(enabled = stack.isNotEmpty()) { pop() }
            val page = stack.lastOrNull()
            if (page == PeoplePage.Edit) {
                RoomEditScreen(
                    room.id,
                    room.displayName,
                    avatarUrl,
                    name,
                    topic,
                    canEditName,
                    canEditTopic,
                    canEditAvatar,
                    onSaved = { reloads++ },
                    pop = pop,
                    resetAvatarConfirm = if (room.isDirect && hasCustomAvatar) tr("room.dm.resetAvatarConfirm", room.dmUserName ?: room.displayName) else null,
                    hasOwnAvatar = hasCustomAvatar,
                    initial = !room.isDirect,
                    avatarId = room.avatarId,
                )
            } else if (page != null) {
                if (!SharedPage(page, push, pop)) {
                    SheetPage {
                        when (page) {
                            PeoplePage.Search -> RoomSearchScreen(room, client, { eventId, threadRoot ->
                                onDismiss()
                                // The room goes under the thread, where back leads
                                onJump(eventId.takeIf { threadRoot == null })
                                if (threadRoot != null) {
                                    MessageNotifier.shared.replyToFocus = threadRoot to eventId
                                    navigator.push(Route.Thread(room.id, threadRoot))
                                }
                            }, pop)
                            PeoplePage.Media -> RoomMediaScreen(room, client, onMediaReply, { entry -> entry.eventId?.let(onJump) }, pop)
                            is PeoplePage.Pinned -> PinnedMessagesScreen(room, client, page.canPin, { entry ->
                                val threadRoot = entry.threadRoot
                                // The room goes under the thread, where back leads
                                onJump(entry.eventId.takeIf { threadRoot == null })
                                if (threadRoot != null) navigator.push(Route.Thread(room.id, threadRoot))
                            }, pop)
                            is PeoplePage.Widgets -> RoomWidgetsScreen(room.id, client, page.canManage, pop)
                            PeoplePage.Bridges -> RoomBridgesScreen(room.id, bridges, pop)
                            else -> {}
                        }
                    }
                }
            } else {
            SheetPage {
                SheetBar(
                    tr(if (room.isDirect) "room.info.conversation" else "room.settingsTitle"),
                    leading = { CloseButton(onDismiss) },
                    trailing = {
                        if (canEditName || canEditTopic || canEditAvatar) {
                            BarButton("pencil-simple", tr("common.edit"), { push(PeoplePage.Edit) })
                        }
                    },
                )
                FormList(Modifier.weight(1f)) {
                    item {
                        RoomInfoHeader(
                            { Avatar(room.displayName, avatarUrl, WZ.SizeAvatar.xl, initial = !room.isDirect, id = room.avatarId) },
                            name.ifEmpty { room.displayName },
                            alias,
                            topicBlocks,
                            encrypted = encrypted,
                            historyReaders = historyReaders,
                        )
                    }
                    if (prefs.developerMode) {
                        item {
                            GroupedSection {
                                SettingsCopyRow(tr("room.settings.general.id"), room.id)
                            }
                        }
                    }

                    item {
                        RoomMemberProfileItem(room.id) { message -> error = message }
                    }

                    item {
                        GroupedSection {
                            GroupedRow(
                                tr("room.settings.general.e2ee"),
                                Modifier.alpha(if (encrypted || canEnableEncryption) 1f else WZ.Opacity.disabled),
                                subtitle = tr(if (encrypted) "room.settings.general.encryptionEnabledNote" else "room.settings.general.encryptionNote"),
                            ) {
                                WizardSwitch(encrypted, { if (it && canEnableEncryption && !saving) confirmEncryption = true })
                            }
                        }
                    }

                    item {
                        GroupedSection {
                            NavRow(tr("common.members"), "users", { push(PeoplePage.Members(room.id)) }, value = "$memberCount")
                            RowDivider()
                            NavRow(tr("search.title"), "magnifying-glass", { push(PeoplePage.Search) })
                            RowDivider()
                            NavRow(tr("timeline.mediaLinksAndDocs"), "images", { push(PeoplePage.Media) })
                            RowDivider()
                            NavRow(tr("room.header.pinnedMessages"), "push-pin", { push(PeoplePage.Pinned(canPin)) }, value = "$pinnedCount")
                            if (!room.isDirect) {
                                RowDivider()
                                NavRow(tr("room.settings.security.title"), "lock-key", { push(PeoplePage.General(room.id)) })
                                RowDivider()
                                NavRow(tr("room.settings.permissions.title"), "shield-check", { push(PeoplePage.Roles(room.id)) })
                                RowDivider()
                                NavRow(tr("room.settings.emojis.title"), "smiley", { push(PeoplePage.Packs(room.id)) })
                                RowDivider()
                                NavRow(tr("room.settings.widgets.title"), "puzzle-piece", { push(PeoplePage.Widgets(canManageWidgets)) })
                                if (bridges.isNotEmpty()) {
                                    RowDivider()
                                    NavRow(tr("room.settings.bridges.title"), "plugs-connected", { push(PeoplePage.Bridges) }, value = "${bridges.size}")
                                }
                            }
                            if (canInvite) {
                                RowDivider()
                                ActionRow(tr("room.members.invite"), "user-plus", { showInvite = true })
                            }
                            RowDivider()
                            CopyRow(tr("room.info.copyLink"), "link-simple", "https://matrix.to/#/${alias ?: room.id}")
                            RowDivider()
                            ToggleRow(tr("room.favourite"), isFavourite, { value ->
                                isFavourite = value
                                scope.launch { runCatching { client.setFavourite(room.id, value) } }
                            }, icon = "star")
                        }
                    }

                    if (room.isDirect || memberCount > 1) {
                        item { RoomDirectSection(room, client, onError = { error = it }, onDone = onDismiss) }
                    }

                    item {
                        GroupedSection {
                            ActionRow(
                                tr(if (room.isDirect) "room.dm.leaveDm" else "room.leaveRoom"),
                                "sign-out",
                                { confirmLeave = true },
                                theme.danger,
                            )
                        }
                    }
                    item { ErrorText(error) }
                }
            }

            if (confirmEncryption) {
                val confirm = tr("room.settings.general.encryptionConfirm")
                ConfirmDialog(
                    title = tr("room.settings.general.e2ee"),
                    confirmLabel = tr("common.confirm"),
                    message = if (isPublic) tr("room.settings.general.encryptionPublicRoomWarning") + "\n\n" + confirm else confirm,
                    onConfirm = {
                        scope.launch {
                            saving = true
                            try {
                                client.enableEncryption(room.id)
                                encrypted = true
                            } catch (e: Exception) {
                                error = L10n.format("room.settings.general.encryptionEnableFailed", errorText(e))
                            } finally {
                                saving = false
                            }
                        }
                    },
                    onDismiss = { confirmEncryption = false },
                )
            }
            if (confirmLeave) {
                ConfirmDialog(
                    title = L10n.format("room.info.leaveConfirm", room.displayName),
                    confirmLabel = tr("common.leave"),
                    onConfirm = {
                        scope.launch {
                            runCatching { client.leave(room.id) }
                            onDismiss()
                        }
                    },
                    onDismiss = { confirmLeave = false },
                )
            }
            if (showInvite) {
                UserPickerSheet(UserPickerMode.Invite, { showInvite = false }, room.id, onDone = { reloads++ })
            }
            }
        }
    }
}
