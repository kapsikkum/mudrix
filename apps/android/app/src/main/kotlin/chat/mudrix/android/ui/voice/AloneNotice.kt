package chat.mudrix.android.ui.voice

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.delay
import chat.mudrix.android.matrix.CallManager
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

/**
 * "You're the only one here": offered in a direct call once the other person is gone, then the call
 * ends on its own. The countdown itself runs in [CallManager]; this only shows it.
 */
@Composable
fun AloneNotice(modifier: Modifier = Modifier, show: Boolean = true) {
    val calls = CallManager.shared
    val endsAt = calls.aloneEndsAt?.takeIf { show } ?: return
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(endsAt) {
        while (true) {
            now = System.currentTimeMillis()
            delay(250)
        }
    }
    val secondsLeft = ((endsAt - now + 999) / 1000).coerceIn(1, 60)

    Column(
        modifier
            .padding(horizontal = WZ.Space.space5)
            .floatingGlass(RoundedCornerShape(WZ.Radius.xl))
            .padding(WZ.Space.space5),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        Text(tr("call.aloneTitle"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
        Text(
            L10n.format("call.aloneLeaving", secondsLeft),
            style = wizardFont(WZ.FontSize.sm),
            color = theme.textMuted,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5)) {
            Action(tr("call.stay"), theme.accent) { calls.stayAlone() }
            if (calls.ring == CallManager.RingState.unanswered || calls.ring == CallManager.RingState.declined) {
                Action(tr("call.ringAgain"), theme.accent) { calls.ringAgain(); calls.stayAlone() }
            }
            Action(tr("call.leaveNow"), theme.error) { calls.leave() }
        }
    }
}

@Composable
private fun Action(label: String, color: androidx.compose.ui.graphics.Color, onClick: () -> Unit) {
    Text(
        label,
        Modifier.clickable(onClick = onClick).padding(vertical = WZ.Space.space2),
        style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
        color = color,
    )
}
