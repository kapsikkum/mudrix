package chat.mudrix.android.ui.people

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.SpaceModern
import chat.mudrix.android.matrix.canSendState
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ

/**
 * The Channels tab of a Modern space (`R3`): move channels up and down inside a category or into another one, and move
 * categories among their siblings. Moving a channel adds it to the new category before taking it out of the old one, so a
 * failure never loses it. (Restricted rooms are not re-pointed at the new category; that is done from the room's settings.)
 */
@Composable
internal fun SpaceChannelsScreen(spaceId: String, roomList: RoomListModel, onBack: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    val graph = roomList.graph
    val categories = remember(graph, spaceId) { SpaceModern.categories(graph, spaceId) }
    var canManage by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var moving by remember { mutableStateOf<Pair<String, String?>?>(null) }
    LaunchedEffect(spaceId, session.client) { canManage = session.canSendState("m.space.child", spaceId) }

    fun run(work: suspend (MudrixClient) -> Unit) {
        val client = session.client ?: return
        scope.launch {
            try {
                work(client)
                roomList.refreshGraph()
                error = null
            } catch (e: Exception) {
                error = errorText(e)
            }
        }
    }

    fun moveRoom(roomId: String, category: SpaceModern.Category, delta: Int) {
        val ids = category.roomIds.toMutableList()
        val index = ids.indexOf(roomId)
        if (index + delta !in ids.indices) return
        java.util.Collections.swap(ids, index, index + delta)
        val parent = category.spaceId ?: spaceId
        run { client -> client.reorderSpaceChildren(parent, ids, roomId) }
    }

    fun moveCategory(categoryId: String, delta: Int) {
        val (parent, ordered) = SpaceModern.movedCategory(graph, categoryId, delta) ?: return
        run { client -> client.reorderSpaceChildren(parent, ordered, categoryId) }
    }

    fun moveToCategory(roomId: String, from: String, to: String) {
        run { client ->
            client.addToSpace(to, roomId, false)
            client.removeFromSpace(from, roomId)
        }
    }

    SheetPage {
        WizardTopBar(tr("room.settings.channels.title"), onBack = onBack)
        FormList(Modifier.weight(1f)) {
            categories.forEach { category ->
                val categoryId = category.spaceId
                item(key = "category-${categoryId ?: "top"}") {
                    Row(
                        Modifier.fillMaxWidth().padding(start = WZ.Space.space7, end = WZ.Space.space3, top = WZ.Space.space5).heightIn(min = WZ.Space.space11),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            (categoryId?.let { id -> roomList.space(id)?.name } ?: tr("nav.rooms")),
                            Modifier.weight(1f),
                            style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                            color = theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (canManage && categoryId != null) {
                            // Greyed out where there is no category to swap with, so the arrow never does nothing
                            val canMoveUp = remember(graph, categoryId) { SpaceModern.movedCategory(graph, categoryId, -1) != null }
                            val canMoveDown = remember(graph, categoryId) { SpaceModern.movedCategory(graph, categoryId, 1) != null }
                            BarButton("caret-up", tr("room.settings.roles.moveUp"), { moveCategory(categoryId, -1) }, size = WZ.SizeIcon.md, enabled = canMoveUp)
                            BarButton("caret-down", tr("room.settings.roles.moveDown"), { moveCategory(categoryId, 1) }, size = WZ.SizeIcon.md, enabled = canMoveDown)
                        }
                    }
                }
                items(category.roomIds, key = { "channel-${categoryId ?: "top"}-$it" }) { roomId ->
                    val room = roomList.room(roomId)
                    Row(
                        Modifier.fillMaxWidth().padding(start = WZ.Space.space7, end = WZ.Space.space3).heightIn(min = WZ.Space.space11),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                    ) {
                        PhIcon(if (room?.isVoice == true) "speaker-high" else "hash-straight", size = WZ.SizeIcon.sm, tint = theme.textMuted)
                        Text(
                            room?.displayName ?: roomId,
                            Modifier.weight(1f),
                            style = wizardFont(WZ.FontSize.lg),
                            color = if (room != null) theme.textPrimary else theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (canManage) {
                            val index = category.roomIds.indexOf(roomId)
                            BarButton("caret-up", tr("room.settings.roles.moveUp"), { moveRoom(roomId, category, -1) }, size = WZ.SizeIcon.md, enabled = index > 0)
                            BarButton("caret-down", tr("room.settings.roles.moveDown"), { moveRoom(roomId, category, 1) }, size = WZ.SizeIcon.md, enabled = index < category.roomIds.lastIndex)
                            Box {
                                BarButton("dots-three", tr("common.more"), { moving = roomId to categoryId }, size = WZ.SizeIcon.md)
                                WizardMenu(
                                    moving == roomId to categoryId,
                                    { moving = null },
                                    categories.filter { it != category }.map { target ->
                                        MenuItem(
                                            target.spaceId?.let { id -> roomList.space(id)?.name } ?: tr("nav.rooms"),
                                            "arrow-right",
                                        ) { moveToCategory(roomId, categoryId ?: spaceId, target.spaceId ?: spaceId) }
                                    },
                                )
                            }
                        }
                    }
                }
            }
            item { ErrorText(error) }
        }
    }
}
