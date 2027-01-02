package chat.mudrix.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.lifecycle.lifecycleScope
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.SpaceUpgrades
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.SpaceUpgrade
import chat.mudrix.core.SpaceUpgradeInfo
import chat.mudrix.core.SpaceUpgradeState
import chat.mudrix.core.SpaceVersion
import chat.mudrix.tokens.WZ
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

private fun SpaceUpgrades.Line.text() = L10n.format(key, *args.toTypedArray())

/** Runs upgrades for as long as the app does, whatever page they were started from */
object SpaceUpgradeRunner {
    data class Done(val client: MudrixClient, val upgrade: SpaceUpgrade)

    /** Spaces something is being done to */
    var busy by mutableStateOf(setOf<String>())
        private set

    /** The upgrade that [SpaceUpgradeResult] tells about */
    var done by mutableStateOf<Done?>(null)
        internal set

    private fun run(spaceId: String, failure: (Throwable) -> String, work: suspend () -> Unit) {
        if (spaceId in busy) return
        busy = busy + spaceId
        ProcessLifecycleOwner.get().lifecycleScope.launch {
            try {
                work()
            } catch (e: Exception) {
                CopyToast.show(failure(e), CopyToast.Kind.error)
            } finally {
                busy = busy - spaceId
            }
        }
    }

    /** Starts an upgrade, or continues one that stopped; [onDone] closes what belongs to the old space */
    fun upgrade(client: MudrixClient, spaceId: String, version: String? = null, onDone: () -> Unit = {}) =
        run(spaceId, { SpaceUpgrades.failure(it).text() }) {
            val result = client.upgradeSpace(spaceId, version)
            onDone()
            if (SpaceUpgrades.missing(result).isEmpty() && result.toInvite == 0L) {
                CopyToast.show(L10n.format("space.upgrade.done"))
            } else {
                done = Done(client, result)
            }
        }

    /** Gives up an upgrade that stopped before the switch, or leaves a copy nobody uses */
    fun discard(client: MudrixClient, spaceId: String) =
        run(spaceId, { SpaceUpgrades.failure(it).text() }) { client.discardSpaceUpgrade(spaceId) }

    fun join(client: MudrixClient, spaceId: String) =
        run(spaceId, { L10n.format("common.joinFailed", errorText(it)) }) { client.joinUpgradedRoom(spaceId) }

    fun invite(client: MudrixClient, newSpaceId: String) =
        run(newSpaceId, { L10n.format("common.error", errorText(it)) }) {
            val failed = client.inviteFromUpgradedSpace(newSpaceId)
            if (failed > 0) {
                CopyToast.show(L10n.format("space.upgrade.inviteFailed", failed.toString()), CopyToast.Kind.error)
            } else {
                CopyToast.show(L10n.format("space.upgrade.invited"))
            }
        }
}

/** After an upgrade: what couldn't be moved, and the offer to invite the members */
@Composable
fun SpaceUpgradeResult() {
    val done = SpaceUpgradeRunner.done ?: return
    val missing = SpaceUpgrades.missing(done.upgrade)
    val toInvite = done.upgrade.toInvite
    val lines = missing.map { tr(it.key, *it.args.toTypedArray()) } +
        if (toInvite > 0) listOf(tr("space.upgrade.invite", toInvite.toString())) else emptyList()
    ConfirmDialog(
        title = tr(if (missing.isEmpty()) "space.upgrade.done" else "space.upgrade.incomplete"),
        message = lines.joinToString("\n\n"),
        confirmLabel = tr(if (toInvite > 0) "space.upgrade.inviteAction" else "common.ok"),
        onConfirm = { if (toInvite > 0) SpaceUpgradeRunner.invite(done.client, done.upgrade.roomId) },
        onDismiss = { SpaceUpgradeRunner.done = null },
        destructive = false,
        dismissLabel = if (toInvite > 0) tr("common.close") else null,
    )
}

/** The space's version, upgrading it for those who may, and the members who can still be invited */
@Composable
internal fun SpaceUpgradeSection(spaceId: String) {
    val session = LocalSession.current
    val closeParents = LocalCloseParents.current
    val space = session.roomList?.allSpaces?.firstOrNull { it.id == spaceId }
    val busy = spaceId in SpaceUpgradeRunner.busy
    var info by remember(spaceId) { mutableStateOf<SpaceUpgradeInfo?>(null) }
    var chosen by remember(spaceId) { mutableStateOf<String?>(null) }
    var versionMenu by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf<SpaceVersion?>(null) }

    // The upgrade outlives this page, and must not close what was opened after it
    val visible = remember(spaceId) { AtomicBoolean(true) }
    DisposableEffect(visible) { onDispose { visible.set(false) } }

    LaunchedEffect(spaceId, space?.upgrade, busy) {
        info = runCatching { session.client?.spaceUpgradeInfo(spaceId) }.getOrNull() ?: info
    }
    val shown = info ?: return
    val version = shown.versions.firstOrNull { it.version == chosen } ?: shown.versions.firstOrNull { it.recommended }
    val offered = version != null && space?.upgrade == null

    if (space?.upgrade != null) {
        SpaceUpgradeNotice(spaceId, Modifier.padding(start = WZ.Space.space6, end = WZ.Space.space6, top = WZ.Space.space6))
    }
    GroupedSection(header = tr("space.upgrade.title"), footer = if (offered) tr("space.upgrade.note") else null) {
        GroupedRow(tr("room.upgrade.currentVersion", shown.version))
        if (version != null && offered) {
            if (shown.versions.size > 1) {
                RowDivider()
                Box {
                    GroupedRow(tr("space.upgrade.version"), onClick = if (busy) null else ({ versionMenu = true })) {
                        Text(versionLabel(version), style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
                        PhIcon("caret-up-down", size = WZ.SizeIcon.xs, tint = theme.textMuted)
                    }
                    PickMenu(
                        versionMenu,
                        { versionMenu = false },
                        shown.versions.map { option ->
                            PickItem(versionLabel(option), checked = option == version) {
                                versionMenu = false
                                chosen = option.version
                            }
                        },
                    )
                }
            }
            RowDivider()
            ActionRow(tr("space.upgrade.title"), "arrow-circle-up", { confirming = version }, enabled = !busy)
        }
        if (shown.toInvite > 0) {
            RowDivider()
            GroupedRow(tr("space.upgrade.invite", shown.toInvite.toString()))
            RowDivider()
            ActionRow(
                tr("space.upgrade.inviteAction"),
                "user-plus",
                { session.client?.let { SpaceUpgradeRunner.invite(it, spaceId) } },
                enabled = !busy,
            )
        }
    }

    confirming?.let { target ->
        ConfirmDialog(
            title = tr("space.upgrade.confirmTitle", space?.name ?: spaceId, target.version),
            message = SpaceUpgrades.warning(shown, target).map { tr(it.key, *it.args.toTypedArray()) }.joinToString("\n\n"),
            confirmLabel = tr("space.upgrade.title"),
            onConfirm = {
                session.client?.let { client ->
                    SpaceUpgradeRunner.upgrade(client, spaceId, target.version) { if (visible.get()) closeParents() }
                }
            },
            onDismiss = { confirming = null },
        )
    }
}

@Composable
private fun versionLabel(version: SpaceVersion) =
    if (version.recommended) tr("space.upgrade.recommended", version.version) else version.version

/** What an upgrade left to do in a space: join the new one, or finish what stopped */
@Composable
internal fun SpaceUpgradeNotice(spaceId: String, modifier: Modifier = Modifier) {
    val session = LocalSession.current
    val state = session.roomList?.allSpaces?.firstOrNull { it.id == spaceId }?.upgrade ?: return
    val client = session.client ?: return
    val busy = spaceId in SpaceUpgradeRunner.busy
    var discarding by remember { mutableStateOf(false) }

    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(WZ.Radius.xl))
            .background(theme.fill)
            .padding(start = WZ.Space.space5, end = WZ.Space.space3, top = WZ.Space.space4, bottom = WZ.Space.space2),
    ) {
        Text(
            tr(
                when (state) {
                    SpaceUpgradeState.moved -> "space.upgrade.moved"
                    SpaceUpgradeState.running -> "space.upgrade.running"
                    SpaceUpgradeState.unfinished -> "space.upgrade.unfinished"
                    SpaceUpgradeState.finishing -> "space.upgrade.finishing"
                    SpaceUpgradeState.unused -> "space.upgrade.unused"
                },
            ),
            Modifier.padding(end = WZ.Space.space2, bottom = WZ.Space.space2),
            style = wizardFont(WZ.FontSize.md),
            color = theme.textPrimary,
        )
        Row(
            Modifier.align(Alignment.End),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
        ) {
            if (busy || state == SpaceUpgradeState.running) {
                Spinner(Modifier.padding(WZ.Space.space3), size = WZ.SizeIcon.md)
                return@Row
            }
            when (state) {
                SpaceUpgradeState.moved ->
                    BarTextButton(tr("common.join"), { SpaceUpgradeRunner.join(client, spaceId) }, bold = true)
                SpaceUpgradeState.unfinished, SpaceUpgradeState.finishing -> {
                    if (state == SpaceUpgradeState.unfinished) {
                        BarTextButton(tr("space.upgrade.discard"), { discarding = true })
                    }
                    BarTextButton(tr("common.continue"), { SpaceUpgradeRunner.upgrade(client, spaceId) }, bold = true)
                }
                SpaceUpgradeState.unused ->
                    BarTextButton(tr("common.leave"), { SpaceUpgradeRunner.discard(client, spaceId) }, bold = true)
                SpaceUpgradeState.running -> Unit
            }
        }
    }

    if (discarding) {
        ConfirmDialog(
            title = tr("space.upgrade.discard"),
            message = tr("space.upgrade.discardConfirm"),
            confirmLabel = tr("space.upgrade.discard"),
            onConfirm = { SpaceUpgradeRunner.discard(client, spaceId) },
            onDismiss = { discarding = false },
            dismissLabel = tr("common.close"),
        )
    }
}
