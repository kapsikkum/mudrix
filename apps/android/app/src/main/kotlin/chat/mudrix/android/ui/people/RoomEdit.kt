package chat.mudrix.android.ui.people

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.room.MentionColors
import chat.mudrix.android.ui.room.RichBlocks
import chat.mudrix.android.ui.room.RichStyle
import chat.mudrix.android.ui.settings.EditBadge
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.HistoryReaders
import chat.mudrix.core.RichBlock
import chat.mudrix.tokens.WZ

/** Edits a room's or space's name, topic (Markdown) and picture; nothing is saved until Save */
@Composable
internal fun RoomEditScreen(
    roomId: String,
    displayName: String,
    avatarUrl: String?,
    originalName: String,
    originalTopic: String,
    canEditName: Boolean,
    canEditTopic: Boolean,
    canEditAvatar: Boolean,
    onSaved: () -> Unit,
    pop: () -> Unit,
    cornerRadius: Dp? = null,
    resetAvatarConfirm: String? = null,
    // False when the shown picture is not the room's own (a DM showing its partner's)
    hasOwnAvatar: Boolean = avatarUrl != null,
    // Without a picture: a DM follows the avatar placeholder setting, rooms and spaces show a letter
    initial: Boolean = true,
    avatarId: String = roomId,
) {
    val context = LocalContext.current
    val client = LocalSession.current.client
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(originalName) }
    var topic by remember { mutableStateOf(originalTopic) }
    var newAvatar by remember { mutableStateOf<Pair<ByteArray, Bitmap>?>(null) }
    var removeAvatar by remember { mutableStateOf(false) }
    var confirmResetAvatar by remember { mutableStateOf(false) }
    var avatarMenu by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var previewTopic by remember { mutableStateOf(false) }
    var topicPreview by remember { mutableStateOf(emptyList<RichBlock>()) }
    val hasChanges = name != originalName || topic != originalTopic || newAvatar != null || removeAvatar

    val pickAvatar = rememberImagePicker { uri ->
        scope.launch {
            val jpeg = avatarJpeg(context, uri) ?: return@launch
            val preview = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size) ?: return@launch
            newAvatar = jpeg to preview
            removeAvatar = false
        }
    }

    fun save() {
        val client = client ?: return
        scope.launch {
            saving = true
            try {
                if (name != originalName) client.setRoomName(roomId, name)
                if (topic != originalTopic) client.setRoomTopicMarkdown(roomId, topic)
                newAvatar?.let { (jpeg, _) -> client.setRoomAvatar(roomId, jpeg, "image/jpeg") }
                    ?: run { if (removeAvatar) client.removeRoomAvatar(roomId) }
                delay(500)
                onSaved()
                pop()
            } catch (e: Exception) {
                error = errorText(e)
            } finally {
                saving = false
            }
        }
    }

    LaunchedEffect(previewTopic, topic) {
        if (previewTopic) topicPreview = runCatching { client?.topicPreview(topic) }.getOrNull().orEmpty()
    }

    BackHandler(onBack = pop)

    SheetPage {
        SheetBar(
            tr("common.edit"),
            leading = { BarButton("x", tr("common.cancel"), pop, tint = theme.textPrimary) },
            trailing = {
                if (saving) {
                    Spinner(color = theme.textMuted)
                } else {
                    BarTextButton(tr("common.save"), ::save, enabled = hasChanges, bold = true)
                }
            },
        )
        FormList(Modifier.weight(1f)) {
            item {
                Column(
                    Modifier.fillMaxWidth().padding(top = WZ.Space.space6, start = WZ.Space.space6, end = WZ.Space.space6),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    val preview = newAvatar?.second
                    val shown = if (preview != null || removeAvatar) null else avatarUrl
                    if (canEditAvatar) {
                        val label = tr("room.info.changePicture")
                        val hasSaved = hasOwnAvatar && !removeAvatar
                        Box {
                            Box(
                                Modifier
                                    .clip(if (cornerRadius == null) CircleShape else RoundedCornerShape(cornerRadius))
                                    .clickable(enabled = !saving) { avatarMenu = true }
                                    .semantics { contentDescription = label },
                            ) {
                                Avatar(displayName, shown, WZ.SizeAvatar.xl, cornerRadius, fallback = preview, initial = initial, id = avatarId)
                            }
                            EditBadge(Modifier.align(Alignment.TopEnd))
                            WizardMenu(
                                avatarMenu,
                                { avatarMenu = false },
                                listOfNotNull(
                                    MenuItem(tr("settings.profile.changeAvatar"), "image", onClick = pickAvatar),
                                    if (preview != null || hasSaved) {
                                        MenuItem(
                                            tr(if (resetAvatarConfirm != null) "room.settings.general.resetAvatar" else "common.removeAvatar"),
                                            "trash",
                                            destructive = true,
                                        ) { if (hasSaved) confirmResetAvatar = true else newAvatar = null }
                                    } else {
                                        null
                                    },
                                ),
                            )
                        }
                    } else {
                        Avatar(displayName, shown, WZ.SizeAvatar.xl, cornerRadius, initial = initial, id = avatarId)
                    }
                }
            }
            if (canEditName) {
                item {
                    GroupedSection(header = tr("common.name")) {
                        FormField(name, { name = it }, tr("common.name"))
                    }
                }
            }
            if (canEditTopic) {
                item {
                    GroupedSection(header = tr("room.topic")) {
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3),
                            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                        ) {
                            TopicModeChip(tr("common.edit"), !previewTopic) { previewTopic = false }
                            TopicModeChip(tr("room.topicPreview"), previewTopic) { previewTopic = true }
                        }
                        RowDivider()
                        if (previewTopic) {
                            Box(Modifier.fillMaxWidth().padding(WZ.Space.space5)) {
                                if (topic.isBlank()) {
                                    Text(tr("room.topicPlaceholder"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
                                } else {
                                    RichBlocks(topicPreview, topicRichStyle())
                                }
                            }
                        } else {
                            FormField(topic, { topic = it }, tr("room.topicPlaceholder"), maxLines = 6)
                        }
                    }
                }
            }
            item { ErrorText(error) }
        }
    }

    if (confirmResetAvatar) {
        ConfirmDialog(
            title = resetAvatarConfirm ?: tr("common.removeAvatar"),
            confirmLabel = tr(if (resetAvatarConfirm != null) "room.settings.general.resetAvatar" else "common.removeAvatar"),
            onConfirm = {
                removeAvatar = true
                newAvatar = null
            },
            onDismiss = { confirmResetAvatar = false },
            message = if (resetAvatarConfirm != null) null else tr("common.removeAvatarConfirm"),
        )
    }
}

/** One half of the topic's Edit / Preview switch */
@Composable
private fun TopicModeChip(label: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        label,
        Modifier
            .clip(RoundedCornerShape(WZ.Radius.pill))
            .background(if (selected) theme.accent else theme.fill)
            .clickable(role = Role.Tab, onClick = onClick)
            .padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space2),
        style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
        color = if (selected) theme.textOnAccent else theme.textPrimary,
    )
}

@Composable
private fun topicRichStyle(align: TextAlign = TextAlign.Start) = RichStyle(
    text = wizardFont(WZ.FontSize.md).copy(textAlign = align),
    color = theme.textPrimary,
    linkColor = theme.linkColor,
    mentionColors = MentionColors(theme.mention, theme.accent),
    mentions = emptyList(),
    revealSpoilers = true,
    prettifyLinks = false,
    scale = 1f,
    onMention = null,
    codeBackground = theme.fill,
    cover = theme.textMuted,
)

/** Short room-info pill text, with the full web explanation kept as accessibility detail */
internal data class RoomHistoryChip(val labelKey: String, val detailKey: String, val icon: String)

internal fun roomHistoryChip(readers: HistoryReaders): RoomHistoryChip = when (readers) {
    HistoryReaders.newMembers -> RoomHistoryChip(
        labelKey = "room.header.historyNewMembersShort",
        detailKey = "room.header.historyNewMembers",
        icon = "clock-counter-clockwise",
    )
    HistoryReaders.anyone -> RoomHistoryChip(
        labelKey = "room.header.historyAnyoneShort",
        detailKey = "room.header.historyAnyone",
        icon = "eye",
    )
    HistoryReaders.members -> RoomHistoryChip(
        labelKey = "room.header.historyMembersShort",
        detailKey = "room.header.historyMembers",
        icon = "eye-slash",
    )
}

/** The read-only header of room info and space settings: picture, name, address and formatted topic */
@Composable
internal fun RoomInfoHeader(
    avatar: @Composable () -> Unit,
    name: String,
    alias: String?,
    topic: List<RichBlock>,
    encrypted: Boolean? = null,
    historyReaders: HistoryReaders? = null,
) {
    Column(
        Modifier.fillMaxWidth().padding(top = WZ.Space.space6, start = WZ.Space.space6, end = WZ.Space.space6),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space1),
    ) {
        Box(Modifier.padding(bottom = WZ.Space.space3)) { avatar() }
        Text(name, style = wizardFont(WZ.FontSize.xxl, FontWeight.Bold), color = theme.textPrimary, textAlign = TextAlign.Center)
        alias?.let { Text(it, style = wizardFont(WZ.FontSize.md), color = theme.textMuted) }
        if (historyReaders != null) {
            RoomInfoStatusChips(encrypted == true, historyReaders)
        }
        if (topic.isNotEmpty()) {
            Box(Modifier.padding(top = WZ.Space.space2)) {
                RichBlocks(topic, topicRichStyle(TextAlign.Center), Alignment.CenterHorizontally)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RoomInfoStatusChips(encrypted: Boolean, historyReaders: HistoryReaders) {
    FlowRow(
        Modifier.padding(vertical = WZ.Space.space3),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
    ) {
        StatusChip(tr(if (encrypted) "encryption.encrypted" else "encryption.notEncrypted"), if (encrypted) "lock" else "lock-open")
        val history = roomHistoryChip(historyReaders)
        StatusChip(tr(history.labelKey), history.icon, tr(history.detailKey))
    }
}

@Composable
private fun StatusChip(text: String, icon: String, detail: String? = null) {
    val description = if (detail == null) text else "$text. $detail"
    Row(
        Modifier
            .clearAndSetSemantics { contentDescription = description }
            .background(theme.fill, CircleShape)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
    ) {
        PhIcon(icon, size = WZ.SizeIcon.xs, tint = theme.textSecondary)
        Text(text, style = wizardFont(WZ.FontSize.sm, FontWeight.Medium), color = theme.textSecondary)
    }
}
