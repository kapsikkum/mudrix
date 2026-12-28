package chat.mudrix.android.matrix

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The chat list row's standard height at each density (#416), matching iOS's `RoomRowMetricsTests` */
class RoomRowMetricsTest {
    @Test
    fun theDefaultRowIs56dpBeforeTheInterRowGap() {
        assertEquals(44.dp, RoomRowMetrics.avatarSize(Density.default))
        assertEquals(6.dp, RoomRowMetrics.rowPadding(Density.default))
        assertEquals(56.dp, RoomRowMetrics.minHeight(Density.default))
    }

    @Test
    fun everyDensityKeepsItsAvatarPlusPaddingHeight() {
        assertEquals(44.dp, RoomRowMetrics.minHeight(Density.compact))
        assertEquals(76.dp, RoomRowMetrics.minHeight(Density.spacious))
        for (density in Density.entries) {
            assertEquals(
                RoomRowMetrics.avatarSize(density) + RoomRowMetrics.rowPadding(density) * 2,
                RoomRowMetrics.minHeight(density),
            )
            // Never below a comfortable tap target, at any density
            assertTrue(RoomRowMetrics.minHeight(density) >= 44.dp)
        }
    }

    @Test
    fun denserRowsAreShorter() {
        assertTrue(RoomRowMetrics.minHeight(Density.compact) < RoomRowMetrics.minHeight(Density.default))
        assertTrue(RoomRowMetrics.minHeight(Density.default) < RoomRowMetrics.minHeight(Density.spacious))
    }
}
