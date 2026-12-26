package chat.mudrix.android.ui

import android.app.Activity
import android.os.Build
import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.unit.dp
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.matrix.StreamerSignals

/** Whether streamer mode hides private details now (always when chosen, or "auto" while this device shares its screen) */
@Composable
fun isStreamerModeActive(): Boolean {
    val prefs = LocalPrefs.current
    return prefs.streamerModeActive(StreamerSignals.sharing)
}

/**
 * Blurs private details (user ID, e-mail addresses, session IPs, recovery key) in streamer mode.
 * Android before 12 cannot blur, so there they are hidden instead.
 */
@Composable
fun Modifier.sensitive(): Modifier {
    if (!isStreamerModeActive()) return this
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) blur(8.dp) else alpha(0f)
}

/**
 * Keeps this window out of screenshots, screen recordings, screen shares and the recents thumbnail, or lets it back in.
 * Dialogs, menus and sheets opened from the window follow it.
 */
fun Activity.applyCaptureBlock(block: Boolean) {
    if (block) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
}
