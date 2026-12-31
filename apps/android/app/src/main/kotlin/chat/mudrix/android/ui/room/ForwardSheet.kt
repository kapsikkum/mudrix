package chat.mudrix.android.ui.room

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PrimaryButton
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardSearchField
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardTextField
import chat.mudrix.android.ui.people.SheetBar
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.RoomSummary
import chat.mudrix.tokens.WZ

/** The rooms a message can be forwarded to: joined rooms and chats, newest activity first, filtered by what was typed */
internal fun forwardTargets(rooms: List<RoomSummary>, query: String): List<RoomSummary> {
    val needle = query.trim().lowercase()
    return rooms
        .filter { !it.isSpace && !it.isInvite && !it.isTombstoned }
        .filter { needle.isEmpty() || it.displayName.lowercase().contains(needle) || it.canonicalAlias?.lowercase()?.contains(needle) == true }
        .sortedByDescending { it.lastActivity ?: 0L }
}

/** The rooms picked that can still be posted in: the permission may change while the sheet is open */
internal fun forwardSelection(selected: List<String>, rooms: List<RoomSummary>): List<String> =
    selected.filter { id -> rooms.none { it.id == id && !it.canPost } }

/** "Forward message": picks rooms or chats and sends the message there, with an optional message of your own */
@Composable
fun ForwardSheet(fromRoomId: String, eventId: String, preview: String, onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var picked by remember { mutableStateOf(listOf<String>()) }
    var message by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    val targets = remember(session.roomList?.joinedRooms, query) { forwardTargets(session.roomList?.joinedRooms.orEmpty(), query) }
    val selected = forwardSelection(picked, session.roomList?.joinedRooms.orEmpty())

    fun toggle(roomId: String) {
        picked = if (roomId in selected) selected - roomId else selected + roomId
    }

    fun send() {
        if (sending || selected.isEmpty()) return
        val client = session.client ?: return
        val text = message.trim().ifEmpty { null }
        val rooms = selected
        sending = true
        scope.launch {
            try {
                for (roomId in rooms) client.forwardEvent(fromRoomId, eventId, roomId, text)
                val names = rooms.map { id -> session.roomList?.joinedRooms?.firstOrNull { it.id == id }?.displayName ?: id }
                CopyToast.show(L10n.format("timeline.forwarded", names.joinToString(", ")))
                onDismiss()
            } catch (e: Exception) {
                CopyToast.show(L10n.format("timeline.forwardFailed", e.message ?: ""), CopyToast.Kind.error)
            } finally {
                sending = false
            }
        }
    }

    WizardSheet(onDismiss) {
        SheetBar(tr("timeline.forwardPickerTitle"), leading = { CloseButton(onDismiss) })
        Box(Modifier.padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3)) {
            WizardSearchField(query, { query = it }, tr("timeline.forwardSearchPlaceholder"))
        }
        LazyColumn(Modifier.fillMaxWidth().height(WZ.Size.sidebar + WZ.Size.sidebar)) {
            items(targets, key = { it.id }) { room ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clickable(enabled = room.canPost && !sending) { toggle(room.id) }
                        .padding(start = WZ.Space.space6, end = WZ.Space.space3, top = WZ.Space.space2, bottom = WZ.Space.space2),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
                ) {
                    Box(Modifier.alpha(if (room.canPost) 1f else WZ.Opacity.disabled)) {
                        Avatar(room.displayName, room.avatarUrl, WZ.SizeAvatar.md, initial = !room.isDirect, id = room.avatarId)
                    }
                    RoomTargetName(room, Modifier.weight(1f), wizardFont(WZ.FontSize.lg, FontWeight.Medium))
                    Checkbox(
                        room.id in selected,
                        onCheckedChange = null,
                        Modifier.alpha(if (room.canPost) 1f else WZ.Opacity.disabled),
                        colors = CheckboxDefaults.colors(checkedColor = theme.accent, uncheckedColor = theme.textMuted),
                    )
                }
            }
        }
        Column(
            Modifier
                .fillMaxWidth()
                .imePadding()
                .navigationBarsPadding()
                .padding(WZ.Space.space6),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        ) {
            if (preview.isNotEmpty()) {
                ForwardedFrame(true) {
                    Text(preview, style = wizardFont(WZ.FontSize.md), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            WizardTextField(message, { message = it }, tr("timeline.forwardMessagePlaceholder"), singleLine = false, enabled = !sending)
            if (sending) {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Spinner() }
            } else {
                PrimaryButton(tr("common.send"), ::send, enabled = selected.isNotEmpty())
            }
        }
    }
}

/** A room's name in a list of rooms to send to, with the reason under it when the user can't post there */
@Composable
internal fun RoomTargetName(room: RoomSummary, modifier: Modifier, style: TextStyle) {
    Column(modifier) {
        Text(
            room.displayName,
            style = style,
            color = if (room.canPost) theme.textPrimary else theme.textMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (!room.canPost) {
            Text(tr("timeline.cannotPost"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
        }
    }
}
