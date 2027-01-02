package chat.mudrix.android.ui.search

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.avatar
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.applyTo
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.room.Formats
import chat.mudrix.android.ui.GroupedLazyRow
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.home.LocalNavigator
import chat.mudrix.android.ui.home.Route
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.EntryContent
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.RoomTimeline
import chat.mudrix.core.SearchHit
import chat.mudrix.core.SearchReach
import chat.mudrix.core.SpaceSummary
import chat.mudrix.core.Subscription
import chat.mudrix.core.TimelineEntry
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.WizardSearchField

/** `text` with every match of `query` in the accent colour and bold */
@Composable
fun highlighted(text: String, query: String): AnnotatedString {
    val accent = theme.accent
    return buildAnnotatedString {
        append(text)
        for (match in matchesOf(text, query)) {
            addStyle(SpanStyle(color = accent, fontWeight = FontWeight.Bold), match.first, match.last + 1)
        }
    }
}

@Composable
fun HighlightedText(
    text: String,
    query: String,
    modifier: Modifier = Modifier,
    style: TextStyle = wizardFont(WZ.FontSize.md),
    color: Color = theme.textPrimary,
    maxLines: Int = Int.MAX_VALUE,
) {
    Text(highlighted(text, query), modifier, style = style, color = color, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
}

/** What this account searched for lately, shown over the list until something is typed. Kept only on this device. */
@Composable
fun RecentSearches(onPick: (String) -> Unit) {
    val prefs = LocalPrefs.current
    val userId = LocalSession.current.userId
    var terms by remember(userId) { mutableStateOf(prefs.recentSearches(userId)) }
    if (terms.isEmpty()) return
    LazyColumn(
        Modifier.fillMaxSize().background(theme.bgPrimary).imePadding(),
        contentPadding = PaddingValues(bottom = LocalBottomBarInset.current + WZ.Space.space6),
    ) {
        item(key = "recent") {
            GroupedSection(header = tr("search.global.recent")) {
                for (term in terms) {
                    GroupedRow(term, icon = "clock-counter-clockwise", onClick = { onPick(term) })
                    RowDivider()
                }
                GroupedRow(tr("common.clear"), icon = "trash", onClick = {
                    userId?.let(prefs::forgetRecentSearches)
                    terms = emptyList()
                })
            }
        }
    }
}

/** Rooms, spaces and messages matching the room list search, shown over the list while searching */
@Composable
fun GlobalSearchResults(roomList: RoomListModel, query: String, onOpenRoom: (String) -> Unit) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val keepSearch = { prefs.addRecentSearch(session.userId, query) }
    val navigator = LocalNavigator.current
    val notifier = MessageNotifier.shared

    val prefix = query.firstOrNull()?.takeIf { it in "#@*" }
    val text = query.trim().let { if (prefix != null) it.drop(1) else it }.trim()

    fun <T> rank(items: List<T>, name: (T) -> String): List<T> {
        if (text.isEmpty()) return items
        val lower = text.lowercase()
        val matching = items.filter { name(it).lowercase().contains(lower) }
        return matching.filter { name(it).lowercase().startsWith(lower) } + matching.filter { !name(it).lowercase().startsWith(lower) }
    }

    val all = roomList.joinedRooms
    val rooms = when (prefix) {
        '#' -> rank(all.filter { !it.isDirect }) { it.displayName }
        '@' -> rank(all.filter { it.isDirect }) { it.displayName }
        '*' -> emptyList()
        else -> rank(all) { it.displayName }
    }.take(if (prefix == null) 12 else 40)
    val spaces = if (prefix == null || prefix == '*') rank(roomList.spaces) { it.name }.take(8) else emptyList()
    val searchesMessages = prefix == null && text.length >= 2
    val term = if (searchesMessages) text else ""
    var limit by remember(term) { mutableLongStateOf(SEARCH_PAGE) }
    val messages = rememberMessageSearch(session.client, term, limit = limit)
    val searchingMessages = messages.isSearching(term, limit)

    fun open(hit: SearchHit) {
        keepSearch()
        val thread = hit.threadRoot
        if (thread != null) notifier.replyToFocus = thread to hit.eventId else notifier.eventToFocus = hit.roomId to hit.eventId
        notifier.threadToOpen = thread
        notifier.opensChat = true
        notifier.roomToOpen = hit.roomId
    }

    LazyColumn(
        Modifier.fillMaxSize().background(theme.bgPrimary).imePadding(),
        contentPadding = PaddingValues(bottom = LocalBottomBarInset.current + WZ.Space.space6),
    ) {
        if (rooms.isNotEmpty()) {
            item(key = "rooms") {
                GroupedSection(header = tr("search.roomsAndDms")) {
                    rooms.forEachIndexed { index, room ->
                        if (index > 0) RowDivider()
                        ResultRow(room.displayName, room.avatarUrl, isSpace = false, initial = !room.isDirect, id = room.avatarId, icon = roomIcon(room), query = text) {
                            keepSearch()
                            onOpenRoom(room.id)
                        }
                    }
                }
            }
        }
        if (spaces.isNotEmpty()) {
            item(key = "spaces") {
                GroupedSection(header = tr("room.settings.permissions.groups.spaces")) {
                    spaces.forEachIndexed { index, space: SpaceSummary ->
                        if (index > 0) RowDivider()
                        ResultRow(space.name, space.avatarUrl, isSpace = true, initial = true, id = space.id, icon = "squares-four" to PhWeight.regular, query = text) {
                            keepSearch()
                            navigator.push(Route.Space(space.id))
                        }
                    }
                }
            }
        }
        if (searchesMessages) {
            val hits = messages.found.hits
            val hasLastRow = searchingMessages || hits.isEmpty() || messages.found.more
            item(key = "messages") { GroupedSection(header = tr("room.settings.permissions.groups.messages")) {} }
            itemsIndexed(hits, key = { _, hit -> hit.roomId + hit.eventId }) { index, hit ->
                GroupedLazyRow(first = index == 0, last = !hasLastRow && index == hits.lastIndex) {
                    MessageRow(hit, roomList.room(hit.roomId)?.displayName ?: hit.roomName ?: hit.roomId, text) { open(hit) }
                }
            }
            if (hasLastRow) {
                item(key = "messages-end") {
                    GroupedLazyRow(first = hits.isEmpty(), last = true) {
                        if (searchingMessages) {
                            Box(Modifier.fillMaxWidth().padding(WZ.Space.space5), contentAlignment = Alignment.Center) { Spinner() }
                        } else if (hits.isEmpty()) {
                            Text(
                                tr("search.noResults"),
                                Modifier.padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                                style = wizardFont(WZ.FontSize.md),
                                color = theme.textMuted,
                            )
                        } else {
                            Text(
                                tr("room.header.loadMoreResults"),
                                Modifier
                                    .fillMaxWidth()
                                    .clickable(role = Role.Button) { limit += SEARCH_PAGE }
                                    .padding(WZ.Space.space5),
                                style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                                color = theme.control,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                }
            }
            messages.found.reach?.let { item(key = "messages-reach") { ReachNotes(it, Modifier.padding(horizontal = WZ.Space.space6 + WZ.Space.space5)) } }
        }
        if (rooms.isEmpty() && spaces.isEmpty() && !searchesMessages) {
            item(key = "empty") {
                Text(
                    tr("common.noResults"),
                    Modifier.fillMaxWidth().padding(vertical = WZ.Space.space9),
                    style = wizardFont(WZ.FontSize.md),
                    color = theme.textMuted,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

private fun roomIcon(room: RoomSummary): Pair<String, PhWeight> = when {
    room.isDirect -> "user" to PhWeight.regular
    room.isVoice -> "speaker-high" to PhWeight.regular
    else -> "hash-straight" to PhWeight.regular
}

@Composable
private fun ResultRow(
    name: String,
    avatarUrl: String?,
    isSpace: Boolean,
    initial: Boolean,
    id: String,
    icon: Pair<String, PhWeight>,
    query: String,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        Avatar(name, avatarUrl, WZ.SizeAvatar.md, cornerRadius = if (isSpace) WZ.Radius.md else null, initial = initial, id = id)
        HighlightedText(name, query, Modifier.weight(1f), style = wizardFont(WZ.FontSize.lg, FontWeight.Medium), maxLines = 1)
        PhIcon(icon.first, icon.second, size = WZ.SizeIcon.xs, tint = theme.textMuted)
    }
}

/** What a finished search could not look at, so "no results" isn't taken for "doesn't exist" */
@Composable
private fun ReachNotes(reach: SearchReach, modifier: Modifier = Modifier) {
    val notes = reachNotes(
        reach,
        date = { Formats.abbreviatedDateTime(Instant.ofEpochMilli(it)) },
        text = { key, args -> L10n.format(key, *args) },
        plural = { key, count -> L10n.plural(key, count, count) },
    )
    Column(modifier.padding(top = WZ.Space.space3), verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
        for (note in notes) Text(note, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
    }
}

@Composable
private fun MessageRow(hit: SearchHit, roomName: String, query: String, onClick: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space1),
    ) {
        Row {
            Text(
                // A direct chat is named after the person who wrote it
                listOf(hit.displaySender, roomName).distinct().joinToString(" · "),
                Modifier.weight(1f),
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                Formats.abbreviatedDate(Instant.ofEpochMilli(hit.timestamp)),
                Modifier.padding(start = WZ.Space.space3),
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
            )
        }
        HighlightedText(hit.body.snippet(query), query, maxLines = 3)
    }
}

/** A message as the room search shows it */
private data class SearchEntry(
    val key: String,
    val eventId: String,
    val threadRoot: String?,
    val sender: String,
    val senderName: String,
    val senderAvatar: String?,
    val personaAccountName: String?,
    val timestamp: Long,
    val summary: String,
) {
    constructor(event: TimelineEntry.Event, eventId: String, summary: String) : this(
        event.id,
        eventId,
        threadRoot = null,
        event.sender,
        event.persona?.displayName ?: event.senderName ?: event.sender,
        event.persona.avatar(event.senderAvatar),
        event.persona?.displayName?.let { event.senderName ?: event.sender },
        event.timestamp,
        summary,
    )

    constructor(reply: SearchHit, root: String) : this(
        reply.eventId,
        reply.eventId,
        root,
        reply.sender,
        reply.displaySender,
        reply.persona.avatar(reply.senderAvatar),
        reply.persona?.displayName?.let { reply.senderName ?: reply.sender },
        reply.timestamp,
        reply.body,
    )
}

private fun summary(content: EntryContent): String? = when (content) {
    is EntryContent.Text -> content.masked ?: content.body
    is EntryContent.Notice -> content.masked ?: content.body
    is EntryContent.Emote -> content.masked ?: content.body
    is EntryContent.Image -> content.media.captionMasked ?: content.media.caption ?: L10n.format("timeline.summary.image")
    is EntryContent.Video -> L10n.format("timeline.summary.video")
    is EntryContent.Audio -> if (content.media.voice) L10n.format("composer.voice.record") else L10n.format("timeline.audioFile")
    is EntryContent.File -> content.media.filename
    is EntryContent.Location -> L10n.format("timeline.locationShared")
    else -> null
}

/** The room's messages, loaded backwards for searching */
private class SearchTimeline(private val client: MudrixClient, private val roomId: String, private val scope: CoroutineScope) {
    var entries by mutableStateOf(listOf<SearchEntry>())
        private set
    var reachedStart by mutableStateOf(false)
        private set

    private var timeline: RoomTimeline? = null
    private var subscription: Subscription? = null
    private val items = mutableListOf<TimelineEntry>()
    private var isPaginating = false

    fun start() {
        if (timeline != null) return
        scope.launch {
            val timeline = runCatching { client.timeline(roomId) }.getOrNull() ?: return@launch
            this@SearchTimeline.timeline = timeline
            subscription = timeline.watch { diffs ->
                diffs.forEach { it.applyTo(items) }
                entries = items.mapNotNull { entry ->
                    val event = entry as? TimelineEntry.Event ?: return@mapNotNull null
                    val eventId = event.eventId ?: return@mapNotNull null
                    summary(event.content)?.let { SearchEntry(event, eventId, it) }
                }
                if (items.any { it is TimelineEntry.TimelineStart }) reachedStart = true
            }
        }
    }

    fun stop() {
        subscription?.cancel()
        subscription = null
    }

    suspend fun paginateBackwards() {
        val timeline = timeline ?: return
        if (isPaginating || reachedStart) return
        isPaginating = true
        try {
            reachedStart = timeline.paginateBack(80)
        } catch (_: Exception) {
        } finally {
            isPaginating = false
        }
    }
}

/** How many of a room's newest results are looked through for thread replies */
private const val THREAD_REPLIES = 300L

/** Search inside one room; `onJump` gets an event ID, and the first message of its thread for a thread reply */
@Composable
fun RoomSearchScreen(room: RoomSummary, client: MudrixClient, onJump: (eventId: String, threadRoot: String?) -> Unit, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val model = remember(room.id) { SearchTimeline(client, room.id, scope) }
    var query by remember { mutableStateOf("") }
    val needle = query.trim()
    // The room's own messages leave thread replies out. Searched again once the whole room has been loaded.
    val stored = rememberMessageSearch(client, needle, room.id, THREAD_REPLIES, pass = model.reachedStart)
    val searching = !model.reachedStart || stored.isSearching(needle, THREAD_REPLIES)
    val results = remember(model.entries, stored, needle) {
        if (needle.isEmpty()) return@remember emptyList()
        val messages = model.entries.asReversed().filter { hasEveryWord(it.summary, needle) || hasEveryWord(it.senderName, needle) }
        val replies = stored.found.hits.mapNotNull { hit -> hit.threadRoot?.let { SearchEntry(hit, it) } }
        (messages + replies).distinctBy { it.eventId }.sortedByDescending { it.timestamp }
    }

    DisposableEffect(model) {
        model.start()
        onDispose { model.stop() }
    }
    BackHandler(onBack = onBack)
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }

    Column(Modifier.fillMaxSize().background(theme.bgSecondary)) {
        WizardTopBar(tr("common.search"), onBack = onBack)
        WizardSearchField(
            query,
            { query = it },
            tr("search.thisRoom"),
            Modifier.background(theme.bgPrimary).padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space2).focusRequester(focus),
        )
        Box(Modifier.weight(1f).imePadding()) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = WZ.Space.space6)) {
                items(results, key = { it.key }) { entry ->
                    SearchResultRow(entry, needle) { onJump(entry.eventId, entry.threadRoot) }
                    HorizontalDivider(Modifier.padding(start = WZ.Space.space6), color = theme.border.copy(alpha = 0.5f))
                }
                if (needle.isNotEmpty()) {
                    item(key = "footer") {
                        if (searching) {
                            Row(
                                Modifier.fillMaxWidth().padding(WZ.Space.space6),
                                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4, Alignment.CenterHorizontally),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Spinner()
                                Text(tr("search.searchingOlder"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                            }
                            LaunchedEffect(needle) {
                                while (isActive && !model.reachedStart) {
                                    model.paginateBackwards()
                                    delay(100)
                                }
                            }
                        } else if (results.isEmpty()) {
                            Text(
                                tr("search.noResults"),
                                Modifier.fillMaxWidth().padding(WZ.Space.space8),
                                style = wizardFont(WZ.FontSize.md),
                                color = theme.textMuted,
                                textAlign = TextAlign.Center,
                            )
                        }
                        // The whole room is loaded by now, so only unreadable messages are left out
                        stored.found.reach?.takeIf { !searching }?.let {
                            ReachNotes(it.copy(partialRooms = 0, serverFailed = false), Modifier.padding(horizontal = WZ.Space.space6))
                        }
                    }
                }
            }
            if (needle.isEmpty()) {
                Column(
                    Modifier.fillMaxSize().padding(WZ.Space.space9),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space4, Alignment.CenterVertically),
                ) {
                    PhIcon("magnifying-glass", size = WZ.SizeIcon.xxl, tint = theme.textMuted)
                    Text(tr("search.title"), style = wizardFont(WZ.FontSize.xl, FontWeight.Bold), color = theme.textPrimary, textAlign = TextAlign.Center)
                    Text(tr("search.roomHint"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted, textAlign = TextAlign.Center)
                }
            }
        }
        Spacer(Modifier.navigationBarsPadding())
    }
}

@Composable
private fun SearchResultRow(entry: SearchEntry, needle: String, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = WZ.Space.space11)
            .clickable(onClick = onClick)
            .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Avatar(entry.senderName, entry.senderAvatar, WZ.SizeAvatar.sm, id = entry.sender)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                HighlightedText(entry.senderName, needle, Modifier.weight(1f, fill = false), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), maxLines = 1)
                entry.personaAccountName?.let {
                    Text(
                        " " + tr("timeline.personaVia", it),
                        style = wizardFont(WZ.FontSize.xs),
                        color = theme.textMuted,
                        maxLines = 1,
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(
                    Formats.abbreviatedDateTime(Instant.ofEpochMilli(entry.timestamp)),
                    style = wizardFont(WZ.FontSize.sm),
                    color = theme.textMuted,
                )
            }
            HighlightedText(entry.summary.snippet(needle), needle, maxLines = 3)
        }
    }
}
