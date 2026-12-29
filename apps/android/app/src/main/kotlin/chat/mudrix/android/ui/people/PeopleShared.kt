package chat.mudrix.android.ui.people

import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TextField
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.MediaMetadata
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.space.RoleIconView
import chat.mudrix.android.ui.space.parseHexColor
import chat.mudrix.android.ui.space.roleLabel
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.WizardSwitch
import chat.mudrix.android.ui.copyToClipboard
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.CreateRoomOptions
import chat.mudrix.core.Member
import chat.mudrix.core.MemberRole
import chat.mudrix.core.UserProfile
import chat.mudrix.core.UserResult
import chat.mudrix.tokens.WZ

/** Closes the sheets this one was opened from, e.g. after opening a room from a profile inside room info */
internal val LocalCloseParents = compositionLocalOf<() -> Unit> { {} }

/** A member's power level; members without one are the room's creators */
internal val Member.level: Long get() = powerLevel ?: Long.MAX_VALUE
internal val Member.name: String get() = displayName ?: userId

internal fun errorText(error: Throwable): String = error.message ?: error.toString()

internal val JsonElement.number: Double? get() = (this as? JsonPrimitive)?.takeIf { it !is JsonNull && !it.isString }?.doubleOrNull
internal val JsonElement?.string: String? get() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/** Opens the photo picker and hands back the picked image's bytes */
@Composable
internal fun rememberImagePicker(onPicked: (Uri) -> Unit): () -> Unit {
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) onPicked(uri)
    }
    return { launcher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
}

internal suspend fun readBytes(context: android.content.Context, uri: Uri): ByteArray? = withContext(Dispatchers.IO) {
    runCatching { context.contentResolver.openInputStream(uri)?.use { it.readBytes() } }.getOrNull()
}

/** A picked picture scaled down to `width` pixels as JPEG, for room and space avatars */
internal suspend fun avatarJpeg(context: android.content.Context, uri: Uri, width: Int = WZ.SizeDialog.md.value.toInt()): ByteArray? =
    withContext(Dispatchers.Default) {
        val data = readBytes(context, uri) ?: return@withContext null
        val image = MediaMetadata.decodeImage(data, width) ?: return@withContext null
        val height = (width.toFloat() * image.height / maxOf(image.width, 1)).toInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(image, width, height, true)
        ByteArrayOutputStream().use { out ->
            scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
            out.toByteArray()
        }
    }

/** The title bar of a full-screen sheet page */
@Composable
internal fun SheetBar(title: String, leading: @Composable RowScope.() -> Unit = {}, trailing: @Composable RowScope.() -> Unit = {}) =
    // No status-bar padding: a bottom sheet never reaches the status bar, and the inset only made an
    // empty band between the drag handle and the sheet's own title row
    SheetTopBar(title, leading, trailing, statusBarPadding = false)

/** A grouped page body that scrolls and clears the navigation bar and keyboard */
@Composable
internal fun FormList(modifier: Modifier = Modifier, content: LazyListScope.() -> Unit) {
    LazyColumn(
        modifier.fillMaxWidth().background(theme.groupedBackground).imePadding(),
        contentPadding = PaddingValues(bottom = WZ.Space.space6),
    ) {
        content()
        item { Spacer(Modifier.windowInsetsBottomHeight(WindowInsets.navigationBars)) }
    }
}

/** Full-height page inside a sheet */
@Composable
internal fun SheetPage(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().background(theme.groupedBackground), content = content)
}

/** A button row with an icon inside a grouped section */
@Composable
internal fun ActionRow(
    title: String,
    icon: String?,
    onClick: () -> Unit,
    color: Color = theme.control,
    enabled: Boolean = true,
) {
    GroupedRow(
        title,
        Modifier.alpha(if (enabled) 1f else WZ.Opacity.disabled),
        icon = icon,
        iconTint = color,
        titleColor = color,
        onClick = if (enabled) onClick else null,
    )
}

/** A row that opens a page: icon, title and an optional value under it */
@Composable
internal fun NavRow(title: String, icon: String, onClick: () -> Unit, value: String? = null) {
    GroupedRow(title, icon = icon, iconTint = theme.textSecondary, subtitle = value, onClick = onClick)
}

/** A row with a switch */
@Composable
internal fun ToggleRow(
    title: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    icon: String? = null,
    subtitle: String? = null,
    enabled: Boolean = true,
) {
    // A row that can't be tapped still has to read as one item, or the switch is announced with no name
    GroupedRow(
        title,
        modifier = if (enabled) Modifier else Modifier.semantics(mergeDescendants = true) {},
        icon = icon,
        iconTint = theme.control,
        subtitle = subtitle,
        onClick = if (enabled) ({ onChange(!checked) }) else null,
    ) {
        WizardSwitch(checked, onChange, enabled = enabled)
    }
}

/** Copies `value` and briefly shows "Copied" */
@Composable
internal fun CopyRow(title: String, icon: String, value: String) {
    var copied by remember { mutableStateOf(false) }
    val copiedText = tr("common.copied")
    LaunchedEffect(copied) {
        if (copied) {
            delay(1600)
            copied = false
        }
    }
    if (copied) {
        GroupedRow(copiedText, icon = "check", iconTint = theme.control, titleColor = theme.control)
    } else {
        ActionRow(title, icon, {
            copyToClipboard(value, copiedText)
            copied = true
        })
    }
}

/** A text field row inside a grouped section: a Material field with a floating label, or a bare one when padded inline */
@Composable
internal fun FormField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    maxLines: Int = 1,
    plain: Boolean = false,
    horizontalPadding: Dp = WZ.Space.space5,
    verticalPadding: Dp = WZ.Space.space5,
    onSubmit: (() -> Unit)? = null,
    password: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    hint: String? = null,
    prefix: String? = null,
    suffix: String? = null,
) {
    val keyboardOptions = KeyboardOptions(
        capitalization = if (plain || password) KeyboardCapitalization.None else KeyboardCapitalization.Sentences,
        autoCorrectEnabled = !plain && !password,
        keyboardType = if (password) KeyboardType.Password else keyboardType,
        imeAction = if (maxLines == 1) ImeAction.Done else ImeAction.Default,
    )
    if (horizontalPadding == WZ.Space.space5 && verticalPadding == WZ.Space.space5) {
        TextField(
            value,
            onValueChange,
            modifier.fillMaxWidth().padding(horizontal = WZ.Space.space2, vertical = WZ.Space.space1),
            label = { Text(placeholder, style = wizardFont(WZ.FontSize.md)) },
            placeholder = hint?.let { { Text(it, style = wizardFont(WZ.FontSize.lg), color = theme.textMuted) } },
            prefix = prefix?.let { { Text(it, style = wizardFont(WZ.FontSize.lg), color = theme.textMuted) } },
            suffix = suffix?.let { { Text(it, style = wizardFont(WZ.FontSize.lg), color = theme.textMuted, maxLines = 1) } },
            textStyle = wizardFont(WZ.FontSize.lg).copy(color = theme.textPrimary),
            singleLine = maxLines == 1,
            maxLines = maxLines,
            visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = keyboardOptions,
            keyboardActions = KeyboardActions(onDone = { onSubmit?.invoke() }),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = Color.Transparent,
                unfocusedContainerColor = Color.Transparent,
                focusedIndicatorColor = theme.control,
                unfocusedIndicatorColor = theme.border,
                focusedLabelColor = theme.control,
                unfocusedLabelColor = theme.textMuted,
                cursorColor = theme.control,
            ),
        )
        return
    }
    BasicTextField(
        value,
        onValueChange,
        modifier
            .fillMaxWidth()
            .heightIn(min = if (verticalPadding == WZ.Space.space5) WZ.Space.space11 else 0.dp)
            .padding(horizontal = horizontalPadding, vertical = verticalPadding),
        textStyle = wizardFont(WZ.FontSize.lg).copy(color = theme.textPrimary),
        singleLine = maxLines == 1,
        maxLines = maxLines,
        cursorBrush = SolidColor(theme.control),
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = keyboardOptions,
        keyboardActions = KeyboardActions(onDone = { onSubmit?.invoke() }),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) Text(placeholder, style = wizardFont(WZ.FontSize.lg), color = theme.textMuted)
                inner()
            }
        },
    )
}

@Composable
internal fun ErrorText(error: String?) {
    if (error == null) return
    Text(
        error,
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space8, vertical = WZ.Space.space4),
        style = wizardFont(WZ.FontSize.sm),
        color = theme.error,
    )
}

/** An icon and a title in the middle of an empty page */
@Composable
internal fun EmptyState(title: String, icon: String, modifier: Modifier = Modifier) {
    Column(
        modifier.fillMaxWidth().padding(WZ.Space.space9),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        PhIcon(icon, size = WZ.SizeIcon.xxl, tint = theme.textMuted)
        Text(title, style = wizardFont(WZ.FontSize.xl, FontWeight.Bold), color = theme.textPrimary, textAlign = TextAlign.Center)
    }
}

/** The small role capsule next to admins, moderators and creators */
@Composable
internal fun RoleBadge(level: Long) {
    val (key, color) = when {
        level == Long.MAX_VALUE -> "room.members.founder" to theme.roleFounder
        level >= 100 -> "room.members.admin" to theme.roleAdmin
        level >= 50 -> "room.members.moderator" to theme.roleModerator
        else -> "room.members.member" to theme.roleMember
    }
    Text(
        tr(key),
        Modifier
            .clip(CircleShape)
            // Opaque below the tint, to read over any nameplate
            .background(theme.bgSecondary)
            .background(color.copy(alpha = 0.15f))
            .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1),
        style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold),
        color = color,
    )
}

/** The role capsule for a room with role tags: the tag's name, colour and icon */
@Composable
internal fun RoleBadge(role: MemberRole) {
    val color = parseHexColor(role.color) ?: theme.textMuted
    Row(
        Modifier
            .clip(CircleShape)
            // Opaque below the tint, to read over any nameplate
            .background(theme.bgSecondary)
            .background(color.copy(alpha = 0.15f))
            .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
    ) {
        Text(roleLabel(role), style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold), color = color)
        role.icon?.let { RoleIconView(it, WZ.FontSize.xs) }
    }
}

/** A circle badge in an avatar's corner showing it can be changed */
@Composable
internal fun CameraBadge(saving: Boolean, size: Dp, modifier: Modifier = Modifier) {
    Box(
        modifier.size(size).clip(CircleShape).background(theme.bgTertiary),
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(if (saving) "hourglass" else "camera", size = WZ.SizeIcon.xs, tint = theme.accent)
    }
}

/** A menu item that can be disabled or show a check, with an optional colour and something before its label */
internal data class PickItem(
    val label: String,
    val checked: Boolean = false,
    val enabled: Boolean = true,
    val color: Color? = null,
    val icon: (@Composable () -> Unit)? = null,
    val onClick: () -> Unit,
)

@Composable
internal fun PickMenu(expanded: Boolean, onDismiss: () -> Unit, items: List<PickItem>) {
    DropdownMenu(expanded = expanded, onDismissRequest = onDismiss, containerColor = theme.bgTertiary) {
        items.forEach { item ->
            DropdownMenuItem(
                text = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                        item.icon?.invoke()
                        Text(
                            item.label,
                            style = wizardFont(WZ.FontSize.lg),
                            color = if (item.enabled) item.color ?: theme.textPrimary else theme.textMuted,
                        )
                    }
                },
                leadingIcon = {
                    if (item.checked) PhIcon("check", PhWeight.bold, tint = theme.textPrimary) else Spacer(Modifier.size(WZ.SizeIcon.md))
                },
                enabled = item.enabled,
                onClick = {
                    onDismiss()
                    item.onClick()
                },
            )
        }
    }
}

/** An alert with a text field */
@Composable
internal fun TextFieldDialog(
    title: String,
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    destructive: Boolean = false,
    showField: Boolean = true,
    plain: Boolean = false,
    confirmEnabled: Boolean = true,
    message: String? = null,
    password: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = theme.bgTertiary,
        title = { Text(title, style = wizardFont(WZ.FontSize.xl, FontWeight.SemiBold), color = theme.textPrimary) },
        text = if (showField) {
            {
                Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                    if (message != null) Text(message, style = wizardFont(WZ.FontSize.md), color = theme.textSecondary)
                    Box(Modifier.clip(androidx.compose.foundation.shape.RoundedCornerShape(WZ.Radius.md)).background(theme.fill)) {
                        FormField(value, onValueChange, placeholder, plain = plain, password = password, keyboardType = keyboardType)
                    }
                }
            }
        } else {
            null
        },
        confirmButton = {
            TextButton(enabled = confirmEnabled, onClick = {
                onDismiss()
                onConfirm()
            }) {
                Text(
                    confirmLabel,
                    color = if (!confirmEnabled) theme.textMuted else if (destructive) theme.danger else theme.control,
                    style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold),
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(tr("common.cancel"), color = theme.control, style = wizardFont(WZ.FontSize.lg))
            }
        },
    )
}

/** A person: avatar, name and Matrix ID or a subtitle (member lists and the user picker) */
@Composable
internal fun PersonRow(
    name: String?,
    userId: String,
    avatarUrl: String?,
    onClick: (() -> Unit)?,
    enabled: Boolean = true,
    nameColor: Color? = null,
    /** Shown under the name in place of the Matrix ID, when there is no activity to show */
    subtitle: String? = null,
    trailing: @Composable () -> Unit = {},
) = PersonRowOf(
    chat.mudrix.android.ui.cosmetics.rememberCosmetics(userId),
    name,
    userId,
    avatarUrl,
    onClick,
    enabled,
    nameColor,
    subtitle,
    trailing,
)

/** [PersonRow] for cosmetics that are already known, such as a preview of ones not saved yet */
@Composable
internal fun PersonRowOf(
    cosmetics: chat.mudrix.android.ui.cosmetics.CosmeticCatalog.Cosmetics?,
    name: String?,
    userId: String,
    avatarUrl: String?,
    onClick: (() -> Unit)?,
    enabled: Boolean = true,
    nameColor: Color? = null,
    subtitle: String? = null,
    trailing: @Composable () -> Unit = {},
) {
    chat.mudrix.android.ui.cosmetics.NameplateBox(cosmetics?.nameplate, Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .then(if (onClick != null) Modifier.clickable(enabled = enabled, onClick = onClick) else Modifier)
                .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        ) {
            chat.mudrix.android.ui.cosmetics.CosmeticAvatarOf(cosmetics, userId, name ?: userId, avatarUrl, WZ.SizeAvatar.md)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space0)) {
                Text(
                    name ?: userId,
                    style = wizardFont(WZ.FontSize.lg, FontWeight.Medium),
                    color = nameColor ?: theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val activity = cosmetics?.activities?.firstOrNull()?.let { chat.mudrix.android.ui.cosmetics.activityLine(it) }
                if (activity != null) {
                    Text(activity, style = wizardFont(WZ.FontSize.sm), color = theme.accent, maxLines = 1, overflow = TextOverflow.Ellipsis)
                } else if (subtitle != null || name != null) {
                    Text(subtitle ?: userId, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            trailing()
        }
    }
}

/**
 * A [chat.mudrix.android.ui.GroupedSection] whose rows are lazy items, so a long list (thousands of members) only
 * composes what is on screen. The rows get the section's rounded corners by position.
 */
internal fun <T> LazyListScope.lazyGroupedSection(
    key: String,
    header: String,
    rows: List<T>,
    rowKey: (T) -> Any,
    row: @Composable (T) -> Unit,
) {
    item(key = "$key-header", contentType = "section-header") {
        Text(
            header,
            Modifier.padding(start = WZ.Space.space6 + WZ.Space.space5, bottom = WZ.Space.space3, top = WZ.Space.space6),
            style = wizardFont(WZ.FontSize.sm),
            color = theme.textMuted,
        )
    }
    itemsIndexed(rows, key = { _, item -> "$key-${rowKey(item)}" }, contentType = { _, _ -> "section-row" }) { index, item ->
        val shape = androidx.compose.foundation.shape.RoundedCornerShape(
            topStart = if (index == 0) WZ.Radius.lg else WZ.Space.space0,
            topEnd = if (index == 0) WZ.Radius.lg else WZ.Space.space0,
            bottomStart = if (index == rows.lastIndex) WZ.Radius.lg else WZ.Space.space0,
            bottomEnd = if (index == rows.lastIndex) WZ.Radius.lg else WZ.Space.space0,
        )
        Column(Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6).clip(shape).background(theme.groupedRow)) {
            if (index > 0) chat.mudrix.android.ui.RowDivider()
            row(item)
        }
    }
}
