package chat.mudrix.android.ui.room

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.CancellationException
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.ThreadList
import chat.mudrix.android.matrix.ThreadSort
import chat.mudrix.android.matrix.avatar
import chat.mudrix.android.matrix.memberProfile
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.SegmentedPicker
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.UnreadDot
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.space.LocalRoomRoles
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.trPlural
import chat.mudrix.android.ui.timeAgoText
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.ThreadInfo
import chat.mudrix.core.ThreadUnread
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.CloseButton

@Composable
fun ThreadListSheet(
    room: RoomSummary,
    client: MudrixClient,
    unreads: Map<String, ThreadUnread>,
    onDismiss: () -> Unit,
    onMarkRead: (String) -> Unit,
    onOpen: (String) -> Unit,
) {
    val prefs = LocalPrefs.current
    var sortOpen by remember { mutableStateOf(false) }
    var mine by remember { mutableStateOf(false) }
    var threads by remember { mutableStateOf<List<ThreadInfo>>(emptyList()) }
    var next by remember { mutableStateOf<String?>(null) }
    var pages by remember { mutableStateOf(0) }
    var pageFailed by remember { mutableStateOf(false) }
    var scrollRequested by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    // Cancelling the effect that runs this (a filter switch, closing the sheet) drops the answer, so
    // pages of one filter never land in the other's list.
    suspend fun loadPage(from: String?) {
        val askedMine = mine
        loading = true
        error = null
        try {
            val page = client.threads(room.id, askedMine, from)
            if (askedMine != mine || next != from) return
            threads = threads + page.threads.filter { new -> threads.none { it.rootEventId == new.rootEventId } }
            next = page.next
            pages += 1
            pageFailed = false
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (askedMine == mine) {
                error = e.message
                pageFailed = true
            }
        } finally {
            if (askedMine == mine) {
                loading = false
                scrollRequested = false
            }
        }
    }

    LaunchedEffect(mine) {
        threads = emptyList()
        next = null
        pages = 0
        pageFailed = false
        scrollRequested = false
        loadPage(null)
    }

    // Newest-first waits for more pages, one after the other, so its top row is not a partial answer
    val aheadWanted = ThreadList.wantsMorePages(prefs.threadSort, next, pages, pageFailed, threads.size)
    LaunchedEffect(mine, aheadWanted || scrollRequested, next) {
        if ((aheadWanted || scrollRequested) && next != null && !loading) loadPage(next)
    }

    val sorted = if (aheadWanted) emptyList() else threads.sortedByDescending { ThreadList.timeOf(it, prefs.threadSort) }

    WizardSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).background(theme.bgSecondary)) {
            Box(Modifier.fillMaxWidth().height(WZ.Space.space11).padding(horizontal = WZ.Space.space3)) {
                Text(
                    tr("timeline.threads"),
                    Modifier.align(Alignment.CenterStart).padding(start = WZ.Space.space11 + WZ.Space.space2),
                    style = wizardFont(WZ.FontSize.xl),
                    color = theme.textPrimary,
                )
                Box(Modifier.align(Alignment.CenterStart)) { CloseButton(onDismiss) }
                Box(Modifier.align(Alignment.CenterEnd)) {
                    BarButton("sort-ascending", tr("roomList.sort"), { sortOpen = true })
                    WizardMenu(
                        sortOpen,
                        { sortOpen = false },
                        listOf(
                            MenuItem(tr("timeline.threadsSortActivity"), checked = prefs.threadSort == ThreadSort.activity) { prefs.threadSort = ThreadSort.activity },
                            MenuItem(tr("timeline.threadsSortNewest"), checked = prefs.threadSort == ThreadSort.newest) { prefs.threadSort = ThreadSort.newest },
                        ),
                    )
                }
            }
            SegmentedPicker(
                listOf(false to tr("timeline.threadsAll"), true to tr("timeline.threadsMy")),
                mine,
                { mine = it },
                Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
            )
            LazyColumn(Modifier.fillMaxWidth().weight(1f).navigationBarsPadding()) {
                error?.let { message ->
                    item { Text(message, Modifier.padding(WZ.Space.space6), style = wizardFont(WZ.FontSize.md), color = theme.danger) }
                }
                if (threads.isEmpty() && !loading && !aheadWanted && error == null) {
                    item {
                        Text(
                            tr(if (mine) "timeline.threadListEmptyMy" else "timeline.threadListEmpty"),
                            Modifier.fillMaxWidth().padding(vertical = WZ.Space.space8),
                            style = wizardFont(WZ.FontSize.md),
                            color = theme.textMuted,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
                items(sorted, key = { it.rootEventId }) { thread ->
                    ThreadRow(
                        thread,
                        room.id,
                        ThreadList.timeOf(thread, prefs.threadSort),
                        unreads[thread.rootEventId],
                        onMarkRead = { onMarkRead(thread.rootEventId) },
                    ) { onOpen(thread.rootEventId) }
                    if (thread.rootEventId == sorted.lastOrNull()?.rootEventId && next != null && !loading && !pageFailed) {
                        LaunchedEffect(thread.rootEventId) { scrollRequested = true }
                    }
                }
                if (loading || aheadWanted) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(WZ.Space.space6), contentAlignment = Alignment.Center) { Spinner() }
                    }
                }
            }
        }
    }
}

@Composable
private fun ThreadRow(
    thread: ThreadInfo,
    roomId: String,
    time: Long,
    unread: ThreadUnread?,
    onMarkRead: () -> Unit,
    onClick: () -> Unit,
) {
    val session = LocalSession.current
    val roles = LocalRoomRoles.current
    val roleColor = remember(roles, thread.sender) { roles.colorOf(thread.sender) }
    var name by remember(thread.sender) { mutableStateOf<String?>(null) }
    var avatarUrl by remember(thread.sender) { mutableStateOf<String?>(null) }
    var latestName by remember(thread.latestSender) { mutableStateOf<String?>(null) }
    LaunchedEffect(thread.rootEventId, thread.latestSender) {
        val profile = session.memberProfile(thread.sender, roomId)
        name = profile.name
        avatarUrl = profile.avatarUrl
        thread.latestSender?.let { latestName = session.memberProfile(it, roomId).name }
    }
    // A message sent with a persona shows the persona's name and avatar
    val rootName = thread.persona?.displayName ?: name ?: thread.sender
    val title = thread.title.ifEmpty { tr("timeline.threadPanel") }
    var menuOpen by remember { mutableStateOf(false) }
    Box(
        Modifier
            .fillMaxWidth()
            .combinedClickable(
                onClick = onClick,
                onLongClick = if (unread != null) ({ menuOpen = true }) else null,
            )
            .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
    ) {
        if (unread != null) {
            WizardMenu(
                menuOpen,
                { menuOpen = false },
                listOf(MenuItem(tr("common.markRead"), "envelope-simple-open") { onMarkRead() }),
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                Text(
                    title,
                    Modifier.weight(1f),
                    style = wizardFont(WZ.FontSize.lg, if (unread == null) FontWeight.Medium else FontWeight.Bold),
                    color = theme.textPrimary,
                    maxLines = if (thread.preview.isEmpty()) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    timeAgoText(time),
                    style = wizardFont(WZ.FontSize.xs),
                    color = theme.textMuted,
                    maxLines = 1,
                )
                // Unread replies: an accent dot, red when one mentions the user
                if (unread != null) UnreadDot(unread.mentions > 0)
            }
            if (thread.preview.isNotEmpty()) {
                Text(thread.preview, style = wizardFont(WZ.FontSize.md), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                Avatar(rootName, thread.persona.avatar(avatarUrl), WZ.SizeAvatar.xs, id = thread.sender)
                Text(
                    rootName,
                    style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                    color = roleColor ?: theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    trPlural("timeline.threadReplies", thread.replies.toInt(), thread.replies.toInt()),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                    maxLines = 1,
                )
                val latestSender = thread.latestSender
                val latestTitle = thread.latestTitle
                if (latestSender != null && latestTitle != null) {
                    Text(
                        (thread.latestPersona?.displayName ?: latestName ?: latestSender).let { "$it: $latestTitle" },
                        Modifier.weight(1f),
                        style = wizardFont(WZ.FontSize.sm),
                        color = theme.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
