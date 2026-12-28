package chat.mudrix.android.ui.people

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.RoomListStyle
import chat.mudrix.android.matrix.createRoom
import chat.mudrix.android.matrix.createStarterRooms
import chat.mudrix.android.matrix.foundersRoomVersion
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.RadioMark
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.home.LocalNavigator
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.tr
import chat.mudrix.core.UserResult
import chat.mudrix.tokens.WZ
import kotlinx.coroutines.launch

private enum class RoomAccess(
    val label: String,
    val icon: String,
    val hint: String,
    val spaceLabel: String? = null,
    val spaceHint: String? = null,
) {
    SpaceMembers("room.create.accessStandard", "users", "room.create.accessStandardNote"),
    Invite("room.create.accessInvite", "lock", "room.create.accessInviteNote", spaceLabel = "space.create.accessInvite"),
    Public(
        "room.create.accessPublic",
        "globe-simple",
        "room.create.accessPublicNote",
        spaceLabel = "space.create.public",
        spaceHint = "space.create.accessPublicNote",
    ),
}

/** A new text or voice room, optionally inside a space; or, with `onSpaceCreated`, a new space */
@Composable
fun CreateRoomSheet(
    spaceId: String?,
    onDismiss: () -> Unit,
    onSpaceCreated: ((String) -> Unit)? = null,
    onBack: (() -> Unit)? = null,
) {
    val isSpace = onSpaceCreated != null
    val session = LocalSession.current
    val navigator = LocalNavigator.current
    val closeParents = LocalCloseParents.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var topic by remember { mutableStateOf("") }
    var isVoice by remember { mutableStateOf(false) }
    var access by remember { mutableStateOf(if (spaceId == null) RoomAccess.Invite else RoomAccess.SpaceMembers) }
    var encrypted by remember { mutableStateOf(true) }
    var federate by remember { mutableStateOf(true) }
    var starterRooms by remember { mutableStateOf(true) }
    var listStyle by remember { mutableStateOf(RoomListStyle.matrix) }
    var alias by remember { mutableStateOf("") }
    var foundersVersion by remember { mutableStateOf<String?>(null) }
    var founders by remember { mutableStateOf(listOf<UserResult>()) }
    var pickingFounders by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val server = (session.userId ?: "").split(":", limit = 2).last()
    val options = if (spaceId == null) listOf(RoomAccess.Invite, RoomAccess.Public) else RoomAccess.entries
    val isPublic = access == RoomAccess.Public

    LaunchedEffect(Unit) { foundersVersion = session.foundersRoomVersion() }

    fun create() {
        scope.launch {
            busy = true
            try {
                val roomId = session.createRoom(
                    name.trim(),
                    topic.ifEmpty { null },
                    isPublic,
                    encrypted,
                    isVoice,
                    alias.ifEmpty { null },
                    spaceId,
                    federate = federate,
                    spaceMembers = access == RoomAccess.SpaceMembers,
                    founders = founders.map { it.userId },
                    roomVersion = foundersVersion,
                    isSpace = isSpace,
                    listStyle = listStyle,
                )
                if (isSpace && starterRooms) {
                    try {
                        session.createStarterRooms(roomId, L10n.format("space.create.starterChat"), L10n.format("space.create.starterVoice"), federate)
                    } catch (e: Exception) {
                        CopyToast.show(L10n.format("room.create.failed", errorText(e)), CopyToast.Kind.error)
                    }
                }
                onDismiss()
                if (onSpaceCreated != null) {
                    onSpaceCreated(roomId)
                } else {
                    closeParents()
                    navigator.openRoom(roomId)
                }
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
                tr(if (isSpace) "space.create.title" else if (spaceId == null) "nav.newRoom" else "space.newRoom"),
                leading = { if (onBack != null) BarButton("arrow-left", tr("common.back"), onBack, tint = theme.textPrimary) else CloseButton(onDismiss) },
                trailing = {
                    if (busy) {
                        Box(Modifier.padding(horizontal = WZ.Space.space6)) { Spinner(size = WZ.SizeIcon.md) }
                    } else {
                        BarTextButton(tr("common.create"), ::create, enabled = name.isNotBlank(), bold = true)
                    }
                },
            )
            // The sheet's own bottom edge sits behind the navigation bar, so the last section
            // (the toggles, and the founders section with its footer once that loads) was cut
            // off at first sight; clear the bar in the initial viewport, not only at scroll-end
            // where the list's trailing spacer puts it (#413)
            FormList(Modifier.weight(1f).navigationBarsPadding()) {
                item {
                    GroupedSection {
                        FormField(name, { name = it }, tr("common.name"))
                        RowDivider()
                        FormField(topic, { topic = it }, tr("room.create.topicOptional"), maxLines = 3)
                    }
                }
                if (!isSpace) item {
                    GroupedSection(header = tr("room.create.type")) {
                        GroupedRow(tr("room.create.typeChat"), icon = "hash-straight", subtitle = tr("room.create.typeChatNote"), onClick = { isVoice = false }) {
                            SelectedCheck(!isVoice)
                        }
                        RowDivider()
                        GroupedRow(tr("room.create.typeVoice"), icon = "speaker-high", subtitle = tr("room.create.typeVoiceNote"), onClick = { isVoice = true }) {
                            SelectedCheck(isVoice)
                        }
                    }
                }
                item {
                    GroupedSection(header = tr(if (isSpace) "space.create.access" else "room.create.access")) {
                        options.forEachIndexed { index, option ->
                            if (index > 0) RowDivider()
                            val label = if (isSpace) option.spaceLabel ?: option.label else option.label
                            val hint = if (isSpace) option.spaceHint ?: option.hint else option.hint
                            GroupedRow(tr(label), icon = option.icon, subtitle = tr(hint), onClick = {
                                access = option
                                encrypted = option != RoomAccess.Public
                            }) {
                                SelectedCheck(option == access)
                            }
                        }
                    }
                }
                if (isPublic) {
                    item {
                        GroupedSection(header = tr(if (isSpace) "space.create.roomAddress" else "room.create.roomAddress")) {
                            FormField(alias, { alias = it }, tr("room.create.addressPlaceholder"), plain = true, prefix = "#", suffix = ":$server")
                        }
                    }
                }
                item {
                    GroupedSection {
                        if (!isPublic && !isSpace) {
                            ToggleRow(tr("room.create.e2ee"), encrypted, { encrypted = it }, subtitle = tr("room.create.e2eeNote"))
                            RowDivider()
                        }
                        if (isSpace) {
                            ToggleRow(tr("space.create.starterRooms"), starterRooms, { starterRooms = it }, subtitle = tr("space.create.starterRoomsNote"))
                            RowDivider()
                        }
                        ToggleRow(tr("room.create.federation"), federate, { federate = it }, subtitle = tr("room.create.federationNote"))
                    }
                }
                if (isSpace && spaceId == null) {
                    item {
                        GroupedSection(
                            header = tr("settings.appearance.roomListStyle"),
                            footer = tr("settings.appearance.roomListStyleNote") +
                                if (listStyle == RoomListStyle.modern) "\n\n" + tr("room.settings.general.autoJoinNote") else "",
                        ) {
                            GroupedRow(tr("settings.appearance.roomListStyleMatrix"), icon = "list-bullets", onClick = { listStyle = RoomListStyle.matrix }) {
                                SelectedCheck(listStyle == RoomListStyle.matrix)
                            }
                            RowDivider()
                            GroupedRow(tr("settings.appearance.roomListStyleModern"), icon = "hash-straight", onClick = { listStyle = RoomListStyle.modern }) {
                                SelectedCheck(listStyle == RoomListStyle.modern)
                            }
                        }
                    }
                }
                if (foundersVersion != null) {
                    item {
                        GroupedSection(header = tr("room.create.founders"), footer = tr("room.create.foundersNote")) {
                            PersonRow(session.displayName, session.userId ?: "", session.avatarUrl, null)
                            founders.forEach { founder ->
                                RowDivider()
                                PersonRow(founder.displayName, founder.userId, founder.avatarUrl, null) {
                                    BarButton(
                                        "x",
                                        tr("common.remove"),
                                        { founders = founders.filter { it.userId != founder.userId } },
                                        tint = theme.textMuted,
                                        size = WZ.SizeIcon.sm,
                                    )
                                }
                            }
                            RowDivider()
                            GroupedRow(tr("common.add"), icon = "user-plus", iconTint = theme.control, onClick = { pickingFounders = true })
                        }
                    }
                }
                item { ErrorText(error) }
            }
        }
    }

    if (pickingFounders) {
        UserPickerSheet(
            UserPickerMode.Select,
            { pickingFounders = false },
            title = tr("room.create.founders"),
            exclude = founders.map { it.userId }.toSet() + listOfNotNull(session.userId),
            onSelect = { picked -> founders = founders + picked.filter { new -> founders.none { it.userId == new.userId } } },
        )
    }
}

@Composable
private fun SelectedCheck(selected: Boolean) = RadioMark(selected)
