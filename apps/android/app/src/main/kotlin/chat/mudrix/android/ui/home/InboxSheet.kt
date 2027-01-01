package chat.mudrix.android.ui.home

import chat.mudrix.android.ui.touchTarget
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.SavedMessages
import chat.mudrix.android.matrix.ThreadFilter
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.matrix.ignore
import chat.mudrix.android.matrix.mentionCount
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.MentionBadge
import chat.mudrix.android.ui.TypeBadge
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.timeAgoText
import chat.mudrix.android.ui.tr
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.UnreadMention
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.CloseButton

private const val MENTIONS_PER_ROOM = 15L
private const val MAX_MENTIONS = 50

private enum class InboxTab { invites, mentions, threads, saved }

/** Invites, messages that mention you, threads and saved messages */
@Composable
fun InboxSheet(
    roomList: RoomListModel,
    onDismiss: () -> Unit,
    onOpenRoom: (String) -> Unit,
    onOpenMessage: (String, String) -> Unit,
    onOpenSpace: (String) -> Unit,
    onOpenThread: (String, String) -> Unit,
    onPreview: (RoomPreviewRequest) -> Unit,
) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var tab by remember { mutableStateOf(InboxTab.invites) }
    var threadFilter by remember { mutableStateOf(ThreadFilter.all) }
    var busyId by remember { mutableStateOf<String?>(null) }
    var acceptingId by remember { mutableStateOf<String?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    val inviters = remember { mutableStateMapOf<String, String>() }
    val inviterIds = remember { mutableStateMapOf<String, String>() }
    var blocking by remember { mutableStateOf<RoomSummary?>(null) }
    LaunchedEffect(Unit) { roomList.refreshNotifications() }
    var mentions by remember { mutableStateOf<List<Pair<RoomSummary, UnreadMention>>>(emptyList()) }
    LaunchedEffect(roomList.mentionRooms.map { Triple(it.id, roomList.mentionCountOf(it), it.lastActivity) }) {
        val client = session.client ?: return@LaunchedEffect
        mentions = roomList.mentionRooms
            // At least the badge count (the room's own or the server's, whichever is higher),
            // so a room with more than MENTIONS_PER_ROOM mentions shows them all
            .flatMap { room -> runCatching { client.unreadMentions(room.id, maxOf(MENTIONS_PER_ROOM, roomList.mentionCountOf(room).toLong())) }.getOrDefault(emptyList()).map { room to it } }
            .sortedByDescending { it.second.timestamp }
            .take(MAX_MENTIONS)
    }
    val mentionIds = roomList.mentionRooms.mapTo(mutableSetOf()) { it.id }
    val visibleMentions = mentions.filter { it.first.id in mentionIds }

    fun declineAndBlock(invite: RoomSummary) {
        val inviter = inviterIds[invite.id] ?: return
        scope.launch {
            busyId = invite.id
            errorMessage = null
            try {
                roomList.decline(invite)
                session.ignore(inviter)
            } catch (e: Exception) {
                errorMessage = L10n.format("invite.declineAndBlockFailed", e.message ?: e.toString())
            } finally {
                busyId = null
            }
        }
    }

    fun accept(invite: RoomSummary) {
        scope.launch {
            busyId = invite.id
            acceptingId = invite.id
            errorMessage = null
            try {
                roomList.accept(invite)
                if (roomList.spaces.any { it.id == invite.id }) onOpenSpace(invite.id) else onOpenRoom(invite.id)
                onDismiss()
            } catch (e: Exception) {
                errorMessage = L10n.format("inbox.failedToAcceptInvite", e.message ?: e.toString())
            } finally {
                busyId = null
                acceptingId = null
            }
        }
    }

    fun decline(invite: RoomSummary) {
        scope.launch {
            busyId = invite.id
            errorMessage = null
            try {
                roomList.decline(invite)
            } catch (e: Exception) {
                errorMessage = L10n.format("inbox.failedToDeclineInvite", e.message ?: e.toString())
            } finally {
                busyId = null
            }
        }
    }

    WizardSheet(onDismiss) {
        SheetTopBar(
            tr("inbox.title"),
            leading = { CloseButton(onDismiss) },
        )
        // Full height whatever the tab holds, so the tabs stay put and only the list below them scrolls
        Column(Modifier.fillMaxWidth().fillMaxHeight().background(theme.bgSecondary)) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
            ) {
                TabButton(tr("inbox.tabInvites"), roomList.invites.size, tab == InboxTab.invites) { tab = InboxTab.invites }
                TabButton(tr("inbox.tabMentions"), if (visibleMentions.isEmpty()) roomList.mentionRooms.size else visibleMentions.size, tab == InboxTab.mentions) { tab = InboxTab.mentions }
                TabButton(tr("inbox.tabThreads"), 0, tab == InboxTab.threads) { tab = InboxTab.threads }
                TabButton(tr("inbox.tabSaved"), SavedMessages.shared.items.size, tab == InboxTab.saved) { tab = InboxTab.saved }
            }
            errorMessage?.let {
                Text(it, Modifier.padding(horizontal = WZ.Space.space8, vertical = WZ.Space.space3), style = wizardFont(WZ.FontSize.sm), color = theme.error)
            }
            if (tab == InboxTab.threads) InboxThreadFilters(threadFilter) { threadFilter = it }
            LazyColumn(
                Modifier.weight(1f),
                // A fresh position per tab and thread filter, so one long list does not leave the next scrolled part way down
                state = remember(tab, threadFilter) { LazyListState() },
                contentPadding = PaddingValues(vertical = WZ.Space.space3),
                verticalArrangement = Arrangement.spacedBy(WZ.Space.space6),
            ) {
                when (tab) {
                    InboxTab.invites -> item(key = "invites") {
                        if (roomList.invites.isEmpty()) {
                            Empty(tr("inbox.emptyInvites"), "tray")
                        } else {
                            GroupedSection {
                                roomList.invites.forEachIndexed { index, invite ->
                                    if (index > 0) RowDivider()
                                    LaunchedEffect(invite.id) {
                                        val info = runCatching { session.client?.inviteInfo(invite.id) }.getOrNull()
                                        if (info != null) {
                                            inviters[invite.id] = info.inviterName ?: info.inviterId
                                            inviterIds[invite.id] = info.inviterId
                                        }
                                    }
                                    InviteRow(
                                        invite,
                                        inviters[invite.id],
                                        busyId == invite.id,
                                        acceptingId == invite.id,
                                        { accept(invite) },
                                        { decline(invite) },
                                        if (invite.id in inviterIds) ({ blocking = invite }) else null,
                                    ) { onPreview(RoomPreviewRequest(invite.id)) }
                                }
                            }
                        }
                    }
                    InboxTab.mentions -> item(key = "mentions") {
                        if (roomList.mentionRooms.isEmpty()) {
                            Empty(tr("inbox.emptyMentions"), "bell")
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space6)) {
                                GroupedSection {
                                    visibleMentions.forEachIndexed { index, (room, mention) ->
                                        if (index > 0) RowDivider()
                                        MentionRow(
                                            room,
                                            L10n.format("inbox.mentionedYou", mention.persona?.displayName ?: mention.senderName ?: mention.sender),
                                            onOpen = {
                                                val root = mention.threadRoot
                                                if (root != null) onOpenThread(room.id, root) else onOpenMessage(room.id, mention.eventId)
                                                onDismiss()
                                            },
                                            onMarkRead = { roomList.markAsReadInBackground(listOf(room)) },
                                            time = mention.timestamp,
                                        )
                                    }
                                    if (visibleMentions.isEmpty()) roomList.mentionRooms.forEachIndexed { index, room ->
                                        if (index > 0) RowDivider()
                                        MentionRow(
                                            room,
                                            mentionCountText(roomList.mentionCountOf(room)),
                                            onOpen = {
                                                onOpenRoom(room.id)
                                                onDismiss()
                                            },
                                            onMarkRead = { roomList.markAsReadInBackground(listOf(room)) },
                                            count = roomList.mentionCountOf(room),
                                        )
                                    }
                                }
                                GroupedSection {
                                    GroupedRow(tr("common.markAllRead"), icon = "check-circle", onClick = {
                                        roomList.markAsReadInBackground(roomList.mentionRooms)
                                    })
                                }
                            }
                        }
                    }
                    InboxTab.threads -> item(key = "threads") { InboxThreads(roomList, threadFilter, onDismiss) }
                    InboxTab.saved -> item(key = "saved") { InboxSaved(roomList, onOpenMessage, onDismiss) }
                }
            }
            Spacer(Modifier.navigationBarsPadding())
        }
    }
    blocking?.let { invite ->
        val inviterId = inviterIds[invite.id].orEmpty()
        val name = inviters[invite.id] ?: inviterId
        chat.mudrix.android.ui.ConfirmDialog(
            title = L10n.format("invite.declineAndBlockTitle", name),
            confirmLabel = L10n.format("invite.declineAndBlock"),
            message = L10n.format("invite.declineAndBlockBody", name, inviterId),
            onConfirm = { declineAndBlock(invite) },
            onDismiss = { blocking = null },
        )
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.TabButton(title: String, count: Int, isActive: Boolean, onClick: () -> Unit) {
    Row(
        Modifier
            .weight(1f)
            .height(WZ.Space.space10)
            .clip(CircleShape)
            .background(if (isActive) theme.bgTertiary else Color.Transparent)
            .clickable(onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3, Alignment.CenterHorizontally),
    ) {
        Text(
            title,
            style = wizardFont(WZ.FontSize.md, if (isActive) FontWeight.SemiBold else FontWeight.Normal),
            color = if (isActive) theme.textPrimary else theme.textMuted,
        )
        if (count > 0) {
            Text(
                if (count > 99) "99+" else "$count",
                Modifier
                    .clip(CircleShape)
                    .background(if (isActive) theme.accent else theme.textMuted)
                    .padding(horizontal = WZ.Space.space3),
                style = wizardFont(WZ.FontSize.xs, FontWeight.Bold),
                color = theme.textOnAccent,
            )
        }
    }
}

@Composable
private fun Empty(text: String, icon: String) {
    Column(
        Modifier.fillMaxWidth().padding(vertical = WZ.Space.space10),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        PhIcon(icon, size = WZ.SizeIcon.xl, tint = theme.textMuted)
        Text(text, style = wizardFont(WZ.FontSize.md), color = theme.textMuted, textAlign = TextAlign.Center)
    }
}

/** The room's avatar with the same type badge the room list shows */
@Composable
private fun RoomAvatar(room: RoomSummary, hideAvatar: Boolean = false) {
    val avatarUrl = if (hideAvatar) null else room.avatarUrl
    @Composable
    fun Picture() {
        if (!hideAvatar && room.dmUserId != null) {
            Box {
                val cosmetics = chat.mudrix.android.ui.cosmetics.rememberCosmetics(room.dmUserId)
                Avatar(room.displayName, avatarUrl, WZ.SizeAvatar.md, initial = !room.isDirect, id = room.avatarId)
                chat.mudrix.android.ui.cosmetics.DecorationOverlay(cosmetics?.decoration, WZ.SizeAvatar.md)
                chat.mudrix.android.ui.cosmetics.CosmeticStatusDot(
                    cosmetics?.status,
                    WZ.SizeAvatar.md,
                    Modifier.align(Alignment.BottomEnd).offset(WZ.Space.space1, WZ.Space.space1),
                )
            }
        } else {
            // Spaces have rounded square avatars, rooms round ones
            Avatar(room.displayName, avatarUrl, WZ.SizeAvatar.md, cornerRadius = if (room.isSpace) WZ.Radius.md else null, initial = !room.isDirect, id = room.avatarId)
        }
    }
    if (room.isDirect) {
        Picture()
    } else {
        TypeBadge(
            if (room.isSpace) "stack" else if (room.isVoice) "speaker-high" else "hash-straight",
            if (room.isVoice) PhWeight.regular else PhWeight.bold,
        ) { Picture() }
    }
}

@Composable
private fun RoundButton(
    icon: String,
    label: String,
    background: Color,
    tint: Color,
    enabled: Boolean,
    onClick: () -> Unit,
    weight: PhWeight = PhWeight.bold,
) {
    Box(
        Modifier.touchTarget().size(WZ.Space.space10).clip(CircleShape).background(background).clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(icon, weight, size = WZ.SizeIcon.sm, tint = tint, contentDescription = label)
    }
}

@Composable
private fun InviteRow(
    invite: RoomSummary,
    inviterName: String?,
    busy: Boolean,
    accepting: Boolean,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onBlock: (() -> Unit)?,
    onClick: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .alpha(if (busy && !accepting) 0.5f else 1f)
            .clickable(enabled = !busy, onClick = onClick)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        ) {
            RoomAvatar(invite, hideAvatar = !LocalPrefs.current.inviteAvatars)
            Column(Modifier.weight(1f)) {
                Text(
                    invite.displayName,
                    style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                    color = theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                inviterName?.let {
                    Text(
                        tr("inbox.invitedBy", it),
                        style = wizardFont(WZ.FontSize.sm),
                        color = theme.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.End,
        ) {
            // While accepting, the row stays at full strength with only the other buttons dimmed
            val others = Modifier.alpha(if (accepting) 0.4f else 1f)
            if (onBlock != null) {
                Box(others) { RoundButton("prohibit", tr("invite.declineAndBlock"), theme.fill, theme.danger, !busy, onBlock, PhWeight.regular) }
                Spacer(Modifier.width(WZ.Space.space2))
            }
            LabelledButton("x", tr("common.decline"), theme.fill, theme.textPrimary, !busy, onDecline, others)
            Spacer(Modifier.width(WZ.Space.space2))
            LabelledButton("check", tr("common.accept"), theme.accent, theme.textOnAccent, !busy, onAccept, loading = accepting)
        }
    }
}

@Composable
private fun LabelledButton(
    icon: String,
    label: String,
    background: Color,
    tint: Color,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    loading: Boolean = false,
) {
    Row(
        modifier
            .height(WZ.Space.space10)
            .clip(CircleShape)
            .background(background)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
    ) {
        if (loading) {
            Spinner(size = WZ.SizeIcon.sm, color = tint)
        } else {
            PhIcon(icon, PhWeight.bold, size = WZ.SizeIcon.sm, tint = tint)
        }
        Text(label, style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = tint)
    }
}

@Composable
private fun mentionCountText(count: Int): String =
    if (count == 1) tr("inbox.youWereMentioned") else tr("inbox.youWereMentionedTimes", count)

/** A message that mentions you, or a room with `count` of them when their messages can't be loaded */
@Composable
private fun MentionRow(
    room: RoomSummary,
    text: String,
    onOpen: () -> Unit,
    onMarkRead: () -> Unit,
    time: Long? = null,
    count: Int = 0,
) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        RoomAvatar(room)
        Column(Modifier.weight(1f)) {
            Text(
                room.displayName,
                style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text,
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (time != null) Text(timeAgoText(time), style = wizardFont(WZ.FontSize.xs), color = theme.textMuted)
        if (count > 0) MentionBadge(count)
        RoundButton("check", tr("common.markRead"), theme.fill, theme.textPrimary, true, onMarkRead)
    }
}
