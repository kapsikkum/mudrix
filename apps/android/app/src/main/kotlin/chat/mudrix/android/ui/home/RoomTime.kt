package chat.mudrix.android.ui.home

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.text.format.DateFormat
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleStartEffect
import chat.mudrix.android.matrix.DisplayFormats
import chat.mudrix.android.matrix.RecentDay
import chat.mudrix.android.ui.room.Formats
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** What the room times depend on besides the rooms, kept once for all rows */
internal object RoomClock {
    data class Reading(val today: LocalDate, val zone: ZoneId, val hours24: Boolean?)

    var reading by mutableStateOf(read(null))
        private set

    private fun read(context: Context?): Reading {
        val zone = ZoneId.systemDefault()
        return Reading(LocalDate.now(zone), zone, context?.let(DateFormat::is24HourFormat))
    }

    /** Keeps the times right past midnight and when the time zone or the device's clock format changes */
    @Composable
    fun Follow() {
        val context = LocalContext.current
        LifecycleStartEffect(context) {
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    reading = read(context)
                }
            }
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_DATE_CHANGED)
                addAction(Intent.ACTION_TIMEZONE_CHANGED)
                // Also sent when the 24-hour switch changes
                addAction(Intent.ACTION_TIME_CHANGED)
            }
            ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
            reading = read(context)
            onStopOrDispose { context.unregisterReceiver(receiver) }
        }
    }
}

/** When a room's latest message was sent: the time today, "Yesterday", the weekday within a week, else the date */
@Composable
internal fun RoomTime(time: Instant, onArt: Boolean) {
    val clock = RoomClock.reading
    val day = DisplayFormats.recentDay(time, clock.today, clock.zone)
    val text = when (day) {
        RecentDay.Today -> Formats.time(time)
        RecentDay.Yesterday -> tr("timeline.dateYesterday")
        RecentDay.ThisWeek -> Formats.weekday(time)
        RecentDay.Older -> Formats.shortDate(time)
    }
    // Digits and slashes read badly, so TalkBack gets the date in words
    val spoken = if (day == RecentDay.Older) Formats.longDate(time) else null
    Text(
        text,
        if (spoken != null) Modifier.semantics { contentDescription = spoken } else Modifier,
        // The time sits on the art itself, whatever the theme
        style = wizardFont(WZ.FontSize.sm).copy(
            shadow = if (onArt) Shadow(Color.Black.copy(alpha = 0.8f), Offset(0f, 1f), blurRadius = 6f) else null,
        ),
        color = if (onArt) Color.White else theme.textMuted,
        maxLines = 1,
        softWrap = false,
    )
}
