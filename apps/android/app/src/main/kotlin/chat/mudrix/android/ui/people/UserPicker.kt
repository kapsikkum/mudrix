package chat.mudrix.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.InviteBlocking
import chat.mudrix.android.matrix.RecentPeople
import chat.mudrix.android.matrix.searchUsers
import chat.mudrix.android.matrix.startDirectMessage
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.home.LocalNavigator
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.UserResult
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.WizardSearchField

enum class UserPickerMode { DirectMessage, Invite, Select }

/** Finds people to start a conversation with or (with `roomId`) to invite; `onDone` runs after inviting */
@Composable
fun UserPickerSheet(
    mode: UserPickerMode,
    onDismiss: () -> Unit,
    roomId: String? = null,
    onDone: () -> Unit = {},
    title: String? = null,
    exclude: Set<String> = emptySet(),
    onSelect: (List<UserResult>) -> Unit = {},
) {
    val session = LocalSession.current
    val navigator = LocalNavigator.current
    val closeParents = LocalCloseParents.current
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf(listOf<UserResult>()) }
    var selected by remember { mutableStateOf(listOf<UserResult>()) }
    var searching by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var members by remember { mutableStateOf(setOf<String>()) }
    /** The people a tap opens an existing chat with, instead of starting one */
    var withChat by remember { mutableStateOf(setOf<String>()) }
    val isInvite = mode != UserPickerMode.DirectMessage

    // Yourself, anyone the caller leaves out and, when inviting, the people already in the room
    val excluded = exclude + members + listOfNotNull(session.userId)
    val trimmed = query.trim()
    val recent = remember(trimmed, excluded, session.roomList?.joinedRooms) {
        val all = RecentPeople.suggestions(session).filter { it.userId !in excluded }
        if (trimmed.isEmpty()) {
            all.take(RecentPeople.LIMIT)
        } else {
            all.filter { (it.displayName ?: "").contains(trimmed, ignoreCase = true) || it.userId.contains(trimmed, ignoreCase = true) }
        }
    }
    // Directory results under the recent people, without anyone already shown there
    val directory = if (trimmed.isEmpty()) {
        emptyList()
    } else {
        val shown = recent.map { it.userId }.toSet()
        val found = results.filter { it.userId !in excluded && it.userId !in shown }
        val typed = trimmed.startsWith("@") && trimmed.contains(":") && trimmed !in excluded && trimmed !in shown && results.none { it.userId == trimmed }
        if (typed) listOf(UserResult(trimmed, null, null)) + found else found
    }

    LaunchedEffect(query) {
        delay(300)
        searching = true
        results = session.searchUsers(trimmed)
        searching = false
    }

    val shownIds = (recent + directory).map { it.userId }
    LaunchedEffect(shownIds, mode) {
        if (isInvite) return@LaunchedEffect
        val client = session.client ?: return@LaunchedEffect
        for (userId in shownIds) {
            runCatching { client.existingDm(userId) }
                .onSuccess { withChat = if (it != null) withChat + userId else withChat - userId }
        }
    }

    LaunchedEffect(roomId, mode) {
        val client = session.client ?: return@LaunchedEffect
        if (mode == UserPickerMode.Invite && roomId != null) {
            members = runCatching { client.members(roomId) }.getOrDefault(emptyList()).map { it.userId }.toSet()
        }
    }

    fun toggle(user: UserResult) {
        selected = if (selected.any { it.userId == user.userId }) selected.filter { it.userId != user.userId } else selected + user
    }

    fun pick(user: UserResult) {
        if (isInvite) {
            toggle(user)
            return
        }
        scope.launch {
            busy = true
            try {
                val room = session.startDirectMessage(user.userId)
                RecentPeople.record(session, listOf(user))
                onDismiss()
                closeParents()
                navigator.openRoom(room)
            } catch (e: Exception) {
                error = errorText(e)
            } finally {
                busy = false
            }
        }
    }

    fun invite() {
        val client = session.client ?: return
        val roomId = roomId ?: return
        scope.launch {
            busy = true
            val failed = mutableMapOf<String, String>()
            val blocked = mutableListOf<String>()
            for (user in selected) {
                try {
                    client.invite(roomId, user.userId)
                } catch (e: Exception) {
                    failed[user.userId] = errorText(e)
                    if (e is chat.mudrix.core.WizardError && InviteBlocking.isBlockedError(e.errcode)) blocked += user.userId
                }
            }
            busy = false
            RecentPeople.record(session, selected.filter { it.userId !in failed })
            onDone()
            if (failed.isEmpty()) {
                onDismiss()
            } else {
                error = if (blocked.size == failed.size) {
                    L10n.format("invite.inviteBlocked", blocked.joinToString(", "))
                } else {
                    // Each person with the server's reason, so a mixed failure says who failed why
                    L10n.format("invite.inviteFailed", failed.entries.joinToString("\n") { "${it.key}: ${it.value}" })
                }
                selected = selected.filter { it.userId in failed }
            }
        }
    }

    @Composable
    fun PeopleRows(people: List<UserResult>) {
        people.forEachIndexed { index, user ->
            if (index > 0) RowDivider()
            PersonRow(user.displayName, user.userId, user.avatarUrl, { pick(user) }, enabled = !busy) {
                if (isInvite) {
                    val on = selected.any { it.userId == user.userId }
                    PhIcon(
                        if (on) "check-circle" else "circle",
                        if (on) PhWeight.fill else PhWeight.regular,
                        size = WZ.SizeIcon.lg,
                        tint = theme.accent,
                    )
                } else if (user.userId in withChat) {
                    Text(tr("room.openChat"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                }
            }
        }
    }

    WizardSheet(onDismiss) {
        SheetPage {
            SheetBar(
                title ?: tr(if (isInvite) "room.members.invite" else "common.newDm"),
                leading = { CloseButton(onDismiss) },
                trailing = {
                    if (mode == UserPickerMode.Select) {
                        BarTextButton(tr("common.add"), { onSelect(selected); onDismiss() }, enabled = selected.isNotEmpty(), bold = true)
                    } else if (isInvite) {
                        BarTextButton(tr("common.invite"), ::invite, enabled = selected.isNotEmpty() && !busy, bold = true)
                    }
                },
            )
            WizardSearchField(
                query,
                { query = it },
                tr("room.members.searchPlaceholder"),
                Modifier.padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
                keyboardType = KeyboardType.Email,
            )
            FormList(Modifier.weight(1f)) {
                if (selected.isNotEmpty()) {
                    item {
                        GroupedSection {
                            LazyRow(
                                contentPadding = PaddingValues(WZ.Space.space4),
                                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                            ) {
                                items(selected, key = { it.userId }) { user -> SelectedChip(user) { toggle(user) } }
                            }
                        }
                    }
                }
                if (recent.isNotEmpty()) {
                    item { GroupedSection(header = tr("invite.recent")) { PeopleRows(recent) } }
                }
                if (directory.isNotEmpty()) {
                    item { GroupedSection(header = if (recent.isEmpty()) null else tr("invite.directory")) { PeopleRows(directory) } }
                }
                val hint = when {
                    trimmed.isEmpty() -> if (recent.isEmpty()) "room.members.searchHint" else null
                    recent.isEmpty() && directory.isEmpty() && !searching -> "room.members.noOneFound"
                    else -> null
                }
                hint?.let {
                    item {
                        Text(
                            tr(it),
                            Modifier.padding(horizontal = WZ.Space.space8, vertical = WZ.Space.space6),
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                        )
                    }
                }
                item { ErrorText(error) }
            }
        }
    }
}

@Composable
private fun SelectedChip(user: UserResult, onClick: () -> Unit) {
    Row(
        Modifier
            .clip(CircleShape)
            .background(theme.fill)
            .clickable(onClick = onClick)
            .padding(start = WZ.Space.space2, end = WZ.Space.space4, top = WZ.Space.space2, bottom = WZ.Space.space2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        Avatar(user.displayName ?: user.userId, user.avatarUrl, WZ.SizeAvatar.xs, id = user.userId)
        Text(user.displayName ?: user.userId, style = wizardFont(WZ.FontSize.md, FontWeight.Medium), color = theme.textPrimary)
        PhIcon("x", PhWeight.bold, size = WZ.SizeIcon.xs, tint = theme.textPrimary)
    }
}
