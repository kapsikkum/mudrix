package chat.mudrix.android.ui.people

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import kotlinx.coroutines.launch
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.tr
import chat.mudrix.core.Member
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.RoomSummary

/** Moves the room between Rooms and Direct messages, for this user only. Asks for the person if there are several. */
@Composable
internal fun RoomDirectSection(room: RoomSummary, client: MudrixClient, onError: (String) -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var people by remember { mutableStateOf<List<Member>?>(null) }

    fun run(action: suspend () -> Boolean) {
        scope.launch {
            busy = true
            try {
                if (action()) {
                    CopyToast.show(L10n.format(if (room.isDirect) "timeline.commands.converttoroom.done" else "timeline.commands.converttodm.done"))
                    onDone()
                }
            } catch (e: Exception) {
                onError(L10n.format("room.dm.convert.failed", errorText(e)))
            } finally {
                busy = false
            }
        }
    }

    fun convert() = run {
        if (room.isDirect) {
            client.convertToRoom(room.id)
            return@run true
        }
        val others = client.members(room.id).filter { it.userId != client.userId }
        if (others.size > 1) {
            people = others
            return@run false
        }
        client.convertToDm(room.id, others.firstOrNull()?.userId)
        true
    }

    GroupedSection(footer = tr(if (room.isDirect) "room.dm.convert.toRoomNote" else "room.dm.convert.toDmNote")) {
        ActionRow(
            tr(if (room.isDirect) "room.dm.convert.toRoom" else "room.dm.convert.toDm"),
            if (room.isDirect) "hash-straight" else "chat-circle",
            { convert() },
            enabled = !busy,
        )
    }

    people?.let { list ->
        WizardSheet({ people = null }) {
            SheetPage {
                SheetBar(tr("room.dm.convert.toDm"), leading = { CloseButton { people = null } })
                FormList(Modifier.fillMaxSize()) {
                    lazyGroupedSection("people", L10n.format("room.dm.convert.person"), list, { it.userId }) { member ->
                        PersonRow(member.displayName, member.userId, member.avatarUrl, {
                            people = null
                            run {
                                client.convertToDm(room.id, member.userId)
                                true
                            }
                        }, enabled = !busy)
                    }
                }
            }
        }
    }
}
