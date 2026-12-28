package chat.mudrix.android.ui.composer

import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min

/** Sizes the panel docked under the composer in the keyboard's place (emoji picker, "+" actions) */
internal object ComposerDock {
    /**
     * The keyboard's height in pixels once it rests fully open, or 0 while it is closed or still
     * moving: a frame caught halfway through closing is not a height the panel should take
     */
    fun settledKeyboard(ime: Int, target: Int, navigation: Int): Int =
        if (ime == target && ime > navigation) ime else 0

    /**
     * The remembered keyboard height, or a share of the screen when none is known or it is too short to
     * show a row of the panel (a hardware keyboard's bar). The floor is capped so that a short keyboard
     * on a tall screen still counts
     */
    fun panelHeight(saved: Dp?, screenHeight: Dp): Dp =
        saved?.takeIf { it >= min(screenHeight * 0.2f, 160.dp) } ?: (screenHeight * 0.45f)
}
