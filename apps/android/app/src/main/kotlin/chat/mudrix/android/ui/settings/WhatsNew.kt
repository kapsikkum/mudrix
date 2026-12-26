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

    // <version>[.<lang>].md; a pre-release keeps its suffix: 26.12.21-next.1.md, 26.12.21-next.1.de.md
    // (the same pattern as the web's whatsNew.ts)
    private val fileName = Regex("""^(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*?)?)(?:\.([a-z]{2}))?\.md$""")
    private val versionPattern = Regex("""\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?""")
    // The newline before the closing --- is optional, so an empty frontmatter (---\n---) also matches
    private val frontmatter = Regex("""^---\r?\n([\s\S]*?)(?:\r?\n)?---(?:\r?\n|$)""")
    private const val PREFS = "whats_new"
    private const val SEEN = "seen"
    private const val SEEN_VERSIONS = "seen_versions"

    fun latest(context: Context): Entry? {
        val files = context.assets.list("").orEmpty()
            .filter { parseFileName(it) != null }
            .mapNotNull { name ->
                runCatching { context.assets.open(name).bufferedReader().use { it.readText() } }.getOrNull()
                    ?.let { name to it }
            }
        // versionName is the full version from package.json, suffix included (app/build.gradle.kts)
        val current = runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }
            .getOrNull().orEmpty()
        return entryFromFiles(files, current.ifEmpty { "0.0.0" }, Locale.getDefault().language)
    }

    internal fun entryFromFiles(files: List<Pair<String, String>>, currentVersion: String, language: String): Entry? {
        val notes = mutableMapOf<String, MutableMap<String, Note>>()
        for ((name, raw) in files) {
            val (version, lang) = parseFileName(name) ?: continue
            val text = raw.trim()
            if (text.isEmpty()) continue
            notes.getOrPut(version) { mutableMapOf() }[lang] = parse(text)
        }
        // Only a note with a usable (non-empty) body in the reader's language or the default
        // note can be shown, so an exact preview in another language, or with only empty
        // bodies, falls back to the previous usable stable instead of showing nothing
        val usable = notes.filterValues { byLanguage ->
            byLanguage[language]?.markdown?.isNotEmpty() == true || byLanguage[""]?.markdown?.isNotEmpty() == true
        }
        val selected = selectVersion(usable.keys, currentVersion) ?: return null
        val byLanguage = usable.getValue(selected)
        val fallback = byLanguage[""]
        val note = byLanguage[language]?.takeIf { it.markdown.isNotEmpty() }
            ?: fallback?.takeIf { it.markdown.isNotEmpty() } ?: return null
        val date = (note.meta["date"] ?: fallback?.meta?.get("date"))?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        return Entry(selected, note.markdown, date)
    }

    /** The version and language of a notes file name, or null for a file that is not a note */
    internal fun parseFileName(name: String): Pair<String, String>? {
        val match = fileName.matchEntire(name) ?: return null
        return match.groupValues[1] to match.groupValues[2]
    }

    /** Oldest first: base numbers, then a pre-release before its stable release (-next.2 < -next.10 < stable) */
    internal fun compareVersions(a: String, b: String): Int {
        fun split(version: String): Pair<String, String?> {
            val dash = version.indexOf('-')
            return if (dash >= 0) version.substring(0, dash) to version.substring(dash + 1) else version to null
        }
        val (baseA, preA) = split(a)
        val (baseB, preB) = split(b)
        val numbersA = baseA.split('.').map { it.toIntOrNull() ?: 0 }
        val numbersB = baseB.split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(numbersA.size, numbersB.size)) {
            val diff = (numbersA.getOrElse(i) { 0 } - numbersB.getOrElse(i) { 0 })
            if (diff != 0) return diff
        }
        if (preA == null || preB == null) {
            return when {
                preA != null -> -1
                preB != null -> 1
                else -> 0
            }
        }
        val idsA = preA.split('.')
        val idsB = preB.split('.')
        for (i in 0 until maxOf(idsA.size, idsB.size)) {
            val x = idsA.getOrNull(i) ?: return -1
            val y = idsB.getOrNull(i) ?: return 1
            val numericX = x.toIntOrNull()
            val numericY = y.toIntOrNull()
            val diff = if (numericX != null && numericY != null) numericX - numericY else x.compareTo(y)
            if (diff != 0) return diff
        }
        return 0
    }

    /**
     * The note this build may show: its exact version when there is one (a preview build on its own
     * -next.N note), otherwise the newest stable note older than this build. A stable build therefore
     * never shows a preview note or a note for a newer version, and a preview build without its exact
     * note falls back to the last stable, never to a newer preview.
     */
    internal fun selectVersion(available: Collection<String>, currentVersion: String): String? {
        if (available.contains(currentVersion)) return currentVersion
        val stable = available.filter { !it.contains('-') }
        if (stable.isEmpty()) return null
        val newestStable = stable.sortedWith(Comparator { x, y -> compareVersions(x, y) }).lastOrNull() ?: return null
        // A versionless build (the 0.0.0 placeholder, or no versionName) shows the newest stable
        if (currentVersion == "0.0.0" || !versionPattern.matches(currentVersion)) return newestStable
        return stable.filter { compareVersions(it, currentVersion) < 0 }
            .sortedWith(Comparator { x, y -> compareVersions(x, y) }).lastOrNull()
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

    /** Whether any seen record exists yet, in the current or the legacy single-version form */
    internal fun hasSeenRecord(legacy: String?, stored: String?): Boolean =
        !legacy.isNullOrEmpty() || !stored.isNullOrEmpty()

    /** Every version whose notes were seen: the stored list plus the legacy single seen version */
    internal fun seenVersions(legacy: String?, stored: String?): Set<String> {
        val seen = stored.orEmpty().split(',').filter { it.isNotEmpty() }.toMutableSet()
        if (!legacy.isNullOrEmpty()) seen.add(legacy)
        return seen
    }

    internal fun seenAfterMark(seen: Set<String>, version: String): Set<String> = seen + version

    /**
     * The seen list to persist when a legacy seen version has not reached the per-version
     * record yet, or null when there is nothing to persist (in particular, no bogus record
     * on a first install where both keys are empty)
     */
    internal fun migratedSeenVersions(legacy: String?, stored: String?): String? {
        if (legacy.isNullOrEmpty()) return null
        if (legacy in seenVersions(null, stored)) return null
        return seenVersions(legacy, stored).sorted().joinToString(",")
    }

    /** Nothing is new to somebody who just installed the app: the first start only remembers the version */
    fun unseen(context: Context): Entry? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val legacy = prefs.getString(SEEN, null)
        val stored = prefs.getString(SEEN_VERSIONS, null)
        // Persist a legacy seen version into the per-version history at first read, even when
        // no note would show now, so a downgrade that overwrites the legacy key cannot lose it
        migratedSeenVersions(legacy, stored)?.let { prefs.edit().putString(SEEN_VERSIONS, it).apply() }
        val entry = latest(context) ?: return null
        if (!hasSeenRecord(legacy, stored)) {
            markSeen(context, entry)
            return null
        }
        // Per-version: a later build falling back to an already-read stable note stays silent
        return entry.takeIf { it.version !in seenVersions(legacy, stored) }
    }

    fun markSeen(context: Context, entry: WhatsNew.Entry) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val seen = seenAfterMark(seenVersions(prefs.getString(SEEN, null), prefs.getString(SEEN_VERSIONS, null)), entry.version)
        // The legacy key keeps the newest seen version, so an older build reads the same record
        prefs.edit()
            .putString(SEEN, entry.version)
            .putString(SEEN_VERSIONS, seen.joinToString(","))
            .apply()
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
