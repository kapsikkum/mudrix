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
import android.os.Build
import android.os.Bundle
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import chat.mudrix.android.MainActivity
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.rtc.Sounds
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcons
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.core.Notification
import chat.mudrix.core.NotificationKind
import chat.mudrix.core.NotificationMode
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
    /** A message to scroll to once its room is open (room ID, event ID) */
    var eventToFocus by mutableStateOf<Pair<String, String>?>(null)
    var accountToOpen by mutableStateOf<String?>(null)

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
            roomList.client.watchRedactions { removeMessage(userId, it.roomId, it.eventId) }
        }
        if (prefs.notificationBanners || prefs.notificationSounds) requestPermission()
    }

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

    fun removeDelivered(userId: String) = cancel { it.tag?.startsWith("$userId|") == true }

    /** Drops the notifications of one room, e.g. when it is opened */
    fun clear(roomId: String) {
        val userId = roomList?.client?.userId ?: return
        clear(userId, roomId)
    }

    /** Drops the notifications [userId]'s account has for one room, e.g. when it is marked read */
    fun clear(userId: String, roomId: String) = cancel { it.tag == "$userId|$roomId" }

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

    /** Takes down the notification for a message that was deleted */
    private fun removeMessage(userId: String, roomId: String, eventId: String) = cancel {
        it.tag == "$userId|$roomId" && it.notification.extras.getString(EXTRA_EVENT_ID) == eventId
    }

    private fun cancel(matches: (StatusBarNotification) -> Boolean) {
        val system = context.getSystemService(NotificationManager::class.java) ?: return
        system.activeNotifications.filter(matches).forEach { manager.cancel(it.tag, it.id) }
    }

    private val inForeground get() = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    private fun notify(notification: Notification) {
        val roomList = roomList ?: return
        val roomAvatar = roomList.room(notification.roomId)?.avatarUrl ?: notification.roomAvatarUrl
        scope.launch { show(notification, roomList.client, roomAvatar) }
    }

    suspend fun show(notification: Notification, client: MudrixClient, roomAvatar: String? = notification.roomAvatarUrl) {
        val prefs = prefs ?: MudrixApplication.instance.prefs
        if (!(prefs.notificationBanners || prefs.notificationSounds)) return
        if (notification.roomId == activeRoomId && inForeground) return
        if (!canPost()) return
        createChannels()
        val title = notification.roomName ?: notification.senderName ?: notification.sender
        var body = bodyOf(notification)
        // Streamer mode: the notification says who, not what
        if (prefs.streamerModeActive(StreamerSignals.sharing)) body = L10n.format("settings.privacy.streamer.notificationBody")
        val sound = prefs.notificationSounds && notification.sound
        val userId = client.userId ?: return
        val tag = "$userId|${notification.roomId}"
        val id = notification.eventId.hashCode()

        val replyInput = RemoteInput.Builder(KEY_REPLY).setLabel(L10n.format("composer.typeMessage")).build()
        val reply = NotificationCompat.Action.Builder(
            PhIcons.id("arrow-bend-up-left"),
            L10n.format("timeline.reply"),
            actionIntent(ACTION_REPLY, notification.roomId, userId, tag, id, mutable = true),
        ).addRemoteInput(replyInput).setAllowGeneratedReplies(false).build()
        val markRead = NotificationCompat.Action.Builder(
            PhIcons.id("envelope-simple-open"),
            L10n.format("common.markRead"),
            actionIntent(ACTION_MARK_READ, notification.roomId, userId, tag, id, mutable = false),
        ).build()

        // The sound is the chosen pack's, played by the app (a channel can only carry one fixed tone)
        if (sound) Sounds.playMessage(notification.highlight || notification.isDirect)
        val builder = NotificationCompat.Builder(context, CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(if (notification.highlight) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setNumber(badge)
            .addExtras(Bundle().apply {
                putLong(EXTRA_TS, notification.ts)
                putString(EXTRA_EVENT_ID, notification.eventId)
            })
            .setContentIntent(openIntent(notification.roomId, userId))
            .addAction(reply)
            .addAction(markRead)
        val avatar = if (notification.isDirect) {
            roomAvatar ?: runCatching { MemberDirectory.profile(notification.sender, notification.roomId, client).avatarUrl }.getOrNull()
        } else {
            roomAvatar
        }
        avatarBitmap(avatar, client)?.let(builder::setLargeIcon)
        try {
            manager.notify(tag, id, builder.build())
        } catch (_: SecurityException) {
        }
    }

    /** What a message says, or what it is when it has no text to show ("Sent an image") */
    private fun textOf(notification: Notification): String {
        val sender = notification.senderName ?: notification.sender
        return when (notification.kind) {
            NotificationKind.invite -> L10n.format("common.inviteNotification", sender)
            NotificationKind.poll -> L10n.format("common.pollNotification", notification.body)
            NotificationKind.image -> L10n.format("common.imageNotification")
            NotificationKind.video -> L10n.format("common.videoNotification")
            NotificationKind.audio -> L10n.format("common.audioNotification")
            NotificationKind.voice -> L10n.format("common.voiceNotification")
            NotificationKind.file -> L10n.format("common.fileNotification")
            NotificationKind.location -> L10n.format("common.locationNotification")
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
        if (notification.kind == NotificationKind.invite || notification.isDirect || notification.roomName == null) return text
        return "${notification.senderName ?: notification.sender}: $text"
    }

    /** A message notification for a push whose event couldn't be fetched; [receivedAt] is when the push came */
    fun showPlaceholder(userId: String, roomId: String, eventId: String, receivedAt: Long = System.currentTimeMillis()) {
        val prefs = prefs ?: MudrixApplication.instance.prefs
        if (!(prefs.notificationBanners || prefs.notificationSounds) || !canPost()) return
        createChannels()
        val sound = prefs.notificationSounds
        val builder = NotificationCompat.Builder(context, if (sound) CHANNEL_MESSAGES else CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setContentTitle(L10n.format("common.newMessage"))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setSilent(!sound)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            // The push carries no event time: the read check waits for the room to sync past its arrival.
            // The full notification for the same event replaces this one (same tag and ID) when it comes.
            .addExtras(Bundle().apply {
                putLong(EXTRA_RECEIVED_AT, receivedAt)
                putString(EXTRA_EVENT_ID, eventId)
            })
            .setContentIntent(openIntent(roomId, userId))
        try {
            manager.notify("$userId|$roomId", eventId.hashCode(), builder.build())
        } catch (_: SecurityException) {
        }
    }

    /** A ring that ended without any of the user's devices answering */
    fun missedCall(roomId: String, callerName: String, roomName: String?) {
        val prefs = prefs ?: return
        if (!(prefs.notificationBanners || prefs.notificationSounds) || !canPost()) return
        // The ring watch outlives the screen, so the room list may come from the session
        val roomList = currentRoomList() ?: return
        if (roomList.room(roomId)?.notificationMode == NotificationMode.mute) return
        val userId = roomList.client.userId ?: return
        val sound = prefs.notificationSounds
        val title = L10n.format("call.missedFrom", callerName)
        val builder = NotificationCompat.Builder(context, if (sound) CHANNEL_MESSAGES else CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setContentTitle(title)
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setSilent(!sound)
            .setAutoCancel(true)
            .setContentIntent(openIntent(roomId, userId))
        if (roomName != null && roomName != callerName) builder.setContentText(roomName)
        try {
            manager.notify("$userId|$roomId", "missed|$roomId".hashCode(), builder.build())
        } catch (_: SecurityException) {
        }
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
            "reminder|$eventId".hashCode(),
            Intent(context, NotifierActivity::class.java)
                .putExtra(EXTRA_ROOM, roomId)
                .putExtra(EXTRA_USER, userId)
                .putExtra(EXTRA_EVENT, eventId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_REMINDERS)
            .setSmallIcon(smallIcon())
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            manager.notify("reminder|$eventId", eventId.hashCode(), notification)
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
            NotificationChannel(CHANNEL_SILENT, L10n.format("settings.notifications.level.on"), NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null)
                enableVibration(false)
            },
        )
    }

    private fun smallIcon(): Int =
        PhIcons.id("chat-circle", PhWeight.fill).takeIf { it != 0 } ?: context.applicationInfo.icon

    private fun openIntent(roomId: String, userId: String): PendingIntent =
        PendingIntent.getActivity(
            context,
            "$userId|$roomId".hashCode(),
            Intent(context, NotifierActivity::class.java).putExtra(EXTRA_ROOM, roomId).putExtra(EXTRA_USER, userId),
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
        return PendingIntent.getBroadcast(context, id * 31 + action.hashCode(), intent, flags)
    }

    internal fun handleAction(intent: Intent, done: () -> Unit) {
        val roomId = intent.getStringExtra(EXTRA_ROOM) ?: return done()
        val userId = intent.getStringExtra(EXTRA_USER)
        val tag = intent.getStringExtra(EXTRA_TAG) ?: roomId
        val id = intent.getIntExtra(EXTRA_ID, 0)
        scope.launch {
            var unsent: String? = null
            try {
                if (userId != null) openAccount(userId)
                when (intent.action) {
                    ACTION_REPLY -> {
                        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_REPLY)?.toString()?.trim()
                        if (!text.isNullOrEmpty() && !reply(text, roomId)) unsent = text
                    }
                    ACTION_MARK_READ -> room(roomId)?.let { currentRoomList()?.setRead(it, read = true) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "notification action ${intent.action} failed", e)
            } finally {
                if (userId != null) clear(userId, roomId) else manager.cancel(tag, id)
                unsent?.let { showUnsentReply(it, roomId, userId ?: return@let) }
                done()
            }
        }
    }

    private suspend fun openAccount(userId: String) {
        val session = MudrixApplication.instance.session
        if (session.state == MatrixSession.State.Restoring) runCatching { session.restore() }
        if (session.userId != userId) session.switchAccount(userId)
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
    private suspend fun reply(text: String, roomId: String): Boolean {
        if (room(roomId) == null) return false
        val client = currentRoomList()?.client ?: return false
        val timeline = runCatching { client.timeline(roomId) }.getOrNull() ?: return false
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
        val notification = NotificationCompat.Builder(context, CHANNEL_SILENT)
            .setSmallIcon(smallIcon())
            .setContentTitle(L10n.format("timeline.sendFailedGeneric"))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_ERROR)
            .setSilent(true)
            .setAutoCancel(true)
            .setContentIntent(openIntent(roomId, userId))
            .build()
        try {
            manager.notify("unsent|$roomId", text.hashCode(), notification)
        } catch (_: SecurityException) {
        }
    }

    companion object {
        val shared = MessageNotifier()

        private const val CHANNEL_MESSAGES = "messages"
        private const val CHANNEL_SILENT = "messages_silent"
        private const val CHANNEL_REMINDERS = "reminders"
        private const val KEY_REPLY = "reply"
        private const val ACTION_REPLY = "chat.mudrix.android.REPLY"
        private const val ACTION_MARK_READ = "chat.mudrix.android.MARK_READ"
        internal const val EXTRA_ROOM = "roomId"
        internal const val EXTRA_ID = "notificationId"
        internal const val EXTRA_USER = "userId"
        internal const val EXTRA_EVENT = "eventId"
        internal const val EXTRA_TAG = "tag"
        internal const val EXTRA_PERMISSION = "requestPermission"
        private const val EXTRA_TS = "chat.mudrix.ts"
        /** When a placeholder's push came; only placeholders carry it */
        private const val EXTRA_RECEIVED_AT = "chat.mudrix.receivedAt"
        private const val EXTRA_EVENT_ID = "chat.mudrix.eventId"
        private const val TAG = "MessageNotifier"
    }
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
        val notifier = MessageNotifier.shared
        intent.getStringExtra(MessageNotifier.EXTRA_USER)?.let { userId ->
            if (userId != MudrixApplication.instance.session.userId) notifier.accountToOpen = userId
        }
        val room = intent.getStringExtra(MessageNotifier.EXTRA_ROOM)
        room?.let { notifier.roomToOpen = it }
        val event = intent.getStringExtra(MessageNotifier.EXTRA_EVENT)
        if (room != null && event != null) notifier.eventToFocus = room to event
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        finish()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        finish()
    }
}
