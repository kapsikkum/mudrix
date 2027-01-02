package chat.mudrix.android.ui.room

import android.icu.lang.UCharacter
import android.icu.lang.UProperty
import android.net.Uri
import android.os.Build
import android.text.format.DateFormat
import android.text.format.Formatter
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit
import java.util.Locale
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.DisplayFormats
import chat.mudrix.android.matrix.TimeFormat
import chat.mudrix.android.matrix.MessageMention
import chat.mudrix.android.matrix.RoomMention
import chat.mudrix.android.ui.L10n
import uniffi.mudrix_core_ffi.linkLabel

/** Pills for mentions: [own] for you and whole-room mentions, [other] for everyone else */
data class MentionColors(val own: Color, val other: Color) {
    fun pill(isOwn: Boolean): SpanStyle {
        val color = if (isOwn) own else other
        return SpanStyle(color = color, background = color.copy(alpha = 0.18f), fontWeight = FontWeight.Bold)
    }
}

/** Links, mentions and spoilers in message text */
object MessageText {
    fun isEmojiOnly(text: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return false
        val points = text.codePoints().toArray()
        var found = false
        points.forEachIndexed { index, point ->
            val next = points.getOrNull(index + 1)
            val allowed = when {
                Character.isWhitespace(point) -> true
                point == 0x200D || point == 0xFE0F || point == 0x20E3 || point in 0xE0020..0xE007F -> true
                UCharacter.hasBinaryProperty(point, UProperty.EMOJI_PRESENTATION) ||
                    UCharacter.hasBinaryProperty(point, UProperty.EMOJI_MODIFIER) -> true.also { found = true }
                UCharacter.hasBinaryProperty(point, UProperty.EMOJI) && (next == 0xFE0F || next == 0x20E3) -> true.also { found = true }
                else -> false
            }
            if (!allowed) return false
        }
        return found
    }

    private data class Match(val start: Int, val end: Int, val url: String)

    private val fence = Regex("^ {0,3}(`{3,}|~{3,})(.*)$")
    private val inlineCode = Regex("(?<!`)(`+)(?!`)[\\s\\S]*?[^`]\\1(?!`)")

    /** Fenced code blocks and inline code spans, whose links stay plain text */
    private fun codeRanges(text: String): List<IntRange> {
        val ranges = mutableListOf<IntRange>()
        var offset = 0
        var open: Triple<Int, Char, Int>? = null
        for (line in text.split('\n')) {
            val groups = fence.matchEntire(line)?.groupValues
            val marker = groups?.get(1)
            val info = groups?.get(2).orEmpty()
            if (open != null) {
                if (marker != null && marker[0] == open.second && marker.length >= open.third && info.isBlank()) {
                    ranges += open.first until offset + line.length
                    open = null
                }
            } else if (marker != null && !(marker[0] == '`' && '`' in info)) {
                open = Triple(offset, marker[0], marker.length)
            }
            offset += line.length + 1
        }
        open?.let { ranges += it.first until text.length }
        val unfenced = StringBuilder(text)
        for (range in ranges) for (i in range) unfenced[i] = ' '
        return ranges + inlineCode.findAll(unfenced).map { it.range }
    }

    // The same rules as the web's findUrls: only links typed with http(s)://, so file names (test.png),
    // bare domains and Matrix IDs aren't links; the sentence's own punctuation isn't part of the link
    private val webCandidate = Regex("""https?://[^\s<>"`]+""", RegexOption.IGNORE_CASE)
    private val trailingPunctuation = Regex("""[.,;:!?'*_~\]})>…]$""")
    private val closingBrackets = mapOf(')' to '(', ']' to '[', '}' to '{')

    private fun trimUrl(candidate: String): String {
        var url = candidate
        while (trailingPunctuation.containsMatchIn(url)) {
            val last = url.last()
            val opening = closingBrackets[last]
            // A bracket that closes one opened inside the link belongs to it
            if (opening != null && url.count { it == opening } >= url.count { it == last }) break
            url = url.dropLast(1)
        }
        return url
    }

    private fun webLinks(text: String): List<Match> = webCandidate.findAll(text).mapNotNull { match ->
        val url = trimUrl(match.value)
        if (Uri.parse(url).host.isNullOrEmpty()) return@mapNotNull null
        Match(match.range.first, match.range.first + url.length, url)
    }.toList()

    private fun links(text: String): List<Match> {
        val code = codeRanges(text)
        val uris = RoomLinks.matrixUriPattern.findAll(text).mapNotNull { m ->
            RoomLinks.matrixTo(m.value)?.let { Match(m.range.first, m.range.last + 1, it) }
        }.toList()
        val web = webLinks(text).filter { link -> uris.none { link.start < it.end && it.start < link.end } }
        return (web + uris)
            .filter { link -> code.none { link.start <= it.last && it.first < link.end } }
            .sortedBy { it.start }
    }

    /**
     * The text with tappable links (shortened when [prettifyLinks] is on), [mentions] and
     * whole-room mentions as pills when [mentionColors] is set (tapping one calls [onMention], else opens matrix.to).
     * Links to rooms and messages become pills named by [roomName] (tapping one calls [onRoomLink]), and bare links to
     * users become mention pills.
     */
    fun attributed(
        text: String,
        prettifyLinks: Boolean,
        linkColor: Color,
        mentions: List<MessageMention> = emptyList(),
        mentionColors: MentionColors? = null,
        onMention: ((String) -> Unit)? = null,
        onRoomLink: ((String) -> Unit)? = null,
        roomName: ((link: String, text: String) -> String?)? = null,
    ): AnnotatedString {
        val parts = mutableListOf<Pair<String, String?>>()
        val pills = mutableSetOf<Int>()
        val users = mutableMapOf<Int, String>()
        var cursor = 0
        for (match in links(text)) {
            if (match.start > cursor) parts += text.substring(cursor, match.start) to null
            val original = text.substring(match.start, match.end)
            val user = RoomLinks.userId(match.url)?.takeIf { mentionColors != null && RoomLinks.isBare(match.url, original) }
            if (user != null) users[parts.size] = user
            val pill = user ?: if (roomName != null) RoomLinks.pillLabel(match.url, original, roomName(match.url, original)) else null
            if (pill != null) pills += parts.size
            parts += (pill ?: if (prettifyLinks) linkLabel(match.url, match.url) ?: original else original) to match.url
            cursor = match.end
        }
        if (cursor < text.length) parts += text.substring(cursor) to null
        val shown = parts.joinToString("") { it.first }
        val linked = mutableListOf<IntRange>()
        return buildAnnotatedString {
            var offset = 0
            for ((index, part) in parts.withIndex()) {
                val (segment, url) = part
                val range = offset until offset + segment.length
                if (url != null) {
                    val styles = if (index in pills && mentionColors != null) {
                        TextLinkStyles(mentionColors.pill(isOwn = false))
                    } else {
                        // The underline is the affordance: the colour alone is never the only signal.
                        TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline))
                    }
                    val user = users[index]
                    // A room or message link opens in the app (its preview when not joined) instead of the browser
                    pushLink(
                        if (user != null && onMention != null) {
                            LinkAnnotation.Clickable(user, styles) { onMention(user) }
                        } else if (onRoomLink != null && RoomLinks.permalink(url) != null) {
                            LinkAnnotation.Clickable(url, styles) { onRoomLink(url) }
                        } else {
                            LinkAnnotation.Url(url, styles)
                        },
                    )
                    append(segment)
                    pop()
                    linked += range
                } else {
                    append(segment)
                }
                offset += segment.length
            }
            if (mentionColors != null) {
                for ((range, mention) in mentionRanges(shown, mentions)) {
                    if (linked.any { it.overlaps(range) }) continue
                    val pill = mentionColors.pill(mention?.isOwn != false)
                    if (mention == null) {
                        addStyle(pill, range.first, range.last + 1)
                        continue
                    }
                    val styles = TextLinkStyles(pill)
                    if (onMention != null) {
                        addLink(LinkAnnotation.Clickable(mention.userId, styles) { onMention(mention.userId) }, range.first, range.last + 1)
                    } else {
                        addLink(LinkAnnotation.Url("https://matrix.to/#/${mention.userId}", styles), range.first, range.last + 1)
                    }
                }
            }
        }
    }

    /** Each mention's label in order, then every @room, @everyone or @all (with no mention) */
    private fun mentionRanges(text: String, mentions: List<MessageMention>): List<Pair<IntRange, MessageMention?>> {
        val result = mutableListOf<Pair<IntRange, MessageMention?>>()
        var cursor = 0
        for (mention in mentions) {
            val start = text.indexOf(mention.label, cursor)
            if (start < 0) continue
            result += (start until start + mention.label.length) to mention
            cursor = start + mention.label.length
        }
        for (range in RoomMention.ranges(text)) {
            if (result.none { it.first.overlaps(range) }) result += range to null
        }
        return result
    }

    private fun IntRange.overlaps(other: IntRange) = first <= other.last && other.first <= last

    /** The first http(s) link that isn't a matrix.to link, for the link preview */
    fun firstPreviewURL(text: String): String? = links(text).map { it.url }.firstOrNull { url ->
        val uri = Uri.parse(url)
        (uri.scheme?.lowercase() == "http" || uri.scheme?.lowercase() == "https") && uri.host?.lowercase() != "matrix.to"
    }

    /** The first web link as typed, for attaching its preview (MSC4095 matches it in the body) */
    fun firstTypedLink(text: String): String? = links(text).map { text.substring(it.start, it.end) }.firstOrNull { typed ->
        val uri = Uri.parse(typed)
        (uri.scheme?.lowercase() == "http" || uri.scheme?.lowercase() == "https") && uri.host?.lowercase() != "matrix.to"
    }

    fun allWebURLs(text: String): List<String> = links(text).map { it.url }.filter {
        val scheme = Uri.parse(it).scheme?.lowercase()
        scheme == "http" || scheme == "https"
    }
}

/** Styles every @room, @everyone and @all, but not in a link nor in the [except] ranges */
internal fun AnnotatedString.Builder.pillRoomMentions(pill: SpanStyle, except: List<IntRange>) {
    val shown = toAnnotatedString()
    for (range in RoomMention.ranges(shown.text)) {
        if (shown.hasLinkAnnotations(range.first, range.last + 1)) continue
        if (except.any { it.first <= range.last && range.first <= it.last }) continue
        addStyle(pill, range.first, range.last + 1)
    }
}

/** Long-pressing anything inside a message opens its menu; media taps use it so they don't swallow it */
internal val LocalMessageLongPress = compositionLocalOf<(() -> Unit)?> { null }

internal val LocalLinkLongPress = compositionLocalOf<((String) -> Unit)?> { null }

/** Plays GIFs in previews regardless of the autoplay setting */
internal val LocalAnimatesMedia = compositionLocalOf { false }

internal object Formats {
    private val zone get() = ZoneId.systemDefault()
    private val locale get() = Locale.getDefault()
    private val prefs get() = MudrixApplication.instance.prefs

    /** "14:05" or "2:05 PM", as the time format setting says (the device's own by default) */
    fun time(instant: Instant): String {
        val time = instant.atZone(zone)
        val skeleton = when (prefs.timeFormat) {
            TimeFormat.auto -> return cached("auto") { DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(it) }.format(time)
            TimeFormat.h12 -> "hm"
            TimeFormat.h24 -> "Hm"
        }
        return cached(skeleton) { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(it, skeleton), it) }.format(time)
    }

    // Every row asks for its time while it is composed; building a pattern each time shows up in scrolling
    private val formatters = java.util.concurrent.ConcurrentHashMap<String, Pair<Locale, DateTimeFormatter>>()

    private fun cached(key: String, build: (Locale) -> DateTimeFormatter): DateTimeFormatter {
        val current = locale
        formatters[key]?.let { (loc, formatter) -> if (loc == current) return formatter }
        return build(current).also { formatters[key] = current to it }
    }

    /** The date in the numeric form the date format setting asks for, or null for the localised one */
    private fun numericDate(instant: Instant): String? = DisplayFormats.numericDate(instant.atZone(zone).toLocalDate(), prefs.dateFormat)

    fun abbreviatedDate(instant: Instant): String =
        numericDate(instant) ?: DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).format(instant.atZone(zone))

    fun abbreviatedDateTime(instant: Instant): String =
        numericDate(instant)?.let { "$it ${time(instant)}" }
            ?: DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale).format(instant.atZone(zone))

    /** "October 2026", the heading of a month in a room's media */
    fun monthYear(instant: Instant): String =
        cached("yMMMM") { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(it, "yMMMM"), it) }.format(instant.atZone(zone))

    /** "October 31, 2026", with [weekday] "Saturday, October 31, 2026"; a numeric date format is kept as it is */
    fun longDate(instant: Instant, weekday: Boolean = false): String {
        val skeleton = if (weekday) "EEEEMMMMdy" else "MMMMdy"
        return numericDate(instant)
            ?: cached(skeleton) { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(it, skeleton), it) }.format(instant.atZone(zone))
    }

    fun isToday(instant: Instant): Boolean = instant.atZone(zone).toLocalDate() == LocalDate.now(zone)

    fun isYesterday(instant: Instant): Boolean = instant.atZone(zone).toLocalDate() == LocalDate.now(zone).minusDays(1)

    /** The time today, "Yesterday", the weekday for the last six days, else a short date */
    fun recent(instant: Instant, today: LocalDate): String {
        val days = ChronoUnit.DAYS.between(instant.atZone(zone).toLocalDate(), today)
        return when {
            days <= 0 -> time(instant)
            days == 1L -> L10n.format("timeline.dateYesterday")
            days <= 6 -> cached("EEEE") { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(it, "EEEE"), it) }.format(instant.atZone(zone))
            else -> numericDate(instant)
                ?: cached("yyMMdd") { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(it, "yyMMdd"), it) }.format(instant.atZone(zone))
        }
    }

    /** "1:05" */
    fun duration(seconds: Double): String {
        val total = seconds.toLong()
        val hours = total / 3600
        val minutes = (total % 3600) / 60
        val secs = total % 60
        return if (hours > 0) String.format(locale, "%d:%02d:%02d", hours, minutes, secs) else String.format(locale, "%d:%02d", minutes, secs)
    }

    fun fileSize(bytes: Long): String = Formatter.formatShortFileSize(MudrixApplication.instance, bytes)
}
