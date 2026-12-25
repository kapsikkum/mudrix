package chat.mudrix.android.ui.voice

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.provider.Settings
import android.view.OrientationEventListener
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlinx.coroutines.delay

/** A watched screen share over the whole screen: whether it is now, and how to enter (null when it can't) and leave */
internal class ScreenFullscreen(val active: Boolean, val enter: (() -> Unit)?, val exit: () -> Unit)

private enum class Held { Upright, Sideways }

/**
 * Lets a phone show a watched screen share over the whole screen, by turning it sideways or with the button. The button
 * turns the screen itself, until the phone is held that way too.
 */
@Composable
internal fun rememberScreenFullscreen(watchingScreen: Boolean): ScreenFullscreen {
    val context = LocalContext.current
    val activity = remember(context) { context.findActivity() }
    val configuration = LocalConfiguration.current
    val phone = configuration.smallestScreenWidthDp < 600 && activity?.isInMultiWindowMode == false && !LocalInPip.current
    val canTurn = watchingScreen && phone
    var expanded by rememberSaveable { mutableStateOf(false) }
    var forced by rememberSaveable { mutableStateOf<Held?>(null) }
    var held by remember { mutableStateOf<Held?>(null) }

    LaunchedEffect(watchingScreen) {
        if (!watchingScreen) {
            expanded = false
            forced = null
        }
    }
    DisposableEffect(canTurn) {
        val listener = object : OrientationEventListener(context) {
            override fun onOrientationChanged(degrees: Int) {
                held = when (degrees) {
                    in 0..30, in 330..359 -> Held.Upright
                    in 60..120, in 240..300 -> Held.Sideways
                    else -> return
                }
            }
        }
        if (canTurn) listener.enable()
        onDispose { listener.disable() }
    }
    LaunchedEffect(held, forced) {
        if (forced == null || forced != held) return@LaunchedEffect
        fun setting(name: String) = Settings.System.getInt(context.contentResolver, name, 0)
        if (setting(Settings.System.ACCELEROMETER_ROTATION) != 1) {
            if (forced == Held.Sideways) return@LaunchedEffect
            // Android updates the locked rotation only after the screen has turned
            delay(1000)
            if (setting(Settings.System.USER_ROTATION) % 2 != 0) return@LaunchedEffect
        }
        forced = null
        expanded = false
    }
    LaunchedEffect(activity, canTurn, forced) {
        activity?.requestedOrientation = when (forced.takeIf { canTurn }) {
            Held.Sideways -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            Held.Upright -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            null -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }
    DisposableEffect(activity) {
        onDispose { activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
    }

    return ScreenFullscreen(
        active = canTurn && (expanded || configuration.orientation == Configuration.ORIENTATION_LANDSCAPE),
        enter = if (canTurn) {
            {
                expanded = true
                forced = Held.Sideways
            }
        } else {
            null
        },
        exit = {
            expanded = false
            forced = Held.Upright
        },
    )
}

/** Hides the status and navigation bars while [hidden]; a swipe from the edge shows them for a moment */
@Composable
internal fun SystemBars(hidden: Boolean) {
    val view = LocalView.current
    val context = LocalContext.current
    val controller = remember(view, context) {
        val window = (view.parent as? DialogWindowProvider)?.window ?: context.findActivity()?.window
        window?.let { WindowCompat.getInsetsController(it, view) }
    }
    if (hidden) {
        DisposableEffect(controller) {
            controller?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller?.hide(WindowInsetsCompat.Type.systemBars())
            onDispose {
                controller?.show(WindowInsetsCompat.Type.systemBars())
                controller?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
            }
        }
    }
}

internal tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
