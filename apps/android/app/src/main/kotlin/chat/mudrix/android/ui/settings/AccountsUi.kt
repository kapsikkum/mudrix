package chat.mudrix.android.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.SessionStore
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

/** The account switcher a long press on the You tab (or the user panel) opens */
@Composable
fun AccountSwitchSheet(onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var editing by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { session.refreshAccountProfiles() }
    WizardSheet(onDismiss) {
        SheetTopBar(
            tr(if (editing) "settings.accounts.manageTitle" else "settings.accounts.switch"),
            trailing = { AccountsEditToggle(editing) { editing = it } },
        )
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding()) {
            AccountsEditor(
                editing,
                onSwitch = { userId ->
                    onDismiss()
                    scope.launch { session.switchAccount(userId) }
                },
                onAdd = onDismiss,
            )
            Spacer(Modifier.height(WZ.Space.space8))
        }
    }
}

/** Settings > Account > Switch accounts */
@Composable
internal fun AccountsPage(onBack: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var editing by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { session.refreshAccountProfiles() }
    Column(Modifier.fillMaxSize().background(theme.groupedBackground)) {
        WizardTopBar(
            tr(if (editing) "settings.accounts.manageTitle" else "settings.accounts.switch"),
            onBack = onBack,
            background = theme.groupedBackground,
        ) { AccountsEditToggle(editing) { editing = it } }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
            AccountsEditor(editing, onSwitch = { scope.launch { session.switchAccount(it) } })
            Spacer(Modifier.height(LocalBottomBarInset.current + WZ.Space.space8))
        }
    }
}

@Composable
internal fun AccountsEditToggle(editing: Boolean, onChange: (Boolean) -> Unit) {
    BarButton(
        if (editing) "check" else "pencil-simple",
        tr(if (editing) "common.done" else "settings.accounts.manageTitle"),
        { onChange(!editing) },
        weight = if (editing) PhWeight.bold else PhWeight.regular,
    )
}

/**
 * The saved accounts, the open one first. Tapping one switches to it; in edit mode each gets a log out
 * button and an "Add account" row shows.
 */
@Composable
internal fun AccountsEditor(editing: Boolean, onSwitch: (String) -> Unit, onAdd: () -> Unit = {}) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var loggingOut by remember { mutableStateOf<MatrixSession.Account?>(null) }
    GroupedSection {
        session.accountsActiveFirst.forEachIndexed { index, account ->
            if (index > 0) RowDivider()
            val current = account.userId == session.userId
            AccountItem(
                account,
                current,
                onClick = if (editing || current) null else {
                    { onSwitch(account.userId) }
                },
            ) {
                Box(Modifier.size(WZ.Space.space11), contentAlignment = Alignment.Center) {
                    if (editing) {
                        BarButton(
                            "sign-out",
                            L10n.format("settings.accounts.logoutOf", account.displayName ?: account.userId),
                            { loggingOut = account },
                            tint = theme.danger,
                        )
                    } else if (current) {
                        PhIcon("check", PhWeight.bold, tint = theme.control)
                    }
                }
            }
        }
        if (editing) {
            RowDivider()
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = WZ.Space.space11)
                    .clickable {
                        onAdd()
                        session.isAddingAccount = true
                    }
                    .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.width(WZ.SizeAvatar.sm), contentAlignment = Alignment.Center) {
                    PhIcon("plus", size = WZ.SizeIcon.md, tint = theme.control)
                }
                Text(tr("settings.accounts.add"), style = wizardFont(WZ.FontSize.lg), color = theme.control)
            }
        }
    }
    loggingOut?.let { account ->
        ConfirmDialog(
            title = L10n.format("settings.accounts.logoutOf", account.displayName ?: account.userId),
            confirmLabel = tr("settings.account.logout"),
            onConfirm = { scope.launch { session.logout(account.userId) } },
            onDismiss = { loggingOut = null },
        )
    }
}

@Composable
internal fun AccountItem(
    account: MatrixSession.Account,
    current: Boolean,
    onClick: (() -> Unit)?,
    trailing: @Composable RowScope.() -> Unit,
) {
    val session = LocalSession.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = WZ.Space.space11)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val saved = remember(account.userId) { SessionStore.savedAvatar(account.userId) }
        Avatar(account.displayName ?: account.userId, if (current) session.avatarUrl else account.avatarUrl, WZ.SizeAvatar.sm, fallback = saved, id = account.userId)
        Column(Modifier.weight(1f)) {
            Text(account.displayName ?: account.userId, style = wizardFont(WZ.FontSize.lg), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(account.userId, style = wizardFont(WZ.FontSize.sm), color = theme.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        trailing()
    }
}

internal val MatrixSession.accountsActiveFirst: List<MatrixSession.Account>
    get() = accounts.filter { it.userId == userId } + accounts.filter { it.userId != userId }
