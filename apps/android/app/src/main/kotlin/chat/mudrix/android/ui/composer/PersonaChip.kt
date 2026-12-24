package chat.mudrix.android.ui.composer

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import chat.mudrix.android.LocalSession
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.settings.rememberPersonaCatalog
import chat.mudrix.android.ui.theme.nameColor
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.DraftPersona
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.RoomPersona
import chat.mudrix.tokens.WZ
import kotlinx.coroutines.launch

/** Who the next message goes out as (a persona or yourself), and a menu to pick this room's persona */
@Composable
internal fun PersonaChip(client: MudrixClient, roomId: String, text: String) {
    val session = LocalSession.current
    val catalog = rememberPersonaCatalog(client)
    val scope = rememberCoroutineScope()
    var room by remember(roomId) { mutableStateOf<RoomPersona?>(null) }
    var draft by remember(roomId) { mutableStateOf<DraftPersona?>(null) }
    var open by remember { mutableStateOf(false) }
    LaunchedEffect(roomId, catalog) { room = runCatching { client.roomPersona(roomId) }.getOrNull() }
    LaunchedEffect(roomId, text, room, catalog) { draft = runCatching { client.draftPersona(roomId, text) }.getOrNull() }

    val personas = catalog?.personas.orEmpty()
    if (personas.isEmpty()) return
    val persona = draft?.persona
    val yourself = tr("composer.persona.yourself")
    val fallback = personas.firstOrNull { it.id == catalog?.defaultId }?.displayName ?: yourself
    val followLabel = tr("composer.persona.followDefault", fallback)
    fun choose(id: String?) = scope.launch { runCatching { client.setRoomPersona(roomId, id) }.onSuccess { room = it } }

    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable { open = true }
                .padding(horizontal = WZ.Space.space5)
                .padding(top = WZ.Space.space4, bottom = WZ.Space.space1),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            if (persona != null) {
                Avatar(persona.displayName ?: "?", persona.avatarUrl, WZ.SizeAvatar.xs, id = persona.id)
            } else {
                Avatar(session.displayName ?: session.userId ?: "", session.avatarUrl, WZ.SizeAvatar.xs, id = session.userId)
            }
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                val color = nameColor(persona?.id)
                Text(
                    if (persona != null) {
                        sendingAs(tr("composer.persona.sendingAs", persona.displayName ?: persona.id), color)
                    } else {
                        AnnotatedString(tr("composer.persona.sendingAsYourself"))
                    },
                    Modifier.weight(1f, fill = false),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (draft?.triggered == true) {
                    Text(tr("composer.persona.byTrigger"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1)
                }
            }
            PhIcon("caret-up-down", size = WZ.SizeIcon.sm, tint = theme.textMuted, contentDescription = tr("composer.persona.choose"))
        }
        WizardMenu(
            open,
            { open = false },
            listOf(
                MenuItem(followLabel, checked = room?.roomDefault == null) { choose(null) },
                MenuItem(yourself, checked = room?.roomDefault == "", divider = true) { choose("") },
            ) + personas.map { p ->
                MenuItem(p.displayName ?: p.id, checked = room?.roomDefault == p.id) { choose(p.id) }
            },
        )
    }
}

/** "Sending as <name>X</name>" with the name in bold and its colour */
private fun sendingAs(text: String, color: Color) = buildAnnotatedString {
    append(text.substringBefore("<name>"))
    withStyle(SpanStyle(color = color, fontWeight = FontWeight.SemiBold)) {
        append(text.substringAfter("<name>").substringBeforeLast("</name>"))
    }
    append(text.substringAfterLast("</name>", ""))
}
