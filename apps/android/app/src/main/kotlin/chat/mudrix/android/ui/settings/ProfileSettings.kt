package chat.mudrix.android.ui.settings

import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.removeAvatar
import chat.mudrix.android.matrix.setAvatar
import chat.mudrix.android.matrix.setDisplayName
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.copyToClipboard
import chat.mudrix.android.ui.people.TextFieldDialog
import chat.mudrix.android.ui.sensitive
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

/** How others see you: avatar, status, banner, display name and About me, with a way into the cosmetics page */
@Composable
internal fun ProfileSettings(onBack: () -> Unit, onOpenCosmetics: () -> Unit) {
    val session = LocalSession.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var displayName by remember { mutableStateOf(session.displayName ?: "") }
    var savingName by remember { mutableStateOf(false) }
    var editingName by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var editingStatus by remember { mutableStateOf(false) }
    var confirmRemoveAvatar by remember { mutableStateOf(false) }

    fun run(work: suspend () -> Unit) = scope.launch {
        status = null
        try {
            work()
        } catch (error: Exception) {
            status = error.text to true
        }
    }

    val avatarPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        run {
            val data = readBytes(context, uri) ?: return@run
            val jpeg = reencode(data, Bitmap.CompressFormat.JPEG, 85) ?: return@run
            session.setAvatar(jpeg, "image/jpeg")
        }
    }

    SettingsPage(tr("settings.profile.title"), onBack) {
        SettingsSection {
            ProfileCard(
                onAvatar = { avatarPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                onRemoveAvatar = if (session.avatarUrl != null) ({ confirmRemoveAvatar = true }) else null,
                onStatus = { editingStatus = true },
            )
        }

        SettingsSection {
            EditRow(tr("settings.account.displayName"), session.displayName.orEmpty(), enabled = !savingName) {
                displayName = session.displayName.orEmpty()
                editingName = true
            }
            SettingsDivider()
            BannerSettingsItem { status = it to true }
        }
        AboutMeSection()
        SettingsSection {
            RowFrame(onClick = onOpenCosmetics) {
                RowLabel(tr("settings.cosmetics.change"), tr("settings.cosmetics.changeNote"), Modifier.weight(1f))
                PhIcon("caret-right", size = WZ.SizeIcon.sm, tint = theme.textMuted)
            }
        }

        status?.let { StatusText(it.first, it.second) }
    }

    if (editingStatus) CustomStatusSheet(onDismiss = { editingStatus = false })
    if (editingName) {
        val trimmed = displayName.trim()
        TextFieldDialog(
            tr("settings.account.displayName"),
            displayName,
            { displayName = it },
            tr("settings.account.displayNamePlaceholder"),
            tr("common.save"),
            onConfirm = {
                scope.launch {
                    savingName = true
                    status = null
                    try {
                        session.setDisplayName(trimmed)
                    } catch (error: Exception) {
                        status = error.text to true
                    }
                    savingName = false
                }
            },
            onDismiss = { editingName = false },
            confirmEnabled = trimmed.isNotEmpty() && trimmed != session.displayName,
        )
    }
    if (confirmRemoveAvatar) {
        ConfirmDialog(
            tr("common.removeAvatar"),
            tr("common.remove"),
            onConfirm = { run { session.removeAvatar() } },
            onDismiss = { confirmRemoveAvatar = false },
            message = tr("common.removeAvatarConfirm"),
        )
    }
}

/** The avatar with its edit menu, the status bubble, the name and the Matrix ID */
@Composable
private fun ProfileCard(onAvatar: () -> Unit, onRemoveAvatar: (() -> Unit)?, onStatus: () -> Unit) {
    val session = LocalSession.current
    val name = session.displayName ?: session.userId ?: ""
    val userId = session.userId ?: ""
    var avatarMenu by remember { mutableStateOf(false) }
    val avatarSize = WZ.SizeAvatar.xxl

    Column(
        Modifier.fillMaxWidth().padding(WZ.Space.space6),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            Box {
                Box(Modifier.clip(CircleShape).clickable { avatarMenu = true }) {
                    Avatar(name, session.avatarUrl, size = avatarSize, id = session.userId)
                }
                EditBadge(Modifier.align(Alignment.BottomEnd))
                WizardMenu(
                    avatarMenu,
                    { avatarMenu = false },
                    listOfNotNull(
                        MenuItem(L10n.format("settings.profile.changeAvatar"), "image", onClick = onAvatar),
                        onRemoveAvatar?.let { MenuItem(L10n.format("common.removeAvatar"), "trash", destructive = true, onClick = it) },
                    ),
                )
            }
            StatusBubble(session.customStatus?.text, onStatus, Modifier.weight(1f))
        }
        Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            Text(name, style = wizardFont(WZ.FontSize.xxl, FontWeight.SemiBold), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                Text(
                    userId,
                    Modifier.weight(1f, fill = false).sensitive(),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                PhIcon(
                    "copy",
                    size = WZ.SizeIcon.xs,
                    tint = theme.control,
                    contentDescription = tr("common.copy"),
                    modifier = Modifier.clickable { copyToClipboard(userId) },
                )
            }
        }
    }
}

@Composable
internal fun EditBadge(modifier: Modifier = Modifier) {
    Box(
        modifier.size(WZ.Space.space9).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)),
        contentAlignment = Alignment.Center,
    ) {
        PhIcon("pencil-simple", PhWeight.fill, size = WZ.SizeIcon.xs, tint = Color.White)
    }
}

private val bubbleTail = 5.dp

/** A speech bubble pointing at the avatar */
private object StatusBubbleShape : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) =
        Outline.Generic(
            Path().apply {
                bubble(size, density.density)
                // The tail points at the avatar, which sits on the other side in right-to-left
                if (layoutDirection == LayoutDirection.Rtl) {
                    transform(Matrix().apply { scale(x = -1f); translate(x = -size.width) })
                }
            },
        )
}

private fun Path.bubble(size: Size, density: Float) {
    val tail = bubbleTail.value * density
    val left = minOf(10f * density, size.height / 2)
    val right = minOf(16f * density, size.height / 2)
    val half = 4.5f * density
    val x0 = tail
    val mid = size.height / 2
    moveTo(x0 + left, 0f)
    lineTo(size.width - right, 0f)
    arcTo(Rect(size.width - 2 * right, 0f, size.width, 2 * right), -90f, 90f, false)
    lineTo(size.width, size.height - right)
    arcTo(Rect(size.width - 2 * right, size.height - 2 * right, size.width, size.height), 0f, 90f, false)
    lineTo(x0 + left, size.height)
    arcTo(Rect(x0, size.height - 2 * left, x0 + 2 * left, size.height), 90f, 90f, false)
    lineTo(x0, mid + half)
    lineTo(0f, mid)
    lineTo(x0, mid - half)
    lineTo(x0, left)
    arcTo(Rect(x0, 0f, x0 + 2 * left, 2 * left), 180f, 90f, false)
    close()
}

/** The custom status, or a prompt to add one; tapping opens the status editor */
@Composable
private fun StatusBubble(text: String?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(modifier, contentAlignment = Alignment.CenterStart) {
        Row(
            Modifier
                .clip(StatusBubbleShape)
                .background(theme.bgSecondary)
                .border(1.dp, theme.border, StatusBubbleShape)
                .clickable(onClick = onClick)
                .padding(start = bubbleTail + WZ.Space.space4, end = WZ.Space.space5, top = WZ.Space.space3, bottom = WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
        ) {
            if (text != null) {
                Text(text, style = wizardFont(WZ.FontSize.sm), color = theme.textPrimary, maxLines = 2, overflow = TextOverflow.Ellipsis)
            } else {
                PhIcon("plus-circle", PhWeight.fill, size = WZ.SizeIcon.xs, tint = theme.textMuted)
                Text(
                    tr("status.addStatus"),
                    style = wizardFont(WZ.FontSize.sm).copy(fontStyle = FontStyle.Italic),
                    color = theme.textMuted,
                    maxLines = 1,
                )
            }
        }
    }
}
