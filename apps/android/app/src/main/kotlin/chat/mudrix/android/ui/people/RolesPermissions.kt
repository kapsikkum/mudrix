package chat.mudrix.android.ui.people

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import chat.mudrix.android.LocalSession
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.space.levelName
import chat.mudrix.android.ui.space.named
import chat.mudrix.android.ui.space.rememberRoleTags
import chat.mudrix.android.ui.space.roleLabel
import chat.mudrix.android.ui.space.roleOf
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.Member
import chat.mudrix.tokens.WZ

/** Where a permission lives in `m.room.power_levels`: a top-level number, an event type or a notification key */
private enum class RowKind { Scalar, State, Message, Nested }

/** Which kinds of room show a row */
private enum class RowPlace { Both, Room, Space }

/**
 * One permission, as the web's `permissionMatrix.ts` describes it: the level it has now ([effective]), the level it
 * falls back to when it is not set ([inherited]) and the power levels with it changed ([updating]).
 */
private class PermissionRow(
    val id: String,
    val key: String,
    val kind: RowKind,
    val scope: RowPlace = RowPlace.Both,
) {
    /** The spec's level when nothing is set at all */
    private val specDefault: Long
        get() = when (kind) {
            RowKind.State, RowKind.Nested -> 50
            RowKind.Message -> 0
            RowKind.Scalar -> SCALAR_DEFAULTS[key] ?: 0
        }

    private fun inherited(levels: JsonObject): Long = when (kind) {
        RowKind.State -> levels["state_default"]?.number?.toLong() ?: specDefault
        RowKind.Message -> levels["events_default"]?.number?.toLong() ?: specDefault
        else -> specDefault
    }

    fun effective(levels: JsonObject): Long = when (kind) {
        RowKind.State, RowKind.Message -> (levels["events"] as? JsonObject)?.get(key)?.number?.toLong() ?: inherited(levels)
        RowKind.Nested -> (levels["notifications"] as? JsonObject)?.get(key)?.number?.toLong() ?: specDefault
        RowKind.Scalar -> levels[key]?.number?.toLong() ?: specDefault
    }

    /** The power levels with this row at [value]; an event set back to what it inherits is removed, not pinned */
    fun updating(levels: JsonObject, value: Long): JsonObject {
        val next = levels.toMutableMap<String, JsonElement>()
        val inherited = inherited(levels)
        fun nested(name: String) {
            val map = (levels[name] as? JsonObject)?.toMutableMap() ?: mutableMapOf()
            if (value == inherited) map.remove(key) else map[key] = JsonPrimitive(value)
            if (map.isEmpty()) next.remove(name) else next[name] = JsonObject(map)
        }
        when (kind) {
            RowKind.State, RowKind.Message -> nested("events")
            RowKind.Nested -> nested("notifications")
            RowKind.Scalar -> next[key] = JsonPrimitive(value)
        }
        return JsonObject(next)
    }

    companion object {
        private val SCALAR_DEFAULTS = mapOf("kick" to 50L, "ban" to 50L, "redact" to 50L, "state_default" to 50L)
    }
}

private val defaultRoleRow = PermissionRow("users_default", "users_default", RowKind.Scalar)

/** The groups and rows of the web's permission matrix, in its order */
private val permissionGroups: List<Pair<String, List<PermissionRow>>> = listOf(
    "messages" to listOf(
        PermissionRow("send_message", "m.room.message", RowKind.Message, RowPlace.Room),
        PermissionRow("send_sticker", "m.sticker", RowKind.Message, RowPlace.Room),
        PermissionRow("send_reaction", "m.reaction", RowKind.Message, RowPlace.Room),
        PermissionRow("pin_events", "m.room.pinned", RowKind.State, RowPlace.Room),
        PermissionRow("notify_everyone", "room", RowKind.Nested, RowPlace.Room),
        PermissionRow("other_message_events", "events_default", RowKind.Scalar, RowPlace.Room),
    ),
    "calls" to listOf(PermissionRow("start_join_call", "org.matrix.msc3401.call.member", RowKind.State, RowPlace.Room)),
    "moderation" to listOf(
        PermissionRow("invite", "invite", RowKind.Scalar),
        PermissionRow("kick", "kick", RowKind.Scalar),
        PermissionRow("ban", "ban", RowKind.Scalar),
        PermissionRow("redact_others", "redact", RowKind.Scalar, RowPlace.Room),
        PermissionRow("redact_self", "m.room.redaction", RowKind.Message, RowPlace.Room),
    ),
    "profile" to listOf(
        PermissionRow("change_avatar", "m.room.avatar", RowKind.State),
        PermissionRow("change_name", "m.room.name", RowKind.State),
        PermissionRow("change_topic", "m.room.topic", RowKind.State),
        PermissionRow("change_alias", "m.room.canonical_alias", RowKind.State),
    ),
    "settings" to listOf(
        PermissionRow("change_join_rules", "m.room.join_rules", RowKind.State),
        PermissionRow("change_history_visibility", "m.room.history_visibility", RowKind.State, RowPlace.Room),
        PermissionRow("change_power_levels", "m.room.power_levels", RowKind.State),
        PermissionRow("change_server_acl", "m.room.server_acl", RowKind.State, RowPlace.Room),
        PermissionRow("upgrade_room", "m.room.tombstone", RowKind.State, RowPlace.Room),
        PermissionRow("change_encryption", "m.room.encryption", RowKind.State, RowPlace.Room),
        PermissionRow("other_state_events", "state_default", RowKind.Scalar),
        PermissionRow("manage_emotes", "im.ponies.room_emotes", RowKind.State),
        PermissionRow("modify_widgets", "im.vector.modular.widgets", RowKind.State, RowPlace.Room),
    ),
    "spaces" to listOf(PermissionRow("space_child", "m.space.child", RowKind.State, RowPlace.Space)),
)

/** A level by name, with the number when it sits between the named ones */
private fun levelLabel(level: Long): String {
    val member = L10n.format("room.members.member")
    val moderator = L10n.format("room.members.moderator")
    return when (level) {
        100L -> L10n.format("room.members.admin")
        50L -> moderator
        0L -> member
        in 1L..49L -> L10n.format("room.members.roleAtLevel", member, "$level")
        in 51L..99L -> L10n.format("room.members.roleAtLevel", moderator, "$level")
        else -> L10n.format("room.members.levelFallback", "$level")
    }
}

/** A group's heading: a space has no "room" profile or settings */
internal fun groupLabelKey(id: String, isSpace: Boolean): String = when {
    isSpace && id == "profile" -> "space.settings.permissions.groups.profile"
    isSpace && id == "settings" -> "space.settings.permissions.groups.settings"
    else -> "room.settings.permissions.groups.$id"
}

/** A row's label: the ones that name the room say "space" in a space */
internal fun rowLabelKey(id: String, isSpace: Boolean): String = when {
    isSpace && id == "change_avatar" -> "space.settings.permissions.rows.change_avatar"
    isSpace && id == "change_name" -> "space.settings.permissions.rows.change_name"
    isSpace && id == "change_alias" -> "space.settings.permissions.rows.change_alias"
    isSpace && id == "change_join_rules" -> "space.settings.permissions.rows.change_join_rules"
    else -> "room.settings.permissions.rows.$id"
}

/** The warning before a change, which names who it affects */
internal fun confirmMessageKey(isSpace: Boolean): String =
    if (isSpace) "space.settings.permissions.confirmMessage" else "room.settings.permissions.confirmMessage"

/** Who has which role and which role may do what */
@Composable
internal fun RolesPermissionsScreen(roomId: String, onBack: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var levels by remember { mutableStateOf<JsonObject?>(null) }
    var isSpace by remember { mutableStateOf(false) }
    var staff by remember { mutableStateOf(listOf<Member>()) }
    var memberLevels by remember { mutableStateOf(setOf<Long>()) }
    var rights by remember { mutableStateOf(RoleRights(0, false)) }
    var selected by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf<Pair<PermissionRow, Long>?>(null) }
    var customRow by remember { mutableStateOf<PermissionRow?>(null) }
    var customText by remember { mutableStateOf("") }
    val roleTags = rememberRoleTags(roomId).named

    suspend fun load() {
        val client = session.client ?: return
        rights = RoleRights.load(client, roomId)
        isSpace = runCatching { client.roomDetails(roomId) }.getOrNull()?.isSpace ?: false
        levels = runCatching { client.stateEvent(roomId, "m.room.power_levels", "") }.getOrNull() as? JsonObject ?: JsonObject(emptyMap())
        val members = runCatching { client.members(roomId) }.getOrDefault(emptyList())
        staff = members.filter { !it.isInvite && it.level >= 50 }.sortedByDescending { it.level }
        memberLevels = members.mapNotNull { it.powerLevel }.filter { it >= 0 }.toSet()
    }
    LaunchedEffect(roomId) { load() }

    fun apply(row: PermissionRow, level: Long) {
        val current = levels ?: return
        val client = session.client ?: return
        scope.launch {
            try {
                client.setPowerLevels(roomId, row.updating(current, level))
                error = null
                load()
            } catch (e: Exception) {
                error = L10n.format("room.settings.permissions.saveFailed", errorText(e))
            }
        }
    }

    // The named levels and every level someone in the room has, highest first
    val tagLevels = roleTags?.tags?.mapNotNull { it.level }?.filter { it >= 0 }.orEmpty()
    val known = (memberLevels + setOf(0L, 50L, 100L) + tagLevels).distinct().sortedDescending()
    // A room's role tags name its levels
    val label: (Long) -> String = { level -> roleTags?.levelName(level) ?: levelLabel(level) }
    val groups = permissionGroups.mapNotNull { (id, rows) ->
        val shown = rows.filter { it.scope == RowPlace.Both || (it.scope == RowPlace.Space) == isSpace }
        if (shown.isEmpty()) null else id to shown
    }

    @Composable
    fun PermissionLine(row: PermissionRow, current: JsonObject) {
        PermissionRowView(
            row,
            isSpace,
            row.effective(current),
            known,
            label,
            rights.ownLevel,
            rights.canEditLevels,
            onPick = { pending = row to it },
            onCustom = {
                customText = "${row.effective(current)}"
                customRow = row
            },
        )
    }

    SheetPage {
        WizardTopBar(tr("room.settings.permissions.title"), onBack = onBack)
        FormList(Modifier.weight(1f)) {
            item { RoleTagsSection(roomId, isSpace) }
            item {
                GroupedSection(footer = tr("room.members.changeRoleHint")) {
                    levels?.let { current ->
                        PermissionLine(defaultRoleRow, current)
                        RowDivider()
                    }
                    if (staff.isEmpty()) {
                        GroupedRow(tr("room.members.noAdminsOrModerators"), titleColor = theme.textMuted)
                    }
                    staff.forEachIndexed { index, member ->
                        if (index > 0) RowDivider()
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = WZ.Space.space11)
                                .clickable { selected = member.userId }
                                .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
                        ) {
                            Avatar(member.name, member.avatarUrl, WZ.SizeAvatar.sm, id = member.userId)
                            Text(
                                member.name,
                                Modifier.weight(1f),
                                style = wizardFont(WZ.FontSize.lg),
                                color = theme.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                roleTags?.let { roleLabel(it.roleOf(member.userId)) } ?: roleName(member.level),
                                style = wizardFont(WZ.FontSize.sm),
                                color = theme.textMuted,
                            )
                        }
                    }
                }
            }
            levels?.let { current ->
                groups.forEachIndexed { index, (id, rows) ->
                    item(key = id) {
                        GroupedSection(
                            header = tr(groupLabelKey(id, isSpace)),
                            footer = if (!rights.canEditLevels && index == groups.lastIndex) tr("room.settings.permissions.editHint") else null,
                        ) {
                            rows.forEachIndexed { rowIndex, permission ->
                                if (rowIndex > 0) RowDivider()
                                PermissionLine(permission, current)
                            }
                        }
                    }
                }
            }
            item { ErrorText(error) }
        }
    }

    selected?.let { userId ->
        UserProfileSheet(userId, roomId, onDismiss = { selected = null }, onChanged = { scope.launch { load() } })
    }
    pending?.let { (permission, level) ->
        ConfirmDialog(
            title = tr("room.settings.permissions.confirmTitle"),
            confirmLabel = tr("room.settings.permissions.confirmDanger"),
            onConfirm = { apply(permission, level) },
            onDismiss = { pending = null },
            message = tr(confirmMessageKey(isSpace)),
        )
    }
    customRow?.let { permission ->
        // Any whole number from 0 up to your own level
        val parsed = customText.trim().toLongOrNull()?.takeIf { it in 0..rights.ownLevel }
        TextFieldDialog(
            title = tr("room.settings.permissions.custom"),
            value = customText,
            onValueChange = { text -> customText = text.filter { it.isDigit() } },
            placeholder = tr("room.settings.permissions.level"),
            confirmLabel = tr("room.settings.permissions.confirmDanger"),
            onConfirm = { parsed?.let { apply(permission, it) } },
            onDismiss = { customRow = null },
            destructive = true,
            confirmEnabled = parsed != null,
            message = tr(confirmMessageKey(isSpace)),
            keyboardType = KeyboardType.Number,
        )
    }
}

/** One permission and the level it needs; the menu offers the known levels you can give, then a custom number */
@Composable
private fun PermissionRowView(
    row: PermissionRow,
    isSpace: Boolean,
    current: Long,
    known: List<Long>,
    labelOf: (Long) -> String,
    ownLevel: Long,
    enabled: Boolean,
    onPick: (Long) -> Unit,
    onCustom: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val options = (known + current).distinct().sortedDescending()
    Box(Modifier.alpha(if (enabled) 1f else WZ.Opacity.disabled)) {
        GroupedRow(
            tr(rowLabelKey(row.id, isSpace)),
            subtitle = labelOf(current),
            onClick = if (enabled) ({ expanded = true }) else null,
        )
        PickMenu(
            expanded,
            { expanded = false },
            options.map { level ->
                PickItem(labelOf(level), checked = level == current, enabled = level <= ownLevel) { if (level != current) onPick(level) }
            } + PickItem(tr("room.settings.permissions.custom"), onClick = onCustom),
        )
    }
}
