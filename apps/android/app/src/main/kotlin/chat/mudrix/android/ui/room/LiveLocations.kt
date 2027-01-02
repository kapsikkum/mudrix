package chat.mudrix.android.ui.room

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import chat.mudrix.android.matrix.LiveLocationStatus
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.timeAgoText
import chat.mudrix.android.ui.touchTarget
import chat.mudrix.android.ui.tr
import chat.mudrix.core.LiveLocationView
import chat.mudrix.tokens.WZ

/** Until when the share runs and how old its place is, kept current while it shows */
@Composable
private fun LiveLocationStatusText(share: LiveLocationView) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(share.place) {
        while (true) {
            now = System.currentTimeMillis()
            delay(30_000)
        }
    }
    val status = LiveLocationStatus.of(share, now) ?: return
    val until = if (status.endsAnotherDay) Formats.abbreviatedDateTime(status.until) else Formats.time(status.until)
    val style = wizardFont(WZ.FontSize.sm)
    Text(L10n.format("timeline.liveLocation.until", until), style = style, color = theme.textMuted)
    Text(
        status.updated?.let { L10n.format("timeline.liveLocation.updated", timeAgoText(it, now)) } ?: tr("timeline.liveLocation.waiting"),
        style = style,
        color = theme.textMuted,
    )
}

@Composable
private fun StopSharing(onStop: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var stopping by remember { mutableStateOf(false) }
    Text(
        tr("timeline.liveLocation.stop"),
        Modifier
            .touchTarget()
            .clip(RoundedCornerShape(WZ.Radius.md))
            .clickable(enabled = !stopping) {
                stopping = true
                scope.launch {
                    try {
                        onStop()
                    } finally {
                        stopping = false
                    }
                }
            }
            .padding(WZ.Space.space3),
        style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
        color = if (stopping) theme.textMuted else theme.danger,
    )
}

/** The message of someone sharing where they are for a while; a tap opens their last place on a map */
@Composable
fun LiveLocationMessageView(share: LiveLocationView, onStop: (suspend () -> Unit)?) {
    val context = LocalContext.current
    val place = share.place
    Column(
        Modifier
            .width(WZ.Size.sidebar)
            .clip(RoundedCornerShape(WZ.Radius.lg))
            .background(theme.fill)
            .then(if (place != null) Modifier.messageTap { openOnMap(context, place.latitude, place.longitude) } else Modifier)
            .padding(WZ.Space.space4),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            PhIcon("map-pin", PhWeight.fill, tint = if (share.ended) theme.textMuted else theme.accent)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
                Text(
                    tr(if (share.ended) "timeline.liveLocation.ended" else "timeline.liveLocation.title"),
                    style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                    color = if (share.ended) theme.textMuted else theme.textPrimary,
                )
                LiveLocationStatusText(share)
            }
            if (place != null) PhIcon("arrow-square-out", tint = theme.textMuted)
        }
        if (share.isOwn && !share.ended && onStop != null) StopSharing(onStop)
    }
}

/** Who shares where they are in the room now: their messages may be far up */
@Composable
fun LiveLocationBar(shares: List<LiveLocationView>, onStop: suspend () -> Unit) {
    if (shares.isEmpty()) return
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().background(theme.bgTertiary)) {
        Column(Modifier.heightIn(max = 144.dp).verticalScroll(rememberScrollState())) {
            shares.forEach { share ->
                key(share.eventId) {
                    val place = share.place
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .then(if (place != null) Modifier.clickable { openOnMap(context, place.latitude, place.longitude) } else Modifier)
                            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3),
                        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PhIcon("map-pin", PhWeight.fill, tint = theme.accent, contentDescription = tr("timeline.liveLocation.title"))
                        Column(Modifier.weight(1f)) {
                            Text(
                                if (share.isOwn) tr("nav.you") else share.userName ?: share.userId,
                                style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                                color = theme.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            LiveLocationStatusText(share)
                        }
                        if (share.isOwn) StopSharing(onStop)
                        if (place != null) PhIcon("arrow-square-out", tint = theme.textMuted)
                    }
                }
            }
        }
        HorizontalDivider(color = theme.border)
    }
}
