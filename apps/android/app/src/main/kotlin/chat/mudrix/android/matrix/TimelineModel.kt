package chat.mudrix.android.matrix

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.net.URLDecoder
import java.time.Instant
import kotlin.math.roundToLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.media.CompressTarget
import chat.mudrix.android.media.FileSize
import chat.mudrix.android.media.ImagePrep
import chat.mudrix.android.media.VideoCompressor
import chat.mudrix.android.media.VideoMeta
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.core.AttachmentOptions
import chat.mudrix.core.CallHistoryView
import chat.mudrix.core.EntryContent
import chat.mudrix.core.PackChangeKind
import chat.mudrix.core.PersonaView
import chat.mudrix.core.GalleryFiles
import chat.mudrix.core.GalleryItem
import chat.mudrix.core.GalleryItemKind
import chat.mudrix.core.LinkPreviewChoice
import chat.mudrix.core.LiveLocationView
import chat.mudrix.core.GroupedImage
import chat.mudrix.core.ListDiff
import chat.mudrix.core.MediaInfo
import chat.mudrix.core.MediaSource
import chat.mudrix.core.Member
import chat.mudrix.core.MemberSummary
import chat.mudrix.core.Mentions
import chat.mudrix.core.WizardError
import chat.mudrix.core.MessageKind
import chat.mudrix.core.ReadReceiptView
import chat.mudrix.core.ReplyPreview
import chat.mudrix.core.RichBlock
import chat.mudrix.core.RoomTimeline
import chat.mudrix.core.SendState
import chat.mudrix.core.ShieldView
import chat.mudrix.core.Subscription
import chat.mudrix.core.ThreadSummaryView
import chat.mudrix.core.TimelineDisplay
import chat.mudrix.core.TimelineEntry
import chat.mudrix.core.TimelineKind
import chat.mudrix.core.UploadedFile
import chat.mudrix.core.UnreadStart
import chat.mudrix.core.UrlPreview
import chat.mudrix.core.UploadedThumbnail
import chat.mudrix.core.MudrixClient

/** A row of the timeline. Immutable: changes make copies. */
data class PendingUpload(
    val preview: Bitmap?,
    val isVideo: Boolean,
    val filename: String,
    val progress: Float? = null,
    /** The video is being shrunk, so [progress] is of that and not of the upload */
    val compressing: Boolean = false,
    /** Whether [TimelineModel.cancelUpload] can still stop it: until its message is being sent */
    val cancellable: Boolean = true,
    /** The composer attachment whose background upload this file goes out with */
    val uploadId: Long? = null,
    /** Non-null when uploading or sending failed and the row stays for retry or cancel */
    val error: String? = null,
    val id: Long = nextId++,
) {
    private companion object {
        var nextId = 0L
    }
}

/** One file of a send, with the composer attachment it came from (null for the other senders) */
data class OutgoingFile(val uri: Uri, val preview: Bitmap?, val uploadId: Long? = null)

data class MessageMention(val label: String, val userId: String, val isOwn: Boolean)

@Immutable
data class ChatEntry(
    val id: String,
    val kind: Kind,
    val sender: String,
    val senderName: String,
    val senderAvatarUrl: String?,
    val isOwn: Boolean,
    val timestamp: Instant,
    val isSending: Boolean,
    val isEdited: Boolean,
    val itemKey: String? = null,
    val eventId: String? = null,
    val contentType: ContentType? = null,
    val reactions: List<ReactionGroup> = emptyList(),
    val readBy: List<String> = emptyList(),
    val readAt: Map<String, Instant> = emptyMap(),
    val sendFailed: Boolean = false,
    val replyTo: ReplyQuote? = null,
    /** Sent with "Forward" */
    val isForwarded: Boolean = false,
    val isEditable: Boolean = false,
    val isGrouped: Boolean = false,
    /** The account's own name when the message shows a per-message profile's (MSC4144) */
    val personaAccountName: String? = null,
    /** What the name colour comes from: the persona's id, or the sender */
    val colorId: String = sender,
    /** Messages from one sender with another persona don't group */
    val personaKey: String? = null,
    /** The text with its spoilers masked, when it has some */
    val masked: String? = null,
    /** Markdown with `||` around its spoilers, to edit */
    val markedText: String? = null,
    val mentions: List<MessageMention> = emptyList(),
    /** The message's formatting (headings, lists, code...) to draw instead of the plain body */
    val rich: List<RichBlock>? = null,
    val mediaSpoiler: String? = null,
    val galleryItems: List<ChatEntry> = emptyList(),
    val thread: ThreadSummaryView? = null,
    /** The first message of the thread this one is a reply in */
    val threadRoot: String? = null,
    /** The encryption warning the core found on this message; null when it is fine or the room isn't encrypted */
    val shield: ShieldView? = null,
    /** Previews the sender attached (MSC4095); empty when they removed them, null when there are none */
    val linkPreviews: List<UrlPreview>? = null,
    /** The first entry's id of the run of member events this one is folded into */
    val memberGroup: String? = null,
    /** On a run's first entry: the line that sums the run up */
    val memberSummary: MemberSummary? = null,
) {
    /** A name in a system row that opens the person's profile; [start] and [end] are offsets in the text */
    data class SystemLink(val start: Int, val end: Int, val userId: String)

    sealed interface Kind {
        data class Message(val body: String, val isEmote: Boolean, val isNotice: Boolean) : Kind
        data class Image(val media: MediaContent) : Kind
        data class Sticker(val media: MediaContent) : Kind
        data class Video(val media: MediaContent) : Kind
        data class Audio(val media: MediaContent, val isVoice: Boolean, val waveform: List<Float>) : Kind
        data class File(val media: MediaContent) : Kind
        data class Location(val body: String, val geoUri: String, val description: String?) : Kind
        /** Someone sharing where they are for a while; it changes in place while it runs */
        data class LiveLocation(val share: LiveLocationView) : Kind
        data class Poll(val poll: PollContent) : Kind
        /** Several files in one message (MSC4274); `items` are entries of their own, to draw like single ones */
        data class Gallery(val caption: String?, val items: List<ChatEntry>) : Kind {
            /** The pictures and videos, which share a grid */
            val visual: List<ChatEntry> get() = items.filter { it.kind is Image || it.kind is Video }
        }
        data object Redacted : Kind
        data class Undecryptable(val text: String, val reason: String) : Kind
        /** A membership, profile or (in developer mode) state change, with the person it is about */
        data class System(
            val text: String,
            val userId: String? = null,
            val name: String? = null,
            val avatarUrl: String? = null,
            val links: List<SystemLink> = emptyList(),
            /** Small pack images for a room pack change summary */
            val previewUrls: List<String> = emptyList(),
        ) : Kind
        data class Call(val call: CallHistoryView) : Kind
        data class DateDivider(val date: Instant) : Kind
    }

    enum class ContentType { text, notice, emote, image, video, audio, file, location }

    val editableMedia: MediaContent?
        get() = when (val k = kind) {
            is Kind.Image -> k.media
            is Kind.Video -> k.media
            is Kind.Audio -> k.media.takeUnless { k.isVoice }
            is Kind.File -> k.media
            else -> null
        }

    /** What the media and file lists show: the items of a gallery message, otherwise the entry itself */
    val parts: List<ChatEntry> get() = (kind as? Kind.Gallery)?.items ?: listOf(this)

    /** Editing this message changes its caption, which may also be empty */
    val hasEditableCaption: Boolean get() = editableMedia != null || kind is Kind.Gallery

    val editableText: String? get() = markedText ?: plainText

    private val plainText: String?
        get() = (kind as? Kind.Message)?.body
            ?: (kind as? Kind.Gallery)?.let { it.caption ?: "" }
            ?: editableMedia?.let { media -> media.caption?.takeIf { it.isNotBlank() && it != media.filename } ?: "" }

    /** The text Copy and Select text act on: a message's text, or an attachment's caption */
    val copyableText: String?
        get() = if (kind is Kind.Message) kind.body.ifEmpty { null } else plainText?.ifEmpty { null }

    /** The picture, video, audio or file a message carries, for Download in the message menu */
    val attachment: MediaContent?
        get() = when (val k = kind) {
            is Kind.Image -> k.media
            is Kind.Video -> k.media
            is Kind.File -> k.media
            is Kind.Audio -> k.media
            else -> null
        }

    /** `duration` is in seconds */
    data class MediaContent(
        val source: MediaSource,
        val body: String,
        val caption: String?,
        val shownCaption: String?,
        val filename: String,
        val mimetype: String?,
        val width: Float?,
        val height: Float?,
        val size: Long?,
        val duration: Double?,
        val thumbnail: MediaSource?,
        val isAnimated: Boolean,
        /** The colours to show while the picture or video loads */
        val blurhash: String? = null,
    ) {
        constructor(media: MediaInfo, body: String? = null, caption: String? = null) : this(
            source = media.source,
            body = body ?: media.captionMasked ?: media.caption ?: media.filename,
            caption = caption ?: media.caption,
            shownCaption = media.captionMasked ?: caption ?: media.caption,
            filename = media.filename,
            mimetype = media.mimetype,
            width = media.width?.toFloat(),
            height = media.height?.toFloat(),
            size = media.size,
            duration = media.durationMs?.let { it / 1000.0 },
            thumbnail = media.thumbnailSource,
            isAnimated = media.isAnimated || media.mimetype == "image/gif",
            blurhash = media.blurhash,
        )
    }

    data class PollContent(
        val question: String,
        val answers: List<Answer>,
        val maxSelections: Int,
        val isDisclosed: Boolean,
        val hasEnded: Boolean,
        val totalVotes: Int,
    ) {
        data class Answer(val id: String, val text: String, val votes: Int, val votedByMe: Boolean)
    }

    data class ReactionGroup(val key: String, val count: Int, val reactedByMe: Boolean, val senders: List<String>) {
        val id: String get() = key
    }

    /** `emotes` maps the custom emoji shortcodes in [text] (":code:") to their images */
    data class ReplyQuote(
        val eventId: String,
        val senderName: String,
        val text: String,
        val sender: String = "",
        /** What the name colour comes from: a persona's id, or the sender */
        val colorId: String = sender,
        /** The quoted message's picture, video or file, shown as a small tile */
        val media: MediaContent? = null,
        val mediaKind: MediaKind? = null,
        val spoiler: Boolean = false,
        /** The quoted message couldn't be decrypted */
        val undecryptable: Boolean = false,
        val emotes: Map<String, String> = emptyMap(),
    ) {
        enum class MediaKind { image, sticker, video, audio, file }
    }

    val allowsActions: Boolean get() = kind !is Kind.Redacted && kind !is Kind.Undecryptable
    // A live location is a state event: replies to those can't be sent, and a copy of one would say nothing
    val canBeRepliedTo: Boolean get() = eventId != null && allowsActions && kind !is Kind.LiveLocation
    val canBeForwarded: Boolean get() = isContent && allowsActions && kind !is Kind.LiveLocation

    val summary: String
        get() = when (val kind = kind) {
            is Kind.Message -> masked ?: kind.body
            is Kind.Image -> kind.media.shownCaption ?: L10n.format("timeline.summary.image")
            is Kind.Sticker -> kind.media.body
            is Kind.Video -> L10n.format("timeline.summary.video")
            is Kind.Audio -> if (kind.isVoice) L10n.format("room.preview.voice") else L10n.format("timeline.audioFile")
            is Kind.File -> kind.media.filename
            is Kind.Location -> L10n.format("timeline.locationShared")
            is Kind.LiveLocation -> L10n.format("timeline.liveLocation.title")
            is Kind.Poll -> kind.poll.question
            is Kind.Gallery -> masked ?: kind.caption ?: L10n.format("timeline.summary.image")
            else -> ""
        }


    /** Whether this row is the message `id`, or a grid with it */
    fun shows(id: String) = eventId == id || galleryItems.any { it.eventId == id }

    val isContent: Boolean get() = kind !is Kind.System && kind !is Kind.DateDivider && kind !is Kind.Call

    /** With read receipts added (not your own), newest first */
    fun addReceipts(receipts: List<ReadReceiptView>, ownUserId: String): ChatEntry {
        val others = receipts.filter { it.userId != ownUserId }
        val dates = others.mapNotNull { r -> r.timestamp?.let { r.userId to Instant.ofEpochMilli(it) } }.toMap()
        return mergeReceipts(others.map { it.userId }, dates)
    }

    fun mergeReceipts(readBy: List<String>, readAt: Map<String, Instant>): ChatEntry {
        val merged = this.readAt.toMutableMap()
        for ((user, date) in readAt) merged[user] = merged[user]?.let { maxOf(it, date) } ?: date
        val users = (this.readBy + readBy).toSet().sortedByDescending { merged[it] ?: Instant.MIN }
        return copy(readBy = users, readAt = merged)
    }
}

/**
 * A room's timeline. Call [close] when the screen goes away. A chat screen passes [laidOutByCore]: the core then
 * groups images, leaves hidden events out and marks messages that continue the one above, as on every platform.
 */
class TimelineModel(
    val client: MudrixClient,
    val roomId: String,
    threadRoot: String? = null,
    pinnedOnly: Boolean = false,
    private val onlyTypes: Set<ChatEntry.ContentType>? = null,
    opensAtUnread: Boolean = false,
    private val laidOutByCore: Boolean = false,
) {
    var entries by mutableStateOf<List<ChatEntry>>(emptyList())
        private set
    var isPaginating by mutableStateOf(false)
        private set
    var reachedStart by mutableStateOf(false)
        private set
    /** The last page of older messages failed or timed out; the composer offers a retry */
    var loadFailed by mutableStateOf(false)
    var typingNames by mutableStateOf<List<String>>(emptyList())
        private set
    var typingIds by mutableStateOf<List<String>>(emptyList())
        private set
    /** Who shares where they are in the room now, oldest first */
    var liveLocations by mutableStateOf<List<LiveLocationView>>(emptyList())
        private set
    var sendError by mutableStateOf<String?>(null)
    var unreadStart by mutableStateOf<UnreadStart?>(null)
        private set
    var pinnedIds by mutableStateOf<Set<String>>(emptySet())
        private set
    /** False while it shows the messages around the read marker instead of the latest ones */
    var isLive by mutableStateOf(true)
        private set
    /** The first unread entry to open at, from the first update of a timeline opened at unread */
    var openAt by mutableStateOf<String?>(null)
        private set
    /** Full-screen pages opened from its messages (pictures, videos, files) that are over the chat now */
    var pagesOver by mutableIntStateOf(0)
    var uploads by mutableStateOf<List<PendingUpload>>(emptyList())
        private set
    /** Where each composer attachment's background upload is, for its chip in the tray */
    var uploadStates by mutableStateOf<Map<Long, UploadState>>(emptyMap())
        private set
    /** The membership and state changes of the timeline, as the audit log lists them; filled when asked for */
    var auditChanges by mutableStateOf<List<AuditLog.Change>>(emptyList())
        private set

    private val kind: TimelineKind = threadRoot?.let { TimelineKind.Thread(it) }
        ?: if (pinnedOnly) TimelineKind.Pinned else if (opensAtUnread) TimelineKind.Unread else TimelineKind.Main
    private val scope = MainScope()

    @OptIn(ExperimentalCoroutinesApi::class)
    private val worker = Dispatchers.Default.limitedParallelism(1)
    private var timeline: RoomTimeline? = null
    private val items = mutableListOf<TimelineEntry>()
    private val converted = mutableListOf<ChatEntry?>()
    private val subscriptions = mutableListOf<Subscription>()
    private val requestedReplies = mutableSetOf<String>()
    private var isTyping = false
    private val opening = Mutex()
    private var closed = false
    private var sendings = 0
    private val ownUserId: String get() = client.userId ?: ""

    fun close() {
        closed = true
        subscriptions.forEach { it.cancel() }
        subscriptions.clear()
        if (sendings == 0) scope.cancel()
    }

    /** Work that goes on when the chat is left: a photo still uploading must be sent all the same */
    private fun keepSending(work: suspend () -> Unit): Deferred<Unit> {
        sendings++
        return scope.async {
            try {
                work()
            } finally {
                sendings--
                if (closed && sendings == 0) scope.cancel()
            }
        }
    }

    private suspend fun sending(work: suspend () -> Unit) = keepSending(work).await()

    /** The timeline to send with. A message written while the chat is still loading waits for it. */
    private suspend fun opened(): RoomTimeline? {
        start()
        return timeline
    }

    suspend fun start() {
        MessageNotifier.shared.catchUp(client, roomId)
        opening.withLock { open() }
    }

    private suspend fun open() {
        if (timeline != null) return
        // Beside the opening, not before it: only the message menu needs them
        scope.launch { loadPinned() }
        try {
            val timeline = if (kind == TimelineKind.Main) client.timeline(roomId) else client.timelineOf(roomId, kind)
            this.timeline = timeline
            if (closed) return
            // Before watching, so the first rows already come laid out
            if (laidOutByCore) updateDisplay(timeline)
            if (kind == TimelineKind.Unread) unreadStart = runCatching { timeline.unreadStart() }.getOrNull()
            if (kind == TimelineKind.Unread && MessageNotifier.shared.opensAtMessage(roomId)) runCatching { timeline.goLive() }
            // The core calls back on the main thread; rebuilding the rows is O(n) and must not run there
            subscriptions += if (kind == TimelineKind.Unread) {
                timeline.watchShown { update ->
                    scope.launch(worker) {
                        if (update.live != isLive) {
                            isLive = update.live
                            reachedStart = false
                        }
                        update.openAt?.let { openAt = it }
                        apply(update.diffs)
                    }
                }
            } else {
                timeline.watch { diffs -> scope.launch(worker) { apply(diffs) } }
            }
            if (kind == TimelineKind.Main || kind == TimelineKind.Unread) {
                subscriptions += timeline.watchTyping { users ->
                    typingNames = users.map { it.displayName ?: localpart(it.userId) }
                    typingIds = users.map { it.userId }
                }
                subscriptions += timeline.watchLiveLocations { liveLocations = it }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            sendError = readableError(e)
        }
    }

    /** Shows the latest messages instead of the ones around the read marker */
    suspend fun goLive() {
        runCatching { timeline?.goLive() }
        withTimeoutOrNull(2_000) { while (!isLive) delay(50) }
    }

    suspend fun showUnread(): ChatEntry? {
        val eventId = runCatching { timeline?.showUnread() }.getOrNull() ?: return null
        repeat(40) {
            entries.firstOrNull { it.shows(eventId) }?.let { return it }
            delay(50)
        }
        return null
    }

    /** Loads newer messages while opened at the first unread one; true once it shows the latest */
    suspend fun paginateForwards(): Boolean {
        val timeline = timeline ?: return true
        if (isLive) return true
        return try {
            timeline.paginateForward(30)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            false
        }
    }

    suspend fun loadPinned() {
        pinnedIds = runCatching { client.roomDetails(roomId) }.getOrNull()?.pinnedEventIds?.toSet() ?: emptySet()
    }

    suspend fun togglePin(entry: ChatEntry) {
        val timeline = timeline ?: return
        val eventId = entry.eventId ?: return
        if (eventId in pinnedIds) {
            report { timeline.unpin(eventId) }
            pinnedIds = pinnedIds - eventId
        } else {
            report { timeline.pin(eventId) }
            pinnedIds = pinnedIds + eventId
        }
    }

    suspend fun reportMessage(entry: ChatEntry, reason: String?): Boolean {
        val eventId = entry.eventId ?: return false
        return try {
            client.reportEvent(roomId, eventId, reason)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            sendError = readableError(e)
            false
        }
    }

    /** The event as JSON (decrypted when it was encrypted), pretty-printed with sorted keys */
    suspend fun source(entry: ChatEntry): String? {
        val eventId = entry.eventId ?: return null
        val source = runCatching { client.eventSource(roomId, eventId) }.getOrNull() ?: return null
        return prettyJson.encodeToString(JsonElement.serializer(), sorted(source.decrypted ?: source.original))
    }

    suspend fun retry(entry: ChatEntry) {
        val timeline = timeline ?: return
        val itemKey = entry.itemKey ?: return
        report { timeline.retrySend(itemKey) }
    }

    fun retrySending() {
        for (entry in entries.filter { it.sendFailed }) scope.launch { retry(entry) }
    }

    /** Whether a message quoted in this thread is in the room instead; if not, the thread loads up to it */
    suspend fun isOutsideThread(eventId: String): Boolean {
        if (entries.any { it.shows(eventId) }) return false
        val inThread = runCatching { timeline?.showInThread(eventId) }.getOrNull()
        if (inThread == true) withTimeoutOrNull(2_000) { while (entries.none { it.shows(eventId) }) delay(50) }
        return inThread == false
    }

    suspend fun loadUntil(eventId: String, maxPages: Int = 15): Boolean {
        repeat(maxPages) {
            if (entries.any { e -> e.eventId == eventId || e.galleryItems.any { it.eventId == eventId } }) return true
            if (reachedStart) return false
            paginateBackwards(manual = true)
            delay(50)
        }
        return entries.any { it.eventId == eventId }
    }

    /** Loads the message, however old: further back than a few pages, only the part of the room around it */
    suspend fun show(eventId: String): Boolean {
        if (kind != TimelineKind.Unread) return loadUntil(eventId)
        if (loadUntil(eventId, maxPages = 3)) return true
        if (runCatching { timeline?.showEvent(eventId) }.getOrNull() != true) return false
        return withTimeoutOrNull(2_000) { while (entries.none { it.shows(eventId) }) delay(50) } != null
    }

    private val unreadable = UnreadableHistory()

    /** Older history stopped loading by itself because it is all messages this device cannot read */
    var historyPaused by mutableStateOf(false)
        private set

    /** Loads a page of older messages; [manual] loads even while paused (the person asked for it) */
    suspend fun paginateBackwards(manual: Boolean = false) {
        val timeline = timeline ?: return
        if (isPaginating || reachedStart) return
        if (historyPaused && !manual) return
        isPaginating = true
        try {
            val known = entries.mapTo(HashSet()) { it.id }
            val atStart = withTimeoutOrNull(25_000) { timeline.paginateBack(30) }
            if (atStart == null) {
                loadFailed = true
                return
            }
            reachedStart = atStart
            loadFailed = false
            // Entries arrive through the timeline subscription, a moment after the page is loaded
            delay(150)
            val added = entries.filter { it.id !in known && it.isContent }
            unreadable.record(added.size, added.count { it.kind is ChatEntry.Kind.Undecryptable })
            historyPaused = unreadable.paused
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            loadFailed = true
        } finally {
            isPaginating = false
        }
    }

    suspend fun send(
        text: String,
        html: String? = null,
        emote: Boolean = false,
        replyTo: String? = null,
        mentions: Mentions? = null,
        linkPreview: LinkPreviewChoice? = null,
    ) = sending {
        val trimmed = text.trim()
        val timeline = opened() ?: return@sending
        if (trimmed.isEmpty()) return@sending
        report {
            timeline.sendMessage(if (emote) MessageKind.emote else MessageKind.text, trimmed, html, replyTo, mentions, linkPreview)
        }
    }

    suspend fun sendNotice(text: String, replyTo: String? = null) = sending {
        val timeline = opened() ?: return@sending
        report { timeline.sendMessage(MessageKind.notice, text, replyTo = replyTo) }
    }

    /** [html] carries what the plain text can't (custom emoji, mention links); without it the core formats the Markdown */
    suspend fun edit(entry: ChatEntry, newText: String, html: String? = null, mentions: Mentions? = null) = sending {
        val timeline = timeline ?: return@sending
        val itemKey = entry.itemKey ?: return@sending
        report {
            if (entry.hasEditableCaption) timeline.editCaption(itemKey, newText, html, mentions)
            else timeline.editText(itemKey, newText, html, mentions)
        }
    }

    suspend fun redact(entry: ChatEntry) {
        val timeline = timeline ?: return
        val itemKey = entry.itemKey ?: return
        report { timeline.redact(itemKey) }
    }

    /** On a gallery, taking a reaction back takes it off every picture you gave it to; adding one reacts to the first */
    suspend fun toggleReaction(key: String, entry: ChatEntry) {
        val timeline = timeline ?: return
        if (entry.galleryItems.isNotEmpty()) {
            val itemKeys = entry.galleryItems.mapNotNull { it.itemKey }
            report { timeline.toggleGroupReaction(itemKeys, key) }
            return
        }
        val itemKey = entry.itemKey ?: return
        report { timeline.toggleReaction(itemKey, key) }
    }

    private var sentDisplay: TimelineDisplay? = null

    /** Tells the core what the chat shows now, when a setting changed since it was last told */
    private suspend fun updateDisplay(timeline: RoomTimeline) {
        val prefs = MudrixApplication.instance.prefs
        val display = TimelineDisplay(
            groupImages = prefs.groupImages,
            showJoinLeave = !prefs.hideMembershipEvents,
            showProfileChanges = !prefs.hideProfileEvents,
            showStateEvents = prefs.developerMode,
        )
        if (display == sentDisplay) return
        sentDisplay = display
        runCatching { timeline.setDisplay(display) }
    }

    /** Uploads a picked file (`content://` or `file://`) */
    suspend fun sendFile(uri: Uri, caption: String? = null, replyTo: String? = null, spoiler: Boolean = false) =
        sendFiles(listOf(OutgoingFile(uri, null)), caption, replyTo, spoiler)

    /** What is done to the files of one send before they upload */
    class SendPrep(
        /** Photos lose their details and/or shrink; null leaves them alone */
        val image: ImagePrep.Options? = null,
        /** Videos to re-encode first, by their `file://` Uri */
        val videoTargets: Map<Uri, CompressTarget> = emptyMap(),
        /** Nothing larger than this is uploaded; null while the server limit is not known */
        val maxUploadBytes: Long?,
    )

    /** Stops a file on its way, also one still waiting for its turn (the cancel button of its upload row); it is not sent */
    fun cancelUpload(id: Long) {
        val upload = uploads.firstOrNull { it.id == id && it.cancellable } ?: return
        uploads = uploads - upload
        failedUploads.remove(id)
        uploadRpcTokens.remove(id)?.let(::cancelRpcUpload)
        uploadCancels.cancel(id)
        upload.uploadId?.let(::cancelPreupload)
    }

    /** Retries a failed file upload row using the saved file, caption, reply target, and prep options */
    fun retryUpload(id: Long) {
        val failed = failedUploads.remove(id) ?: return
        if (uploads.none { it.id == id }) return
        updateUpload(id) { it.copy(error = null, progress = null, cancellable = true) }
        scope.launch {
            sending {
                val timeline = opened()
                if (timeline == null) {
                    keepFailedUpload(id, failed, L10n.format("timeline.sendFailedGeneric"))
                    return@sending
                }
                try {
                    val ready = failed.ready ?: uploadCancels.run(id) { uploaded(timeline, failed.file, id, failed.prep) }
                    updateUpload(id) { it.copy(cancellable = false) }
                    try {
                        timeline.sendUploaded(
                            ready.copy(
                                caption = failed.caption,
                                spoiler = failed.spoiler,
                                replyTo = failed.replyTo,
                                extraContent = failed.extraContent,
                            ),
                        )
                        uploads = uploads.filter { it.id != id }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        keepFailedUpload(id, failed.copy(ready = ready), readableError(e))
                    }
                } catch (_: UploadCancelled) {
                    uploads = uploads.filter { it.id != id }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    keepFailedUpload(id, failed, readableError(e))
                } finally {
                    uploadCancels.forget(id)
                }
            }
        }
    }

    private data class FailedUpload(
        val file: OutgoingFile,
        val caption: String?,
        val replyTo: String?,
        val spoiler: Boolean,
        val prep: SendPrep?,
        val extraContent: JsonElement?,
        val ready: UploadedFile? = null,
    )

    private val uploadCancels = UploadCancels(scope)
    private val failedUploads = HashMap<Long, FailedUpload>()
    private val preuploadRpcTokens = HashMap<Long, String>()
    private val uploadRpcTokens = HashMap<Long, String>()

    private fun cancelRpcUpload(token: String) {
        val t = timeline ?: return
        scope.launch { runCatching { t.cancelUpload(token) } }
    }

    private fun keepFailedUpload(id: Long, failed: FailedUpload, message: String) {
        failedUploads[id] = failed
        updateUpload(id) { it.copy(error = message, progress = null, compressing = false, cancellable = true) }
        if (closed) CopyToast.show(L10n.format("timeline.sendFailedGeneric"), CopyToast.Kind.error) else sendError = message
    }

    private val uploadTracker = ComposerUploads()
    private val uploadJobs = HashMap<Long, Job>()
    private val uploadUris = HashMap<Long, Uri>()
    private val uploadedFiles = HashMap<Long, UploadedFile>()

    /** Uploads an attachment in the background as soon as it is added, so sending only waits for what is left */
    fun preupload(id: Long, uri: Uri) {
        val token = uploadTracker.start(id)
        uploadUris[id] = uri
        uploadJobs.remove(id)?.cancel()
        publishUploads()
        uploadJobs[id] = scope.launch { uploadInBackground(id, uri, token) }
    }

    /** Starts the background upload of an attachment again after it failed */
    fun retryPreupload(id: Long) {
        val uri = uploadUris[id] ?: return
        val token = uploadTracker.retry(id) ?: return
        uploadJobs.remove(id)?.cancel()
        publishUploads()
        uploadJobs[id] = scope.launch { uploadInBackground(id, uri, token) }
    }

    /** Stops and forgets an attachment's background upload (it was removed, or what is sent must be new bytes) */
    fun cancelPreupload(id: Long) {
        uploadJobs.remove(id)?.cancel()
        preuploadRpcTokens.remove(id)?.let(::cancelRpcUpload)
        uploadUris.remove(id)
        uploadedFiles.remove(id)
        uploadTracker.forget(id)
        publishUploads()
    }

    private fun publishUploads() {
        uploadStates = uploadTracker.snapshot()
    }

    private suspend fun uploadInBackground(id: Long, uri: Uri, token: Long) {
        val timeline = opened() ?: return
        try {
            var bytes = readBytes(uri)
            var mimetype = mimeTypeOf(uri)
            var filename = filenameOf(uri)
            var size: Pair<Int, Int>? = null
            // HEIC and other pictures not every client can show go as JPEG
            MediaMetadata.shareableImage(bytes, mimetype, filename)?.let { image ->
                bytes = image.data
                mimetype = image.mimetype
                filename = image.filename
                size = image.size
            }
            val file = metadata(uri, bytes, mimetype, filename, size)
            val rpcToken = "pre-$id-$token"
            preuploadRpcTokens[id] = rpcToken
            val uploaded = timeline.uploadFile(bytes, mimetype, rpcToken) { progress ->
                if (progress.total <= 0) return@uploadFile
                val fraction = progress.current.toFloat() / progress.total
                scope.launch {
                    uploadTracker.progress(id, token, fraction)
                    publishUploads()
                    // Already sent from the composer: its row in the chat goes on from here
                    if (uploadTracker.isCurrent(id, token)) {
                        uploads = uploads.map { if (it.uploadId == id) it.copy(progress = uploadTracker.sentSoFar(id)) else it }
                    }
                }
            }
            if (!uploadTracker.isCurrent(id, token)) return
            val poster = uploadPoster(timeline, uri, mimetype) { preuploadRpcTokens[id] = it }
            if (!uploadTracker.isCurrent(id, token)) return
            uploadedFiles[id] = file.copy(source = uploaded, thumbnail = poster)
            uploadTracker.finish(id, token)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            uploadTracker.fail(id, token)
        } finally {
            if (uploadTracker.isCurrent(id, token)) {
                preuploadRpcTokens.remove(id)
                publishUploads()
            }
        }
    }

    /** Waits for an attachment's background upload, if any; null when there is nothing to send as it is */
    private suspend fun awaitUpload(id: Long): UploadedFile? {
        uploadJobs[id]?.join()
        return uploadedFiles[id]
    }

    /** The caption and reply go with the first file */
    suspend fun sendFiles(
        files: List<OutgoingFile>,
        caption: String? = null,
        replyTo: String? = null,
        spoiler: Boolean = false,
        prep: SendPrep? = null,
        asGallery: Boolean = false,
    ) = sending {
        val mimeTypes = files.map { mimeTypeOf(it.uri) }
        val galleries = if (asGallery) GalleryTags.batches(mimeTypes) else emptyList()
        // Two or more pictures sent together are tagged so every client of ours shows them as one set
        val tags = GalleryTags.plan(mimeTypes, java.util.UUID.randomUUID().toString())
        val pending = files.map { file ->
            val mimetype = mimeTypeOf(file.uri)
            PendingUpload(
                preview = file.preview ?: if (mimetype.startsWith("image/")) decodePreview(file.uri) else null,
                isVideo = mimetype.startsWith("video/"),
                filename = filenameOf(file.uri),
                progress = uploadTracker.sentSoFar(file.uploadId),
                uploadId = file.uploadId,
            )
        }
        uploads = uploads + pending
        val timeline = opened()
        if (timeline == null) {
            uploads = uploads.filter { upload -> pending.none { it.id == upload.id } }
            return@sending
        }
        // The caption and reply go with the first message that is sent, so stopping one file doesn't lose them
        var first = true
        for (batch in galleries) {
            val ready = mutableListOf<Pair<Int, UploadedFile>>()
            val kept = mutableSetOf<Long>()
            for (index in batch) {
                val pendingId = pending[index].id
                val failed = FailedUpload(
                    file = files[index],
                    caption = if (first) caption else null,
                    replyTo = if (first) replyTo else null,
                    spoiler = spoiler,
                    prep = prep,
                    extraContent = null,
                )
                val uploaded = upload(files[index], pendingId, prep, failed)
                if (uploaded != null) {
                    ready += index to uploaded.copy(spoiler = spoiler)
                } else if (pendingId in failedUploads) {
                    kept += pendingId
                }
            }
            val text = if (first) caption else null
            val reply = if (first) replyTo else null
            if (ready.isNotEmpty()) first = false
            // A file that failed or was cancelled is left out; what remains is still sent together
            try {
                when (ready.size) {
                    0 -> Unit
                    1 -> timeline.sendUploaded(ready[0].second.copy(caption = text, replyTo = reply))
                    else -> timeline.sendGallery(GalleryFiles(ready.map { it.second }, caption = text, replyTo = reply))
                }
                val remove = batch.map { pending[it].id }.filter { it !in kept }.toSet()
                uploads = uploads.filter { it.id !in remove }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = readableError(e)
                ready.forEachIndexed { pos, (index, item) ->
                    val pendingId = pending[index].id
                    keepFailedUpload(
                        pendingId,
                        FailedUpload(
                            file = files[index],
                            caption = if (pos == 0) text else null,
                            replyTo = if (pos == 0) reply else null,
                            spoiler = spoiler,
                            prep = prep,
                            extraContent = null,
                            ready = item,
                        ),
                        message,
                    )
                }
                val remove = batch.map { pending[it].id }.filter { it !in kept && it !in failedUploads }.toSet()
                uploads = uploads.filter { it.id !in remove }
            }
        }
        val rest = files.indices - galleries.flatten().toSet()
        for (index in rest) {
            val pendingId = pending[index].id
            val extra = tags[index]?.takeIf { galleries.isEmpty() }?.let { GalleryTags.content(it) }
            val text = if (first) caption else null
            val reply = if (first) replyTo else null
            val failed = FailedUpload(
                file = files[index],
                caption = text,
                replyTo = reply,
                spoiler = spoiler,
                prep = prep,
                extraContent = extra,
            )
            val ready = upload(files[index], pendingId, prep, failed)
            if (ready != null) {
                first = false
                try {
                    timeline.sendUploaded(
                        ready.copy(
                            caption = text,
                            spoiler = spoiler,
                            replyTo = reply,
                            extraContent = extra,
                        ),
                    )
                    uploads = uploads.filter { it.id != pendingId }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    keepFailedUpload(pendingId, failed.copy(ready = ready), readableError(e))
                }
            } else if (pendingId !in failedUploads) {
                uploads = uploads.filter { it.id != pendingId }
            }
        }
    }

    private fun updateUpload(id: Long, change: (PendingUpload) -> PendingUpload) {
        uploads = uploads.map { if (it.id == id) change(it) else it }
    }

    /** Re-encodes a video for [target]; null when it goes as it is, or could not be shrunk (the original is sent) */
    private suspend fun shrinkVideo(uri: Uri, id: Long, target: CompressTarget, filename: String): File? {
        val input = uri.takeIf { it.scheme == "file" }?.path?.let(::File) ?: return null
        val video = MediaMetadata.video(uri)
        val (width, height) = video.size ?: return null
        val duration = video.duration?.takeIf { it > 0 } ?: return null
        val meta = VideoMeta(duration, width, height, input.length() * 8.0 / duration)
        updateUpload(id) { it.copy(compressing = true, progress = 0f) }
        try {
            return VideoCompressor.compress(MudrixApplication.instance, input, meta, target, filename.substringBeforeLast('.', filename) + ".mp4") { fraction ->
                updateUpload(id) { it.copy(progress = fraction) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Better to send the video as it was picked than not at all
            CopyToast.show(L10n.format("composer.compressFailed"), CopyToast.Kind.error)
            return null
        } finally {
            updateUpload(id) { it.copy(compressing = false, progress = null) }
        }
    }

    private suspend fun upload(
        file: OutgoingFile,
        id: Long,
        prep: SendPrep?,
        failed: FailedUpload,
    ): UploadedFile? {
        val timeline = timeline ?: return null
        return try {
            val ready = uploadCancels.run(id) { uploaded(timeline, file, id, prep) }
            updateUpload(id) { it.copy(cancellable = false) }
            ready
        } catch (_: UploadCancelled) {
            // Nothing to send, nothing to report
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            keepFailedUpload(id, failed, readableError(e))
            null
        } finally {
            uploadCancels.forget(id)
        }
    }

    /** Prepares and uploads one file, or takes what its background upload already did */
    private suspend fun uploaded(timeline: RoomTimeline, file: OutgoingFile, id: Long, prep: SendPrep?): UploadedFile {
        val temporary = mutableListOf<File>()
        try {
            val uri = file.uri
            var source = uri
            var mimetype = mimeTypeOf(uri)
            var filename = filenameOf(uri)
            var data: ByteArray? = null

            val target = prep?.videoTargets?.get(uri)?.takeIf { mimetype.startsWith("video/") }
            val image = prep?.image?.takeIf { imageWillProcess(mimetype, it) }
            val uploadId = file.uploadId
            val ready = if (uploadId != null && target == null && image == null) awaitUpload(uploadId) else null
            if (uploadId != null) cancelPreupload(uploadId)
            if (ready != null) return ready

            if (target != null) {
                shrinkVideo(uri, id, target, filename)?.let { shrunk ->
                    temporary += shrunk
                    source = Uri.fromFile(shrunk)
                    mimetype = "video/mp4"
                    filename = shrunk.name
                }
            }
            if (image != null) {
                val original = readBytes(source)
                val prepared = try {
                    withContext(Dispatchers.Default) { ImagePrep.prepare(original, image) }
                } catch (e: Exception) {
                    // Sending the photo as it is would defeat removing what is in it; a resize can be skipped
                    if (image.stripMetadata) throw IllegalStateException(L10n.format("composer.photoPrepareFailed"), e)
                    original
                }
                if (prepared !== original) {
                    val copy = MediaMetadata.temporaryCopy(prepared, filename)
                    temporary += copy
                    source = Uri.fromFile(copy)
                }
                data = prepared
            }
            var bytes = data ?: readBytes(source)
            var size: Pair<Int, Int>? = null
            // HEIC and other pictures not every client can show go as JPEG, whatever the photo settings
            MediaMetadata.shareableImage(bytes, mimetype, filename)?.let { converted ->
                bytes = converted.data
                mimetype = converted.mimetype
                filename = converted.filename
                size = converted.size
            }
            val limit = prep?.maxUploadBytes
            if (limit != null && bytes.size > limit) {
                throw IllegalStateException(L10n.format("attachment.fileTooLarge", FileSize.format(limit)))
            }

            val details = metadata(source, bytes, mimetype, filename, size)
            val rpcToken = "up-$id-${java.util.UUID.randomUUID()}"
            uploadRpcTokens[id] = rpcToken
            val uploaded = timeline.uploadFile(bytes, mimetype, rpcToken) { progress ->
                if (progress.total <= 0) return@uploadFile
                val fraction = progress.current.toFloat() / progress.total
                scope.launch { updateUpload(id) { it.copy(progress = fraction) } }
            }
            return details.copy(source = uploaded, thumbnail = uploadPoster(timeline, source, mimetype) { uploadRpcTokens[id] = it })
        } finally {
            uploadRpcTokens.remove(id)
            withContext(NonCancellable) {
                temporary.forEach { it.parentFile?.deleteRecursively() }
            }
        }
    }

    /** Uploads a video's first frame, shown until the video is played; null for other files */
    private suspend fun uploadPoster(
        timeline: RoomTimeline,
        uri: Uri,
        mimetype: String,
        onToken: (String) -> Unit,
    ): UploadedThumbnail? {
        if (!mimetype.startsWith("video/")) return null
        val frame = MediaMetadata.videoFrame(uri) ?: return null
        val posterToken = "poster-${java.util.UUID.randomUUID()}"
        onToken(posterToken)
        val source = try {
            timeline.uploadFile(frame.data, "image/jpeg", posterToken) {}
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The video is worth sending without it
            return null
        }
        return UploadedThumbnail(source, "image/jpeg", frame.width.toLong(), frame.height.toLong(), frame.data.size.toLong())
    }

    /** What the message needs to know about a file, before it is uploaded; [size] is a picture's size when it was drawn again */
    private suspend fun metadata(uri: Uri, bytes: ByteArray, mimetype: String, filename: String, size: Pair<Int, Int>? = null): UploadedFile {
        var file = UploadedFile(
            source = JsonPrimitive(""),
            size = bytes.size.toLong(),
            filename = filename,
            mimetype = mimetype,
            isAnimated = mimetype == "image/gif",
        )
        when {
            mimetype.startsWith("image/") -> {
                (size ?: MediaMetadata.imageSize(uri))?.let { (w, h) ->
                    file = file.copy(width = w.toLong(), height = h.toLong())
                }
                file = file.copy(blurhash = MediaMetadata.blurhash(bytes))
            }
            mimetype.startsWith("video/") -> {
                val video = MediaMetadata.video(uri)
                file = file.copy(
                    width = video.size?.first?.toLong(),
                    height = video.size?.second?.toLong(),
                    durationMs = video.duration?.let { (it * 1000).toLong() },
                    blurhash = MediaMetadata.videoFrame(uri, 64)?.let { MediaMetadata.blurhash(it.data) },
                )
            }
            mimetype.startsWith("audio/") ->
                file = file.copy(durationMs = MediaMetadata.duration(uri)?.let { (it * 1000).toLong() })
        }
        return file
    }

    private suspend fun readBytes(uri: Uri): ByteArray = withContext(Dispatchers.IO) {
        MudrixApplication.instance.contentResolver.openInputStream(uri)?.use { it.readBytes() }
    } ?: throw IllegalStateException(L10n.format("common.somethingWentWrong"))

    private fun filenameOf(uri: Uri): String =
        displayName(uri) ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"

    private fun mimeTypeOf(uri: Uri): String =
        MudrixApplication.instance.contentResolver.getType(uri)?.takeIf { it != "application/octet-stream" }
            ?: mimeType(filenameOf(uri))

    private suspend fun decodePreview(uri: Uri): Bitmap? = withContext(Dispatchers.IO) {
        runCatching {
            MudrixApplication.instance.contentResolver.openInputStream(uri)?.use {
                BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = 4 })
            }
        }.getOrNull()
    }

    suspend fun sendFile(file: File, caption: String? = null, replyTo: String? = null, spoiler: Boolean = false) =
        sendFile(Uri.fromFile(file), caption, replyTo, spoiler)

    /** `duration` in seconds; `waveform` loudness samples from 0 to 1. The recording is a temporary file: it goes once the send is done, sent or not */
    suspend fun sendVoiceMessage(file: File, duration: Double, waveform: List<Float>, replyTo: String?) = sending {
        try {
            val timeline = opened() ?: return@sending
            val options = AttachmentOptions(
                filename = file.name,
                mimetype = if (file.extension.lowercase() == "ogg") "audio/ogg" else "audio/mp4",
                voice = true,
                durationMs = (duration * 1000).toLong(),
                waveform = waveform.map { (it * 1024).roundToLong() },
                replyTo = replyTo,
            )
            report {
                val data = withContext(Dispatchers.IO) { file.readBytes() }
                timeline.sendFile(data, options)
            }
        } finally {
            withContext(NonCancellable + Dispatchers.IO) { file.delete() }
        }
    }

    suspend fun sendSticker(url: String, body: String, info: JsonElement, replyTo: String?) = sending {
        val timeline = opened() ?: return@sending
        val content = mutableMapOf("body" to JsonPrimitive(body), "url" to JsonPrimitive(url), "info" to info)
        if (replyTo != null) {
            content["m.relates_to"] = JsonObject(mapOf("m.in_reply_to" to JsonObject(mapOf("event_id" to JsonPrimitive(replyTo)))))
        }
        report { timeline.sendEvent("m.sticker", JsonObject(content)) }
    }

    suspend fun createPoll(question: String, answers: List<String>, disclosed: Boolean) = sending {
        val timeline = opened() ?: return@sending
        report { timeline.sendPoll(question, answers, 1, !disclosed) }
    }

    suspend fun vote(answerId: String, entry: ChatEntry) {
        val timeline = timeline ?: return
        val eventId = entry.eventId ?: return
        report { timeline.vote(eventId, listOf(answerId)) }
    }

    suspend fun endPoll(entry: ChatEntry) {
        val timeline = timeline ?: return
        val eventId = entry.eventId ?: return
        report { timeline.endPoll(eventId) }
    }

    suspend fun sendLocation(latitude: Double, longitude: Double, description: String?, replyTo: String?) = sending {
        val timeline = opened() ?: return@sending
        val geoUri = "geo:$latitude,$longitude"
        val body = description?.let { "$it ($geoUri)" } ?: geoUri
        report { timeline.sendLocation(body, geoUri, description) }
    }

    /** Ends your own live location, whichever of your devices shares it */
    suspend fun stopLiveLocation() {
        val timeline = timeline ?: return
        try {
            timeline.stopLiveLocation()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            CopyToast.show(L10n.format("timeline.liveLocation.stopFailed", readableError(e)), CopyToast.Kind.error)
        }
    }

    private suspend fun report(work: suspend () -> Unit) {
        try {
            work()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (closed) CopyToast.show(L10n.format("timeline.sendFailedGeneric"), CopyToast.Kind.error) else sendError = readableError(e)
        }
    }

    /** Public receipts when "Send read receipts" is on, private ones otherwise */
    suspend fun markAsRead(sendReceipts: Boolean) {
        runCatching { timeline?.markAsRead(!sendReceipts) }
    }

    fun setTyping(typing: Boolean) {
        val timeline = timeline ?: return
        if (typing == isTyping) return
        isTyping = typing
        keepSending { runCatching { timeline.setTyping(typing) } }
    }

    suspend fun members(): List<Member> =
        (runCatching { client.members(roomId) }.getOrNull() ?: emptyList()).filter { !it.isInvite }

    /** Asks once per message for the replied-to message the SDK has not loaded, so the quote fills in */
    private fun loadMissingReplies() {
        val timeline = timeline ?: return
        for (item in items) {
            if (item !is TimelineEntry.Event || item.inReplyTo !is ReplyPreview.Unavailable) continue
            val id = item.eventId ?: continue
            if (requestedReplies.add(id)) scope.launch { runCatching { timeline.loadReplyDetails(id) } }
        }
    }

    private fun apply(diffs: List<ListDiff<TimelineEntry>>) {
        val own = ownUserId
        for (diff in diffs) {
            diff.applyTo(items)
            diff.mapTo(converted) { makeEntry(it, own) }
        }
        loadMissingReplies()
        if (items.any { it is TimelineEntry.TimelineStart }) reachedStart = true
        // The audit log reads the state and membership changes that the rows leave out
        auditChanges = AuditLog.changes(items)
        // Receipts on events that aren't shown move to the message above them
        var entries = mutableListOf<ChatEntry>()
        for ((item, entry) in items.zip(converted)) {
            if (entry != null) {
                entries += entry
            } else if (item is TimelineEntry.Event && item.readBy.isNotEmpty()) {
                val last = entries.indexOfLast { it.isContent }
                if (last >= 0) entries[last] = entries[last].addReceipts(item.readBy, own)
            }
        }
        if (onlyTypes != null) {
            entries = entries.filter { entry ->
                entry.kind is ChatEntry.Kind.DateDivider || entry.parts.any { it.contentType in onlyTypes }
            }.toMutableList()
        }
        val withDividers = entries
        entries = withDividers.filterIndexed { index, entry ->
            if (entry.kind !is ChatEntry.Kind.DateDivider) return@filterIndexed true
            if (index + 1 >= withDividers.size) return@filterIndexed false
            withDividers[index + 1].kind !is ChatEntry.Kind.DateDivider
        }.toMutableList()
        // Laid out by the core, the rows come grouped already (`isGrouped`, galleries)
        if (!laidOutByCore) {
            for (index in 1 until entries.size) {
                val previous = entries[index - 1]
                val current = entries[index]
                if (!current.isContent || !previous.isContent || current.replyTo != null) continue
                entries[index] = current.copy(
                    isGrouped = previous.sender == current.sender &&
                        previous.personaKey == current.personaKey &&
                        current.timestamp.toEpochMilli() - previous.timestamp.toEpochMilli() < GROUPING_INTERVAL_MS,
                )
            }
        }
        this.entries = entries
        // A setting changed in the meantime lays the timeline out again
        if (laidOutByCore) timeline?.let { scope.launch { updateDisplay(it) } }
    }

    private fun displayName(uri: Uri): String? = runCatching {
        MudrixApplication.instance.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }.getOrNull()

    companion object {
        private const val GROUPING_INTERVAL_MS = 5 * 60 * 1000L

        private val prettyJson = Json { prettyPrint = true }

        fun localpart(userId: String): String = userId.drop(1).takeWhile { it != ':' }

        fun mimeType(filename: String): String =
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(filename.substringAfterLast('.', "").lowercase())
                ?: "application/octet-stream"

        private fun sorted(json: JsonElement): JsonElement = when (json) {
            is JsonObject -> JsonObject(json.entries.sortedBy { it.key }.associate { it.key to sorted(it.value) })
            is JsonArray -> JsonArray(json.map { sorted(it) })
            else -> json
        }

        private fun makeEntry(item: TimelineEntry, ownUserId: String): ChatEntry? {
            val event = when (item) {
                is TimelineEntry.DateDivider -> {
                    val date = Instant.ofEpochMilli(item.timestamp)
                    return ChatEntry(item.id, ChatEntry.Kind.DateDivider(date), "", "", null, false, date, false, false)
                }
                is TimelineEntry.ReadMarker, is TimelineEntry.TimelineStart -> return null
                is TimelineEntry.Event -> item
            }
            var contentType: ChatEntry.ContentType? = null
            var masked: String? = null
            var markedText: String? = null
            var mentions = emptyList<MessageMention>()
            var rich: List<RichBlock>? = null
            var mediaSpoiler: String? = null
            val kind: ChatEntry.Kind = when (val content = event.content) {
                is EntryContent.Text -> {
                    contentType = ChatEntry.ContentType.text
                    rich = content.rich
                    masked = content.masked
                    markedText = content.editable
                    val mentioned = mentionText(content.html, ownUserId)
                    mentions = mentioned?.second ?: emptyList()
                    ChatEntry.Kind.Message(mentioned?.first ?: content.body, isEmote = false, isNotice = false)
                }
                is EntryContent.Notice -> {
                    contentType = ChatEntry.ContentType.notice
                    rich = content.rich
                    masked = content.masked
                    markedText = content.editable
                    val mentioned = mentionText(content.html, ownUserId)
                    mentions = mentioned?.second ?: emptyList()
                    ChatEntry.Kind.Message(mentioned?.first ?: content.body, isEmote = false, isNotice = true)
                }
                is EntryContent.Emote -> {
                    contentType = ChatEntry.ContentType.emote
                    rich = content.rich
                    masked = content.masked
                    markedText = content.editable
                    val mentioned = mentionText(content.html, ownUserId)
                    mentions = mentioned?.second ?: emptyList()
                    ChatEntry.Kind.Message(mentioned?.first ?: content.body, isEmote = true, isNotice = false)
                }
                is EntryContent.Image -> {
                    contentType = ChatEntry.ContentType.image
                    mediaSpoiler = if (content.media.spoiler) content.media.spoilerReason ?: "" else null
                    // Mentions in a formatted caption read as names, like in a text message
                    val mentioned = mentionText(content.media.captionHtml, ownUserId)
                    mentions = mentioned?.second ?: emptyList()
                    rich = content.media.captionRich
                    masked = content.media.captionMasked
                    markedText = content.media.captionEditable
                    ChatEntry.Kind.Image(ChatEntry.MediaContent(content.media, caption = mentioned?.first.takeIf { masked == null }))
                }
                is EntryContent.Video -> {
                    contentType = ChatEntry.ContentType.video
                    mediaSpoiler = if (content.media.spoiler) content.media.spoilerReason ?: "" else null
                    val mentioned = mentionText(content.media.captionHtml, ownUserId)
                    mentions = mentioned?.second ?: emptyList()
                    rich = content.media.captionRich
                    masked = content.media.captionMasked
                    markedText = content.media.captionEditable
                    ChatEntry.Kind.Video(ChatEntry.MediaContent(content.media, caption = mentioned?.first.takeIf { masked == null }))
                }
                is EntryContent.Audio -> {
                    contentType = ChatEntry.ContentType.audio
                    masked = content.media.captionMasked
                    markedText = content.media.captionEditable
                    val waveform = (content.media.waveform ?: emptyList()).map { it / 1024f }
                    ChatEntry.Kind.Audio(ChatEntry.MediaContent(content.media), content.media.voice, waveform)
                }
                is EntryContent.File -> {
                    contentType = ChatEntry.ContentType.file
                    val mentioned = mentionText(content.media.captionHtml, ownUserId)
                    mentions = mentioned?.second ?: emptyList()
                    rich = content.media.captionRich
                    masked = content.media.captionMasked
                    markedText = content.media.captionEditable
                    ChatEntry.Kind.File(ChatEntry.MediaContent(content.media, caption = mentioned?.first.takeIf { masked == null }))
                }
                is EntryContent.Sticker -> ChatEntry.Kind.Sticker(ChatEntry.MediaContent(content.media, content.body))
                is EntryContent.Location -> {
                    contentType = ChatEntry.ContentType.location
                    ChatEntry.Kind.Location(content.body, content.geoUri, content.description)
                }
                is EntryContent.LiveLocation -> ChatEntry.Kind.LiveLocation(content.share)
                is EntryContent.Poll -> {
                    val poll = content.poll
                    ChatEntry.Kind.Poll(
                        ChatEntry.PollContent(
                            question = poll.question,
                            answers = poll.answers.map {
                                ChatEntry.PollContent.Answer(it.id, it.text, it.votes.toInt(), it.id in poll.myVotes)
                            },
                            maxSelections = poll.maxSelections.toInt(),
                            isDisclosed = !poll.undisclosed,
                            hasEnded = poll.ended,
                            totalVotes = poll.totalVotes.toInt(),
                        ),
                    )
                }
                is EntryContent.Gallery -> {
                    rich = content.rich
                    masked = content.masked
                    markedText = content.editable
                    val mentioned = mentionText(content.html, ownUserId)
                    mentions = mentioned?.second ?: emptyList()
                    val caption = (mentioned?.first ?: content.body).takeIf { it.isNotBlank() }
                    ChatEntry.Kind.Gallery(caption, galleryItems(content.items, event))
                }
                is EntryContent.Redacted -> ChatEntry.Kind.Redacted
                is EntryContent.UnableToDecrypt -> ChatEntry.Kind.Undecryptable(decryptionMessage(content.reason), content.reason)
                is EntryContent.Membership -> {
                    if (MudrixApplication.instance.prefs.hideMembershipEvents) return null
                    val (text, links) = describe(content, event.senderName ?: event.sender, event.sender) ?: return null
                    val avatar = content.avatarUrl ?: event.senderAvatar.takeIf { event.sender == content.userId }
                    ChatEntry.Kind.System(text, content.userId, content.displayName ?: content.userId, avatar, links)
                }
                is EntryContent.ProfileChange -> {
                    if (MudrixApplication.instance.prefs.hideProfileEvents) return null
                    val name = content.currentDisplayName ?: event.senderName ?: content.userId
                    val text = L10n.format("mobile.profileChanged", name)
                    val start = text.indexOf(name)
                    val links = if (start >= 0) listOf(ChatEntry.SystemLink(start, start + name.length, content.userId)) else emptyList()
                    val avatar = content.avatarUrl ?: event.senderAvatar.takeIf { event.sender == content.userId && content.avatar == null }
                    ChatEntry.Kind.System(text, content.userId, name, avatar, links)
                }
                is EntryContent.PackChange -> {
                    val fallback = L10n.format("room.settings.emojis.roomPack")
                    val pack = content.name?.trim()?.takeIf { it.isNotEmpty() } ?: fallback
                    val old = content.previousName?.trim()?.takeIf { it.isNotEmpty() } ?: fallback
                    val name = event.senderName ?: event.sender
                    val users = mapOf("name" to event.sender)
                    val (text, links) = when (content.action) {
                        PackChangeKind.created -> linked("timeline.packCreated", users, name, pack)
                        PackChangeKind.addedImages -> linked("timeline.packAddedImages", users, name, pack)
                        PackChangeKind.removedImages -> linked("timeline.packRemovedImages", users, name, pack)
                        PackChangeKind.renamed -> linked("timeline.packRenamed", users, name, old, pack)
                        PackChangeKind.deleted -> linked("timeline.packDeleted", users, name, pack)
                        PackChangeKind.changed -> linked("timeline.packChanged", users, name, pack)
                    }
                    ChatEntry.Kind.System(text, event.sender, name, event.senderAvatar, links, previewUrls = content.previewUrls)
                }
                is EntryContent.State -> {
                    // Only developer mode shows the other state changes, so their source can be read
                    if (!MudrixApplication.instance.prefs.developerMode) return null
                    val type = if (content.stateKey.isEmpty()) content.eventType else "${content.eventType} ${content.stateKey}"
                    val name = event.senderName ?: event.sender
                    val (text, links) = linked("timeline.stateEventChanged", mapOf("name" to event.sender), name, type)
                    ChatEntry.Kind.System(text, event.sender, name, event.senderAvatar, links)
                }
                is EntryContent.Call -> ChatEntry.Kind.Call(content.call)
                EntryContent.CallPart -> return null
                else -> return null
            }
            return ChatEntry(
                id = event.id,
                kind = kind,
                sender = event.sender,
                senderName = displayName(event),
                senderAvatarUrl = avatarUrl(event),
                personaAccountName = personaAccountName(event),
                colorId = event.persona.colorId(event.sender),
                personaKey = event.persona?.key,
                isOwn = event.isOwn,
                timestamp = Instant.ofEpochMilli(event.timestamp),
                isSending = event.sendState == SendState.sending,
                isEdited = event.edited,
                itemKey = event.itemKey,
                eventId = event.eventId,
                contentType = contentType,
                sendFailed = event.sendState == SendState.failed,
                masked = masked,
                markedText = markedText,
                mentions = mentions,
                rich = rich,
                mediaSpoiler = mediaSpoiler,
                isEditable = event.isEditable,
                thread = event.thread,
                threadRoot = event.threadRoot,
                shield = event.shield,
                replyTo = event.inReplyTo?.let(::quote),
                isForwarded = event.forwarded,
                linkPreviews = event.linkPreviews,
                isGrouped = event.grouped == true,
                memberGroup = event.memberGroup,
                memberSummary = event.memberSummary,
                // A group of images shows every picture's reactions and receipts together
                reactions = (event.group?.reactions ?: event.reactions).map {
                    ChatEntry.ReactionGroup(it.key, it.count.toInt(), it.mine, it.senders)
                },
                galleryItems = event.group?.images.orEmpty().map { groupedImage(it, event, ownUserId) },
            ).addReceipts(event.group?.readBy ?: event.readBy, ownUserId)
        }

        private fun displayName(event: TimelineEntry.Event): String =
            event.persona?.displayName ?: event.senderName ?: event.sender

        private fun avatarUrl(event: TimelineEntry.Event): String? = event.persona.avatar(event.senderAvatar)

        private fun personaAccountName(event: TimelineEntry.Event): String? =
            event.persona?.displayName?.let { event.senderName ?: event.sender }
        /** One picture of the images the core grouped into [host] (the first of them) */
        private fun groupedImage(image: GroupedImage, host: TimelineEntry.Event, ownUserId: String): ChatEntry =
            ChatEntry(
                id = image.id,
                kind = ChatEntry.Kind.Image(ChatEntry.MediaContent(image.media)),
                sender = host.sender,
                senderName = displayName(host),
                senderAvatarUrl = avatarUrl(host),
                personaKey = host.persona?.key,
                personaAccountName = personaAccountName(host),
                isOwn = host.isOwn,
                timestamp = Instant.ofEpochMilli(image.timestamp),
                isSending = image.sendState == SendState.sending,
                isEdited = image.edited,
                itemKey = image.itemKey,
                eventId = image.eventId,
                threadRoot = host.threadRoot,
                contentType = ChatEntry.ContentType.image,
                sendFailed = image.sendState == SendState.failed,
                mediaSpoiler = if (image.media.spoiler) image.media.spoilerReason ?: "" else null,
                isEditable = image.isEditable,
                shield = host.shield,
                reactions = image.reactions.map {
                    ChatEntry.ReactionGroup(it.key, it.count.toInt(), it.mine, it.senders)
                },
            ).addReceipts(image.readBy, ownUserId)

        private fun galleryItems(items: List<GalleryItem>, event: TimelineEntry.Event): List<ChatEntry> =
            items.mapIndexed { index, item ->
                val media = ChatEntry.MediaContent(item.media)
                val (kind, contentType) = when (item.kind) {
                    GalleryItemKind.image -> ChatEntry.Kind.Image(media) to ChatEntry.ContentType.image
                    GalleryItemKind.video -> ChatEntry.Kind.Video(media) to ChatEntry.ContentType.video
                    GalleryItemKind.audio ->
                        ChatEntry.Kind.Audio(media, item.media.voice, (item.media.waveform ?: emptyList()).map { it / 1024f }) to
                            ChatEntry.ContentType.audio
                    GalleryItemKind.file -> ChatEntry.Kind.File(media) to ChatEntry.ContentType.file
                }
                ChatEntry(
                    id = "${event.id}#$index",
                    kind = kind,
                    sender = event.sender,
                    senderName = displayName(event),
                    senderAvatarUrl = avatarUrl(event),
                    personaAccountName = personaAccountName(event),
                    colorId = event.persona.colorId(event.sender),
                    personaKey = event.persona?.key,
                    isOwn = event.isOwn,
                    timestamp = Instant.ofEpochMilli(event.timestamp),
                    isSending = event.sendState == SendState.sending,
                    isEdited = event.edited,
                    itemKey = event.itemKey,
                    eventId = event.eventId,
                    contentType = contentType,
                    mediaSpoiler = if (item.media.spoiler) item.media.spoilerReason ?: "" else null,
                )
            }

        private val mentionLink = Regex(
            """<a\s[^>]*href=["']https://matrix\.to/#/((?:@|%40)[^"'?]+)[^"']*["'][^>]*>(.*?)</a>""",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL),
        )

        /**
         * The body has only names, so mentions (matrix.to links in the HTML, as Element sends them)
         * are read from the HTML and shown as "@name" pills
         */
        fun mentionText(html: String?, ownUserId: String?): Pair<String, List<MessageMention>>? {
            if (html == null) return null
            val withoutReply = html.replace(Regex("(?is)<mx-reply>.*?</mx-reply>"), "")
            if (!mentionLink.containsMatchIn(withoutReply)) return null
            val mentions = mutableListOf<MessageMention>()
            val text = mentionLink.replace(withoutReply) { match ->
                val rawId = match.groupValues[1]
                val userId = runCatching { URLDecoder.decode(rawId.replace("+", "%2B"), "UTF-8") }.getOrDefault(rawId)
                val name = decodeEntities(match.groupValues[2].replace(Regex("<[^>]+>"), "")).trim()
                // A link whose text is the link itself shows the user ID, not "@https://matrix.to/..."
                val bare = name.isEmpty() || name.startsWith("http") || name.startsWith("matrix:")
                val label = if (bare) userId else if (name.startsWith("@")) name else "@$name"
                mentions += MessageMention(label, userId, userId == ownUserId)
                label.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            }
                .replace(Regex("(?i)<br\\s*/?>"), "\n")
                .replace(Regex("(?i)</(p|div|li|h[1-6]|blockquote|pre|tr)>"), "\n")
                .replace(Regex("(?i)<li[^>]*>"), "• ")
                .replace(Regex("""(?i)<img[^>]*alt="([^"]*)"[^>]*>"""), "$1")
                .replace(Regex("<[^>]+>"), "")
                .replace("&nbsp;", " ")
                .replace(Regex("\n{3,}"), "\n\n")
            return decodeEntities(text).trim() to mentions
        }

        private fun decodeEntities(text: String): String =
            text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'")
                .replace("&amp;", "&")

        private fun quote(reply: ReplyPreview): ChatEntry.ReplyQuote = when (reply) {
            is ReplyPreview.Ready -> {
                val rich = when (val content = reply.content) {
                    is EntryContent.Text -> content.rich
                    is EntryContent.Notice -> content.rich
                    is EntryContent.Emote -> content.rich
                    else -> null
                }
                val text = quoteText(reply.content) ?: reply.summary
                val quote = ChatEntry.ReplyQuote(reply.eventId, reply.persona?.displayName ?: reply.senderName ?: reply.sender, text, reply.sender, colorId = reply.persona.colorId(reply.sender), emotes = rich?.emoticons().orEmpty())
                when (val content = reply.content) {
                    is EntryContent.Image -> quote.copy(media = ChatEntry.MediaContent(content.media), mediaKind = ChatEntry.ReplyQuote.MediaKind.image, spoiler = content.media.spoiler)
                    is EntryContent.Sticker -> quote.copy(media = ChatEntry.MediaContent(content.media, content.body), mediaKind = ChatEntry.ReplyQuote.MediaKind.sticker)
                    is EntryContent.Video -> quote.copy(media = ChatEntry.MediaContent(content.media), mediaKind = ChatEntry.ReplyQuote.MediaKind.video, spoiler = content.media.spoiler)
                    is EntryContent.Audio -> quote.copy(media = ChatEntry.MediaContent(content.media), mediaKind = ChatEntry.ReplyQuote.MediaKind.audio)
                    is EntryContent.File -> quote.copy(media = ChatEntry.MediaContent(content.media), mediaKind = ChatEntry.ReplyQuote.MediaKind.file)
                    is EntryContent.UnableToDecrypt -> quote.copy(undecryptable = true)
                    else -> quote
                }
            }
            is ReplyPreview.Unavailable -> ChatEntry.ReplyQuote(reply.eventId, "", "")
            is ReplyPreview.Pending -> ChatEntry.ReplyQuote(reply.eventId, "", "")
        }

        /** What a reply quotes when the core's summary (a file name) isn't what the message shows */
        private fun quoteText(content: EntryContent): String? = when (content) {
            is EntryContent.Image -> content.media.captionMasked ?: content.media.caption ?: L10n.format("timeline.summary.image")
            is EntryContent.Video -> content.media.captionMasked ?: content.media.caption ?: L10n.format("timeline.summary.video")
            is EntryContent.Audio -> if (content.media.voice) L10n.format("room.preview.voice") else null
            else -> null
        }

        private fun decryptionMessage(reason: String): String = when (reason) {
            "sentBeforeWeJoined" -> L10n.format("timeline.decryptBeforeJoined")
            "malformed" -> L10n.format("timeline.decryptMalformed")
            "verificationViolation" -> L10n.format("timeline.decryptSenderIdentityReset")
            "unsignedDevice", "unknownDevice" -> L10n.format("timeline.decryptUnverifiedSender")
            "withheldForUnverifiedOrInsecureDevice", "withheldBySender" -> L10n.format("timeline.decryptWithheld")
            "historicalMessageAndDeviceIsUnverified" -> L10n.format("timeline.decryptUnverifiedSession")
            else -> L10n.format("timeline.couldNotDecrypt")
        }

        private fun describe(membership: EntryContent.Membership, sender: String, senderId: String): Pair<String, List<ChatEntry.SystemLink>>? {
            val name = membership.displayName ?: membership.userId
            val subject = mapOf("name" to membership.userId)
            // The core passes the SDK's membership change names through
            return when (membership.change) {
                "Joined", "InvitationAccepted" -> linked("timeline.userJoined", subject, name)
                "Left" -> linked("timeline.userLeft", subject, name)
                "KickedAndBanned" -> linked("timeline.userBanned", subject, name)
                "Kicked" -> linked("timeline.userKicked", mapOf("user" to membership.userId, "kicker" to senderId), name, sender)
                else -> null
            }
        }

        /** The text without its rich-text tags (`<name>...</name>`), and where each tagged name is, for [users] (tag to user ID) */
        private fun linked(key: String, users: Map<String, String>, vararg args: Any): Pair<String, List<ChatEntry.SystemLink>> {
            val raw = L10n.format(key, *args)
            val text = StringBuilder()
            val links = mutableListOf<ChatEntry.SystemLink>()
            var last = 0
            for (match in Regex("<(name|user|kicker)>(.*?)</\\1>").findAll(raw)) {
                text.append(raw, last, match.range.first)
                val start = text.length
                text.append(match.groupValues[2])
                users[match.groupValues[1]]?.let { links += ChatEntry.SystemLink(start, text.length, it) }
                last = match.range.last + 1
            }
            text.append(raw, last, raw.length)
            return text.toString() to links
        }
    }
}

/** A plain-English message for [error], translating core codes and Matrix errcodes */
fun readableError(error: Throwable): String {
    val wizard = error as? WizardError
    val message = (wizard?.message ?: error.message).orEmpty().trim()
    val lower = message.lowercase()
    val code = wizard?.code
    val errcode = wizard?.errcode?.uppercase()

    when (code) {
        "network", "homeserver", "wellKnownInvalid", "notMatrix" ->
            return L10n.format("errors.network")
        "invalidId" -> return L10n.format("errors.invalidId")
        "invalidCredentials" -> return L10n.format("errors.invalidCredentials")
        "unknownRoom" -> return L10n.format("errors.notFound")
        "unsupportedByServer" -> return L10n.format("errors.unsupportedByServer")
    }

    when (errcode) {
        "M_INVITE_BLOCKED", "ORG.MATRIX.MSC4155.INVITE_BLOCKED" ->
            return L10n.format("errors.inviteBlocked")
        "M_FORBIDDEN" -> return when {
            lower.contains("already in the room") || lower.contains("already joined") ||
                lower.contains("already a member") -> L10n.format("errors.alreadyInRoom")
            lower.contains("not in room") || lower.contains("not in the room") ||
                lower.contains("isn't in the joined state") -> L10n.format("errors.notInRoom")
            lower.contains("invite") -> L10n.format("errors.forbiddenInvite")
            lower.contains("kick") -> L10n.format("errors.forbiddenKick")
            lower.contains("ban") -> L10n.format("errors.forbiddenBan")
            lower.contains("redact") -> L10n.format("errors.forbiddenRedact")
            else -> L10n.format("errors.forbidden")
        }
        "M_NOT_FOUND" -> return if (lower.contains("user") || lower.contains("profile")) {
            L10n.format("errors.userNotFound")
        } else {
            L10n.format("errors.notFound")
        }
        "M_LIMIT_EXCEEDED" -> return L10n.format("errors.rateLimited")
        "M_TOO_LARGE" -> return L10n.format("errors.tooLarge")
        "M_USER_DEACTIVATED" -> return L10n.format("errors.userDeactivated")
        "M_ROOM_IN_USE" -> return L10n.format("errors.roomInUse")
        "M_UNRECOGNIZED" -> return L10n.format("errors.unsupportedByServer")
        "M_RESOURCE_LIMIT_EXCEEDED" -> return L10n.format("errors.serverUnavailable")
    }

    val network = lower.contains("error sending request") ||
        lower.contains("timed out") ||
        lower.contains("connection refused") ||
        lower.contains("connection reset") ||
        error is java.io.IOException
    return when {
        lower.contains("502 bad gateway") || lower.contains("503 service unavailable") ||
            lower.contains("504 gateway timeout") -> L10n.format("errors.serverUnavailable")
        network -> L10n.format("errors.network")
        lower.contains("auth check failed") || lower.contains("does not have enough power") ||
            lower.contains("insufficient power level") ->
            if (lower.contains("invite")) L10n.format("errors.forbiddenInvite")
            else L10n.format("errors.forbidden")
        message.isNotBlank() -> message
        else -> L10n.format("errors.generic")
    }
}

/** The custom emoji in formatted text: each ":shortcode:" with its image, first one wins */
fun List<RichBlock>.emoticons(): Map<String, String> {
    val found = LinkedHashMap<String, String>()
    for (block in this) {
        when (block) {
            is RichBlock.Paragraph -> block.spans.forEach { span -> span.emoticon?.let { found.putIfAbsent(span.text, it) } }
            is RichBlock.Heading -> block.spans.forEach { span -> span.emoticon?.let { found.putIfAbsent(span.text, it) } }
            is RichBlock.Quote -> block.blocks.emoticons().forEach { (k, v) -> found.putIfAbsent(k, v) }
            is RichBlock.ItemList -> block.items.forEach { item -> item.emoticons().forEach { (k, v) -> found.putIfAbsent(k, v) } }
            else -> {}
        }
    }
    return found
}

/** A persona's avatar: its own, none when it clears the sender's, else the account's */
fun PersonaView?.avatar(account: String?): String? = when {
    this == null -> account
    clearsAvatar -> null
    else -> avatarUrl ?: account
}

/** The name colour of a message: a named persona gets its own */
fun PersonaView?.colorId(sender: String): String = this?.id?.takeIf { displayName != null } ?: sender
