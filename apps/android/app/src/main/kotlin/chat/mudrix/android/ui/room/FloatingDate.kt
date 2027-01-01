package chat.mudrix.android.ui.room

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.voice.floatingGlass
import chat.mudrix.tokens.WZ
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

private const val LINGER_MS = 1000L
private const val FLING_GAP_MS = 100L

/** "Today", "Yesterday" or the date, for the chat's date lines and the floating date (which has room for the [weekday]) */
@Composable
internal fun dayText(day: Instant, weekday: Boolean = false): String = when {
    Formats.isToday(day) -> tr("timeline.dateToday")
    Formats.isYesterday(day) -> tr("timeline.dateYesterday")
    else -> Formats.longDate(day, weekday)
}

/** When each row was sent, by its key in the list */
internal fun rowTimes(items: List<TimelineItem>): Map<Any, Instant> = items.associate { item ->
    item.key to when (item) {
        is TimelineItem.Single -> item.entry.timestamp
        is TimelineItem.Fold -> item.entries.first().timestamp
    }
}

/**
 * The day of the topmost message that reaches below [covered], the height hidden at the top. The list is
 * reversed, so the last of the [visible] rows is the topmost and offsets count from the bottom. Rows without a
 * time (loading placeholders, uploads) are passed over.
 */
internal fun topDay(visible: List<LazyListItemInfo>, viewportEnd: Int, covered: Float, times: Map<Any, Instant>, zone: ZoneId): LocalDate? =
    visible.asReversed().firstNotNullOfOrNull { row ->
        times[row.key]?.takeIf { viewportEnd - row.offset > covered }
    }?.atZone(zone)?.toLocalDate()

/**
 * Calls [onChange] with true when a drag starts and with false [linger] ms after it and its fling end.
 * A scroll that no drag started never shows anything.
 */
internal suspend fun followDrags(dragged: Flow<Boolean>, scrolling: Flow<Boolean>, linger: Long = LINGER_MS, onChange: (Boolean) -> Unit) {
    var shown = false
    dragged.collectLatest { isDragged ->
        if (isDragged) {
            shown = true
            onChange(true)
        } else if (shown) {
            // The fling is a scroll of its own, which starts a moment after the drag's has ended
            do {
                scrolling.first { !it }
            } while (withTimeoutOrNull(FLING_GAP_MS) { scrolling.first { it } } != null)
            delay(linger - FLING_GAP_MS)
            shown = false
            onChange(false)
        }
    }
}

/** The day of the messages at the top, shown while you scroll. The date lines already tell it to screen readers. */
@Composable
internal fun FloatingDate(listState: LazyListState, items: List<TimelineItem>) {
    val isDragged by listState.interactionSource.collectIsDraggedAsState()
    var scrolling by remember { mutableStateOf(false) }
    var bottom by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(listState) {
        followDrags(snapshotFlow { isDragged }, snapshotFlow { listState.isScrollInProgress }) { scrolling = it }
    }
    val times = remember(items) { rowTimes(items) }
    // Read on every scrolled pixel, but only a new day recomposes
    val day by remember(listState, times) {
        derivedStateOf {
            if (!scrolling) return@derivedStateOf null
            val info = listState.layoutInfo
            topDay(info.visibleItemsInfo, info.viewportEndOffset, bottom, times, ZoneId.systemDefault())
        }
    }
    // Kept while it fades out
    var shownDay by remember { mutableStateOf<LocalDate?>(null) }
    day?.let { shownDay = it }
    val style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold)
    Box(
        Modifier
            .fillMaxWidth()
            .padding(vertical = WZ.Space.space3)
            .onGloballyPositioned { bottom = it.positionInParent().y + it.size.height }
            .clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        // Holds the place, so what the date will cover is known before it shows
        Text(" ", Modifier.padding(vertical = WZ.Space.space2), style = style)
        AnimatedVisibility(
            scrolling && shownDay != null && (listState.canScrollForward || listState.canScrollBackward),
            Modifier.matchParentSize().wrapContentWidth().wrapContentHeight(unbounded = true),
            enter = fadeIn(),
            exit = fadeOut(),
        ) {
            Text(
                shownDay?.let { dayText(it.atStartOfDay(ZoneId.systemDefault()).toInstant(), weekday = true) }.orEmpty(),
                // Fading cuts off everything outside the bounds, so the shadow needs room
                Modifier.padding(WZ.Space.space6).floatingGlass().padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space2),
                style = style,
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
