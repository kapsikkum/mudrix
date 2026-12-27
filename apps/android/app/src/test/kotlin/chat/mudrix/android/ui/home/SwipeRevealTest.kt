package chat.mudrix.android.ui.home

import org.junit.Assert.assertEquals
import org.junit.Test

class SwipeRevealTest {
    @Test
    fun aDragToTheRightPaintsOnlyTheLeftSide() {
        assertEquals(0f..140f, SwipeReveal.span(width = 400f, gutter = 40f, offset = 100f, fromLeft = true))
    }

    @Test
    fun aDragToTheLeftPaintsOnlyTheRightSide() {
        assertEquals(260f..400f, SwipeReveal.span(width = 400f, gutter = 40f, offset = -100f, fromLeft = false))
    }

    @Test
    fun aRowHeldNearCentreLeavesTheFarGutterUnpainted() {
        assertEquals(0f..41f, SwipeReveal.span(width = 400f, gutter = 40f, offset = 1f, fromLeft = true))
        assertEquals(359f..400f, SwipeReveal.span(width = 400f, gutter = 40f, offset = -1f, fromLeft = false))
    }

    @Test
    fun aPlainRowPaintsExactlyWhatTheDragUncovers() {
        assertEquals(0f..100f, SwipeReveal.span(width = 400f, gutter = 0f, offset = 100f, fromLeft = true))
    }

    @Test
    fun theSpanRunsUnderTheRowByTheOverlap() {
        assertEquals(0f..160f, SwipeReveal.span(width = 400f, gutter = 40f, offset = 100f, fromLeft = true, overlap = 20f))
        assertEquals(240f..400f, SwipeReveal.span(width = 400f, gutter = 40f, offset = -100f, fromLeft = false, overlap = 20f))
    }

    @Test
    fun theSpanNeverLeavesTheRow() {
        assertEquals(0f..400f, SwipeReveal.span(width = 400f, gutter = 40f, offset = 900f, fromLeft = true))
        assertEquals(0f..400f, SwipeReveal.span(width = 400f, gutter = 40f, offset = -900f, fromLeft = false))
    }
}
