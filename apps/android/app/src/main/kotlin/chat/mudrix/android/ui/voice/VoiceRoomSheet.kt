package chat.mudrix.android.ui.voice

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.CallManager
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.people.RoomInfoSheet
import chat.mudrix.android.ui.people.UserPickerMode
import chat.mudrix.android.ui.people.UserPickerSheet
import chat.mudrix.android.ui.room.RoomTitle
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ
import kotlin.math.roundToInt
import chat.mudrix.android.ui.WithToasts

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VoiceRoomSheet(roomId: String, onDismiss: () -> Unit, onOpenCall: () -> Unit, onOpenChat: () -> Unit) {
    val calls = CallManager.shared
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val room = session.roomList?.room(roomId) ?: return
    var showInfo by remember { mutableStateOf(false) }
    var showInvite by remember { mutableStateOf(false) }
    var confirmSwitch by remember { mutableStateOf(false) }
    var joining by remember { mutableStateOf(false) }
    val inThisCall = calls.isInCall(roomId)
    // Also a join started elsewhere (Active now) before the sheet opened: show its call once it connects
    LaunchedEffect(inThisCall) {
        if (inThisCall) {
            onDismiss()
            onOpenCall()
        }
    }
    LaunchedEffect(calls.state) {
        if (calls.state is CallManager.State.Failed) joining = false
    }
    val settingsHint = tr("timeline.showsRoomSettingsMembers")
    val tall = remember { room.callParticipants.isNotEmpty() }
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = !tall)
    var hidden by remember { mutableIntStateOf(0) }
    val hiddenDp = with(LocalDensity.current) { hidden.toDp() }
    val navBar = WindowInsets.navigationBars.getBottom(LocalDensity.current)

    fun join() {
        joining = true
        calls.launchJoin(room, session)
    }

    fun openChat() {
        onDismiss()
        onOpenChat()
    }

    ModalBottomSheet(onDismiss, sheetState = state, containerColor = theme.bgSecondary, contentColor = theme.textPrimary) {
        WithToasts {
            Column(
                Modifier
                    .fillMaxWidth()
                    .then(if (tall) Modifier.fillMaxHeight() else Modifier)
                    .onGloballyPositioned { coordinates ->
                        if (!tall) return@onGloballyPositioned
                        val root = coordinates.findRootCoordinates()
                        val bottom = root.localBoundingBoxOf(coordinates, clipBounds = false).bottom
                        hidden = (bottom - root.size.height + navBar).roundToInt().coerceAtLeast(0)
                    },
            ) {
                SheetTopBar(
                    "",
                    leading = { BarButton("x", tr("common.close"), onDismiss, tint = theme.textPrimary) },
                    trailing = { BarButton("user-plus", tr("common.invite"), { showInvite = true }, tint = theme.textPrimary) },
                    titleContent = {
                        Column(
                            Modifier
                                .clickable { showInfo = true }
                                .semantics { contentDescription = "${room.displayName}. $settingsHint" },
                        ) { RoomTitle(room) }
                    },
                    color = theme.bgSecondary,
                )
                Column(
                    Modifier
                        .weight(1f, fill = tall)
                        .fillMaxWidth()
                        .padding(bottom = hiddenDp)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space6),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                ) {
                    if (room.callParticipants.isEmpty()) {
                        Text(tr("call.empty"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted, textAlign = TextAlign.Center)
                    } else {
                        Text(
                            tr("call.inVoice", room.callParticipants.size),
                            Modifier.fillMaxWidth(),
                            style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                            color = theme.textMuted,
                        )
                        Column(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(WZ.Radius.xl))
                                .background(theme.fill)
                                .padding(vertical = WZ.Space.space2),
                        ) {
                            room.callParticipants.forEach { userId -> ParticipantRow(room.id, userId) }
                        }
                    }
                    val failed = calls.state as? CallManager.State.Failed
                    if (failed != null && (failed.roomId == room.id || failed.roomId == null)) {
                        Text(failed.message, style = wizardFont(WZ.FontSize.sm), color = theme.error, textAlign = TextAlign.Center)
                        if (failed.offerCallServer) CallServerButton()
                    }
                }
                Row(
                    Modifier
                        .offset { IntOffset(0, -hidden) }
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .padding(horizontal = WZ.Space.space6)
                        .padding(top = WZ.Space.space3, bottom = WZ.Space.space6),
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (!prefs.pushToTalk) {
                        RoundIconButton(
                            if (calls.micMuted) "microphone-slash" else "microphone",
                            tr(if (calls.micMuted) "call.unmute" else "call.mute"),
                            background = if (calls.micMuted) theme.danger else theme.fill,
                            tint = if (calls.micMuted) theme.textOnAccent else theme.control,
                            onClick = { calls.toggleMic() },
                            active = calls.micMuted,
                        )
                    }
                    LabelButton(
                        tr(if (room.inCallElsewhere) "call.joinHere" else "call.joinVoice"),
                        "speaker-high",
                        { if (joining) Unit else if (calls.isInCall) confirmSwitch = true else join() },
                        Modifier.weight(1f),
                    )
                    RoundIconButton("chat-text", tr("room.openChat"), background = theme.fill, tint = theme.control, onClick = ::openChat)
                }
            }
        }
    }

    if (confirmSwitch) SwitchCallDialog({ join() }) { confirmSwitch = false }
    if (showInvite) UserPickerSheet(UserPickerMode.Invite, { showInvite = false }, room.id)
    val client = session.client
    if (showInfo && client != null) {
        RoomInfoSheet(room, client, onDismiss = { showInfo = false }) { eventId ->
            showInfo = false
            MessageNotifier.shared.eventToFocus = eventId?.let { room.id to it }
            openChat()
        }
    }
}
