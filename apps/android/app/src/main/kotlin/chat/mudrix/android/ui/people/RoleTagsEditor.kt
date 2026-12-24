package chat.mudrix.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.ui.graphics.Color
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.ByteArrayOutputStream
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.PacksStore
import chat.mudrix.android.matrix.uploadMedia
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.composer.EmojiGrid
import chat.mudrix.android.ui.space.RoleIconView
import chat.mudrix.android.ui.space.parseHexColor
import chat.mudrix.android.ui.space.tagLabel
import chat.mudrix.android.ui.space.tagName
import chat.mudrix.android.ui.space.watchRoleTags
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.RoleIcon
import chat.mudrix.core.RoleTag
import chat.mudrix.core.RoleTagChange
import chat.mudrix.core.RoleTagCopy
import chat.mudrix.core.RoleTagInput
import chat.mudrix.core.RoomRoles
import chat.mudrix.tokens.WZ

private const val MAX_NAME_LENGTH = 64

private data class TagEdit(val tag: RoleTag?)

private data class ParentSpace(val id: String, val name: String)

private fun copySummary(result: RoleTagCopy): String = listOfNotNull(
    L10n.plural("room.settings.roleTags.copyDone", result.updated.size, result.updated.size),
    result.skipped.size.takeIf { it > 0 }?.let { L10n.plural("room.settings.roleTags.copySkipped", it, it) },
    result.failed.size.takeIf { it > 0 }?.let { L10n.plural("room.settings.roleTags.copyFailed", it, it) },
).joinToString("\n")

private fun RoomRoles.shownTags() = tags.filter { it.level != null || hasCreators }

/** A room without role tags shows the usual roles: the first change writes them too, so they don't disappear */
private fun materialised(tag: RoleTag) = RoleTagChange(tag.level, RoleTagInput(tagLabel(tag), tag.color, tag.icon?.key))

/** The colours offered for a role; any other `#rrggbb` can be typed in */
private val SWATCHES = listOf("#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899")

/** An uploaded icon as PNG, so every client can show it; null when it isn't a picture */
private fun pngData(data: ByteArray): ByteArray? {
    val image = BitmapFactory.decodeByteArray(data, 0, data.size) ?: return null
    return ByteArrayOutputStream().use { out ->
        image.compress(Bitmap.CompressFormat.PNG, 100, out)
        out.toByteArray()
    }
}

@Composable
internal fun RoleTagsSection(roomId: String, isSpace: Boolean) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var roles by remember { mutableStateOf<RoomRoles?>(null) }
    var parentSpaces by remember { mutableStateOf(listOf<ParentSpace>()) }
    var editing by remember { mutableStateOf<TagEdit?>(null) }
    var saving by remember { mutableStateOf(false) }
    var editError by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var confirmCopyToRooms by remember { mutableStateOf(false) }
    var pickSpace by remember { mutableStateOf(false) }
    var copyFrom by remember { mutableStateOf<ParentSpace?>(null) }

    LaunchedEffect(roomId) {
        val client = session.client ?: return@LaunchedEffect
        if (!isSpace) {
            parentSpaces = runCatching { client.roleTagParentSpaces(roomId) }.getOrDefault(emptyList()).map { id ->
                ParentSpace(id, runCatching { client.roomDetails(id) }.getOrNull()?.name ?: id)
            }
        }
        watchRoleTags(client, roomId) { roles = it }
    }

    fun commit(change: RoleTagChange) {
        val loaded = roles ?: return
        val client = session.client ?: return
        val changes = if (loaded.hasEvent) {
            listOf(change)
        } else {
            loaded.shownTags().filter { it.level != change.level }.map { materialised(it) } + change
        }
        scope.launch {
            saving = true
            try {
                client.setRoleTags(roomId, changes)
                roles = runCatching { client.roomRoles(roomId) }.getOrNull() ?: roles
                editError = null
                editing = null
            } catch (e: Exception) {
                editError = L10n.format("room.settings.roleTags.saveFailed", errorText(e))
            } finally {
                saving = false
            }
        }
    }

    fun copyToRooms() {
        val client = session.client ?: return
        scope.launch {
            try {
                notice = copySummary(client.copyRoleTagsToChildren(roomId))
                error = null
            } catch (e: Exception) {
                error = L10n.format("room.settings.roleTags.copyError", errorText(e))
            }
        }
    }

    fun prepareCopyFrom(space: ParentSpace) {
        val client = session.client ?: return
        scope.launch {
            val spaceRoles = runCatching { client.roomRoles(space.id) }.getOrNull()
            if (spaceRoles?.hasEvent == true) copyFrom = space else notice = L10n.format("room.settings.roleTags.copyNothing")
        }
    }

    fun copyFromSpace(space: ParentSpace) {
        val client = session.client ?: return
        scope.launch {
            try {
                notice = copySummary(client.copyRoleTags(space.id, listOf(roomId)))
                error = null
                roles = runCatching { client.roomRoles(roomId) }.getOrNull() ?: roles
            } catch (e: Exception) {
                error = L10n.format("room.settings.roleTags.copyError", errorText(e))
            }
        }
    }

    val loaded = roles
    val footer = listOfNotNull(
        L10n.format("room.settings.roleTags.description"),
        if (loaded != null && !loaded.canEdit) L10n.format("room.settings.roleTags.noPermission") else null,
        notice,
    ).joinToString("\n\n")
    Column {
        GroupedSection(header = tr("room.settings.permissions.groups.roles"), footer = footer) {
            loaded?.shownTags()?.forEachIndexed { index, tag ->
                if (index > 0) RowDivider()
                RoleTagRow(tag, if (loaded.canEdit) ({ editError = null; editing = TagEdit(tag) }) else null)
            }
            if (loaded?.canEdit == true) {
                RowDivider()
                ActionRow(tr("room.settings.roleTags.addRole"), "plus", { editError = null; editing = TagEdit(null) })
                if (isSpace) {
                    RowDivider()
                    ActionRow(tr("room.settings.roleTags.copyToRooms"), "copy", {
                        if (loaded.hasEvent) confirmCopyToRooms = true else notice = L10n.format("room.settings.roleTags.copyNothing")
                    })
                }
                if (!isSpace && parentSpaces.isNotEmpty()) {
                    RowDivider()
                    Box {
                        ActionRow(tr("room.settings.roleTags.copyFromSpace"), "copy", {
                            if (parentSpaces.size == 1) prepareCopyFrom(parentSpaces.first()) else pickSpace = true
                        })
                        PickMenu(pickSpace, { pickSpace = false }, parentSpaces.map { space -> PickItem(space.name) { prepareCopyFrom(space) } })
                    }
                }
            }
        }
        ErrorText(error)
    }

    editing?.let { edit ->
        val taken = loaded?.tags?.mapNotNull { it.level }?.toSet().orEmpty()
        RoleTagSheet(
            roomId,
            edit.tag,
            taken,
            saving,
            editError,
            onSave = { level, input -> commit(RoleTagChange(level, input)) },
            onRemove = { commit(RoleTagChange(edit.tag?.level, null)) },
            onDismiss = { editing = null },
        )
    }
    if (confirmCopyToRooms) {
        ConfirmDialog(
            title = tr("room.settings.roleTags.copyToRoomsConfirm"),
            confirmLabel = tr("room.settings.roleTags.copyToRooms"),
            onConfirm = ::copyToRooms,
            onDismiss = { confirmCopyToRooms = false },
            message = tr("room.settings.roleTags.copyToRoomsHint"),
            destructive = false,
        )
    }
    copyFrom?.let { space ->
        ConfirmDialog(
            title = L10n.format("room.settings.roleTags.copyFromSpaceConfirm", space.name),
            confirmLabel = tr("room.settings.roleTags.copyFromSpace"),
            onConfirm = { copyFromSpace(space) },
            onDismiss = { copyFrom = null },
            message = tr("room.settings.roleTags.copyFromSpaceHint"),
            destructive = false,
        )
    }
}

@Composable
private fun RoleTagRow(tag: RoleTag, onClick: (() -> Unit)?) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = WZ.Space.space11)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Box(Modifier.size(WZ.SizeIcon.md), contentAlignment = Alignment.Center) {
            tag.icon?.let { RoleIconView(it, WZ.FontSize.lg) }
        }
        Text(
            tagLabel(tag),
            Modifier.weight(1f),
            style = wizardFont(WZ.FontSize.lg, FontWeight.Medium),
            color = parseHexColor(tag.color) ?: theme.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            tag.level?.toString() ?: tr("room.settings.roleTags.founderLevel"),
            style = wizardFont(WZ.FontSize.md),
            color = theme.textMuted,
            maxLines = 1,
        )
        ColorDot(parseHexColor(tag.color), WZ.SizeIcon.sm)
    }
}

@Composable
private fun ColorDot(color: Color?, size: Dp, selected: Boolean = false) {
    Box(
        Modifier
            .size(size)
            .clip(CircleShape)
            .then(if (color != null) Modifier.background(color) else Modifier)
            .border(if (selected) 2.5.dp else 1.dp, if (selected) theme.accent else theme.border, CircleShape),
    )
}

@Composable
private fun RoleTagSheet(
    roomId: String,
    tag: RoleTag?,
    takenLevels: Set<Long>,
    saving: Boolean,
    error: String?,
    onSave: (Long?, RoleTagInput) -> Unit,
    onRemove: () -> Unit,
    onDismiss: () -> Unit,
) {
    val session = LocalSession.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val isNew = tag == null
    var name by remember { mutableStateOf(tag?.let { tagName(it.name, it.defaultRole) }.orEmpty()) }
    var levelText by remember { mutableStateOf("") }
    var color by remember { mutableStateOf(tag?.color) }
    var icon by remember { mutableStateOf(tag?.icon?.key) }
    var nameError by remember { mutableStateOf<String?>(null) }
    var levelError by remember { mutableStateOf<String?>(null) }
    var uploadError by remember { mutableStateOf<String?>(null) }
    var uploading by remember { mutableStateOf(false) }
    var showEmoji by remember { mutableStateOf(false) }
    var confirmRemove by remember { mutableStateOf(false) }
    val packs = remember { PacksStore() }
    LaunchedEffect(roomId) { packs.load(session, roomId) }

    val pickImage = rememberImagePicker { uri ->
        scope.launch {
            uploading = true
            try {
                val data = readBytes(context, uri) ?: return@launch
                val isGif = data.size >= 3 && data[0] == 0x47.toByte() && data[1] == 0x49.toByte() && data[2] == 0x46.toByte()
                val payload = if (isGif) data else withContext(Dispatchers.Default) { pngData(data) } ?: data
                icon = session.uploadMedia(payload, if (isGif) "image/gif" else "image/png")
                uploadError = null
            } catch (e: Exception) {
                uploadError = errorText(e)
            } finally {
                uploading = false
            }
        }
    }

    fun save() {
        val trimmed = name.trim()
        val level = if (isNew) levelText.trim().toLongOrNull() else tag?.level
        nameError = if (trimmed.isEmpty()) L10n.format("room.settings.roleTags.nameRequired") else null
        levelError = when {
            !isNew -> null
            level == null -> L10n.format("room.settings.roleTags.levelInvalid")
            level in takenLevels -> L10n.format("room.settings.roleTags.levelTaken")
            else -> null
        }
        if (nameError != null || levelError != null) return
        onSave(level, RoleTagInput(trimmed, color, icon))
    }

    WizardSheet(onDismiss) {
        SheetPage {
            SheetBar(
                tr(if (isNew) "room.settings.roleTags.newRole" else "room.settings.roleTags.editRole"),
                leading = { BarTextButton(tr("common.cancel"), onDismiss) },
                trailing = { BarTextButton(tr("common.save"), ::save, enabled = !saving && !uploading, bold = true) },
            )
            FormList(Modifier.weight(1f)) {
                item {
                    GroupedSection(header = tr("room.settings.roleTags.name")) {
                        FormField(name, { name = it.take(MAX_NAME_LENGTH) }, tr("room.settings.roleTags.name"))
                    }
                    ErrorText(nameError)
                }
                item {
                    GroupedSection(header = tr("room.settings.roleTags.level")) {
                        if (isNew) {
                            FormField(
                                levelText,
                                { text -> levelText = text.filterIndexed { index, char -> char.isDigit() || (index == 0 && char == '-') } },
                                "0",
                                plain = true,
                                keyboardType = KeyboardType.Number,
                            )
                        } else {
                            GroupedRow(tag?.level?.toString() ?: tr("room.settings.roleTags.founderLevel"), titleColor = theme.textMuted)
                        }
                    }
                    ErrorText(levelError)
                }
                item {
                    GroupedSection(header = tr("room.settings.roleTags.color")) {
                        RoleColorPicker(color) { color = it }
                    }
                }
                item {
                    GroupedSection(header = tr("room.settings.roleTags.icon")) {
                        val shown = icon
                        GroupedRow("") {
                            if (shown != null) {
                                RoleIconView(RoleIcon(shown, shown.startsWith("mxc://")), WZ.FontSize.xxl)
                            } else {
                                PhIcon("smiley", size = WZ.SizeIcon.lg, tint = theme.textMuted)
                            }
                        }
                        RowDivider()
                        ActionRow(tr("room.settings.roleTags.chooseEmoji"), "smiley", { showEmoji = true })
                        RowDivider()
                        ActionRow(tr("room.settings.roleTags.uploadImage"), "image", pickImage, enabled = !uploading)
                        if (shown != null) {
                            RowDivider()
                            ActionRow(tr("room.settings.roleTags.removeIcon"), "x", { icon = null })
                        }
                    }
                    ErrorText(uploadError)
                }
                if (!isNew) {
                    item {
                        GroupedSection {
                            ActionRow(tr("room.settings.roleTags.removeRole"), "trash", { confirmRemove = true }, theme.danger, enabled = !saving)
                        }
                    }
                }
                item { ErrorText(error) }
            }
        }
    }

    if (showEmoji) {
        WizardSheet({ showEmoji = false }) {
            Column(Modifier.fillMaxWidth().fillMaxHeight(0.9f).background(theme.bgSecondary)) {
                EmojiGrid(packs.packs) { emoji, image ->
                    icon = image?.url ?: emoji
                    showEmoji = false
                }
            }
        }
    }
    if (confirmRemove) {
        ConfirmDialog(
            title = L10n.format("room.settings.roleTags.removeConfirm", name.ifBlank { tag?.let(::tagLabel).orEmpty() }),
            confirmLabel = tr("room.settings.roleTags.removeRole"),
            onConfirm = onRemove,
            onDismiss = { confirmRemove = false },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RoleColorPicker(selected: String?, onPick: (String?) -> Unit) {
    val swatches = SWATCHES
    var hexText by remember { mutableStateOf(selected.orEmpty()) }
    LaunchedEffect(selected) { if (!hexText.equals(selected, ignoreCase = true)) hexText = selected.orEmpty() }
    Column(Modifier.fillMaxWidth()) {
        FlowRow(
            Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        ) {
            swatches.forEach { hex ->
                val on = hex.equals(selected, ignoreCase = true)
                Box(
                    Modifier
                        .clip(CircleShape)
                        .clickable { onPick(hex) }
                        .semantics {
                            contentDescription = hex
                            this.selected = on
                        },
                ) {
                    ColorDot(parseHexColor(hex), WZ.Space.space9, on)
                }
            }
        }
        RowDivider()
        Row(verticalAlignment = Alignment.CenterVertically) {
            Spacer(Modifier.size(WZ.Space.space5))
            ColorDot(parseHexColor(selected), WZ.SizeIcon.md)
            FormField(
                hexText,
                { text ->
                    val cleaned = ("#" + text.removePrefix("#").filter { it.isLetterOrDigit() }.take(6)).lowercase()
                    hexText = if (text.isEmpty()) "" else cleaned
                    parseHexColor(cleaned)?.let { onPick(cleaned) }
                },
                "#rrggbb",
                Modifier.weight(1f),
                plain = true,
            )
        }
        RowDivider()
        GroupedRow(
            tr("room.settings.roleTags.noColor"),
            onClick = {
                hexText = ""
                onPick(null)
            },
        ) {
            if (selected == null) PhIcon("check", PhWeight.bold, tint = theme.control)
        }
    }
}
