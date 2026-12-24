package chat.mudrix.android.ui.room

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.em
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.android.matrix.MessageLayout
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.MemberSummary
import chat.mudrix.tokens.WZ

private const val KEY = "timeline.memberSummary"

/**
 * [entries] without the ones folded into a member summary the reader hasn't opened. The first
 * entry of a run stays: it shows the summary line, and the run's own rows once [expanded] has it.
 */
internal fun withoutCollapsedMembers(entries: List<ChatEntry>, expanded: Set<String>): List<ChatEntry> {
    val heads = entries.mapNotNullTo(HashSet()) { e -> e.id.takeIf { e.memberSummary != null && e.memberGroup == it } }
    if (heads.isEmpty()) return entries
    return entries.filter { e -> e.memberGroup.let { it == null || it == e.id || it !in heads || it in expanded } }
}

/** "a, b and c" */
private fun joinList(items: List<String>): String = when (items.size) {
    0 -> ""
    1 -> items[0]
    else -> L10n.format("$KEY.pair", items.dropLast(1).joinToString(", "), items.last())
}

/** "Ana and Ben joined, Cy left" */
fun memberSummaryText(summary: MemberSummary): String =
    summary.parts.joinToString(", ") { part ->
        val names = part.users.map { it.name ?: it.userId }
        val who = when (names.size) {
            0 -> ""
            1 -> names[0]
            2 -> L10n.format("$KEY.pair", names[0], names[1])
            else -> L10n.plural("$KEY.others", names.size - 1, names[0], names.size - 1)
        }
        val form = if (part.users.size == 1) "one" else "many"
        val changes = joinList(
            part.changes.map { L10n.plural("$KEY.$form.${it.kind.name}", it.count.toInt(), it.count.toInt()) },
        )
        L10n.format("$KEY.part", who, changes)
    }

/** Where message text starts, so system lines line up with it */
@Composable
fun timelineTextStart(): Dp =
    if (LocalPrefs.current.messageLayout == MessageLayout.compact) {
        WZ.Space.space6
    } else {
        WZ.Space.space6 + WZ.SizeAvatar.md + WZ.Space.space5
    }

private data class InlineAvatar(val name: String, val avatarUrl: String?, val userId: String)

private const val AVATARS_ID = "memberAvatars"
private const val TRAILING_ID = "memberTrailing"
private const val AVATAR_EM = 1.25f
private const val AVATAR_STEP = 0.75f

/** [text] after a row of overlapping avatars, sized to the text, with an optional icon at the end */
@Composable
private fun InlineAvatarText(
    text: String,
    people: List<InlineAvatar>,
    modifier: Modifier = Modifier,
    trailing: (@Composable (Dp) -> Unit)? = null,
) {
    val ring = theme.bgPrimary
    val content = buildAnnotatedString {
        if (people.isNotEmpty()) {
            appendInlineContent(AVATARS_ID, " ")
            append(" ")
        }
        append(text)
        if (trailing != null) {
            if (text.isNotEmpty()) append(" ")
            appendInlineContent(TRAILING_ID, " ")
        }
    }
    val inline = buildMap {
        if (people.isNotEmpty()) {
            val width = (AVATAR_EM * (1 + AVATAR_STEP * (people.size - 1))).em
            put(AVATARS_ID, InlineTextContent(Placeholder(width, AVATAR_EM.em, PlaceholderVerticalAlign.TextCenter)) {
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    val size = maxHeight
                    people.forEachIndexed { index, person ->
                        Box(
                            Modifier
                                .offset(x = size * AVATAR_STEP * index)
                                .size(size)
                                .border(WZ.BorderWidth.thin, ring, CircleShape),
                        ) {
                            Avatar(person.name, person.avatarUrl, size, id = person.userId)
                        }
                    }
                }
            })
        }
        if (trailing != null) {
            put(TRAILING_ID, InlineTextContent(Placeholder(AVATAR_EM.em, AVATAR_EM.em, PlaceholderVerticalAlign.TextCenter)) {
                BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { trailing(maxHeight) }
            })
        }
    }
    Text(
        content,
        modifier,
        style = wizardFont(WZ.FontSize.sm),
        color = theme.textMuted,
        inlineContent = inline,
    )
}

/** One line for a run of joins, leaves and profile changes; tapping it shows or hides the run */
@Composable
fun MemberSummaryRow(summary: MemberSummary, expanded: Boolean, onToggle: () -> Unit) {
    val text = remember(summary) { memberSummaryText(summary) }
    val people = remember(summary) {
        summary.parts.flatMap { it.users }.distinctBy { it.userId }.take(5).map { InlineAvatar(it.name ?: it.userId, it.avatarUrl, it.userId) }
    }
    val turn by animateFloatAsState(if (expanded) 180f else 0f, label = "memberSummaryCaret")
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(
                onClickLabel = tr(if (expanded) "common.collapse" else "common.expand"),
                role = Role.Button,
                onClick = onToggle,
            )
            .padding(start = timelineTextStart(), end = WZ.Space.space6, top = WZ.Space.space2, bottom = WZ.Space.space2),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        InlineAvatarText(
            if (expanded) tr("common.collapse") else text,
            if (expanded) emptyList() else people,
            Modifier.weight(1f).alignByBaseline(),
        )
        InlineAvatarText("", emptyList(), Modifier.alignByBaseline()) { size ->
            PhIcon("caret-down", size = size, tint = theme.textMuted, modifier = Modifier.rotate(turn))
        }
    }
}
