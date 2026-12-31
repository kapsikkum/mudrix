package chat.mudrix.android.push

import android.content.Context
import android.util.Log
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import chat.mudrix.android.BuildConfig
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.CallManager
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.SessionClients
import chat.mudrix.android.matrix.SessionStore
import chat.mudrix.android.matrix.StoredSession
import chat.mudrix.android.matrix.notificationPreloadsEvent
import chat.mudrix.core.PusherConfig
import chat.mudrix.core.SyncState

object Push {
    /** The Matrix push gateway's notify URL (PUSH_GATEWAY_URL at build time, or the push mode's own); empty registers no pusher */
    private val GATEWAY get() = PushProvider.gateway
    private const val FETCH_TIMEOUT_MS = 15_000L
    private const val READ_CHECK_TIMEOUT_MS = 8_000L
    private const val REGISTER_TIMEOUT_MS = 30_000L
    /**
     * Bumped when setting a pusher adds or changes push rules (3: sounds for the mentions of rooms set to
     * "Mentions"), so accounts registered before set it again
     */
    private const val RULES_VERSION = 3
    private const val TAG = "Push"

    private val mutex = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val registered
        get() = MudrixApplication.instance.getSharedPreferences("push", Context.MODE_PRIVATE)

    /** Points every signed-in account's pusher at this device's current token */
    suspend fun register(token: String? = null) {
        if (GATEWAY.isBlank()) return
        val pushkey = token ?: PushProvider.token() ?: return
        mutex.withLock {
            coroutineScope {
                SessionStore.all().forEach { stored ->
                    launch {
                        val userId = stored.session.userId
                        val done = withTimeoutOrNull(REGISTER_TIMEOUT_MS) { register(stored, pushkey) }
                        if (done == null) Log.w(TAG, "registering the pusher for $userId timed out")
                    }
                }
            }
        }
    }

    private suspend fun register(stored: StoredSession, pushkey: String) {
        val userId = stored.session.userId
        val current = "$pushkey|$GATEWAY|$RULES_VERSION"
        val previous = registered.getString(userId, null)
        if (previous == current) return
        try {
            val client = SessionClients.restore(stored)
            client.setPusher(
                PusherConfig(
                    appId = BuildConfig.APPLICATION_ID,
                    pushkey = pushkey,
                    gatewayUrl = GATEWAY,
                    appName = "Mudrix",
                    deviceName = MatrixSession.DEVICE_NAME,
                    lang = Locale.getDefault().toLanguageTag(),
                ),
            )
            registered.edit().putString(userId, current).apply()
            val oldKey = previous?.substringBefore('|')
            if (oldKey != null && oldKey != pushkey) {
                runCatching { client.removePusher(BuildConfig.APPLICATION_ID, oldKey) }
            }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            Log.w(TAG, "couldn't register the pusher for $userId", error)
        }
    }

    /**
     * What a push gateway forwards: `{"notification": {"event_id", "room_id", "counts": {"unread"}, ...}, "user_id": ...}`.
     * Gives the same keys an FCM data message has (`room_id`, `event_id`, `unread`, `user_id`), or null when the bytes
     * are not a notification. `user_id` routes the push to its own account when several are signed in.
     */
    fun parsePayload(content: ByteArray): Map<String, String>? {
        val root = runCatching {
            Json.parseToJsonElement(content.decodeToString()) as? JsonObject
        }.getOrNull() ?: return null
        val notification = root["notification"] as? JsonObject ?: return null
        fun text(source: JsonObject, key: String) =
            (source[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
        return buildMap {
            text(notification, "room_id")?.let { put("room_id", it) }
            text(notification, "event_id")?.let { put("event_id", it) }
            // The pusher's default payload puts the account's id next to the notification, not inside it
            (text(root, "user_id") ?: text(notification, "user_id"))?.let { put("user_id", it) }
            ((notification["counts"] as? JsonObject)?.get("unread") as? JsonPrimitive)?.content?.let { put("unread", it) }
        }.takeIf { it.isNotEmpty() }
    }

    /** The push says the account has no unread notifications left, e.g. its event was read before it arrived */
    internal fun isAllRead(data: Map<String, String>): Boolean = data["unread"] == "0"

    fun forget(userId: String) {
        registered.edit().remove(userId).apply()
    }

    suspend fun handle(data: Map<String, String>) {
        val receivedAt = System.currentTimeMillis()
        val userId = data["user_id"] ?: SessionStore.active()?.session?.userId ?: return
        val stored = SessionStore.all().firstOrNull { it.session.userId == userId } ?: return
        val roomId = data["room_id"]
        val eventId = data["event_id"]
        // Nothing is unread any more (read here or on another device): no notification should stay up
        if (isAllRead(data)) {
            MessageNotifier.shared.removeDelivered(userId)
            return
        }
        val session = MudrixApplication.instance.session
        // A running sync clears read rooms itself, through the room list
        val syncing = session.userId == userId && session.syncState == SyncState.running
        if (roomId == null || eventId == null) {
            if (!syncing) clearRead(stored, except = null)
            return
        }
        if (syncing) return
        try {
            val client = SessionClients.restore(stored)
            // A ring for this device rings (over the lock screen) instead of notifying
            val call = try {
                withTimeout(FETCH_TIMEOUT_MS) { client.expectRing(roomId, eventId) }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                null
            }
            if (call != null) {
                val mode = try {
                    withTimeoutOrNull(FETCH_TIMEOUT_MS) { client.roomNotificationMode(roomId) }
                } catch (error: Exception) {
                    if (error is CancellationException && error !is TimeoutCancellationException) throw error
                    null
                }
                withContext(Dispatchers.Main) { CallManager.shared.ringPushed(userId, call, mode) }
                return
            }
            val notification = withTimeout(FETCH_TIMEOUT_MS) { client.pushedNotification(roomId, eventId) }
            if (notification != null) {
                MessageNotifier.shared.show(notification, client)
                // An invite or friend request has no room conversation to load ahead of the tap
                if (notificationPreloadsEvent(notification.kind)) preload(stored, roomId, eventId)
            }
        } catch (_: Exception) {
            MessageNotifier.shared.showPlaceholder(userId, roomId, eventId, receivedAt)
            preload(stored, roomId, eventId)
        }
        clearRead(stored, except = roomId)
    }

    /** Loads the message into its room before the notification is tapped; beside the push, as those are handled one at a time */
    private fun preload(stored: StoredSession, roomId: String, eventId: String) {
        scope.launch {
            try {
                SessionClients.restore(stored).preloadRoom(roomId, eventId)
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                Log.w(TAG, "couldn't load the pushed message ahead", error)
            }
        }
    }

    /**
     * Drops the notifications of rooms read on another device since they were shown. Without a sync running
     * nothing else would notice, so they would stay up until the app is opened.
     */
    private suspend fun clearRead(stored: StoredSession, except: String?) {
        val userId = stored.session.userId
        val rooms = MessageNotifier.shared.deliveredRooms(userId).filter { it != except }
        if (rooms.isEmpty()) return
        try {
            val client = SessionClients.restore(stored)
            val read = withTimeoutOrNull(READ_CHECK_TIMEOUT_MS) { client.readRooms(rooms) } ?: return
            read.forEach { MessageNotifier.shared.clear(userId, it) }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            Log.w(TAG, "couldn't check which rooms were read", error)
        }
    }
}
