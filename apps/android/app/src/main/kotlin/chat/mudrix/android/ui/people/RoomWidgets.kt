package chat.mudrix.android.ui.people

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.KeyboardType
import java.util.Locale
import kotlinx.coroutines.launch
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.WizardTextField
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.Widget
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ

@Composable
internal fun RoomWidgetsScreen(roomId: String, client: MudrixClient, canManage: Boolean, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    val dark = theme.isDark
    var widgets by remember { mutableStateOf<List<Widget>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<Widget?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    suspend fun load() {
        widgets = runCatching { client.widgets(roomId) }.getOrDefault(emptyList())
        loaded = true
    }
    LaunchedEffect(roomId) { load() }

    SheetPage {
        WizardTopBar(tr("room.settings.widgets.title"), onBack = onBack)
        FormList(Modifier.weight(1f)) {
            item {
                GroupedSection(footer = tr("room.settings.widgets.privacy")) {
                    if (loaded && widgets.isEmpty()) {
                        GroupedRow(tr("room.settings.widgets.noWidgets"), titleColor = theme.textMuted)
                    }
                    widgets.forEachIndexed { index, widget ->
                        if (index > 0) RowDivider()
                        val host = runCatching { java.net.URI(widget.url).host }.getOrNull() ?: widget.url
                        GroupedRow(
                            widget.name?.takeIf { it.isNotBlank() } ?: tr("room.settings.widgets.untitled"),
                            icon = "puzzle-piece",
                            iconTint = theme.textMuted,
                            subtitle = widget.creator?.let { L10n.format("room.settings.widgets.addedBy", it) } ?: host,
                            onClick = {
                                scope.launch {
                                    val language = Locale.getDefault().language
                                    runCatching { client.widgetUrl(roomId, widget, if (dark) "dark" else "light", language) }
                                        .onSuccess { uriHandler.openUri(it) }
                                }
                            },
                        ) {
                            if (canManage) BarTextButton(tr("common.remove"), { removing = widget })
                        }
                    }
                }
            }
            if (canManage) {
                item {
                    GroupedSection {
                        ActionRow(tr("room.settings.widgets.addWidgetBtn"), "plus", { adding = true })
                    }
                }
            }
            error?.let { message ->
                item { Text(message, Modifier.padding(WZ.Space.space6), style = wizardFont(WZ.FontSize.sm), color = theme.error) }
            }
        }
    }

    if (adding) {
        AddWidgetDialog(onDismiss = { adding = false }) { name, url ->
            adding = false
            scope.launch {
                runCatching { client.addWidget(roomId, "custom", name, url) }
                    .onFailure { error = L10n.format("room.settings.widgets.widgetSaveFailed", it.message ?: "") }
                load()
            }
        }
    }
    removing?.let { widget ->
        ConfirmDialog(
            title = L10n.format("room.settings.widgets.removeWidgetConfirm", widget.name ?: tr("room.settings.widgets.untitled")),
            confirmLabel = tr("room.settings.widgets.removeWidget"),
            onConfirm = {
                removing = null
                scope.launch {
                    runCatching { client.removeWidget(roomId, widget.id) }
                        .onFailure { error = L10n.format("room.settings.widgets.widgetRemoveFailed", it.message ?: "") }
                    load()
                }
            },
            onDismiss = { removing = null },
        )
    }
}

@Composable
private fun AddWidgetDialog(onDismiss: () -> Unit, onAdd: (String, String) -> Unit) {
    var name by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = theme.bgPrimary,
        title = { Text(tr("room.settings.widgets.addWidgetBtn"), style = wizardFont(WZ.FontSize.lg), color = theme.textPrimary) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                WizardTextField(name, { name = it }, tr("common.name"))
                WizardTextField(url, { url = it }, tr("room.settings.widgets.url"), keyboardType = KeyboardType.Uri)
                Text(tr("room.settings.widgets.urlHint"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
            }
        },
        confirmButton = { BarTextButton(tr("common.save"), { if (url.isNotBlank()) onAdd(name, url.trim()) }, bold = true) },
        dismissButton = { BarTextButton(tr("common.cancel"), onDismiss) },
    )
}
