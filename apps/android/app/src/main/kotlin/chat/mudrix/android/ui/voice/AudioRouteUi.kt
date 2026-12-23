package chat.mudrix.android.ui.voice

import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import chat.mudrix.android.matrix.rtc.CallAudioRoutes
import chat.mudrix.android.matrix.rtc.CallAudioRoutes.Kind
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

/** The call's audio outputs, kept up to date while the caller is on screen */
@Composable
internal fun rememberAudioRoutes(): List<CallAudioRoutes.Route> {
    DisposableEffect(Unit) {
        val observer = CallAudioRoutes.observe()
        onDispose { observer.close() }
    }
    return CallAudioRoutes.routes
}

/** Picks where the call's sound comes out, with a check by the one in use */
@Composable
internal fun AudioRouteMenu(routes: List<CallAudioRoutes.Route>, expanded: Boolean, onDismiss: () -> Unit) {
    val current = CallAudioRoutes.current
    DropdownMenu(expanded = expanded, onDismissRequest = onDismiss, containerColor = theme.bgTertiary) {
        routes.forEach { route ->
            DropdownMenuItem(
                text = { Text(label(route), style = wizardFont(WZ.FontSize.lg), color = theme.textPrimary) },
                leadingIcon = { PhIcon(icon(route.kind), tint = theme.textPrimary) },
                trailingIcon = if (route == current) {
                    { PhIcon("check", tint = theme.accent) }
                } else {
                    null
                },
                onClick = {
                    onDismiss()
                    CallAudioRoutes.select(route)
                },
            )
        }
    }
}

private fun icon(kind: Kind) = when (kind) {
    Kind.earpiece -> "device-mobile-speaker"
    Kind.speaker -> "speaker-simple-high"
    Kind.wired -> "headphones"
    Kind.bluetooth -> "bluetooth"
}

@Composable
private fun label(route: CallAudioRoutes.Route): String = when (route.kind) {
    Kind.earpiece -> tr("call.audioRoute.earpiece")
    Kind.speaker -> tr("call.audioRoute.speaker")
    Kind.wired -> tr("call.audioRoute.headphones")
    Kind.bluetooth -> route.name?.takeIf { it.isNotBlank() } ?: tr("call.audioRoute.bluetooth")
}
