package chat.mudrix.android.matrix

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toArgb
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import chat.mudrix.android.MainActivity
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.R
import chat.mudrix.android.matrix.rtc.Sounds
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcons
import chat.mudrix.android.ui.placeholderBitmap
import chat.mudrix.android.ui.placeholderLogo
import chat.mudrix.android.ui.placeholderTheme
import chat.mudrix.android.ui.theme.MudrixTheme
import chat.mudrix.core.IncomingCall
import chat.mudrix.core.Notification
import chat.mudrix.core.NotificationKind
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.Subscription
import chat.mudrix.core.MudrixClient

/**
 * Shows a notification for new messages while the app runs (there's no push server). Tapping one
 * opens its room through `roomToOpen`; it can be answered or marked as read from the notification.
 */
class MessageNotifier {
    /** The room on screen, which doesn't notify; set by the room screen */
    var activeRoomId: String? = null
    var roomToOpen by mutableStateOf<String?>(null)
    /** The thread to open in `roomToOpen`, for a tapped thread reply */
    var threadToOpen: String? = null
    /** `roomToOpen` is an invite: open the inbox, where it can be answered */
    var inviteToOpen = false
    /** A tapped friend-request notification: the sender whose profile opens instead of the hidden room */
    var profileToOpen by mutableStateOf<String?>(null)
    /** `roomToOpen` comes from a message's notification: its chat opens, also in a voice room */
    var opensChat = false
    /** A message to scroll to once its room is open (room ID, event ID) */
    var eventToFocus by mutableStateOf<Pair<String, String>?>(null)
    /** The first message of a thread, and its reply to scroll to */
    var replyToFocus by mutableStateOf<Pair<String, String>?>(null)
    var accountToOpen by mutableStateOf<String?>(null)
    var linkToOpen by mutableStateOf<String?>(null)
    /** The message a tapped notification was for, until it is in its room */
    private var arriving: Arriving? = null
    private var tapped: Tapped? = null
    /** Account and event of what was shown lately */
    private val shown = ConcurrentHashMap.newKeySet<String>()
    private val recent = RecentNotifications()
    private val conversations = RecentConversations<Conversation>()

    private data class Arriving(val userId: String?, val roomId: String, val eventId: String)
    private data class Tapped(val roomId: String, val at: Long, val focus: Boolean)

    /** A room's conversation notification as it was put up: what [post] needs to put it up again with a message less */
    private class Conversation(
        val style: NotificationCompat.MessagingStyle,
        /** The event of each message, oldest first; ends where the style's messages end, and is shorter when older ones have none */
        val eventIds: List<String>,
        val threadId: String?,
        val inviteLike: Boolean,
        val canReply: Boolean,
        val friendRequestSender: String?,
        val title: CharSequence?,
        val largeIcon: Icon?,
        val time: Long,
    )

    private var prefs: AppPreferences? = null
    private var roomList: RoomListModel? = null
    private var subscription: Subscription? = null
    private var redactions: Subscription? = null
    private var badge = 0
    private val scope = MainScope()
    private val context: Context get() = MudrixApplication.instance
    private val manager get() = NotificationManagerCompat.from(context)

    fun start(roomList: RoomListModel, prefs: AppPreferences) {
        this.roomList = roomList
        this.prefs = prefs
        createChannels()
        subscription?.cancel()
        subscription = roomList.client.watchNotifications { notify(it) }
        redactions?.cancel()
        redactions = roomList.client.userId?.let { userId ->
            roomList.client.watchRedactions { scope.launch { removeMessage(userId, it.roomId, it.eventId) } }
        }
        arriving?.let { scope.launch { catchUp(roomList.client, it.roomId) } }
        if (prefs.notificationBanners || prefs.notificationSounds) requestPermission()
    }

    /**
     * Opens a tapped notification's room. [focus] scrolls to the event, for a mention or a reminder; otherwise the
     * room opens at its first unread message. [isNew] loads the event into the room first when it isn't there yet.
     * [notificationId] is the ID of the tapped notification under its room's tag, if its intent carries one.
     */
    internal fun open(userId: String?, roomId: String, threadId: String?, invite: Boolean, eventId: String?, focus: Boolean, isNew: Boolean, friendRequestSender: String? = null, notificationId: Int? = null) {
        val current = MudrixApplication.instance.session.userId
        if (userId != null && userId != current) accountToOpen = userId
        // The system took the tapped notification down; one posted by an older version has no ID, and nothing here to forget
        if (userId != null && notificationId != null) synchronized(this) {
            val tag = "$userId|$roomId"
            recent.forget(tag to notificationId)
            if (notificationId == ROOM_ID) conversations.forget(tag)
        }
        // A friend request opens the sender's profile, never its hidden friendship room: no
        // room, thread, event focus or catch-up, exactly unlike a message tap
        if (friendRequestSender != null) {
            threadToOpen = null
            inviteToOpen = false
            opensChat = false
            eventToFocus = null
            arriving = null
            profileToOpen = friendRequestSender
            return
        }
        threadToOpen = threadId
        inviteToOpen = invite
        opensChat = notificationOpensChat(invite, eventId)
        val target = eventId?.takeIf { focus && threadId == null }
        tapped = Tapped(roomId, SystemClock.elapsedRealtime(), target != null)
        arriving = eventId?.takeIf { isNew && !invite }?.let { Arriving(userId, roomId, it) }
        if (target != null) eventToFocus = roomId to target
        roomToOpen = roomId
        val client = roomList?.client ?: return
        if (userId == null || userId == client.userId) scope.launch { catchUp(client, roomId) }
    }

    /** Waits a few seconds at most until a tapped notification's message is in its room */
    suspend fun catchUp(client: MudrixClient, roomId: String) {
        val waiting = arriving?.takeIf { it.roomId == roomId && (it.userId == null || it.userId == client.userId) } ?: return
        try {
            client.catchUpRoom(roomId, waiting.eventId)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            Log.w(TAG, "couldn't catch up with the room", error)
        }
        if (arriving == waiting) arriving = null
    }

    /** The room was just opened at a message of its own choice, not at the first unread one */
    fun opensAtMessage(roomId: String) = isOpening(roomId) && tapped?.focus == true

    private fun isOpening(roomId: String) =
        tapped?.let { it.roomId == roomId && SystemClock.elapsedRealtime() - it.at < 10_000 } == true

    fun stop() {
        badge = 0
        subscription?.cancel()
        subscription = null
        redactions?.cancel()
        redactions = null
        roomList = null
    }

    /** Launchers show the notifications as the badge, so there is no count to set */
    fun updateBadge(count: Int) {
        badge = count
    }

    /**
     * Drops everything shown for [userId]: its room notifications, the reminders that fell due
     * and the unsent-reply notices, and the summary over them. Reminder and unsent tags carry the
     * account too (`reminder|<userId>|<event>`, `unsent|<userId>|<room>`); tags written before
     * they did have no account in them and are dropped for whichever account is being purged.
     */
    fun removeDelivered(userId: String) {
        cancelConversations { tag, _ -> tag.startsWith("$userId|") }
        cancel { notificationBelongsToAccount(it.tag, userId) }
        manager.cancel("summary|$userId", SUMMARY_ID)
    }

    /** Drops the notifications of one room, e.g. when it is opened */
    fun clear(roomId: String) {
        val userId = roomList?.client?.userId ?: return
        clear(userId, roomId)
    }

    /** Drops the notifications [userId]'s account has for one room, e.g. when it is marked read */
    fun clear(userId: String, roomId: String) {
        val tag = "$userId|$roomId"
        cancelConversation(tag)
        cancel { it.tag == tag }
    }

    /** The rooms [userId]'s account has message notifications up for */
    fun deliveredRooms(userId: String): List<String> {
        val system = context.getSystemService(NotificationManager::class.java) ?: return emptyList()
        return system.activeNotifications
            .mapNotNull { it.tag?.takeIf { tag -> tag.startsWith("$userId|") }?.substringAfter('|') }
            .distinct()
    }

    /** Drops the notifications of the rooms that are read now, leaving unread ones alone */
    fun clearRead(rooms: List<RoomSummary>) {
        val userId = roomList?.client?.userId ?: return
        val seen = rooms.filter { it.unreadCount == 0 && it.mentionCount == 0 }
            .associate { it.id to (it.latestEventTs ?: it.lastActivity ?: 0L) }
        if (seen.isEmpty()) return
        cancelConversations { tag, conversation ->
            tag.startsWith("$userId|") && seen[tag.substringAfter('|')]?.let { isSeen(it, conversation.time) } == true
        }
        cancel { delivered ->
            val tag = delivered.tag ?: return@cancel false
            if (!tag.startsWith("$userId|")) return@cancel false
            val latest = seen[tag.substringAfter('|')] ?: return@cancel false
            val extras = delivered.notification.extras
            if (extras.containsKey(EXTRA_RECEIVED_AT)) {
                // A placeholder: its event's time isn't known, so a cached "read" summary can't vouch for it
                isPlaceholderSeen(latest, extras.getLong(EXTRA_RECEIVED_AT))
            } else {
                isSeen(latest, extras.getLong(EXTRA_TS, delivered.postTime))
            }
        }
    }

    /** Takes a deleted message out of its room's conversation, or down with its placeholder */
    private fun removeMessage(userId: String, roomId: String, eventId: String) {
        val tag = "$userId|$roomId"
        cancel { it.tag == tag && it.id != ROOM_ID && it.notification.extras.getString(EXTRA_EVENT_ID) == eventId }
        val conversation = conversationOf(tag) ?: return
        val style = conversation.style
        val index = conversation.eventIds.indexOf(eventId)
        if (index < 0) return
        // Messages from before event IDs were kept have none and come first
        val messageIndex = style.messages.size - conversation.eventIds.size + index
        val remaining = style.messages.filterIndexed { i, _ -> i != messageIndex }
        val remainingIds = conversation.eventIds.filterIndexed { i, _ -> i != index }
        val last = remaining.lastOrNull() ?: run {
            cancelConversation(tag)
            cancel { it.tag == tag && it.id == ROOM_ID }
            return
        }
        val rebuilt = NotificationCompat.MessagingStyle(style.user).also { rebuilt ->
            rebuilt.setConversationTitle(style.conversationTitle)
            rebuilt.setGroupConversation(style.isGroupConversation)
            remaining.forEach { rebuilt.addMessage(it) }
        }
        val text = if (style.isGroupConversation) "${last.person?.name}: ${last.text}" else last.text
        post(
            userId = userId,
            roomId = roomId,
            threadId = conversation.threadId,
            inviteLike = conversation.inviteLike,
            canReply = conversation.canReply,
            friendRequestSender = conversation.friendRequestSender,
            style = rebuilt,
            eventIds = remainingIds,
            title = conversation.title,
            text = text,
            largeIcon = conversation.largeIcon,
            highlight = false,
            time = last.timestamp,
        )
    }

    /** The event of each message in a room's conversation, oldest first */
    private fun eventIds(delivered: StatusBarNotification, style: NotificationCompat.MessagingStyle): List<String> {
        val ids = delivered.notification.extras.getStringArrayList(EXTRA_EVENT_IDS).orEmpty()
        // The style keeps only its most recent messages
        return ids.takeLast(style.messages.size)
    }

    /** The events a room's conversation notification shows */
    private fun shownEvents(tag: String): List<String> = conversationOf(tag)?.eventIds.orEmpty()

    /**
     * A room's conversation: as it was posted lately, since Android lists a notification late and the list can
     * still be without it or hold an older one; otherwise as Android lists it.
     */
    @Synchronized
    private fun conversationOf(tag: String): Conversation? {
        val now = SystemClock.elapsedRealtime()
        conversations.latest(tag, now)?.let { return it }
        // Android can still list one that was cancelled
        if (recent.isCancelled(tag to ROOM_ID, now)) return null
        val delivered = active(tag) ?: return null
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(delivered.notification) ?: return null
        val extras = delivered.notification.extras
        return Conversation(
            style = style,
            eventIds = eventIds(delivered, style),
            threadId = extras.getString(EXTRA_THREAD_ID),
            inviteLike = extras.getBoolean(EXTRA_INVITE_FLAG),
            canReply = extras.getBoolean(EXTRA_CAN_REPLY, true),
            friendRequestSender = extras.getString(EXTRA_FRIEND_REQUEST_SENDER),
            title = extras.getCharSequence(android.app.Notification.EXTRA_TITLE),
            largeIcon = delivered.notification.getLargeIcon(),
            time = extras.getLong(EXTRA_TS, delivered.postTime),
        )
    }

    /** A room's conversation notification, if one is up */
    private fun active(tag: String): StatusBarNotification? =
        context.getSystemService(NotificationManager::class.java)?.activeNotifications
            ?.firstOrNull { it.tag == tag && it.id == ROOM_ID }

    private fun group(userId: String) = "messages|$userId"

    /** Posts a room notification, with one summary over an account's room notifications so they are bundled together */
    @Synchronized
    private fun deliver(userId: String, tag: String, id: Int, notification: android.app.Notification, conversation: Conversation? = null) {
        try {
            manager.notify(tag, id, notification)
            val now = SystemClock.elapsedRealtime()
            recent.posted(tag to id, now)
            conversation?.let { conversations.posted(tag, it, now) }
            showSummary(userId)
        } catch (_: SecurityException) {
        }
    }

    private fun showSummary(userId: String) {
        val summary = NotificationCompat.Builder(context, CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setColor(brandColor)
            .setSubText(userId)
            .setGroup(group(userId))
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setSilent(true)
            .setAutoCancel(true)
            .build()
        manager.notify("summary|$userId", SUMMARY_ID, summary)
    }

    /** Cancelling a summary takes its whole group with it, so it goes only once nothing under it is up */
    @Synchronized
    private fun cancel(matches: (StatusBarNotification) -> Boolean) {
        val system = context.getSystemService(NotificationManager::class.java) ?: return
        val now = SystemClock.elapsedRealtime()
        val (summaries, others) = system.activeNotifications.filter { it.tag != null }.partition { it.tag.startsWith("summary|") }
        val cancelled = others.filter(matches)
        cancelled.forEach {
            manager.cancel(it.tag, it.id)
            recent.cancelled(it.tag to it.id, now)
            if (it.id == ROOM_ID) conversations.forget(it.tag)
        }
        // Not only the accounts of what was cancelled: the system takes a tapped or expired notification down itself.
        // Only room tags start with the account; reminder/unsent tags would name a bogus summary.
        val userIds = summaries.map { it.tag.substringAfter('|') } + cancelled.map { it.tag.substringBefore('|') }.filter { it.startsWith("@") }
        val up = recent.up(others.map { it.tag to it.id }, now)
        userIds.distinct().filter { userId -> up.none { (tag, _) -> tag.startsWith("$userId|") } }
            .forEach { manager.cancel("summary|$it", SUMMARY_ID) }
    }

    /** Takes a room's conversation notification down, also one Android doesn't list yet, and forgets its messages */
    @Synchronized
    private fun cancelConversation(tag: String) {
        manager.cancel(tag, ROOM_ID)
        recent.cancelled(tag to ROOM_ID, SystemClock.elapsedRealtime())
        conversations.forget(tag)
    }

    @Synchronized
    private fun cancelConversations(match: (String, Conversation) -> Boolean) {
        conversations.tagsWhere(SystemClock.elapsedRealtime(), match).forEach { cancelConversation(it) }
    }

    private val inForeground get() = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    private fun notify(notification: Notification) {
        val roomList = roomList ?: return
        if (isOpening(notification.roomId)) return
        val roomAvatar = roomList.room(notification.roomId)?.avatarUrl ?: notification.roomAvatarUrl
        scope.launch { show(notification, roomList.client, roomAvatar) }
    }

    suspend fun show(notification: Notification, client: MudrixClient, roomAvatar: String? = notification.roomAvatarUrl) {
        val prefs = prefs ?: MudrixApplication.instance.prefs
        if (!(prefs.notificationBanners || prefs.notificationSounds)) return
        if (notification.roomId == activeRoomId && inForeground) return
        if (!canPost()) return
        createChannels()
        val userId = client.userId ?: return
        val tag = "$userId|${notification.roomId}"
        if (notification.eventId in shownEvents(tag)) return
        // Dismissed or read already: the sync can bring a pushed message a second time
        if (shown.size >= MAX_SHOWN) shown.clear()
        if (!shown.add("$userId|${notification.eventId}")) return
        val senderName = notification.senderName ?: notification.sender
        // Like an invite, a friend request isn't a message in a room yet: no faces for it, no
        // reply/mark-read actions, and no event to preload (see Push); a tap opens the sender
        val inviteLike = isInviteLikeNotification(notification.kind)
        val friendRequestSender = notification.sender.takeIf { notification.kind == NotificationKind.friendRequest }
        // Without a picture: the same placeholder the app shows, in the theme in use
        val placeholders = placeholderTheme(context, prefs)
        val senderIcon = if (inviteLike) {
            null
        } else {
            // A message sent with a persona carries the persona's avatar
            val senderAvatar = notification.senderAvatarUrl
                ?: runCatching { MemberDirectory.profile(notification.sender, notification.roomId, client).avatarUrl }.getOrNull()
            avatarBitmap(senderAvatar, client)
                ?: placeholderBitmap(placeholders, prefs.placeholderLogo(person = true), notification.sender, senderName, PLACEHOLDER_SIZE)
        }
        val largeIcon = when {
            inviteLike -> null
            notification.isDirect -> avatarBitmap(roomAvatar, client) ?: senderIcon
            else -> avatarBitmap(roomAvatar, client) ?: placeholderBitmap(
                placeholders,
                logo = false,
                id = notification.roomId,
                name = notification.roomName ?: senderName,
                size = PLACEHOLDER_SIZE,
            )
        }
        // From here on nothing suspends: the conversation is read and reposted in one go, so a message that came
        // in while the avatars loaded isn't overwritten
        val previous = conversationOf(tag)
        val previousIds = previous?.eventIds.orEmpty()
        if (notification.eventId in previousIds) return
        val sender = Person.Builder()
            .setName(senderName)
            .setKey(notification.sender)
            .apply { senderIcon?.let { setIcon(IconCompat.createWithBitmap(it)) } }
            .build()
        // Streamer mode: the notification says who, not what, for every message it shows
        val streamer = prefs.streamerModeActive(StreamerSignals.sharing)
        val hidden = L10n.format("settings.privacy.streamer.notificationBody")
        val style = NotificationCompat.MessagingStyle(previous?.style?.user ?: Person.Builder().setName(L10n.format("nav.you")).setKey(userId).build())
        previous?.style?.messages?.forEach { message ->
            style.addMessage(
                if (streamer) NotificationCompat.MessagingStyle.Message(hidden, message.timestamp, message.person) else message,
            )
        }
        style.setConversationTitle(if (notification.isDirect) null else notification.roomName)
        style.setGroupConversation(!notification.isDirect && notification.roomName != null)
        style.addMessage(NotificationCompat.MessagingStyle.Message(if (streamer) hidden else textOf(notification), notification.ts, sender))
        val sound = prefs.notificationSounds && notification.sound
        // The sound is the chosen pack's, played by the app (a channel can only carry one fixed tone)
        if (sound) Sounds.playMessage(notification.highlight || notification.isDirect)
        post(
            userId = userId,
            roomId = notification.roomId,
            threadId = notification.threadId,
            inviteLike = inviteLike,
            canReply = notificationHasReply(notification.kind, notification.canPost),
            friendRequestSender = friendRequestSender,
            style = style,
            eventIds = previousIds + notification.eventId,
            // A friend request is titled by its sender, not by the hidden room
            title = friendRequestSender?.let { senderName } ?: notification.roomName ?: senderName,
            text = if (streamer) hidden else bodyOf(notification),
            largeIcon = largeIcon?.let { Icon.createWithBitmap(it) },
            highlight = notification.highlight,
            time = notification.ts,
        )
        // This event's placeholder, if its push was shown before the event could be fetched
        cancel { it.tag == tag && it.id != ROOM_ID && it.notification.extras.getString(EXTRA_EVENT_ID) == notification.eventId }
    }

    /** Puts up (or updates) a room's conversation notification: one per room, holding its recent messages */
    private fun post(
        userId: String,
        roomId: String,
        threadId: String?,
        inviteLike: Boolean,
        canReply: Boolean,
        friendRequestSender: String?,
        style: NotificationCompat.MessagingStyle,
        eventIds: List<String>,
        title: CharSequence?,
        text: CharSequence?,
        largeIcon: Icon?,
        highlight: Boolean,
        time: Long,
    ) {
        val tag = "$userId|$roomId"
        val shownIds = eventIds.takeLast(style.messages.size)
        // An invite or friend request isn't a conversation yet: no reply or mark-read actions for it
        val reply = if (!inviteLike && canReply) NotificationCompat.Action.Builder(
            PhIcons.id("arrow-bend-up-left"),
            L10n.format("timeline.reply"),
            actionIntent(ACTION_REPLY, roomId, userId, tag, ROOM_ID, mutable = true),
        ).addRemoteInput(RemoteInput.Builder(KEY_REPLY).setLabel(L10n.format("composer.typeMessage")).build()).setAllowGeneratedReplies(false)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY).build() else null
        val markRead = if (!inviteLike) NotificationCompat.Action.Builder(
            PhIcons.id("envelope-simple-open"),
            L10n.format("common.markRead"),
            actionIntent(ACTION_MARK_READ, roomId, userId, tag, ROOM_ID, mutable = false),
        ).setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ).build() else null
        val builder = NotificationCompat.Builder(context, CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setColor(brandColor)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(style)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(if (highlight) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setNumber(badge)
            .setWhen(time)
            .setShowWhen(true)
            .setGroup(group(userId))
            .addExtras(Bundle().apply {
                // The latest message's time and event, for the read check
                putLong(EXTRA_TS, time)
                putString(EXTRA_EVENT_ID, eventIds.lastOrNull())
                putStringArrayList(EXTRA_EVENT_IDS, ArrayList(shownIds))
                putString(EXTRA_THREAD_ID, threadId)
                putBoolean(EXTRA_INVITE_FLAG, inviteLike)
                putBoolean(EXTRA_CAN_REPLY, canReply)
                friendRequestSender?.let { putString(EXTRA_FRIEND_REQUEST_SENDER, it) }
            })
            // Only a plain invite goes to the inbox; a friend request carries its sender instead
            .setContentIntent(openIntent(tag, ROOM_ID, roomId, userId, threadId, inviteLike && friendRequestSender == null, eventIds.lastOrNull(), highlight, friendRequestSender))
        reply?.let(builder::addAction)
        markRead?.let(builder::addAction)
        largeIcon?.let(builder::setLargeIcon)
        deliver(
            userId, tag, ROOM_ID, builder.build(),
            Conversation(style, shownIds, threadId, inviteLike, canReply, friendRequestSender, title, largeIcon, time),
        )
    }

    /** What a message says, or what it is when it has no text to show ("Sent an image") */
    private fun textOf(notification: Notification): String {
        val sender = notification.senderName ?: notification.sender
        return when (notification.kind) {
            NotificationKind.invite -> L10n.format("common.inviteNotification", sender)
            NotificationKind.friendRequest -> L10n.format("common.friendRequestNotification", sender)
            NotificationKind.poll -> L10n.format("common.pollNotification", notification.body)
            NotificationKind.image -> L10n.format("common.imageNotification")
            NotificationKind.video -> L10n.format("common.videoNotification")
            NotificationKind.audio -> L10n.format("common.audioNotification")
            NotificationKind.voice -> L10n.format("common.voiceNotification")
            NotificationKind.file -> L10n.format("common.fileNotification")
            NotificationKind.location -> L10n.format("common.locationNotification")
            NotificationKind.liveLocation -> L10n.format("common.liveLocationNotification")
            NotificationKind.sticker -> L10n.format("common.stickerNotification")
            NotificationKind.message -> when {
                notification.spoiler -> L10n.format("common.spoilerNotification")
                else -> notification.body.ifEmpty { L10n.format("common.newMessage") }
            }
        }
    }

    /** The notification's text: the message, after its sender's name in group rooms */
    private fun bodyOf(notification: Notification): String {
        val text = textOf(notification)
        if (!notificationPrefixesSender(notification.kind, notification.isDirect, notification.roomName != null)) return text
        return "${notification.senderName ?: notification.sender}: $text"
    }

    /** A message notification for a push whose event couldn't be fetched; [receivedAt] is when the push came */
    fun showPlaceholder(userId: String, roomId: String, eventId: String, receivedAt: Long = System.currentTimeMillis()) {
        val prefs = prefs ?: MudrixApplication.instance.prefs
        if (!(prefs.notificationBanners || prefs.notificationSounds) || !canPost()) return
        createChannels()
        val sound = prefs.notificationSounds
        val tag = "$userId|$roomId"
        val id = eventId.hashCode()
        val builder = NotificationCompat.Builder(context, if (sound) CHANNEL_MESSAGES else CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setColor(brandColor)
            .setContentTitle(L10n.format("common.newMessage"))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setSilent(!sound)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            // The push carries no event time: the read check waits for the room to sync past its arrival.
            // The full notification for the same event takes this one down when it comes (it carries the event ID).
            .addExtras(Bundle().apply {
                putLong(EXTRA_RECEIVED_AT, receivedAt)
                putString(EXTRA_EVENT_ID, eventId)
            })
            .setGroup(group(userId))
            .setContentIntent(openIntent(tag, id, roomId, userId, eventId = eventId))
        deliver(userId, tag, id, builder.build())
    }

    /**
     * A pushed call that doesn't ring here: another account's ring, or a call in a large room. A
     * plain notification that goes away when the ring would end.
     */
    fun incomingCall(userId: String, call: IncomingCall) {
        val prefs = prefs ?: MudrixApplication.instance.prefs
        if (!(prefs.notificationBanners || prefs.notificationSounds) || !canPost()) return
        createChannels()
        val sound = prefs.notificationSounds
        val caller = call.senderName ?: call.sender
        val tag = "$userId|${call.roomId}"
        val id = "ring|${call.roomId}".hashCode()
        val builder = NotificationCompat.Builder(context, if (sound) CHANNEL_MESSAGES else CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setColor(brandColor)
            .setContentTitle(call.roomName ?: caller)
            .setContentText(L10n.format("call.isCalling", caller))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setSilent(!sound)
            .setAutoCancel(true)
            .setTimeoutAfter((call.expiresAt - System.currentTimeMillis()).coerceAtLeast(1000))
            .setGroup(group(userId))
            .setContentIntent(openIntent(tag, id, call.roomId, userId))
        deliver(userId, tag, id, builder.build())
    }

    /** A ring that ended without any of the user's devices answering */
    fun missedCall(roomId: String, callerName: String, roomName: String?) {
        val prefs = prefs ?: return
        if (!(prefs.notificationBanners || prefs.notificationSounds) || !canPost()) return
        // The ring watch outlives the screen, so the room list may come from the session
        val roomList = currentRoomList() ?: return
        val room = roomList.room(roomId)
        if (!incomingCallMayAlert(room?.let { roomList.notificationMode(it) })) return
        val userId = roomList.client.userId ?: return
        val sound = prefs.notificationSounds
        val title = L10n.format("call.missedFrom", callerName)
        val tag = "$userId|$roomId"
        val id = "missed|$roomId".hashCode()
        val builder = NotificationCompat.Builder(context, if (sound) CHANNEL_MESSAGES else CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setColor(brandColor)
            .setContentTitle(title)
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setSilent(!sound)
            .setAutoCancel(true)
            .setGroup(group(userId))
            .setContentIntent(openIntent(tag, id, roomId, userId))
        if (roomName != null && roomName != callerName) builder.setContentText(roomName)
        deliver(userId, tag, id, builder.build())
    }

    private suspend fun avatarBitmap(mxc: String?, client: MudrixClient): Bitmap? {
        mxc ?: return null
        val data = runCatching { client.thumbnail(mxc, 192, 192, true) }.getOrNull() ?: return null
        val source = MediaMetadata.decodeImage(data, null) ?: return null
        val size = minOf(source.width, source.height)
        val output = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
        }
        Canvas(output).drawCircle(size / 2f, size / 2f, size / 2f, paint)
        return output
    }

    private fun canPost(): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    /** Asks once for the notification permission (Android 13+) */
    private fun requestPermission() {
        if (canPost()) return
        val defaults = context.getSharedPreferences("notifier", Context.MODE_PRIVATE)
        if (defaults.getBoolean("askedPermission", false)) return
        if (!inForeground) return
        defaults.edit().putBoolean("askedPermission", true).apply()
        context.startActivity(
            Intent(context, NotifierActivity::class.java)
                .putExtra(EXTRA_PERMISSION, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    /** A reminder that fell due while the app is in the background; tapping it opens the message */
    fun notifyReminder(roomId: String, eventId: String, title: String, text: String) {
        if (ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) || !canPost()) return
        val userId = MudrixApplication.instance.session.userId ?: return
        createChannels()
        val open = PendingIntent.getActivity(
            context,
            "reminder|$userId|$eventId".hashCode(),
            Intent(context, NotifierActivity::class.java)
                .putExtra(EXTRA_ROOM, roomId)
                .putExtra(EXTRA_USER, userId)
                .putExtra(EXTRA_EVENT, eventId).putExtra(EXTRA_REMINDER, true),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_REMINDERS)
            .setSmallIcon(smallIcon())
            .setColor(brandColor)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            manager.notify("reminder|$userId|$eventId", eventId.hashCode(), notification)
        } catch (_: SecurityException) {
        }
    }

    private fun createChannels() {
        val system = context.getSystemService(NotificationManager::class.java) ?: return
        system.createNotificationChannel(
            NotificationChannel(CHANNEL_REMINDERS, L10n.format("settings.notifications.reminders.title"), NotificationManager.IMPORTANCE_HIGH),
        )
        system.createNotificationChannel(
            NotificationChannel(CHANNEL_MESSAGES, L10n.format("settings.notifications.messagesLabel"), NotificationManager.IMPORTANCE_HIGH),
        )
        system.createNotificationChannel(
            NotificationChannel(CHANNEL_SILENT, L10n.format("settings.notifications.silentChannel"), NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null)
                enableVibration(false)
            },
        )
    }

    /** The Mudrix mark, white on transparent: the system tints it */
    private fun smallIcon(): Int = R.drawable.ic_notification

    /** The logo's colour, for the icon's circle and the app name in the notification header */
    private val brandColor: Int get() = MudrixTheme.baseLogo[1].toArgb()

    private fun openIntent(
        tag: String,
        id: Int,
        roomId: String,
        userId: String,
        threadId: String? = null,
        invite: Boolean = false,
        eventId: String? = null,
        mention: Boolean = false,
        friendRequestSender: String? = null,
    ): PendingIntent =
        PendingIntent.getActivity(
            context,
            notificationRequestCode(tag, id),
            Intent(context, NotifierActivity::class.java).putExtra(EXTRA_ROOM, roomId).putExtra(EXTRA_USER, userId)
                .putExtra(EXTRA_ID, id)
                .putExtra(EXTRA_THREAD, threadId).putExtra(EXTRA_INVITE, invite)
                .putExtra(EXTRA_EVENT, eventId).putExtra(EXTRA_MENTION, mention)
                .apply { friendRequestSender?.let { putExtra(EXTRA_FRIEND_REQUEST_SENDER, it) } },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun actionIntent(action: String, roomId: String, userId: String, tag: String, id: Int, mutable: Boolean): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java)
            .setAction(action)
            .putExtra(EXTRA_ROOM, roomId)
            .putExtra(EXTRA_USER, userId)
            .putExtra(EXTRA_TAG, tag)
            .putExtra(EXTRA_ID, id)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE)
        return PendingIntent.getBroadcast(context, (tag.hashCode() * 31 + id) * 31 + action.hashCode(), intent, flags)
    }

    internal fun handleAction(intent: Intent, done: () -> Unit) {
        val roomId = intent.getStringExtra(EXTRA_ROOM) ?: return done()
        val userId = intent.getStringExtra(EXTRA_USER)
        val tag = intent.getStringExtra(EXTRA_TAG) ?: roomId
        val id = intent.getIntExtra(EXTRA_ID, 0)
        scope.launch {
            var unsent: String? = null
            var succeeded = false
            try {
                val target = actionTarget(userId)
                when (intent.action) {
                    ACTION_REPLY -> {
                        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_REPLY)?.toString()?.trim()
                        if (!text.isNullOrEmpty()) {
                            succeeded = target != null && reply(text, roomId, target)
                            if (!succeeded) unsent = text
                        }
                    }
                    ACTION_MARK_READ -> succeeded = target != null && markRead(roomId, target)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "notification action ${intent.action} failed", e)
            } finally {
                // Only a worked action takes the notification down: a failed mark-read (offline, or the
                // room never showed up) leaves the room unread, so its notification stays up
                if (actionClearsNotification(succeeded)) {
                    if (userId != null) clear(userId, roomId) else manager.cancel(tag, id)
                }
                unsent?.let { showUnsentReply(it, roomId, userId ?: return@let) }
                done()
            }
        }
    }

    /** The client a notification action runs on, and whether it is the open account's */
    private data class ActionTarget(val client: MudrixClient, val active: Boolean)

    /**
     * The account a notification belongs to, as a client of its own: the open account's once it is
     * restored, another signed-in account's stored client otherwise. Never switches the open
     * account — only tapping the notification itself may do that (in [open]).
     */
    private suspend fun actionTarget(userId: String?): ActionTarget? {
        val session = MudrixApplication.instance.session
        val activeUserId = session.userId ?: SessionStore.active()?.session?.userId
        if (!actionUsesStoredClient(userId, activeUserId)) {
            if (session.state == MatrixSession.State.Restoring || session.client == null) {
                runCatching { session.restore() }
            }
            session.client?.let { return ActionTarget(it, active = true) }
        }
        val stored = SessionStore.all().firstOrNull { it.session.userId == userId } ?: return null
        val client = runCatching { SessionClients.restore(stored) }.getOrNull() ?: return null
        return ActionTarget(client, active = false)
    }

    /** Whether the room is marked read; a failure leaves the room unread, so its notification stays up */
    private suspend fun markRead(roomId: String, target: ActionTarget): Boolean {
        if (target.active) {
            val room = room(roomId) ?: return false
            val roomList = currentRoomList() ?: return false
            return runCatching { roomList.setRead(room, read = true) }.isSuccess
        }
        // Another account has no room list here: the read receipts go straight through its own client
        return runCatching {
            target.client.markRoomAsRead(roomId, !MudrixApplication.instance.prefs.sendReadReceipts)
            runCatching { target.client.setMarkedUnread(roomId, false) }
        }.isSuccess
    }

    private fun currentRoomList() = roomList ?: MudrixApplication.instance.session.roomList

    /** Waits for the room list, which may still be loading when the app was started for this */
    private suspend fun room(roomId: String): RoomSummary? {
        if (roomList == null) runCatching { MudrixApplication.instance.session.restore() }
        repeat(40) {
            currentRoomList()?.room(roomId)?.let { return it }
            delay(250)
        }
        return null
    }

    /** Whether the reply is on its way; the send queue retries from there */
    private suspend fun reply(text: String, roomId: String, target: ActionTarget): Boolean {
        // The open account's room must have shown up first; another account's client goes to its timeline directly
        if (target.active && room(roomId) == null) return false
        val timeline = runCatching { target.client.timeline(roomId) }.getOrNull() ?: return false
        if (runCatching { timeline.sendText(text) }.isFailure) return false
        runCatching { timeline.markAsRead(!MudrixApplication.instance.prefs.sendReadReceipts) }
        // Give the send queue a moment before the process may be stopped again
        delay(2000)
        return true
    }

    /** Keeps the words of a reply that could not be sent, and a way back to the room */
    private fun showUnsentReply(text: String, roomId: String, userId: String) {
        if (!canPost()) return
        createChannels()
        val tag = "unsent|$userId|$roomId"
        val id = text.hashCode()
        val notification = NotificationCompat.Builder(context, CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setColor(brandColor)
            .setContentTitle(L10n.format("timeline.sendFailedGeneric"))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_ERROR)
            .setSilent(true)
            .setAutoCancel(true)
            .setContentIntent(openIntent(tag, id, roomId, userId))
            .build()
        try {
            manager.notify(tag, id, notification)
        } catch (_: SecurityException) {
        }
    }

    companion object {
        val shared = MessageNotifier()

        private const val CHANNEL_MESSAGES = "messages"
        private const val PLACEHOLDER_SIZE = 192
        private const val CHANNEL_SILENT = "messages_silent"
        private const val CHANNEL_REMINDERS = "reminders"
        private const val KEY_REPLY = "reply"
        private const val ACTION_REPLY = "chat.mudrix.android.REPLY"
        private const val ACTION_MARK_READ = "chat.mudrix.android.MARK_READ"
        internal const val EXTRA_ROOM = "roomId"
        internal const val EXTRA_ID = "notificationId"
        internal const val EXTRA_USER = "userId"
        internal const val EXTRA_EVENT = "eventId"
        internal const val EXTRA_MENTION = "mention"
        internal const val EXTRA_REMINDER = "reminder"
        internal const val EXTRA_TAG = "tag"
        internal const val EXTRA_PERMISSION = "requestPermission"
        internal const val EXTRA_THREAD = "threadId"
        internal const val EXTRA_INVITE = "invite"
        internal const val EXTRA_FRIEND_REQUEST_SENDER = "friendRequestSender"
        private const val EXTRA_TS = "chat.mudrix.ts"
        /** When a placeholder's push came; only placeholders carry it */
        private const val EXTRA_RECEIVED_AT = "chat.mudrix.receivedAt"
        private const val EXTRA_EVENT_ID = "chat.mudrix.eventId"
        /** The events of a room conversation's messages, oldest first */
        private const val EXTRA_EVENT_IDS = "chat.mudrix.eventIds"
        private const val EXTRA_THREAD_ID = "chat.mudrix.threadId"
        private const val EXTRA_INVITE_FLAG = "chat.mudrix.invite"
        private const val EXTRA_CAN_REPLY = "chat.mudrix.canReply"
        private const val MAX_SHOWN = 500
        /** A room's conversation notification; placeholders and missed calls use their own IDs under the same tag */
        private const val ROOM_ID = 1
        private const val SUMMARY_ID = 0
        private const val TAG = "MessageNotifier"
    }
}

/**
 * What was posted and cancelled in the last moments. Android lists both with a delay, so what it lists can still
 * hold a cancelled notification and miss a new one.
 */
internal class RecentNotifications(private val settleMs: Long = 2_000) {
    private val posted = mutableMapOf<Pair<String, Int>, Long>()
    private val cancelled = mutableMapOf<Pair<String, Int>, Long>()

    fun posted(notification: Pair<String, Int>, now: Long) {
        posted[notification] = now
        cancelled.remove(notification)
    }

    fun cancelled(notification: Pair<String, Int>, now: Long) {
        cancelled[notification] = now
        posted.remove(notification)
    }

    /** Drops a notification that was posted, when the system took it down */
    fun forget(notification: Pair<String, Int>) {
        posted.remove(notification)
    }

    /** Whether the notification was cancelled so lately that Android may still list it */
    fun isCancelled(notification: Pair<String, Int>, now: Long): Boolean =
        cancelled[notification]?.let { now - it <= settleMs } == true

    /** The notifications (tag and ID) that are up, given the ones Android lists */
    fun up(listed: List<Pair<String, Int>>, now: Long): Set<Pair<String, Int>> {
        posted.values.removeAll { now - it > settleMs }
        cancelled.values.removeAll { now - it > settleMs }
        return listed.toSet() - cancelled.keys + posted.keys
    }
}

/**
 * What each room's conversation notification was last posted with, for the moments Android has not listed it yet:
 * a second message then would otherwise start the conversation over, and a cancelled one is not coming back.
 */
internal class RecentConversations<T>(private val settleMs: Long = 2_000) {
    private val rooms = mutableMapOf<String, Pair<T, Long>>()

    fun posted(tag: String, conversation: T, now: Long) {
        rooms[tag] = conversation to now
    }

    /** What was posted under [tag] within the last moments */
    fun latest(tag: String, now: Long): T? {
        prune(now)
        return rooms[tag]?.first
    }

    fun forget(tag: String) {
        rooms.remove(tag)
    }

    /** The tags whose recent conversation [match] picks */
    fun tagsWhere(now: Long, match: (String, T) -> Boolean): List<String> {
        prune(now)
        return rooms.filter { (tag, entry) -> match(tag, entry.first) }.keys.toList()
    }

    private fun prune(now: Long) {
        rooms.values.removeAll { now - it.second > settleMs }
    }
}

/**
 * The request code of a notification's tap intent. A PendingIntent is told apart by it and not by its extras, so
 * notifications of one room need codes of their own, or the last one posted takes over where the others open.
 */
internal fun notificationRequestCode(tag: String, id: Int): Int = "open|$tag|$id".hashCode()

/**
 * Whether a notification kind isn't a message in a room yet: an invite, or a friend request (an
 * invite to a hidden friendship room, tapped through to the sender's profile). Both get the
 * invite layout — no faces, no reply/mark-read actions, no event preload, no sender prefix.
 */
internal fun isInviteLikeNotification(kind: NotificationKind): Boolean =
    kind == NotificationKind.invite || kind == NotificationKind.friendRequest

/** Whether a notification carries the reply and mark-as-read actions: only a room message does */
internal fun notificationHasMessageActions(kind: NotificationKind): Boolean = !isInviteLikeNotification(kind)

/** Whether a notification offers a reply: for a room message, unless the user can't post in its room */
internal fun notificationHasReply(kind: NotificationKind, canPost: Boolean): Boolean = notificationHasMessageActions(kind) && canPost

/** Whether a pushed event is loaded into its room ahead of a tap: not for an invite-like kind */
internal fun notificationPreloadsEvent(kind: NotificationKind): Boolean = !isInviteLikeNotification(kind)

/**
 * Whether the notification text is prefixed with its sender's name: in group rooms only, since a
 * direct chat already titles by the sender and an invite-like text already names them.
 */
internal fun notificationPrefixesSender(kind: NotificationKind, isDirect: Boolean, hasRoomName: Boolean): Boolean =
    !isInviteLikeNotification(kind) && !isDirect && hasRoomName

/**
 * Whether tapping a notification opens the room's chat rather than its voice view (or the inbox for
 * an invite): any ordinary message notification does, a mention or reminder included, whether or
 * not it also scrolls to the event ([MessageNotifier.open]'s `focus`).
 */
internal fun notificationOpensChat(invite: Boolean, eventId: String?): Boolean = !invite && eventId != null

/**
 * Whether a notification action must restore the account's stored client instead of using the open
 * account's: the notification belongs to another signed-in account. Running the action itself must
 * never switch the open account (only tapping the notification may).
 */
internal fun actionUsesStoredClient(userId: String?, activeUserId: String?): Boolean =
    userId != null && userId != activeUserId

/** Whether a finished notification action takes its notification down: only once the action worked */
internal fun actionClearsNotification(succeeded: Boolean): Boolean = succeeded

/**
 * Whether a notification [tag] belongs to [userId]: a room tag (`<userId>|<room>`), the summary
 * over them, or a reminder/unsent tag naming the account. Legacy reminder/unsent tags
 * (`reminder|<event>`, `unsent|<room>`) name no account; they belong to whichever purge finds them.
 */
internal fun notificationBelongsToAccount(tag: String?, userId: String): Boolean {
    if (tag == null) return false
    if (tag == "summary|$userId") return true
    if (tag.startsWith("$userId|") || tag.startsWith("reminder|$userId|") || tag.startsWith("unsent|$userId|")) return true
    val legacy = tag.substringAfter('|', "")
    return (tag.startsWith("reminder|") || tag.startsWith("unsent|")) && '|' !in legacy
}

/** Whether a read room's latest activity covers a notification posted for an event at [notificationTs] */
internal fun isSeen(latestActivity: Long, notificationTs: Long): Boolean = latestActivity >= notificationTs

/**
 * Whether a read room covers a placeholder for a push that came at [receivedAt]. The pushed event's time isn't
 * known, and a summary cached from before the push can say "read" with activity from just before it, so only
 * activity strictly after the push's arrival (sync has caught up past the pushed event) counts.
 */
internal fun isPlaceholderSeen(latestActivity: Long, receivedAt: Long): Boolean = latestActivity > receivedAt

/** Handles the reply and mark-as-read buttons of message notifications */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        MessageNotifier.shared.handleAction(intent) { pending.finish() }
    }
}

/**
 * Invisible: opens a tapped notification's room in the app, or asks for the notification
 * permission, then closes.
 */
class NotifierActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent.getBooleanExtra(MessageNotifier.EXTRA_PERMISSION, false)) {
            if (Build.VERSION.SDK_INT >= 33) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
            } else {
                finish()
            }
            return
        }
        intent.getStringExtra(MessageNotifier.EXTRA_ROOM)?.let { roomId ->
            val eventId = intent.getStringExtra(MessageNotifier.EXTRA_EVENT)
            val reminder = intent.getBooleanExtra(MessageNotifier.EXTRA_REMINDER, false)
            MessageNotifier.shared.open(
                userId = intent.getStringExtra(MessageNotifier.EXTRA_USER),
                roomId = roomId,
                threadId = intent.getStringExtra(MessageNotifier.EXTRA_THREAD),
                invite = intent.getBooleanExtra(MessageNotifier.EXTRA_INVITE, false),
                eventId = eventId,
                focus = reminder || intent.getBooleanExtra(MessageNotifier.EXTRA_MENTION, false),
                isNew = !reminder,
                friendRequestSender = intent.getStringExtra(MessageNotifier.EXTRA_FRIEND_REQUEST_SENDER),
                notificationId = intent.takeIf { it.hasExtra(MessageNotifier.EXTRA_ID) }?.getIntExtra(MessageNotifier.EXTRA_ID, 0),
            )
        }
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        finish()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        finish()
    }
}
