package chat.mudrix.android.ui.composer

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

/** [ComposerDock]: which keyboard heights are remembered and how tall the docked panel opens */
class ComposerDockTest {
    @Test
    fun onlyAKeyboardRestingOpenIsMeasured() {
        assertEquals(840, ComposerDock.settledKeyboard(ime = 840, target = 840, navigation = 48))
        // Closing: the target is already 0 while the keyboard is partway down
        assertEquals(0, ComposerDock.settledKeyboard(ime = 12, target = 0, navigation = 48))
        // Opening: not there yet
        assertEquals(0, ComposerDock.settledKeyboard(ime = 300, target = 840, navigation = 48))
        // Closed, and a keyboard no taller than the gesture bar
        assertEquals(0, ComposerDock.settledKeyboard(ime = 0, target = 0, navigation = 48))
        assertEquals(0, ComposerDock.settledKeyboard(ime = 48, target = 48, navigation = 48))
    }

    @Test
    fun panelTakesTheKeyboardHeightOrAShareOfTheScreen() {
        assertEquals(300.dp, ComposerDock.panelHeight(300.dp, 800.dp))
        assertEquals(360.dp, ComposerDock.panelHeight(null, 800.dp))
        // A height too short to show the panel (a hardware keyboard's bar) is not used
        assertEquals(360.dp, ComposerDock.panelHeight(4.dp, 800.dp))
        assertEquals(360.dp, ComposerDock.panelHeight(48.dp, 800.dp))
        assertEquals(360.dp, ComposerDock.panelHeight(159.dp, 800.dp))
        assertEquals(160.dp, ComposerDock.panelHeight(160.dp, 800.dp))
        // A short screen (landscape) lowers the floor with it
        assertEquals(150.dp, ComposerDock.panelHeight(150.dp, 400.dp))
        // A tall screen does not raise it: a compact keyboard on a tablet is still a keyboard
        assertEquals(260.dp, ComposerDock.panelHeight(260.dp, 1366.dp))
    }
}
