package chat.mudrix.android.ui.people

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.MudrixTypes
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.addChild
import chat.mudrix.android.matrix.canSendState
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.home.LocalNavigator
import chat.mudrix.android.ui.home.RoomPreviewRequest
import chat.mudrix.android.ui.home.RoomPreviewSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.RichBlock
import chat.mudrix.core.SpaceChild
import chat.mudrix.core.SpaceSummary
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.CloseButton

/** A space's details, rooms and settings */
@Composable
fun SpaceSettingsSheet(space: SpaceSummary, roomList: RoomListModel, onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var stack by remember { mutableStateOf(listOf<PeoplePage>()) }
    var name by remember { mutableStateOf("") }
    var topic by remember { mutableStateOf("") }
    var topicBlocks by remember { mutableStateOf(emptyList<RichBlock>()) }
    var alias by remember { mutableStateOf<String?>(null) }
    var avatarUrl by remember { mutableStateOf<String?>(null) }
    var canEditName by remember { mutableStateOf(false) }
    var canEditTopic by remember { mutableStateOf(false) }
    var canEditAvatar by remember { mutableStateOf(false) }
    var canManageRooms by remember { mutableStateOf(false) }
    var canStyle by remember { mutableStateOf(false) }
    var childIds by remember { mutableStateOf(listOf<String>()) }
    var hierarchy by remember { mutableStateOf(mapOf<String, Pair<String, String?>>()) }
    var children by remember { mutableStateOf(mapOf<String, SpaceChild>()) }
    var preview by remember { mutableStateOf<RoomPreviewRequest?>(null) }
    val navigator = LocalNavigator.current
    var showAddRooms by remember { mutableStateOf(false) }
    var showCreateRoom by remember { mutableStateOf(false) }
    var confirmLeave by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var reloads by remember { mutableIntStateOf(0) }

    LaunchedEffect(reloads) {
        val client = session.client ?: return@LaunchedEffect
        val info = runCatching { client.roomDetails(space.id) }.getOrNull()
        name = info?.name ?: space.name
        topic = info?.topic ?: ""
        topicBlocks = info?.topicBlocks.orEmpty()
        alias = info?.canonicalAlias
        avatarUrl = info?.avatarUrl ?: space.avatarUrl
        canEditName = info?.permissions?.changeName ?: false
        canEditTopic = info?.permissions?.changeTopic ?: false
        canEditAvatar = info?.permissions?.changeAvatar ?: false
        canManageRooms = session.canSendState("m.space.child", space.id)
        canStyle = session.canSendState(MudrixTypes.SPACE_LIST_STYLE, space.id)
        val loaded = runCatching { client.spaceChildren(space.id) }.getOrDefault(emptyList())
        hierarchy = hierarchy + loaded.associate { it.id to (it.name to it.avatarUrl) }
        children = loaded.associateBy { it.id }
        childIds = loaded.map { it.id }
            .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { roomList.room(it)?.displayName ?: it })
    }

    fun open(roomId: String) {
        onDismiss()
        navigator.openRoom(roomId)
    }

    /** Opens a joined room; anything not joined yet shows its preview, to join from */
    fun openChild(roomId: String) {
        val child = children[roomId]
        if (child?.joined ?: (roomList.room(roomId) != null)) {
            open(roomId)
        } else {
            preview = RoomPreviewRequest(roomId, child?.via ?: emptyList())
        }
    }

    /** Joined subspaces have no room to open, so their rows stay plain */
    fun onClick(roomId: String): (() -> Unit)? =
        if (children[roomId]?.let { it.isSpace && it.joined } == true) null else ({ openChild(roomId) })

    fun remove(roomId: String) {
        scope.launch {
            try {
                session.requireClient.removeFromSpace(space.id, roomId)
                childIds = childIds.filter { it != roomId }
            } catch (e: Exception) {
                error = errorText(e)
            }
        }
    }

    val roleManagement = rememberRoleManagement(space.id)
    val push = { page: PeoplePage -> if (stack.lastOrNull() != page) stack = stack + page }
    val pop = { stack = stack.dropLast(1) }

    WizardSheet(onDismiss) {
        CompositionLocalProvider(LocalCloseParents provides onDismiss) {
            BackHandler(enabled = stack.isNotEmpty()) { pop() }
            val page = stack.lastOrNull()
            if (page is PeoplePage.Channels) {
                SpaceChannelsScreen(page.spaceId, roomList, pop)
            } else if (page == PeoplePage.Edit) {
                RoomEditScreen(
                    space.id,
                    space.name,
                    avatarUrl,
                    name,
                    topic,
                    canEditName,
                    canEditTopic,
                    canEditAvatar,
                    onSaved = { reloads++ },
                    pop = pop,
                    cornerRadius = WZ.Radius.xl,
                )
            } else if (page is PeoplePage.SpaceOverview) {
                SpaceOverviewScreen(
                    page.spaceId,
                    roomList,
                    onBack = pop,
                    onOpenRoom = ::open,
                    onOpenSpace = { push(PeoplePage.SpaceOverview(it)) },
                )
            } else if (page != null) {
                SharedPage(page, push, pop)
            } else {
                SheetPage {
                    SheetBar(
                        tr("space.settingsTitle"),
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
                                { Avatar(space.name, avatarUrl, WZ.SizeAvatar.xl, WZ.Radius.xl, initial = true, id = space.id) },
                                name.ifEmpty { space.name },
                                alias,
                                topicBlocks,
                            )
                        }

                        item {
                            GroupedSection(header = tr("nav.rooms"), footer = if (canManageRooms) tr("space.swipeToRemoveHint") else null) {
                                childIds.forEachIndexed { index, roomId ->
                                    if (index > 0) RowDivider()
                                    if (canManageRooms) {
                                        RemovableRow(onRemove = { remove(roomId) }) { ChildRow(roomId, roomList, hierarchy, children[roomId]?.joined, onClick(roomId)) }
                                    } else {
                                        ChildRow(roomId, roomList, hierarchy, children[roomId]?.joined, onClick(roomId))
                                    }
                                }
                                if (canManageRooms) {
                                    if (childIds.isNotEmpty()) RowDivider()
                                    ActionRow(tr("room.create.title"), "plus", { showCreateRoom = true })
                                    RowDivider()
                                    ActionRow(tr("space.addExistingRooms"), "stack-plus", { showAddRooms = true })
                                }
                            }
                        }

                        item { SpaceModernSection(space.id, canStyle) }

                        item {
                            GroupedSection {
                                NavRow(tr("space.overview"), "stack", { push(PeoplePage.SpaceOverview(space.id)) })
                                RowDivider()
                                NavRow(tr("room.settings.channels.title"), "list-bullets", { push(PeoplePage.Channels(space.id)) })
                                if (roleManagement.modern) {
                                    RowDivider()
                                    NavRow(tr("room.settings.roles.title"), "star", { push(PeoplePage.SpaceRoles(space.id)) })
                                }
                                if (canManageRooms) {
                                    RowDivider()
                                    NavRow(tr("room.settings.auditLog.title"), "clipboard-text", { push(PeoplePage.AuditLog(space.id)) })
                                }
                            }
                        }

                        item {
                            GroupedSection {
                                NavRow(tr("common.members"), "users", { push(PeoplePage.Members(space.id)) })
                                RowDivider()
                                NavRow(tr("room.settings.security.title"), "lock-key", { push(PeoplePage.General(space.id)) })
                                RowDivider()
                                NavRow(tr("room.settings.permissions.title"), "shield-check", { push(PeoplePage.Roles(space.id)) })
                                RowDivider()
                                NavRow(tr("room.settings.emojis.title"), "smiley", { push(PeoplePage.Packs(space.id)) })
                                RowDivider()
                                CopyRow(tr("space.copyLink"), "link-simple", "https://matrix.to/#/${space.id}")
                            }
                        }

                        item {
                            GroupedSection {
                                ActionRow(tr("space.leave"), "sign-out", { confirmLeave = true }, theme.danger)
                            }
                        }
                        item { ErrorText(error) }
                    }
                }

                if (confirmLeave) {
                    ConfirmDialog(
                        title = L10n.format("room.info.leaveConfirm", space.name),
                        confirmLabel = tr("common.leave"),
                        onConfirm = {
                            scope.launch {
                                runCatching { session.client?.leave(space.id) }
                                onDismiss()
                            }
                        },
                        onDismiss = { confirmLeave = false },
                    )
                }
                if (showAddRooms) {
                    AddRoomsToSpaceSheet(space, roomList, childIds.toSet()) {
                        showAddRooms = false
                        reloads++
                    }
                }
                if (showCreateRoom) {
                    CreateRoomSheet(space.id, onDismiss = {
                        showCreateRoom = false
                        reloads++
                    })
                }
                preview?.let { request ->
                    RoomPreviewSheet(request, roomList, onDismiss = { preview = null }) { id, isSpace ->
                        preview = null
                        if (isSpace) reloads++ else open(id)
                    }
                }
            }
        }
    }
}

@Composable
private fun ChildRow(
    roomId: String,
    roomList: RoomListModel,
    hierarchy: Map<String, Pair<String, String?>>,
    joined: Boolean?,
    onClick: (() -> Unit)?,
) {
    val room = roomList.room(roomId)
    val name = room?.displayName ?: hierarchy[roomId]?.first ?: roomId
    Row(
        Modifier
            .fillMaxWidth()
            .background(theme.groupedRow)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .heightIn(min = WZ.Space.space11)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        Avatar(name, room?.avatarUrl ?: hierarchy[roomId]?.second, WZ.SizeAvatar.sm, initial = room?.isDirect != true, id = room?.avatarId ?: roomId)
        Text(name, Modifier.weight(1f), style = wizardFont(WZ.FontSize.lg), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!(joined ?: (room != null))) Text(tr("space.notJoined"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
    }
}

/** A row with a trailing swipe action that removes it */
@Composable
private fun RemovableRow(onRemove: () -> Unit, content: @Composable () -> Unit) {
    val state = rememberSwipeToDismissBoxState(
        confirmValueChange = { value ->
            if (value == SwipeToDismissBoxValue.EndToStart) onRemove()
            false
        },
    )
    SwipeToDismissBox(
        state,
        enableDismissFromStartToEnd = false,
        backgroundContent = {
            Row(
                Modifier.fillMaxSize().background(theme.danger).padding(horizontal = WZ.Space.space8),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(tr("common.remove"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textOnAccent)
            }
        },
    ) {
        content()
    }
}

/** Picks joined rooms to add to a space */
@Composable
private fun AddRoomsToSpaceSheet(space: SpaceSummary, roomList: RoomListModel, existing: Set<String>, onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf(setOf<String>()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val candidates = roomList.joinedRooms
        .filter { !it.isDirect && it.id !in existing }
        .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.displayName })

    fun add() {
        scope.launch {
            busy = true
            try {
                for (roomId in selected) session.addChild(roomId, space.id)
                onDismiss()
            } catch (e: Exception) {
                error = errorText(e)
            } finally {
                busy = false
            }
        }
    }

    WizardSheet(onDismiss) {
        SheetPage {
            SheetBar(
                tr("space.addRooms"),
                leading = { CloseButton(onDismiss) },
                trailing = { BarTextButton(tr("common.add"), ::add, enabled = selected.isNotEmpty() && !busy, bold = true) },
            )
            Box(Modifier.weight(1f)) {
                FormList {
                    if (candidates.isNotEmpty()) {
                        item {
                            GroupedSection {
                                candidates.forEachIndexed { index, room ->
                                    if (index > 0) RowDivider()
                                    val on = room.id in selected
                                    Row(
                                        Modifier
                                            .fillMaxWidth()
                                            .clickable { selected = if (on) selected - room.id else selected + room.id }
                                            .heightIn(min = WZ.Space.space11)
                                            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
                                    ) {
                                        Avatar(room.displayName, room.avatarUrl, WZ.SizeAvatar.sm, initial = !room.isDirect, id = room.avatarId)
                                        Text(
                                            room.displayName,
                                            Modifier.weight(1f),
                                            style = wizardFont(WZ.FontSize.lg),
                                            color = theme.textPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        PhIcon(
                                            if (on) "check-circle" else "circle",
                                            if (on) PhWeight.fill else PhWeight.regular,
                                            size = WZ.SizeIcon.lg,
                                            tint = theme.accent,
                                        )
                                    }
                                }
                            }
                        }
                    }
                    item { ErrorText(error) }
                }
                if (candidates.isEmpty()) {
                    EmptyState(tr("space.noOtherRooms"), "hash-straight", Modifier.align(Alignment.Center))
                }
            }
        }
    }
}
