package chat.mudrix.android.ui.settings

import chat.mudrix.android.ui.touchTarget
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

object WhatsNew {
    data class Entry(val version: String, val markdown: String, val date: LocalDate?)

    private data class Note(val meta: Map<String, String>, val markdown: String)

    // <version>[.<lang>].md; a pre-release keeps its suffix: 26.11.0-next.2.md, 26.11.0-next.2.de.md
    private val fileName = Regex("""^(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*?)?)(?:\.([a-z]{2}))?\.md$""")
    private val frontmatter = Regex("""^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)""")
    private const val PREFS = "whats_new"
    private const val SEEN = "seen"

    fun latest(context: Context): Entry? {
        val files = context.assets.list("").orEmpty().filter { parseFileName(it) != null }.associateWith { name ->
            runCatching { context.assets.open(name).bufferedReader().use { it.readText() } }.getOrNull().orEmpty()
        }
        return select(files, Locale.getDefault().language)
    }

    /** The version and the language ("" for the default note) an asset's name stands for, or null when it is no note */
    internal fun parseFileName(name: String): Pair<String, String>? =
        fileName.matchEntire(name)?.let { it.groupValues[1] to it.groupValues[2] }

    /** Oldest first: the base numbers, then a pre-release before its stable release (-next.2 < -next.10 < stable) */
    internal fun compareVersions(a: String, b: String): Int {
        val baseA = a.substringBefore('-')
        val baseB = b.substringBefore('-')
        val numbersA = baseA.split('.')
        val numbersB = baseB.split('.')
        for (i in 0 until maxOf(numbersA.size, numbersB.size)) {
            val byNumber = compareNumbers(numbersA.getOrElse(i) { "0" }, numbersB.getOrElse(i) { "0" })
            if (byNumber != 0) return byNumber
        }
        val preA = a.substringAfter('-', "")
        val preB = b.substringAfter('-', "")
        // A stable release has no suffix and is the newer one
        if (preA.isEmpty() || preB.isEmpty()) return preA.isEmpty().compareTo(preB.isEmpty())
        val idsA = preA.split('.')
        val idsB = preB.split('.')
        for (i in 0 until maxOf(idsA.size, idsB.size)) {
            val x = idsA.getOrNull(i) ?: return -1
            val y = idsB.getOrNull(i) ?: return 1
            val numeric = x.all(Char::isDigit) && y.all(Char::isDigit)
            val diff = if (numeric) compareNumbers(x, y) else x.compareTo(y)
            if (diff != 0) return diff
        }
        return 0
    }

    /** Digit strings as numbers of any length: the longer one is larger once leading zeros are gone */
    private fun compareNumbers(a: String, b: String): Int {
        val x = a.trimStart('0')
        val y = b.trimStart('0')
        return if (x.length != y.length) x.length.compareTo(y.length) else x.compareTo(y)
    }

    /** The newest version's note in [language], or its default one; [files] is asset file name to raw text */
    internal fun select(files: Map<String, String>, language: String): Entry? {
        val notes = mutableMapOf<String, MutableMap<String, Note>>()
        for ((name, raw) in files) {
            val (version, lang) = parseFileName(name) ?: continue
            val text = raw.trim()
            if (text.isEmpty()) continue
            notes.getOrPut(version) { mutableMapOf() }[lang] = parse(text)
        }
        val newest = notes.keys.maxWithOrNull(Comparator(::compareVersions)) ?: return null
        val byLanguage = notes.getValue(newest)
        val fallback = byLanguage[""]
        val note = byLanguage[language] ?: fallback ?: return null
        if (note.markdown.isEmpty()) return null
        val date = (note.meta["date"] ?: fallback?.meta?.get("date"))?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        return Entry(newest, note.markdown, date)
    }

    private fun parse(text: String): Note {
        val match = frontmatter.find(text) ?: return Note(emptyMap(), text)
        val meta = match.groupValues[1].lines().mapNotNull { line ->
            val colon = line.indexOf(':')
            if (colon <= 0) return@mapNotNull null
            val value = line.substring(colon + 1).trim().trim('"', '\'')
            if (value.isEmpty()) null else line.substring(0, colon).trim() to value
        }.toMap()
        return Note(meta, text.substring(match.range.last + 1).trim())
    }

    /** Nothing is new to somebody who just installed the app: the first start only remembers the version */
    fun unseen(context: Context): Entry? {
        val entry = latest(context) ?: return null
        val seen = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(SEEN, null)
        if (seen == null) {
            markSeen(context, entry)
            return null
        }
        return entry.takeIf { seen != it.version }
    }

    fun markSeen(context: Context, entry: WhatsNew.Entry) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(SEEN, entry.version).apply()
    }
}

private const val CHANGELOG_URL = "https://github.com/kapsikkum/mudrix/releases"

private data class Social(val icon: String, val label: String, val url: String)

@Composable
fun WhatsNewSheet(entry: WhatsNew.Entry, onDismiss: () -> Unit) {
    val uriHandler = LocalUriHandler.current
    val subtitle = entry.date?.let {
        L10n.format("whatsNew.dateVersion", it.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG)), entry.version)
    } ?: L10n.format("whatsNew.version", entry.version)
    val socials = listOf(
        Social("globe-simple", "GitHub", "https://github.com/kapsikkum/mudrix"),
    )
    WizardSheet(onDismiss) {
        Row(
            Modifier.fillMaxWidth().padding(start = WZ.Space.space7, end = WZ.Space.space5, bottom = WZ.Space.space6),
            verticalAlignment = Alignment.Top,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
                Text(tr("whatsNew.title"), style = wizardFont(WZ.FontSize.xl, FontWeight.Bold), color = theme.textPrimary)
                Text(subtitle, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
            }
            IconLink("x", tr("common.close"), onDismiss)
        }
        Rule()
        Column(
            Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState()).padding(WZ.Space.space7),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        ) {
            entry.markdown.lines().filter { it.isNotBlank() }.forEachIndexed { index, line ->
                when {
                    line.startsWith("#") -> Row(
                        Modifier.padding(top = if (index == 0) WZ.Space.space0 else WZ.Space.space6),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
                    ) {
                        Text(inline(line.trimStart('#').trim()), style = wizardFont(WZ.FontSize.md, FontWeight.Bold), color = theme.accent)
                        Rule(Modifier.weight(1f).widthIn(min = WZ.Space.space8))
                    }
                    line.startsWith("- ") || line.startsWith("* ") -> Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                        Text("•", style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
                        Text(inline(line.drop(2)), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                    }
                    else -> Text(inline(line), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                }
            }
        }
        Rule()
        Row(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
        ) {
            socials.forEach { social -> IconLink(social.icon, social.label, { uriHandler.openUri(social.url) }) }
            Spacer(Modifier.weight(1f))
            Row(
                Modifier.clip(CircleShape).clickable { uriHandler.openUri(CHANGELOG_URL) }.padding(WZ.Space.space3),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            ) {
                Text(tr("whatsNew.fullChangelog"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                PhIcon("arrow-square-out", size = WZ.SizeIcon.sm, tint = theme.textMuted)
            }
        }
    }
}

@Composable
private fun IconLink(icon: String, label: String, onClick: () -> Unit) {
    Box(
        Modifier.touchTarget().size(WZ.Space.space9).clip(CircleShape).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(icon, tint = theme.textMuted, contentDescription = label)
    }
}

@Composable
private fun Rule(modifier: Modifier = Modifier.fillMaxWidth(), color: Color = theme.border) {
    Box(modifier.height(WZ.BorderWidth.thin).background(color))
}

@Composable
private fun inline(text: String): AnnotatedString {
    val linkStyle = TextLinkStyles(SpanStyle(color = theme.linkColor))
    return buildAnnotatedString {
        var last = 0
        for (match in Regex("""\*\*(.+?)\*\*|\[([^\]]+)]\(([^)\s]+)\)""").findAll(text)) {
            append(text.substring(last, match.range.first))
            val (bold, label, url) = match.destructured
            if (bold.isNotEmpty()) {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(bold) }
            } else {
                withLink(LinkAnnotation.Url(url, linkStyle)) { append(label) }
            }
            last = match.range.last + 1
        }
        append(text.substring(last))
    }
}
