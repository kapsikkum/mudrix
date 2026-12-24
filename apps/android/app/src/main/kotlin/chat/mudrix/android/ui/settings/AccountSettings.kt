package chat.mudrix.android.ui.settings

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.MediaMetadata
import chat.mudrix.android.matrix.accountManagementUrl
import chat.mudrix.android.matrix.addEmail
import chat.mudrix.android.matrix.changePassword
import chat.mudrix.android.matrix.deactivateAccount
import chat.mudrix.android.matrix.emailAddresses
import chat.mudrix.android.matrix.isOAuthAccount
import chat.mudrix.android.matrix.removeEmail
import chat.mudrix.android.matrix.requestEmailToken
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.matrix.writeStatusMode
import chat.mudrix.android.ui.Chip
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PrimaryButton
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardTextField
import chat.mudrix.android.ui.people.ErrorText
import chat.mudrix.android.ui.people.FormField
import chat.mudrix.android.ui.people.TextFieldDialog
import chat.mudrix.android.ui.sensitive
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

/** Reads a picked image as bytes (off the main thread) */
internal suspend fun readBytes(context: Context, uri: Uri): ByteArray? = withContext(Dispatchers.IO) {
    runCatching { context.contentResolver.openInputStream(uri)?.use { it.readBytes() } }.getOrNull()
}

/** Re-encodes an image */
internal suspend fun reencode(data: ByteArray, format: Bitmap.CompressFormat, quality: Int): ByteArray? = withContext(Dispatchers.Default) {
    val bitmap = MediaMetadata.decodeImage(data, null) ?: return@withContext null
    ByteArrayOutputStream().use { out ->
        bitmap.compress(format, quality, out)
        out.toByteArray()
    }
}

@Composable
internal fun AccountSettings(onBack: () -> Unit, onManageAccounts: () -> Unit) {
    val session = LocalSession.current
    val uriHandler = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var showDeactivate by remember { mutableStateOf(false) }

    fun open() = scope.launch {
        val url = session.accountManagementUrl()
        if (url != null) {
            uriHandler.openUri(url)
        } else {
            status = L10n.format("settings.account.authMethodUnsupported") to true
        }
    }

    SettingsPage(tr("settings.account.title"), onBack) {
        SettingsSection {
            ActionRow(tr("settings.accounts.switch"), onClick = onManageAccounts)
        }
        if (session.isOAuthAccount) {
            SettingsSection(note = tr("settings.account.externalManagement")) {
                ActionRow(tr("settings.account.manageAccount"), "arrow-square-out") { open() }
                SettingsDivider()
                ActionRow(tr("settings.account.deactivateAccount"), "trash", destructive = true) { open() }
            }
        } else {
            PasswordSection()
            EmailSection()
            SettingsSection {
                ActionRow(tr("settings.account.deactivateAccount"), "trash", destructive = true) { showDeactivate = true }
            }
        }
        status?.let { StatusText(it.first, it.second) }
    }

    if (showDeactivate) DeactivateSheet { showDeactivate = false }
}

@Composable
private fun ActionRow(title: String, icon: String? = null, destructive: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    val color = if (destructive) theme.error else theme.textPrimary
    RowFrame(onClick = onClick, enabled = enabled) {
        Text(title, Modifier.weight(1f), style = wizardFont(WZ.FontSize.md), color = color)
        if (icon != null) PhIcon(icon, size = WZ.SizeIcon.sm, tint = color)
    }
}

@Composable
private fun PasswordSection() {
    var changing by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<Pair<String, Boolean>?>(null) }

    SettingsSection(tr("auth.password")) {
        ActionRow(tr("settings.account.changePassword")) {
            status = null
            changing = true
        }
    }
    status?.let { StatusText(it.first, it.second) }

    if (changing) {
        ChangePasswordSheet(
            onChanged = { status = L10n.format("settings.account.passwordChanged") to false },
            onDismiss = { changing = false },
        )
    }
}

@Composable
private fun ChangePasswordSheet(onChanged: () -> Unit, onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var current by remember { mutableStateOf("") }
    var new by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun change() = scope.launch {
        if (new.length < 8) {
            error = L10n.format("settings.account.passwordTooShort")
            return@launch
        }
        if (new != confirm) {
            error = L10n.format("common.passwordMismatch")
            return@launch
        }
        busy = true
        error = null
        try {
            session.changePassword(current, new)
            onChanged()
            onDismiss()
        } catch (failure: Exception) {
            error = failure.text
        } finally {
            busy = false
        }
    }

    WizardSheet(onDismiss) {
        SheetTopBar(
            tr("settings.account.changePassword"),
            leading = { BarTextButton(tr("common.cancel"), onDismiss) },
            trailing = {
                BarTextButton(
                    tr("common.save"),
                    { change() },
                    enabled = !busy && current.isNotEmpty() && new.isNotEmpty() && confirm.isNotEmpty(),
                    bold = true,
                )
            },
        )
        Column(Modifier.fillMaxWidth().imePadding().navigationBarsPadding().padding(bottom = WZ.Space.space6)) {
            GroupedSection {
                FormField(current, { current = it }, tr("auth.password"), password = true)
            }
            GroupedSection {
                FormField(new, { new = it }, tr("settings.account.newPassword"), password = true)
                RowDivider()
                FormField(confirm, { confirm = it }, tr("settings.account.confirmNewPassword"), password = true)
            }
            ErrorText(error)
        }
    }
}

@Composable
private fun EmailSection() {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var emails by remember { mutableStateOf(listOf<String>()) }
    var newEmail by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<Pair<String, String>?>(null) }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var adding by remember { mutableStateOf(false) }
    var verifying by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) { emails = runCatching { session.emailAddresses() }.getOrDefault(emptyList()) }

    fun requestToken() = scope.launch {
        busy = true
        try {
            pending = session.requestEmailToken(newEmail.trim())
            status = null
        } catch (error: Exception) {
            status = error.text to true
        } finally {
            busy = false
        }
    }

    fun finish() = scope.launch {
        val (sid, secret) = pending ?: return@launch
        busy = true
        try {
            session.addEmail(sid, secret, password)
            pending = null
            newEmail = ""
            password = ""
            emails = runCatching { session.emailAddresses() }.getOrDefault(emails)
            status = L10n.format("settings.account.emailAdded") to false
        } catch (error: Exception) {
            status = error.text to true
        } finally {
            busy = false
        }
    }

    fun remove(email: String) = scope.launch {
        try {
            session.removeEmail(email)
            emails = emails - email
            status = L10n.format("settings.account.emailRemoved") to false
        } catch (error: Exception) {
            status = error.text to true
        }
    }

    val note = when {
        pending != null -> tr("settings.account.checkEmail")
        emails.isEmpty() -> tr("settings.account.noEmails")
        else -> null
    }
    SettingsSection(tr("settings.account.emailTitle"), note) {
        emails.forEach { email ->
            RowFrame {
                Text(email, Modifier.weight(1f).sensitive(), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                Text(
                    tr("settings.account.removeEmail"),
                    Modifier.clickable { removing = email },
                    style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                    color = theme.error,
                )
            }
            SettingsDivider()
        }
        if (pending == null) {
            ActionRow(tr("settings.account.addEmail"), "plus", enabled = !busy) {
                newEmail = ""
                status = null
                adding = true
            }
        } else {
            ActionRow(tr("settings.account.verify"), enabled = !busy) {
                password = ""
                verifying = true
            }
            SettingsDivider()
            ActionRow(tr("common.cancel"), enabled = !busy) {
                pending = null
                newEmail = ""
            }
        }
    }
    status?.let { StatusText(it.first, it.second) }

    if (adding) {
        TextFieldDialog(
            title = tr("settings.account.addEmail"),
            value = newEmail,
            onValueChange = { newEmail = it },
            placeholder = tr("settings.account.emailPlaceholder"),
            confirmLabel = tr("settings.account.addEmail"),
            onConfirm = { requestToken() },
            onDismiss = { adding = false },
            plain = true,
            confirmEnabled = newEmail.contains("@"),
            keyboardType = KeyboardType.Email,
        )
    }
    if (verifying) {
        TextFieldDialog(
            title = tr("settings.account.verify"),
            value = password,
            onValueChange = { password = it },
            placeholder = tr("auth.password"),
            confirmLabel = tr("settings.account.verify"),
            onConfirm = { finish() },
            onDismiss = { verifying = false },
            confirmEnabled = password.isNotEmpty(),
            message = tr("settings.account.emailLinkHint"),
            password = true,
        )
    }
    removing?.let { email ->
        ConfirmDialog(
            title = tr("settings.account.removeEmail"),
            confirmLabel = tr("common.remove"),
            onConfirm = { remove(email) },
            onDismiss = { removing = null },
            message = L10n.format("settings.account.removeEmailConfirm", email),
        )
    }
}

/** StatusText inside a row (no extra inset) */
@Composable
internal fun InlineStatus(text: String, isError: Boolean = true) {
    Text(text, style = wizardFont(WZ.FontSize.sm), color = if (isError) theme.error else theme.success)
}

@Composable
private fun DeactivateSheet(onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var password by remember { mutableStateOf("") }
    var erase by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    WizardSheet(onDismiss) {
        SheetTopBar(
            tr("settings.account.deactivateAccount"),
            leading = { BarTextButton(tr("common.cancel"), onDismiss) },
        )
        Column(
            Modifier
                .fillMaxWidth()
                .imePadding()
                .navigationBarsPadding()
                .padding(WZ.Space.space6),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        ) {
            Text(tr("settings.account.deactivateConfirm"), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
            Row(
                Modifier.fillMaxWidth().clickable { erase = !erase },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(tr("settings.account.eraseData"), Modifier.weight(1f), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                WizardSwitch(erase, { erase = it }, color = theme.danger)
            }
            WizardTextField(password, { password = it }, tr("auth.password"), password = true)
            DangerButton(
                tr("settings.account.deactivateAccount"),
                {
                    scope.launch { deactivate(session, password, erase, { busy = it }) { error = it } }
                },
                enabled = !busy && password.isNotEmpty(),
            )
            error?.let { InlineStatus(it) }
        }
    }
}

private suspend fun deactivate(session: MatrixSession, password: String, erase: Boolean, setBusy: (Boolean) -> Unit, onError: (String) -> Unit) {
    setBusy(true)
    try {
        session.deactivateAccount(password, erase)
    } catch (failure: Exception) {
        onError(failure.text)
    } finally {
        setBusy(false)
    }
}

private enum class ClearAfter { Today, FourHours, OneHour, ThirtyMinutes, Never }

@Composable
internal fun CustomStatusSheet(onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf(session.customStatus?.text ?: "") }
    var clearAfter by remember {
        mutableStateOf(if (session.customStatus != null && session.customStatus?.expiresAt == null) ClearAfter.Never else ClearAfter.Today)
    }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var statusMode by remember { mutableStateOf<String?>(null) }
    var supportsStatus by remember { mutableStateOf(false) }
    LaunchedEffect(session.client) {
        val client = session.client ?: return@LaunchedEffect
        supportsStatus = runCatching { client.supportsExtendedProfiles() }.getOrDefault(false)
        val me = session.userId
        if (!supportsStatus || me == null) return@LaunchedEffect
        statusMode = runCatching { client.profileFields(me) }.getOrNull()
            ?.let(ProfileFields::parse)
            ?.let { ProfileFields.activeStatus(it.status)?.mode }
    }
    fun label(choice: ClearAfter) = when (choice) {
        ClearAfter.Today -> L10n.format("status.clearToday")
        ClearAfter.FourHours -> L10n.plural("status.clearHours", 4, 4)
        ClearAfter.OneHour -> L10n.plural("status.clearHours", 1, 1)
        ClearAfter.ThirtyMinutes -> L10n.plural("status.clearMinutes", 30, 30)
        ClearAfter.Never -> L10n.format("status.clearNever")
    }
    fun expiry(choice: ClearAfter): Long? {
        val now = System.currentTimeMillis()
        return when (choice) {
            ClearAfter.Today -> java.util.Calendar.getInstance().apply {
                set(java.util.Calendar.HOUR_OF_DAY, 0)
                set(java.util.Calendar.MINUTE, 0)
                set(java.util.Calendar.SECOND, 0)
                set(java.util.Calendar.MILLISECOND, 0)
                add(java.util.Calendar.DAY_OF_YEAR, 1)
            }.timeInMillis
            ClearAfter.FourHours -> now + 4 * 3_600_000L
            ClearAfter.OneHour -> now + 3_600_000L
            ClearAfter.ThirtyMinutes -> now + 30 * 60_000L
            ClearAfter.Never -> null
        }
    }
    WizardSheet(onDismiss) {
        SheetTopBar(
            tr("status.setCustomStatus"),
            leading = { BarTextButton(tr("common.cancel"), onDismiss) },
        )
        Column(
            Modifier.fillMaxWidth().padding(WZ.Space.space6).imePadding().navigationBarsPadding(),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        ) {
            Text(tr("status.whatsUp"), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
            WizardTextField(text, { text = it.take(128) }, tr("status.placeholder"))
            Text(tr("status.clearAfter"), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
            Row(
                Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            ) {
                ClearAfter.entries.forEach { choice -> Chip(label(choice), clearAfter == choice, { clearAfter = choice }) }
            }
            if (supportsStatus) {
                Text(tr("profile.status.modeDnd"), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
                Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                    Chip(tr("profile.status.modeDnd"), statusMode == ProfileFields.STATUS_DND, {
                        val next = if (statusMode == ProfileFields.STATUS_DND) null else ProfileFields.STATUS_DND
                        scope.launch {
                            try {
                                session.writeStatusMode(next)
                                statusMode = next
                            } catch (e: Exception) {
                                error = e.text
                            }
                        }
                    })
                }
            }
            error?.let { StatusText(it, true) }
            PrimaryButton(tr("common.save"), {
                saving = true
                scope.launch {
                    try {
                        session.setCustomStatus(text, expiry(clearAfter))
                        onDismiss()
                    } catch (e: Exception) {
                        error = e.text
                    }
                    saving = false
                }
            }, enabled = !saving)
            if (session.customStatus != null) {
                Text(
                    tr("status.clearStatus"),
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(WZ.Radius.md))
                        .clickable(enabled = !saving) {
                            saving = true
                            scope.launch {
                                try {
                                    session.setCustomStatus("", null)
                                    onDismiss()
                                } catch (e: Exception) {
                                    error = e.text
                                }
                                saving = false
                            }
                        }
                        .padding(vertical = WZ.Space.space4),
                    style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                    color = theme.error,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}
