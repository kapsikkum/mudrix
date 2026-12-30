package chat.mudrix.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PrimaryButton
import chat.mudrix.android.ui.SecondaryButton
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.Subscription
import chat.mudrix.core.VerificationEmoji
import chat.mudrix.core.VerificationFlow
import chat.mudrix.core.VerificationStatus
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.CloseButton

internal sealed interface VerificationComparison {
    data class Emojis(val emojis: List<VerificationEmoji>) : VerificationComparison
    data class Numbers(val numbers: List<Long>) : VerificationComparison
    data object None : VerificationComparison
}

private val SAS_DECIMAL_RANGE = 1000L..9191L

internal fun verificationComparison(
    emojis: List<VerificationEmoji>,
    decimals: List<Long>,
): VerificationComparison = when {
    emojis.isNotEmpty() -> VerificationComparison.Emojis(emojis)
    decimals.size == 3 && decimals.all { it in SAS_DECIMAL_RANGE } -> VerificationComparison.Numbers(decimals)
    else -> VerificationComparison.None
}

internal fun canConfirmVerification(emojis: List<VerificationEmoji>, decimals: List<Long>) =
    verificationComparison(emojis, decimals) != VerificationComparison.None

internal class VerificationModel(val start: Start) {
    sealed interface Start {
        data object OwnDevice : Start
        data class Device(val deviceId: String) : Start
        data class User(val userId: String) : Start
        class Incoming(val flow: VerificationFlow) : Start
    }

    sealed interface Step {
        data object Starting : Step
        data object WaitingForOtherDevice : Step
        data object WaitingForEmojis : Step
        data class Incoming(val otherUser: String, val isSelf: Boolean) : Step
        data class Compare(val emojis: List<VerificationEmoji>, val decimals: List<Long>) : Step
        data object Done : Step
        data class Failed(val message: String) : Step
        data object Cancelled : Step
    }

    var step by mutableStateOf<Step>(
        if (start is Start.Incoming) Step.Incoming(start.flow.otherUserId, start.flow.isSelfVerification) else Step.Starting,
    )
        private set
    private var flow: VerificationFlow? = null
    private var subscription: Subscription? = null
    private var begun = false
    private var accepted = false
    private var sasStarted = false
    private var sasAccepted = false
    private var scope: CoroutineScope? = null

    suspend fun begin(client: MudrixClient?, scope: CoroutineScope) {
        if (begun) return
        begun = true
        this.scope = scope
        try {
            val flow = when (start) {
                Start.OwnDevice -> requireNotNull(client).requestSelfVerification()
                is Start.Device -> requireNotNull(client).requestDeviceVerification(start.deviceId)
                is Start.User -> requireNotNull(client).requestUserVerification(start.userId)
                is Start.Incoming -> start.flow
            }
            this.flow = flow
            subscription = flow.watch(::update)
        } catch (error: Exception) {
            step = Step.Failed(error.text)
        }
    }

    fun accept() {
        accepted = true
        step = Step.WaitingForEmojis
        run { it.accept() }
    }

    private fun update(status: VerificationStatus) {
        when (status) {
            VerificationStatus.Requested -> step = Step.WaitingForOtherDevice
            // Waits for Accept; a request you started never arrives as incoming
            is VerificationStatus.Incoming -> if (!accepted) step = Step.Incoming(status.otherUser, status.isSelf)
            VerificationStatus.Ready -> {
                step = Step.WaitingForEmojis
                // The side that sent the request starts comparing; answering one, wait for it
                if (start is Start.Incoming || sasStarted) return
                sasStarted = true
                run { it.startSas() }
            }
            VerificationStatus.SasIncoming -> {
                step = Step.WaitingForEmojis
                if (sasAccepted) return
                sasAccepted = true
                run { it.acceptSas() }
            }
            VerificationStatus.SasStarted, VerificationStatus.Confirmed -> step = Step.WaitingForEmojis
            is VerificationStatus.Emojis -> step = Step.Compare(status.emojis, status.decimals)
            VerificationStatus.Done -> step = Step.Done
            is VerificationStatus.Cancelled -> {
                if (step == Step.Done) return
                step = if (status.reason.isEmpty()) Step.Cancelled else Step.Failed(status.reason)
            }
        }
    }

    private fun run(action: suspend (VerificationFlow) -> Unit) {
        val flow = flow ?: return
        scope?.launch {
            try {
                action(flow)
            } catch (error: Exception) {
                step = Step.Failed(error.text)
            }
        }
    }

    suspend fun confirm(matches: Boolean) {
        if (matches) {
            val compare = step as? Step.Compare ?: return
            if (!canConfirmVerification(compare.emojis, compare.decimals)) return
        }
        try {
            if (matches) flow?.confirm() else flow?.mismatch()
        } catch (error: Exception) {
            step = Step.Failed(error.text)
        }
    }

    suspend fun cancel() {
        if (step != Step.Done) runCatching { flow?.cancel() }
        subscription?.cancel()
    }

    fun stopWatching() = subscription?.cancel()
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun VerificationSheet(model: VerificationModel, onDismiss: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    LaunchedEffect(model) { model.begin(session.client, scope) }
    DisposableEffect(model) { onDispose { model.stopWatching() } }
    val userStart = model.start as? VerificationModel.Start.User
    val title = when {
        model.start is VerificationModel.Start.OwnDevice -> tr("settings.encryption.verifyWithDevice")
        userStart != null -> tr("verification.verifyUser")
        else -> tr("verification.verifyDevice")
    }
    // Swiping away mid-comparison would leave the other device waiting, so Cancel is the way out
    val waitingOnYou = model.step is VerificationModel.Step.Incoming || model.step is VerificationModel.Step.Compare

    WizardSheet(onDismiss = { if (!waitingOnYou) onDismiss() }) {
        SheetTopBar(
            "",
            leading = {
                CloseButton {
                    scope.launch { model.cancel() }
                    onDismiss()
                }
            },
        )
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = WZ.Space.space7)
                .padding(bottom = WZ.Space.space7, top = WZ.Space.space4),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space6),
        ) {
            val body = wizardFont(WZ.FontSize.md)
            Text(title, style = wizardFont(WZ.FontSize.xl, FontWeight.Bold), color = theme.textPrimary, textAlign = TextAlign.Center)
            when (val step = model.step) {
                VerificationModel.Step.Starting, VerificationModel.Step.WaitingForOtherDevice -> {
                    Spinner()
                    val waiting = when {
                        userStart != null -> L10n.format("verification.waitingFor", userStart.userId)
                        model.start is VerificationModel.Start.OwnDevice -> tr("verification.otherDeviceHint")
                        else -> tr("verification.waitingForOther")
                    }
                    Text(waiting, style = body, color = theme.textMuted, textAlign = TextAlign.Center)
                }
                is VerificationModel.Step.Incoming -> {
                    PhIcon("shield-warning", size = WZ.SizeIcon.xxl, tint = theme.warningColor)
                    val text = if (step.isSelf) {
                        tr("verification.newSignInDetected")
                    } else {
                        L10n.format("verification.verificationRequestFrom", step.otherUser)
                    }
                    Text(text, style = body, color = theme.textPrimary, textAlign = TextAlign.Center)
                    Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                        SecondaryButton(tr("common.decline"), {
                            scope.launch { model.cancel() }
                            onDismiss()
                        }, Modifier.weight(1f))
                        PrimaryButton(tr("common.accept"), { model.accept() }, Modifier.weight(1f))
                    }
                }
                VerificationModel.Step.WaitingForEmojis -> {
                    Spinner()
                    Text(tr("verification.waitingForOtherDevice"), style = body, color = theme.textMuted, textAlign = TextAlign.Center)
                }
                is VerificationModel.Step.Compare -> {
                    when (val comparison = verificationComparison(step.emojis, step.decimals)) {
                        is VerificationComparison.Emojis -> {
                            val compare = if (userStart != null) L10n.format("verification.compareEmojisUser", userStart.userId) else tr("verification.compareEmojis")
                            Text(compare, style = body, color = theme.textMuted, textAlign = TextAlign.Center)
                            comparison.emojis.chunked(4).forEach { row ->
                                Row(Modifier.fillMaxWidth()) {
                                    row.forEach { emoji ->
                                        Column(
                                            Modifier.weight(1f).padding(vertical = WZ.Space.space2),
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                                        ) {
                                            Text(emoji.symbol, style = TextStyle(fontSize = WZ.FontSize.display))
                                            Text(
                                                emoji.description,
                                                style = wizardFont(WZ.FontSize.xs),
                                                color = theme.textMuted,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                                textAlign = TextAlign.Center,
                                            )
                                        }
                                    }
                                    repeat(4 - row.size) { Box(Modifier.weight(1f)) }
                                }
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                                PrimaryButton(tr("verification.theyMatch"), { scope.launch { model.confirm(true) } })
                                SecondaryButton(tr("verification.theyDontMatch"), { scope.launch { model.confirm(false) } })
                            }
                        }
                        is VerificationComparison.Numbers -> {
                            val compare = if (userStart != null) L10n.format("verification.compareNumbersUser", userStart.userId) else tr("verification.compareNumbersDevices")
                            Text(compare, style = body, color = theme.textMuted, textAlign = TextAlign.Center)
                            FlowRow(
                                Modifier
                                    .fillMaxWidth()
                                    .clearAndSetSemantics { contentDescription = comparison.numbers.joinToString(" ") },
                                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5, Alignment.CenterHorizontally),
                                verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                            ) {
                                comparison.numbers.forEach { number ->
                                    Text(
                                        number.toString(),
                                        style = TextStyle(
                                            fontSize = WZ.FontSize.display,
                                            fontWeight = FontWeight.SemiBold,
                                            fontFeatureSettings = "tnum",
                                        ),
                                        color = theme.textPrimary,
                                    )
                                }
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                                PrimaryButton(tr("verification.theyMatch"), { scope.launch { model.confirm(true) } })
                                SecondaryButton(tr("verification.theyDontMatch"), { scope.launch { model.confirm(false) } })
                            }
                        }
                        VerificationComparison.None -> {
                            Text(tr("verification.nothingToCompare"), style = body, color = theme.textMuted, textAlign = TextAlign.Center)
                            SecondaryButton(tr("common.cancel"), {
                                scope.launch { model.cancel() }
                                onDismiss()
                            })
                        }
                    }
                }
                VerificationModel.Step.Done -> {
                    PhIcon("shield-check", size = WZ.SizeIcon.xxl, tint = theme.success)
                    Text(
                        if (userStart != null) L10n.format("verification.deviceVerified", userStart.userId) else tr("verification.complete"),
                        style = wizardFont(WZ.FontSize.lg, FontWeight.Bold),
                        color = theme.textPrimary,
                        textAlign = TextAlign.Center,
                    )
                    if (userStart == null) {
                        Text(tr("verification.deviceVerifiedOther"), style = body, color = theme.textMuted, textAlign = TextAlign.Center)
                    }
                    PrimaryButton(tr("common.done"), onDismiss)
                }
                is VerificationModel.Step.Failed -> {
                    PhIcon("x-circle", size = WZ.SizeIcon.xxl, tint = theme.error)
                    Text(step.message, style = body, color = theme.textPrimary, textAlign = TextAlign.Center)
                    SecondaryButton(tr("common.done"), onDismiss)
                }
                VerificationModel.Step.Cancelled -> {
                    PhIcon("x-circle", size = WZ.SizeIcon.xxl, tint = theme.textMuted)
                    Text(tr("verification.cancelled"), style = wizardFont(WZ.FontSize.lg, FontWeight.Bold), color = theme.textPrimary, textAlign = TextAlign.Center)
                    Text(tr("verification.cancelledNote"), style = body, color = theme.textMuted, textAlign = TextAlign.Center)
                    SecondaryButton(tr("common.done"), onDismiss)
                }
            }
        }
    }
}

internal class VerificationRequests private constructor() {
    var presented by mutableStateOf<VerificationModel?>(null)
    private val scope = MainScope()
    private var subscription: Subscription? = null

    fun start(client: MudrixClient) {
        subscription = client.watchVerificationRequests { flow -> scope.launch { received(flow) } }
    }

    fun stop() {
        subscription?.cancel()
        subscription = null
        presented = null
    }

    private fun received(flow: VerificationFlow) {
        // Only the first status counts: whether the request is still waiting for an answer
        var seen = false
        var first: Subscription? = null
        first = flow.watch { status ->
            scope.launch {
                if (seen) return@launch
                seen = true
                first?.cancel()
                if (status is VerificationStatus.Incoming && presented == null) {
                    presented = VerificationModel(VerificationModel.Start.Incoming(flow))
                }
            }
        }
    }

    companion object {
        val shared = VerificationRequests()
    }
}
