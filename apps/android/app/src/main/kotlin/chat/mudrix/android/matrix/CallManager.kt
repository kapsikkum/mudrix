package chat.mudrix.android.matrix

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Build
import android.util.Base64
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import io.livekit.android.AudioOptions
import io.livekit.android.ConnectOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.RoomOptions
import io.livekit.android.audio.AudioProcessorOptions
import io.livekit.android.audio.NoAudioHandler
import io.livekit.android.e2ee.BaseKeyProvider
import io.livekit.android.e2ee.E2EEOptions
import io.livekit.android.e2ee.E2EEState
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room as LiveKitRoom
import io.livekit.android.room.participant.AudioTrackPublishDefaults
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.participant.RemoteParticipant
import io.livekit.android.room.participant.VideoTrackPublishDefaults
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.DataPublishReliability
import io.livekit.android.room.track.LocalAudioTrackOptions
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.LocalVideoTrackOptions
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoCodec
import io.livekit.android.room.track.VideoEncoding
import io.livekit.android.room.track.VideoPreset169
import io.livekit.android.room.track.VideoTrack
import io.livekit.android.room.track.screencapture.ScreenCaptureParams
import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.resume
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import livekit.org.webrtc.FrameCryptorKeyDerivationAlgorithm
import livekit.org.webrtc.RTCStatsCollectorCallback
import livekit.org.webrtc.RtpParameters
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.rtc.CallActivityState
import chat.mudrix.android.matrix.rtc.CallAudioRoutes
import chat.mudrix.android.matrix.rtc.CallKeyProvider
import chat.mudrix.android.matrix.rtc.CallNotificationController
import chat.mudrix.android.matrix.rtc.CallSounds
import chat.mudrix.android.matrix.rtc.CallTelecom
import chat.mudrix.android.matrix.rtc.ConnectionStats
import chat.mudrix.android.matrix.rtc.EarScreen
import chat.mudrix.android.matrix.rtc.IncomingCallNotifier
import chat.mudrix.android.matrix.rtc.NoiseFilter
import chat.mudrix.android.matrix.rtc.NoiseFilterMode
import chat.mudrix.android.matrix.rtc.Soundboard
import chat.mudrix.android.matrix.rtc.Sounds
import chat.mudrix.android.matrix.rtc.WatchParticipant
import chat.mudrix.android.matrix.rtc.WatchTogether
import chat.mudrix.android.ui.L10n
import chat.mudrix.core.CallErrorKind
import chat.mudrix.core.CallEvent
import chat.mudrix.core.CallMember
import chat.mudrix.core.CallSession
import chat.mudrix.core.CallStatus
import chat.mudrix.core.IncomingCall
import chat.mudrix.core.IncomingCallEvent
import chat.mudrix.core.MediaState
import chat.mudrix.core.NotificationMode
import chat.mudrix.core.RingEnd
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.Subscription
import chat.mudrix.core.MudrixClient

/** One device in the call, with its media state */
data class CallParticipantInfo(
    val identity: String,
    val userId: String,
    val deviceId: String,
    val isLocal: Boolean,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    /** The user's own account on another of their devices */
    val isOwnOtherDevice: Boolean = false,
    val connected: Boolean = false,
    val speaking: Boolean = false,
    val micMuted: Boolean = true,
    val cameraTrack: VideoTrack? = null,
    /** The camera is published but switched off: [cameraTrack] still holds the last frame */
    val cameraMuted: Boolean = false,
    val screenTrack: VideoTrack? = null,
    /** Their media cannot be decrypted yet (waiting for the call's encryption key) */
    val keyMissing: Boolean = false,
    val screenShared: Boolean = false,
    val screenAudio: Boolean = false,
    val streamVolume: Double = 1.0,
    val watchingScreen: Boolean = false,
    /** The LiveKit room the tracks come from (video views render with its EGL context) */
    val connection: LiveKitRoom? = null,
    val handRaised: Boolean = false,
    val reaction: String? = null,
    val volume: Double = 1.0,
    val locallyMuted: Boolean = false,
    /** Who is watching your screen share (user IDs), on your own entry only */
    val screenWatchers: List<String> = emptyList(),
) {
    val id: String get() = identity
}

/** Someone ringing you */
data class RingingCall(
    val roomId: String,
    val eventId: String,
    val callerId: String,
    val callerName: String?,
    val voiceOnly: Boolean,
    /** Rings audibly (DMs and small rooms), or only tells of a call in a larger room */
    val ring: Boolean,
)

/** Whether a call in a room with this notification mode may ring or notify; a room not synced yet may. */
internal fun incomingCallMayAlert(notificationMode: NotificationMode?): Boolean =
    notificationMode != NotificationMode.mute

/** An emoji you can send into a call */
data class CallReaction(val emoji: String, val name: String) {
    val id: String get() = name

    companion object {
        val all = listOf(
            CallReaction("👍", "thumbsup"), CallReaction("👏", "clap"),
            CallReaction("😂", "laugh"), CallReaction("❤️", "heart"),
            CallReaction("🎉", "party"), CallReaction("😮", "surprised"),
            CallReaction("🤔", "thinking"), CallReaction("👎", "thumbsdown"),
        )
    }
}

/**
 * Calls: MatrixRTC membership and media keys through the core, media through LiveKit (one
 * connection per call server in use).
 */
class CallManager {
    sealed interface State {
        data object Idle : State
        data object Joining : State
        data object Joined : State
        /** [offerCallServer]: picking another call server may help, so offer the setting */
        data class Failed(val message: String, val roomId: String? = null, val offerCallServer: Boolean = false) : State
    }

    enum class RingState { ringing, declined, unanswered }

    var state by mutableStateOf<State>(State.Idle)
        private set
    var room by mutableStateOf<RoomSummary?>(null)
        private set
    var participants by mutableStateOf<List<CallParticipantInfo>>(emptyList())
        private set
    var cameraOn by mutableStateOf(false)
        private set
    var screenSharing by mutableStateOf(false)
        private set
    var showOwnScreen by mutableStateOf(false)
    var handRaised by mutableStateOf(false)
        private set
    /** The connection status the core reports while the call is up */
    var status by mutableStateOf(CallStatus.joiningMedia)
        private set
    val reconnecting: Boolean get() = status == CallStatus.reconnecting
    var watch by mutableStateOf<WatchTogether?>(null)
        private set
    var ring by mutableStateOf<RingState?>(null)
        private set
    var incoming by mutableStateOf<RingingCall?>(null)
        private set
    var showCallScreen by mutableStateOf(false)
    /** When the "you're the only one here" countdown ends the call, while it is counting */
    var aloneEndsAt by mutableStateOf<Long?>(null)
        private set
    private val alone = AloneTracker()

    private val context: Context get() = MudrixApplication.instance
    private val defaults = MudrixApplication.instance.getSharedPreferences("calls", Context.MODE_PRIVATE)

    /** The call server (LiveKit service) this account uses instead of its homeserver's, if any */
    fun callServer(userId: String?): String? = userId?.let { defaults.getString("voice.callServer.$it", null) }

    fun setCallServer(userId: String?, url: String?) {
        if (userId == null) return
        defaults.edit().apply { if (url == null) remove("voice.callServer.$userId") else putString("voice.callServer.$userId", url) }.apply()
    }

    private var micMutedState by mutableStateOf(defaults.getBoolean("voice.micMuted", false))
    var micMuted: Boolean
        get() = micMutedState
        set(value) {
            micMutedState = value
            defaults.edit().putBoolean("voice.micMuted", value).apply()
        }
    var talking by mutableStateOf(false)
        private set
    val pushToTalk: Boolean
        get() = context.getSharedPreferences("preferences", Context.MODE_PRIVATE).getBoolean("pushToTalk", false)
    private var micTesting = false
    private var micJob: Job? = null
    private val micEnabled: Boolean
        get() = !micTesting && (if (pushToTalk) talking && !deafened else !micMuted && !deafened)
    private val micPublished: Boolean
        get() = if (pushToTalk) !micTesting && !deafened else micEnabled
    private val outputVolume: Double get() = defaults.getFloat("voice.outputVolume", 1f).toDouble()
    private val noiseFilterMode: NoiseFilterMode get() = MudrixApplication.instance.prefs.noiseFilter
    private val noiseFilter = NoiseFilter()
    /** The camera in use is the back one (starts from the camera chosen in settings) */
    var cameraBack by mutableStateOf(defaults.getString("voice.cameraPosition", "front") == "back")
        private set
    private val cameraOptions: LocalVideoTrackOptions
        get() = LocalVideoTrackOptions(
            position = if (cameraBack) CameraPosition.BACK else CameraPosition.FRONT,
            captureParams = VideoPreset169.H720.capture,
        )
    private var deafenedState by mutableStateOf(defaults.getBoolean("voice.deafened", false))
    var deafened: Boolean
        get() = deafenedState
        set(value) {
            deafenedState = value
            defaults.edit().putBoolean("voice.deafened", value).apply()
        }

    /** Asks for runtime permissions; set by the UI while an activity is around */
    internal var permissionRequester: (suspend (Array<String>) -> Unit)? = null

    /** Asks to capture the screen: the result data for LiveKit's screen capture, or null */
    internal var screenCaptureRequester: (suspend () -> Intent?)? = null

    // Anything unexpected in the call's work ends the call with its message instead of the app
    private val scope = MainScope() + CoroutineExceptionHandler { _, error ->
        Log.e(TAG, "call failed", error)
        fail(error.message ?: error.javaClass.simpleName, leave = true)
    }
    private var ringback: CallSounds.Loop? = null
    private var ringtone: CallSounds.Loop? = null
    private var knownOthers = setOf<String>()
    private val notification = CallNotificationController()

    private var session: CallSession? = null
    private var run: Subscription? = null
    private var incomingWatch: Subscription? = null
    /** The app was woken (or left) while a call rang: its sync stops again once the ring is over */
    private var wokeForRing = false
    private val ringExpiresAt = mutableMapOf<String, Long>()
    private var incomingClient: MudrixClient? = null
    private var members by mutableStateOf(listOf<CallMember>())
    private var mutedBeforeDeafen = false
    private var client: MudrixClient? = null
    private var keyProvider: CallKeyProvider? = null
    /** By call service; services leading to the same LiveKit room share one connection */
    private val connections = mutableMapOf<String, LiveKitRoom>()
    private val connectionRooms = mutableMapOf<LiveKitRoom, String>()
    private val connectionJobs = mutableMapOf<LiveKitRoom, Job>()
    private val pendingServices = mutableSetOf<String>()
    private var refreshTimer: Job? = null
    /** Connecting the publishing connection (joining or reconnecting), retried until the core gives up */
    private var publisherJob: Job? = null
    private var joinInFlight = false
    /** Leaving a call that failed, so joining again doesn't race the old membership */
    private var pendingLeave: Job? = null
    /** Since when members have had no media connection while ours is up */
    private val unconnectedSince = mutableMapOf<String, Long>()
    private var subscribeRetry: Job? = null
    /** Bumped on every join and leave, so a join that was left halfway stops */
    private var attempt = 0
    private val userVolumes = mutableMapOf<String, Double>()
    private val streamVolumes = mutableMapOf<String, Double>()
    private val mutedUsers = mutableSetOf<String>()
    private val appliedVolumes = mutableMapOf<String, Double>()
    private val reactions = mutableMapOf<String, String>()
    private val raisedHands = mutableSetOf<String>()
    /** Screen shares on your screen, announced so their owners know who watches */
    private var watchedScreens = setOf<String>()
    /** Who shared a screen at the last look, to notice when one ends */
    private val screenSharers = mutableMapOf<String, RemoteParticipant>()
    /** Who told you they watch your screen share */
    private val streamWatchers = mutableSetOf<String>()
    /** People whose media cannot be decrypted yet (the web's `keyIssues`) */
    private val keyIssues = mutableSetOf<String>()
    private val requestedSubscriptions = java.util.IdentityHashMap<RemoteTrackPublication, Boolean>()

    init {
        notification.end()
        scope.launch { EarScreen.follow(snapshotFlow { state == State.Joined }, CallAudioRoutes.atEar) }
    }

    val isRinging: Boolean get() = incoming?.ring == true

    /** The app went to the background while a call rings: the ring goes on in the notification */
    fun leftApp() {
        val call = incoming?.takeIf { it.ring } ?: return
        ringtone?.stop()
        ringtone = null
        wokeForRing = true
        IncomingCallNotifier.ring(call, ringExpiresAt[call.eventId] ?: (System.currentTimeMillis() + RING_FALLBACK_MILLIS))
    }

    val isInCall: Boolean get() = state == State.Joining || state == State.Joined

    fun isInCall(roomId: String): Boolean = isInCall && room?.id == roomId

    suspend fun join(room: RoomSummary, session: MatrixSession, intent: String? = null, ring: Boolean = false) {
        if (isInCall(room.id) || joinInFlight) return
        joinInFlight = true
        try {
            joinNow(room, session, intent, ring)
        } finally {
            joinInFlight = false
        }
    }

    private suspend fun joinNow(room: RoomSummary, session: MatrixSession, intent: String?, ring: Boolean) {
        if (state is State.Failed) state = State.Idle
        if (incoming?.roomId == room.id) dismissIncoming()
        if (isInCall) leaveAndWait()
        if (!CallTelecom.isCall(room.id)) {
            CallTelecom.outgoing(room.id, room.id, room.displayName, intent == "video") { leave() }
        }
        pendingLeave?.let { leaving -> withTimeoutOrNull(LEAVE_WAIT_MILLIS) { leaving.join() } }
        val wanted = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        requestPermissions(wanted)
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            IncomingCallNotifier.stop()
            CallTelecom.end(room.id)
            state = State.Failed(L10n.format("call.micPermission"), room.id)
            return
        }
        val client = session.client ?: return CallTelecom.end(room.id)
        val current = ++attempt
        this.room = room
        this.client = client
        showOwnScreen = false
        status = CallStatus.joiningMedia
        state = State.Joining
        // The ongoing call's foreground service keeps an answered call going from the lock screen
        notification.start(room.displayName, room.isDirect, activityState)
        var call: CallSession? = null
        try {
            val callServer = callServer(client.userId)
            if (callServer == null && runCatching { client.rtcServiceUrl() }.getOrNull() == null) {
                failJoin(current, null, L10n.format("call.noSfuBackup"), offerCallServer = true)
                return
            }
            if (attempt != current) return
            val joined = client.joinCall(room.id, video = intent == "video", ring = ring, serviceUrl = callServer)
            call = joined
            if (attempt != current) {
                runCatching { joined.leave() }
                return
            }
            this.session = joined
            if (joined.encrypted()) {
                // The key provider calls into WebRTC, which only LiveKit.init or the first connection loads
                LiveKit.init(context)
                keyProvider = CallKeyProvider(
                    BaseKeyProvider(
                        ratchetWindowSize = 10,
                        enableSharedKey = false,
                        keyRingSize = 256,
                        keyDerivationAlgorithm = FrameCryptorKeyDerivationAlgorithm.HKDF,
                    ),
                )
            }
            run = joined.run { handle(it) }
            connectPublisher() ?: return
            if (attempt != current) return
            state = State.Joined
            CallTelecom.active(room.id)
            applyAudioDevice()
            watch = WatchTogether(
                ownUserId = client.userId ?: "",
                send = { sendData(it, WatchTogether.TOPIC) },
                participants = {
                    participants.filter { it.connected }.map { WatchParticipant(it.identity, it.userId, it.isLocal) }
                },
            )
            if (pushToTalk) micMuted = false
            startSoundboard(client, room.id)
            Sounds.play(SoundKind.Join)
            notification.update(activityState)
            if (intent == "video") toggleCamera()
            // Someone may have answered before the media connected
            if (joined.rang && knownOthers.isEmpty()) startRinging()
            syncRemoteConnections()
            startRefreshing()
        } catch (error: CancellationException) {
            // Left while joining: leaving already cleaned up
            if (attempt == current && this.session === call) failJoin(current, call, null)
        } catch (error: Throwable) {
            Log.e(TAG, "join failed", error)
            failJoin(current, call, error.message ?: error.javaClass.simpleName)
        }
    }

    private suspend fun failJoin(current: Int, call: CallSession?, message: String?, offerCallServer: Boolean = false) {
        if (attempt != current) return
        val roomId = room?.id
        tearDown()
        runCatching { call?.leave() }
        room = null
        state = if (message == null) State.Idle else State.Failed(message, roomId, offerCallServer)
    }

    /**
     * Connects the publishing connection, retrying with backoff. The core ends the call when the
     * media doesn't come (back) in time, so this doesn't give up by itself.
     */
    private suspend fun connectPublisher(): LiveKitRoom? {
        val session = session ?: return null
        publisherJob?.let { running ->
            running.join()
            return publisher
        }
        var result: LiveKitRoom? = null
        val job = scope.launch {
            runCatching { session.reportMedia(MediaState.connecting) }
            var backoff = 1000L
            var tries = 0
            while (isActive && this@CallManager.session === session) {
                tries += 1
                try {
                    val publisher = withTimeout(CONNECT_TIMEOUT_MILLIS) { connect(session.serviceUrl, publisher = true) }
                    runCatching { session.reportMedia(MediaState.connected) }
                    runCatching { publisher.localParticipant.setMicrophoneEnabled(micPublished) }
                        .onFailure { Log.w(TAG, "mic: $it") }
                    silenceMic(publisher, pushToTalk && !micEnabled)
                    if (cameraOn) runCatching { publisher.localParticipant.setCameraEnabled(true) }
                    screenSharing = false
                    result = publisher
                    return@launch
                } catch (error: CancellationException) {
                    if (error !is TimeoutCancellationException) throw error
                    Log.w(TAG, "connecting timed out (attempt $tries), retrying in ${backoff}ms")
                } catch (error: Exception) {
                    Log.w(TAG, "connecting failed (attempt $tries), retrying in ${backoff}ms: $error")
                }
                runCatching { session.reportMedia(MediaState.reconnecting) }
                delay(backoff)
                backoff = (backoff * 2).coerceAtMost(10_000L)
            }
        }
        publisherJob = job
        try {
            job.join()
        } finally {
            if (publisherJob === job) publisherJob = null
        }
        return result
    }

    /** [join] in the background, so it goes on when the screen that started it goes away */
    fun launchJoin(room: RoomSummary, session: MatrixSession, intent: String? = null, ring: Boolean = false) {
        if (state is State.Failed) state = State.Idle
        scope.launch { join(room, session, intent, ring) }
    }

    fun leave() {
        scope.launch { leaveAndWait() }
    }

    private suspend fun leaveAndWait() {
        if (state == State.Joined) Sounds.play(if (room?.isVoice == true) SoundKind.Leave else SoundKind.CallEnd)
        val call = session
        tearDown()
        state = State.Idle
        room = null
        runCatching { call?.leave() }
    }

    /** The core already left (fatal error) or the call can't go on: show why */
    private fun fail(message: String, leave: Boolean, offerCallServer: Boolean = false) {
        val call = session ?: return
        val roomId = room?.id
        tearDown()
        if (leave) pendingLeave = scope.launch { runCatching { call.leave() } }
        room = null
        state = State.Failed(message, roomId, offerCallServer)
    }

    /** Hides a shown call error, unless something newer replaced it */
    fun dismissFailure(failed: State.Failed) {
        if (state === failed) state = State.Idle
    }

    /** Signed out or switched accounts: nothing of this client's calls goes on */
    fun signedOut() {
        stopWatchingIncoming()
        leave()
    }

    private var soundboardEvents: Subscription? = null

    /** The soundboard hears the call's data channel (MSC4577 and the old Mudrix topic) and old room events */
    private fun startSoundboard(client: MudrixClient, roomId: String) {
        val userId = client.userId ?: return
        Soundboard.reset()
        Soundboard.link = Soundboard.CallLink(
            client,
            roomId,
            userId,
            inCall = { id -> participants.any { it.connected && it.userId == id } },
            deafened = { deafened },
            send = { content, topic -> sendData(content, topic) },
        )
        val startedAt = System.currentTimeMillis()
        soundboardEvents?.cancel()
        soundboardEvents = client.watchRoomEvents(Soundboard.PLAY_TYPES) { event ->
            // Sync replays recent history: only presses made while we are in the call
            if (event.roomId == roomId && event.originServerTs >= startedAt - SOUNDBOARD_CLOCK_SKEW_MS) {
                scope.launch { Soundboard.receive(roomId, event.sender, event.content, fromRoom = true) }
            }
        }
    }

    private fun receiveSoundboard(identity: String, topic: String, data: ByteArray) {
        val roomId = room?.id ?: return
        val sender = participants.firstOrNull { it.identity == identity }?.userId ?: return
        Soundboard.receive(roomId, sender, topic, data)
    }

    private fun tearDown() {
        soundboardEvents?.cancel()
        soundboardEvents = null
        Soundboard.link = null
        Soundboard.stopAll()
        attempt++
        room?.let { CallTelecom.end(it.id) }
        if (incoming == null) IncomingCallNotifier.stop()
        notification.end()
        stopRinging()
        ring = null
        showCallScreen = false
        alone.update(isDirect = false, joined = false, others = 0, ring = null, now = 0)
        aloneEndsAt = null
        CallAudioRoutes.reset()
        knownOthers = emptySet()
        watch?.close()
        watch = null
        refreshTimer?.cancel()
        refreshTimer = null
        publisherJob?.cancel()
        publisherJob = null
        unconnectedSince.clear()
        subscribeRetry?.cancel()
        subscribeRetry = null
        run?.cancel()
        run = null
        val rooms = connections.values.toSet()
        connections.clear()
        pendingServices.clear()
        rooms.forEach(::close)
        session = null
        members = emptyList()
        client = null
        keyProvider = null
        participants = emptyList()
        reactions.clear()
        raisedHands.clear()
        watchedScreens = emptySet()
        screenSharers.clear()
        streamWatchers.clear()
        keyIssues.clear()
        requestedSubscriptions.clear()
        handRaised = false
        cameraOn = false
        screenSharing = false
        status = CallStatus.joiningMedia
        appliedVolumes.clear()
    }

    private fun close(connection: LiveKitRoom) {
        connectionJobs.remove(connection)?.cancel()
        connectionRooms.remove(connection)
        connection.disconnect()
        connection.release()
    }

    /** Forgets the connection under every service that used it, and closes it */
    private fun drop(connection: LiveKitRoom) {
        connections.entries.removeAll { it.value === connection }
        close(connection)
    }

    private fun handle(event: CallEvent) {
        when (event) {
            is CallEvent.Members -> membersChanged(event.members)
            is CallEvent.Key -> {
                val data = runCatching { Base64.decode(event.key, Base64.DEFAULT) }.getOrNull() ?: return
                keyProvider?.setRawKey(event.identity, event.index.toInt(), data)
            }
            is CallEvent.Declined -> if (ring == RingState.ringing) endRinging(RingState.declined)
            CallEvent.Unanswered -> if (ring == RingState.ringing) endRinging(RingState.unanswered)
            is CallEvent.Reaction -> show(event.emoji, event.identity)
            is CallEvent.HandRaised -> {
                if (event.raised) raisedHands.add(event.identity) else raisedHands.remove(event.identity)
                refresh()
            }
            is CallEvent.Error -> if (event.fatal) {
                // The call server picked in settings didn't answer: offer to pick another
                val offer = event.kind == CallErrorKind.timeout && callServer(client?.userId) != null
                fail(errorMessage(event), leave = false, offerCallServer = offer)
            } else {
                Log.w(TAG, event.message)
            }
            is CallEvent.Status -> status = event.status
        }
    }

    private fun errorMessage(error: CallEvent.Error): String = when (error.kind) {
        CallErrorKind.timeout -> L10n.format("call.joinTimeout")
        CallErrorKind.disconnected -> L10n.format("call.disconnected")
        CallErrorKind.replaced -> L10n.format("call.replaced")
        CallErrorKind.removed -> L10n.format("call.removed")
        CallErrorKind.membership -> L10n.format("call.failed", error.message)
    }

    private fun membersChanged(members: List<CallMember>) {
        this.members = members
        val client = client ?: return
        val others = members.filter { it.userId != client.userId }.map { it.userId }.toSet()
        if (state == State.Joined) {
            if ((others - knownOthers).isNotEmpty()) {
                Sounds.play(SoundKind.Join)
            } else if ((knownOthers - others).isNotEmpty()) {
                Sounds.play(SoundKind.Leave)
            }
        }
        knownOthers = others
        if (others.isNotEmpty() && ring == RingState.ringing) {
            stopRinging()
            ring = null
        }
        syncRemoteConnections()
        refresh()
    }

    private suspend fun connect(service: String, publisher: Boolean): LiveKitRoom {
        val session = session ?: throw CancellationException()
        val sfu = session.sfuConfig(service, publisher)
        if (this.session !== session) throw CancellationException()
        val sfuRoom = "${sfu.url.trimEnd('/')}|${sfu.alias}"
        if (!publisher) {
            val shared = connectionRooms.entries.firstOrNull { it.value == sfuRoom && it.key in connections.values }?.key
            if (shared != null) {
                connections[service] = shared
                return shared
            }
        }
        val options = RoomOptions(
            adaptiveStream = true,
            dynacast = true,
            e2eeOptions = keyProvider?.let { E2EEOptions(keyProvider = it) },
            audioTrackCaptureDefaults = MudrixApplication.instance.prefs.let { prefs ->
                LocalAudioTrackOptions(
                    noiseSuppression = prefs.noiseFilter == NoiseFilterMode.STANDARD,
                    echoCancellation = prefs.echoCancellation,
                    autoGainControl = prefs.autoGainControl,
                )
            },
            videoTrackCaptureDefaults = cameraOptions,
            screenShareTrackCaptureDefaults = LocalVideoTrackOptions(isScreencast = true, captureParams = VideoPreset169.H1080.capture),
            // No RED (redundant audio): browsers can't decrypt RED-wrapped frames
            audioTrackPublishDefaults = AudioTrackPublishDefaults(dtx = true, red = false),
            videoTrackPublishDefaults = VideoTrackPublishDefaults(
                videoEncoding = VideoEncoding(2_500_000, 30),
                simulcastLayers = listOf(VideoPreset169.H180, VideoPreset169.H360),
                videoCodec = VideoCodec.VP8.codecName,
                degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION,
            ),
        )
        // Only the publishing connection manages audio routing and focus, so another call
        // server's connection going away doesn't reset it
        val overrides = if (publisher) {
            // The enhanced noise filter runs on the captured audio, and is bypassed unless picked
            val processing = AudioProcessorOptions(
                capturePostProcessor = noiseFilter,
                capturePostBypass = noiseFilterMode != NoiseFilterMode.ENHANCED,
            )
            LiveKitOverrides(audioOptions = AudioOptions(audioProcessorOptions = processing))
        } else {
            LiveKitOverrides(audioOptions = AudioOptions(audioHandler = NoAudioHandler(), disableCommunicationModeWorkaround = true))
        }
        val livekit = LiveKit.create(context, options, overrides)
        connectionRooms[livekit] = sfuRoom
        connectionJobs[livekit] = scope.launch { livekit.events.collect { roomEvent(livekit, it) } }
        try {
            // Screen shares are only subscribed once you choose to watch them, like on the web
            livekit.connect(sfu.url, sfu.jwt, ConnectOptions(autoSubscribe = false))
        } catch (error: Throwable) {
            close(livekit)
            throw error
        }
        if (this.session !== session) {
            close(livekit)
            throw CancellationException()
        }
        connections[service] = livekit
        return livekit
    }

    private fun syncRemoteConnections() {
        val session = session ?: return
        if (state != State.Joined || publisherJob != null) return
        val own = session.serviceUrl
        val wanted = members.mapNotNull { it.serviceUrl }.filter { it != own }.toSet()
        for (service in wanted) {
            if (connections[service] != null || service in pendingServices) continue
            pendingServices.add(service)
            scope.launch {
                try {
                    withTimeout(CONNECT_TIMEOUT_MILLIS) { connect(service, publisher = false) }
                } catch (error: TimeoutCancellationException) {
                    Log.w(TAG, "could not connect to $service: timed out")
                    retrySubscribeSoon()
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    Log.w(TAG, "could not connect to $service: $error")
                    retrySubscribeSoon()
                } finally {
                    pendingServices.remove(service)
                }
            }
        }
        for ((service, connection) in connections.toMap()) {
            if (service == own || service in wanted) continue
            connections.remove(service)
            if (connection !in connections.values) close(connection)
        }
    }

    private fun retrySubscribeSoon() {
        if (session == null || subscribeRetry != null) return
        subscribeRetry = scope.launch {
            delay(SUBSCRIBE_RETRY_MILLIS)
            subscribeRetry = null
            syncRemoteConnections()
        }
    }

    /** The publishing connection dropped: connect again (the core decides when to give up) */
    private fun reconnect() {
        if (publisherJob != null || state != State.Joined) return
        scope.launch {
            if (connectPublisher() != null) {
                syncRemoteConnections()
                refresh()
            }
        }
    }

    private val SOUNDBOARD_CLOCK_SKEW_MS = 5_000L

    /** When the first person joined the call, for the call timer */
    fun callStartedAt(): Long? = members.minOfOrNull { it.joinedAt }

    private val publisher: LiveKitRoom? get() = session?.let { connections[it.serviceUrl] }

    /** A sample of the call's connection stats, for the connection info sheet; null when not connected */
    suspend fun connectionStats(): ConnectionStats.Sample? {
        val room = publisher ?: connections.values.firstOrNull() ?: return null
        if (room.state != LiveKitRoom.State.CONNECTED) return null
        val sent = runCatching { withTimeout(STATS_TIMEOUT_MILLIS) { rtcStats { room.getPublisherRTCStats(it) } } }.getOrDefault(emptyList())
        val rawReceived = runCatching { withTimeout(STATS_TIMEOUT_MILLIS) { rtcStats { room.getSubscriberRTCStats(it) } } }.getOrDefault(emptyList())
        // Under singlePeerConnection mode inbound-rtp reports live on the publisher transport.
        val received = if (rawReceived.any { it["type"] == "inbound-rtp" }) {
            rawReceived
        } else {
            sent.filter { it["type"] == "inbound-rtp" }
        }
        if (sent.isEmpty() && received.isEmpty()) return null
        val server = connectionRooms[room]?.substringBefore('|')?.let { url -> runCatching { java.net.URI(url).host }.getOrNull() }
        return ConnectionStats.Sample(System.currentTimeMillis(), server, sent, received)
    }

    /** One stats report's entries, each with its type among its members */
    private suspend fun rtcStats(get: (RTCStatsCollectorCallback) -> Unit): List<Map<String, Any?>> =
        withContext(Dispatchers.Default) {
            suspendCancellableCoroutine { continuation ->
                get { report ->
                    val entries = report.statsMap.values.map { stats -> stats.members + ("type" to stats.type) }
                    if (continuation.isActive) continuation.resume(entries)
                }
            }
        }

    private fun sendData(message: JsonObject, topic: String) {
        val publisher = publisher ?: return
        // LiveKit loses the sender of encrypted data, so messages name it themselves
        val sender = publisher.localParticipant.identity?.value
        val stamped = if (sender == null) message else JsonObject(message + (SENDER_KEY to JsonPrimitive(sender)))
        val data = stamped.toString().encodeToByteArray()
        scope.launch {
            publisher.localParticipant.publishData(data, DataPublishReliability.RELIABLE, topic)
                .onFailure { Log.w(TAG, "data: $it") }
        }
    }

    /** Unmuting while deafened also undeafens you (you can't talk without hearing) */
    fun toggleMic() {
        if (deafened) {
            deafened = false
            micMuted = false
        } else {
            micMuted = !micMuted
        }
        if (state == State.Joined) Sounds.play(if (micMuted) SoundKind.Mute else SoundKind.Unmute)
        applyMic()
    }

    fun toggleDeafen() {
        if (deafened) {
            deafened = false
            micMuted = mutedBeforeDeafen
        } else {
            mutedBeforeDeafen = micMuted
            deafened = true
            micMuted = true
            Soundboard.stopAll()
        }
        if (state == State.Joined) Sounds.play(if (deafened) SoundKind.Deafen else SoundKind.Undeafen)
        applyMic()
    }

    private fun silenceMic(publisher: LiveKitRoom, silenced: Boolean) {
        publisher.localParticipant.getTrackPublication(Track.Source.MICROPHONE)?.track?.enabled = !silenced
    }

    fun holdToTalk(on: Boolean) {
        if (!pushToTalk || talking == on) return
        talking = on
        applyMic()
    }

    fun applyMic() {
        if (pushToTalk) micMuted = false else talking = false
        val published = micPublished
        val silenced = pushToTalk && !micEnabled
        val publisher = publisher
        val previous = micJob
        micJob = scope.launch {
            previous?.join()
            runCatching { publisher?.localParticipant?.setMicrophoneEnabled(published) }
            if (published && publisher != null) silenceMic(publisher, silenced)
        }
        refresh()
    }

    /** Switches between the front and back camera while it's on, and remembers the choice */
    fun flipCamera() {
        val back = !cameraBack
        val track = publisher?.localParticipant?.getTrackPublication(Track.Source.CAMERA)?.track as? LocalVideoTrack ?: return
        try {
            track.switchCamera(position = if (back) CameraPosition.BACK else CameraPosition.FRONT)
            cameraBack = back
            defaults.edit().putString("voice.cameraPosition", if (back) "back" else "front").apply()
        } catch (error: Exception) {
            Log.w(TAG, "switching camera: $error")
        }
    }

    fun toggleCamera() {
        cameraBack = defaults.getString("voice.cameraPosition", "front") == "back"
        val enabled = !cameraOn
        scope.launch {
            if (enabled) {
                requestPermissions(listOf(Manifest.permission.CAMERA))
                if (!hasPermission(Manifest.permission.CAMERA)) return@launch
            }
            try {
                publisher?.videoTrackCaptureDefaults = cameraOptions
                publisher?.localParticipant?.setCameraEnabled(enabled)
                cameraOn = enabled
                if (state == State.Joined) Sounds.play(if (enabled) SoundKind.CameraOn else SoundKind.CameraOff)
                notification.cameraChanged()
            } catch (error: Exception) {
                Log.w(TAG, "camera: $error")
            }
            refresh()
        }
    }

    fun toggleScreenShare() {
        val enabled = !screenSharing
        scope.launch {
            val local = publisher?.localParticipant
            try {
                if (enabled) {
                    val data = screenCaptureRequester?.invoke() ?: return@launch
                    screenSharing = local?.setScreenShareEnabled(
                        true,
                        ScreenCaptureParams(data, onStop = { scope.launch { refresh() } }),
                    ) == true
                } else {
                    local?.setScreenShareEnabled(false)
                    screenSharing = false
                }
                Sounds.play(if (screenSharing) SoundKind.ScreenshareStart else SoundKind.ScreenshareStop)
            } catch (error: Exception) {
                Log.w(TAG, "screen share: $error")
                screenSharing = local?.isScreenShareEnabled ?: false
            }
            refresh()
        }
    }

    /** Turns the enhanced noise filter on or off in the running call (standard applies from the next) */
    fun applyNoiseFilter() {
        publisher?.audioProcessingController?.setBypassForCapturePostProcessing(noiseFilterMode != NoiseFilterMode.ENHANCED)
    }

    fun setOutputVolume(volume: Double) {
        defaults.edit().putFloat("voice.outputVolume", volume.toFloat()).apply()
        appliedVolumes.clear()
        refresh()
    }

    fun applyAudioDevice() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        val manager = context.getSystemService(AudioManager::class.java) ?: return
        val id = defaults.getInt("voice.outputDevice", -1)
        val device = manager.availableCommunicationDevices.firstOrNull { it.id == id }
        if (device != null) manager.setCommunicationDevice(device) else if (id != -1) manager.clearCommunicationDevice()
        CallTelecom.reroute()
    }

    fun setMicTesting(on: Boolean) {
        micTesting = on
        applyMic()
    }

    fun setVolume(volume: Double, userId: String) {
        userVolumes[userId] = volume
        refresh()
    }

    fun setStreamVolume(volume: Double, userId: String) {
        streamVolumes[userId] = volume.coerceIn(0.0, 1.0)
        refresh()
    }

    fun toggleLocalMute(userId: String) {
        if (!mutedUsers.remove(userId)) mutedUsers.add(userId)
        refresh()
    }

    fun sendReaction(reaction: CallReaction) {
        val session = session ?: return
        show(reaction.emoji, session.identity)
        scope.launch {
            try {
                session.sendReaction(reaction.emoji, reaction.name)
            } catch (error: Exception) {
                Log.w(TAG, "reaction: $error")
            }
        }
    }

    fun toggleHand() {
        val session = session ?: return
        handRaised = !handRaised
        val raise = handRaised
        if (raise) raisedHands.add(session.identity) else raisedHands.remove(session.identity)
        if (raise) Sounds.play(SoundKind.RaiseHand)
        refresh()
        scope.launch { runCatching { session.setHandRaised(raise) } }
    }

    private fun show(emoji: String, identity: String) {
        reactions[identity] = emoji
        Sounds.play(SoundKind.Reaction)
        refresh()
        scope.launch {
            delay(REACTION_VISIBLE_MILLIS)
            if (reactions[identity] == emoji) {
                reactions.remove(identity)
                refresh()
            }
        }
    }

    private fun startRefreshing() {
        refreshTimer?.cancel()
        refreshTimer = scope.launch {
            while (isActive) {
                delay(250)
                refresh()
                updateAlone()
            }
        }
    }

    /** Watch or stop watching someone's screen share; tells the sharer (the web's stream-watch) */
    fun setWatchingScreen(identity: String, watching: Boolean) {
        watchedScreens = if (watching) watchedScreens + identity else watchedScreens - identity
        sendData(buildJsonObject { put("owner", identity); put("watching", watching) }, STREAM_WATCH_TOPIC)
        refresh()
    }

    /** Watching ends with the stream (or its owner's stay in the call), so a new one asks again */
    private fun forgetEndedScreens(remotes: Map<String, Pair<RemoteParticipant, LiveKitRoom>>) {
        val sharing = remotes.mapValues { it.value.first }
            .filterValues { participant -> participant.trackPublications.values.any { it.source == Track.Source.SCREEN_SHARE } }
        val inCall = members.mapTo(mutableSetOf()) { it.identity }
        watchedScreens = watchedScreens.filterTo(mutableSetOf()) { identity ->
            // After a lost connection it's a new participant, and their stream goes on
            val ended = identity !in sharing && screenSharers[identity].let { it != null && it === remotes[identity]?.first }
            identity in inCall && !ended
        }
        screenSharers.putAll(sharing)
        screenSharers.keys.retainAll(inCall)
    }

    /** Screen shares are only subscribed while you watch them, like on web */
    private fun applySubscriptions(remotes: Map<String, Pair<RemoteParticipant, LiveKitRoom>>) {
        val seen = mutableSetOf<RemoteTrackPublication>()
        for ((identity, remote) in remotes) {
            for (publication in remote.first.trackPublications.values) {
                if (publication !is RemoteTrackPublication) continue
                seen.add(publication)
                val screen = publication.source == Track.Source.SCREEN_SHARE || publication.source == Track.Source.SCREEN_SHARE_AUDIO
                val want = !screen || identity in watchedScreens
                if (requestedSubscriptions[publication] == want) continue
                requestedSubscriptions[publication] = want
                runCatching { publication.setSubscribed(want) }.onFailure {
                    Log.w(TAG, "subscribing: $it")
                    requestedSubscriptions.remove(publication)
                }
            }
        }
        requestedSubscriptions.keys.retainAll(seen)
    }

    /** The sender a decrypted message names, if it is in the call (only a member's key decrypts it) */
    private fun namedSender(data: ByteArray): String? {
        val message = runCatching { Json.parseToJsonElement(data.decodeToString()).jsonObject }.getOrNull() ?: return null
        val sender = message[SENDER_KEY]?.jsonPrimitive?.contentOrNull ?: return null
        return sender.takeIf { members.any { it.identity == sender } }
    }

    private fun receiveStreamWatch(data: ByteArray, from: String) {
        val message = runCatching { Json.parseToJsonElement(data.decodeToString()).jsonObject }.getOrNull() ?: return
        val own = publisher?.localParticipant?.identity?.value
        if (from.isEmpty() || own == null || message["owner"]?.jsonPrimitive?.contentOrNull != own) return
        if (message["watching"]?.jsonPrimitive?.booleanOrNull == true) streamWatchers.add(from) else streamWatchers.remove(from)
        refresh()
    }

    private fun refresh() {
        if (session == null) {
            if (participants.isNotEmpty()) participants = emptyList()
            return
        }
        val remotes = mutableMapOf<String, Pair<RemoteParticipant, LiveKitRoom>>()
        for (connection in connections.values.toSet()) {
            for ((identity, participant) in connection.remoteParticipants) remotes[identity.value] = participant to connection
        }
        val publisher = publisher
        val local = publisher?.localParticipant
        if (local != null && screenSharing && !local.isScreenShareEnabled) screenSharing = false
        if (screenSharing) streamWatchers.retainAll(remotes.keys) else streamWatchers.clear()
        forgetEndedScreens(remotes)
        applySubscriptions(remotes)
        val list = mutableListOf<CallParticipantInfo>()
        val seen = mutableSetOf<String>()
        val mediaUp = publisher?.state == LiveKitRoom.State.CONNECTED
        val before = participants.associateBy { it.identity }
        val now = System.currentTimeMillis()
        for (member in members) {
            if (!seen.add(member.identity)) continue
            val isLocal = member.isOwnDevice
            val remote = if (isLocal) null else remotes[member.identity]
            val participant: Participant? = if (isLocal) local else remote?.first
            // A member whose media never shows up while ours is up has likely gone: hide them
            if (isLocal || participant != null || !mediaUp) {
                if (participant != null) unconnectedSince.remove(member.identity)
            } else {
                val since = unconnectedSince.getOrPut(member.identity) { now }
                if (now - since >= STALE_MEMBER_MILLIS) continue
            }
            var info = CallParticipantInfo(
                member.identity,
                member.userId,
                member.deviceId,
                isLocal,
                displayName = member.displayName,
                avatarUrl = member.avatarUrl,
                isOwnOtherDevice = !isLocal && member.userId == client?.userId,
            )
            if (participant != null) {
                // A muted camera keeps its publication (and its last frame), so the tile can show a still picture
                val videos = participant.trackPublications.values.filter { it.kind == Track.Kind.VIDEO }
                val camera = videos.firstOrNull { it.source == Track.Source.CAMERA }
                val screen = videos.firstOrNull { it.source == Track.Source.SCREEN_SHARE && !it.muted }
                info = info.copy(
                    connected = true,
                    speaking = participant.isSpeaking,
                    micMuted = !participant.isMicrophoneEnabled,
                    cameraTrack = camera?.track as? VideoTrack,
                    cameraMuted = camera?.muted == true,
                    screenTrack = screen?.track as? VideoTrack,
                    screenShared = screen != null,
                    screenAudio = participant.trackPublications.values.any { it.source == Track.Source.SCREEN_SHARE_AUDIO },
                    keyMissing = member.identity in keyIssues,
                    connection = if (isLocal) publisher else remote?.second,
                )
            }
            if (isLocal) info = info.copy(micMuted = !micPublished, connected = state == State.Joined)
            if (info.micMuted || (isLocal && !micEnabled)) info = info.copy(speaking = false)
            // While our own media is down, keep showing who was connected instead of flickering
            if (!isLocal && participant == null && !mediaUp) info = info.copy(connected = before[member.identity]?.connected == true)
            info = info.copy(
                handRaised = member.identity in raisedHands,
                reaction = reactions[member.identity],
                volume = userVolumes[member.userId] ?: 1.0,
                streamVolume = streamVolumes[member.userId] ?: 1.0,
                locallyMuted = member.userId in mutedUsers,
                watchingScreen = isLocal || member.identity in watchedScreens,
            )
            if (isLocal) info = info.copy(screenWatchers = members.filter { it.identity in streamWatchers }.map { it.userId }.distinct())
            list.add(info)

            // Deafen and per-person volume, applied only when they change
            if (participant is RemoteParticipant) {
                for (publication in participant.trackPublications.values) {
                    val track = publication.track as? RemoteAudioTrack ?: continue
                    val target = when {
                        deafened -> 0.0
                        publication.source == Track.Source.SCREEN_SHARE_AUDIO -> info.streamVolume * outputVolume
                        info.locallyMuted -> 0.0
                        else -> info.volume * outputVolume
                    }
                    val key = "${member.identity}|${publication.sid}"
                    if (appliedVolumes[key] != target) {
                        appliedVolumes[key] = target
                        track.setVolume(target)
                    }
                }
            }
        }
        unconnectedSince.keys.retainAll(seen)
        if (list != participants) participants = list
        notification.update(activityState)
    }

    private fun roomEvent(livekit: LiveKitRoom, event: RoomEvent) {
        when (event) {
            is RoomEvent.Reconnecting -> if (livekit === publisher) reportMedia(MediaState.reconnecting)
            is RoomEvent.Reconnected -> if (livekit === publisher) reportMedia(MediaState.connected)
            is RoomEvent.DataReceived -> {
                // LiveKit loses the sender of decrypted data, but only a call member's key decrypts it,
                // so the sender the message names is taken if it's in the call
                val encrypted = (event.encryptionType as Any).toString() != "NONE"
                val identity = event.participant?.identity?.value ?: (if (encrypted) namedSender(event.data) else null) ?: ""
                if (event.topic in WatchTogether.TOPICS) watch?.receive(event.data, identity)
                if (event.topic in STREAM_WATCH_TOPICS) receiveStreamWatch(event.data, identity)
                val topic = event.topic
                if (topic != null && (topic == Soundboard.TOPIC || topic in Soundboard.PLAY_TYPES)) {
                    receiveSoundboard(identity, topic, event.data)
                }
            }
            is RoomEvent.TrackE2EEStateEvent -> {
                val identity = event.participant?.identity?.value ?: return
                val before = identity in keyIssues
                when (event.state) {
                    E2EEState.MISSING_KEY, E2EEState.DECRYPTION_FAILED, E2EEState.ENCRYPTION_FAILED, E2EEState.INTERNAL_ERROR ->
                        keyIssues.add(identity)
                    else -> keyIssues.remove(identity)
                }
                if ((identity in keyIssues) != before) refresh()
            }
            is RoomEvent.Disconnected -> {
                if (livekit !in connections.values) return
                val wasPublisher = livekit === publisher
                drop(livekit)
                if (wasPublisher) {
                    // The core tells from the disconnect reason whether to connect again
                    val session = session ?: return
                    val reason = event.reason.name
                    scope.launch {
                        val again = runCatching { session.reportMedia(MediaState.disconnected, reason) }.getOrDefault(true)
                        if (again && this@CallManager.session === session) reconnect()
                    }
                } else {
                    syncRemoteConnections()
                }
                refresh()
            }
            else -> {}
        }
    }

    private fun reportMedia(media: MediaState) {
        val session = session ?: return
        scope.launch { runCatching { session.reportMedia(media) } }
    }

    /**
     * The alone notice's clock: runs with the call (not the screen), so a direct call you were left
     * alone in ends on time even when the app is in the background
     */
    private fun updateAlone() {
        val now = System.currentTimeMillis()
        alone.update(
            isDirect = room?.isDirect == true,
            joined = state == State.Joined,
            others = participants.count { !it.isLocal && it.connected },
            ring = ring,
            now = now,
            reconnecting = reconnecting,
        )
        if (alone.tick(now)) {
            aloneEndsAt = null
            leave()
            return
        }
        val endsAt = (alone.phase as? AloneTracker.Phase.Counting)?.endsAt
        if (aloneEndsAt != endsAt) aloneEndsAt = endsAt
    }

    /** "Stay" on the alone notice: no more notices until someone else joins */
    fun stayAlone() {
        alone.stay()
        aloneEndsAt = null
    }

    /** What the ongoing-call notification shows */
    val activityState: CallActivityState
        get() {
            val speaker = participants.firstOrNull { it.speaking && !it.isLocal }
            return CallActivityState(
                micMuted = micMuted,
                deafened = deafened,
                othersSpeaking = speaker != null,
                speakerName = speaker?.let { it.displayName ?: it.userId },
                participantCount = participants.map { it.userId }.toSet().size.coerceAtLeast(1),
                ringing = ring == RingState.ringing,
            )
        }

    private fun startRinging() {
        ring = RingState.ringing
        ringback = Sounds.loop(SoundKind.Ringback)
    }

    fun ringAgain() {
        val session = session ?: return
        if (ring == RingState.ringing) return
        scope.launch {
            if (runCatching { session.ringAgain() }.getOrNull() == true) startRinging()
        }
    }

    private fun endRinging(result: RingState) {
        stopRinging()
        ring = result
        CallSounds.play(if (result == RingState.declined) "call_declined" else "call_no_answer")
    }

    private fun stopRinging() {
        ringback?.stop()
        ringback = null
    }

    /** Starts once per client, so the activity being recreated doesn't drop or repeat it */
    fun watchIncoming(client: MudrixClient) {
        if (incomingClient === client && incomingWatch != null) return
        incomingWatch?.cancel()
        incomingClient = client
        incomingWatch = client.watchIncomingCalls { incomingEvent(it) }
    }

    fun stopWatchingIncoming() {
        incomingWatch?.cancel()
        incomingWatch = null
        incomingClient = null
        dismissIncoming()
    }

    private fun incomingEvent(event: IncomingCallEvent) {
        when (event) {
            is IncomingCallEvent.Ringing -> ringIn(event.call, notificationMode(event.call.roomId))
            is IncomingCallEvent.Ended -> ringEnded(event.call, event.reason)
        }
    }

    private fun notificationMode(roomId: String): NotificationMode? {
        val roomList = MudrixApplication.instance.session.roomList ?: return null
        val room = roomList.room(roomId) ?: return null
        return roomList.notificationMode(room)
    }

    /** A ring in the room already showing replaces it; one in another room is ignored meanwhile */
    private fun ringIn(call: IncomingCall, mode: NotificationMode?) {
        val shown = incoming
        Log.i(TAG, "ring ${call.eventId} in ${call.roomId}, showing ${shown?.eventId}")
        if (!incomingCallMayAlert(mode)) {
            if (shown?.roomId == call.roomId) dismissIncoming()
            return
        }
        if (shown?.eventId == call.eventId) return
        if ((shown != null && shown.roomId != call.roomId) || isInCall(call.roomId)) return
        val ringing = RingingCall(
            call.roomId,
            call.eventId,
            call.sender,
            call.senderName,
            voiceOnly = call.intent != "video",
            ring = call.ring,
        )
        ringExpiresAt.clear()
        ringExpiresAt[call.eventId] = call.expiresAt
        if (shown != null && shown.ring && call.ring) {
            incoming = ringing
            CallTelecom.rekey(shown.eventId, call.eventId)
            if (!onScreen() && IncomingCallNotifier.ringing != null) IncomingCallNotifier.ring(ringing, call.expiresAt)
            return
        }
        if (shown != null) stopAlerting(shown)
        incoming = ringing
        if (!call.ring) return
        CallTelecom.incoming(
            call.eventId,
            call.roomId,
            call.senderName ?: call.sender,
            call.intent == "video",
            onAnswer = { if (incoming?.roomId == call.roomId) answerRinging() },
            onReject = { if (incoming?.roomId == call.roomId) declineRinging() },
        )
        if (onScreen()) {
            if (ringtone == null) ringtone = Sounds.loop(SoundKind.Ring)
        } else {
            IncomingCallNotifier.ring(ringing, call.expiresAt)
        }
    }

    private fun onScreen() = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    /**
     * A ring that came by push, while the app may be closed: rings at once, then wakes the session so
     * the sync can tell when it ends. Another account's ring, or a call in a large room, only notifies.
     */
    fun ringPushed(userId: String, call: IncomingCall, mode: NotificationMode?) {
        if (!incomingCallMayAlert(mode)) return
        if (!call.ring || userId != SessionStore.active()?.session?.userId) {
            MessageNotifier.shared.incomingCall(userId, call)
            return
        }
        ringIn(call, mode)
        if (incoming?.eventId != call.eventId) return
        wokeForRing = !onScreen()
        scope.launch {
            val session = MudrixApplication.instance.session
            session.restore()
            session.resumeSync()
            val client = session.client ?: return@launch
            watchIncoming(client)
            var still = runCatching { client.expectRing(call.roomId, call.eventId) }
            if (still.isSuccess && still.getOrNull() == null) {
                delay(RING_RECHECK_MILLIS)
                if (incoming?.eventId != call.eventId) return@launch
                still = runCatching { client.expectRing(call.roomId, call.eventId) }
            }
            Log.i(TAG, "pushed ring ${call.eventId}: ${still.exceptionOrNull() ?: if (still.getOrNull() == null) "over" else "ringing"}")
            if (still.isSuccess && still.getOrNull() == null && incoming?.eventId == call.eventId) dismissIncoming()
        }
    }

    /** Answers the ringing call from anywhere: the app, the ring screen, the notification or Telecom */
    fun answerRinging() {
        val call = incoming ?: return
        if (!call.ring) return
        ringtone?.stop()
        ringtone = null
        IncomingCallNotifier.answered()
        incoming = null
        wokeForRing = false
        val video = !call.voiceOnly
        CallTelecom.answered(call.eventId, call.roomId, video) { leave() }
        showCallScreen = true
        scope.launch {
            val session = MudrixApplication.instance.session
            session.restore()
            session.resumeSync()
            val room = loadedRoom(session, call.roomId)
            if (room == null) {
                IncomingCallNotifier.stop()
                CallTelecom.end(call.roomId)
                showCallScreen = false
                return@launch
            }
            join(room, session, if (video) "video" else "audio", ring = false)
        }
    }

    /** Declines the ringing call from anywhere, telling the caller this device won't answer */
    fun declineRinging() {
        val call = incoming ?: return
        CallTelecom.end(call.eventId, android.telecom.DisconnectCause.REJECTED)
        dismissIncoming()
        if (!call.ring) return
        scope.launch {
            val session = MudrixApplication.instance.session
            session.restore()
            runCatching { session.client?.declineCall(call.roomId, call.eventId) }
            pauseIfWokenForRing()
        }
    }

    /** The room once the room list has it (right after waking it may still be loading) */
    private suspend fun loadedRoom(session: MatrixSession, roomId: String): RoomSummary? =
        withTimeoutOrNull(ANSWER_WAIT_MILLIS) {
            var room = session.roomList?.room(roomId)
            while (room == null) {
                delay(250)
                room = session.roomList?.room(roomId)
            }
            room
        }

    private fun stopAlerting(call: RingingCall, endTelecom: Boolean = true) {
        ringtone?.stop()
        ringtone = null
        IncomingCallNotifier.stop()
        if (endTelecom) CallTelecom.end(call.eventId)
    }

    /** Woken only to ring: stop syncing again, unless the app is open, in a call or kept connected */
    private fun pauseIfWokenForRing() {
        if (!wokeForRing || isInCall || onScreen()) return
        wokeForRing = false
        scope.launch {
            val app = MudrixApplication.instance
            app.session.pauseSync(keepRunning = app.prefs.keepAlive)
        }
    }

    private fun ringEnded(call: IncomingCall, reason: RingEnd) {
        Log.i(TAG, "ring ${call.eventId} ended: $reason")
        if (incoming?.roomId == call.roomId) dismissIncoming()
        val missed = reason == RingEnd.callerLeft || reason == RingEnd.expired
        if (missed && call.ring) {
            MessageNotifier.shared.missedCall(call.roomId, call.senderName ?: call.sender, call.roomName)
        }
    }

    /** The room's mode changed while a ring shows: stop it if the room was muted */
    fun notificationModeChanged(roomId: String) {
        val call = incoming ?: return
        if (call.roomId != roomId) return
        if (!incomingCallMayAlert(notificationMode(roomId))) dismissIncoming()
    }

    fun acceptIncoming(session: MatrixSession) {
        val call = incoming ?: return
        if (call.ring) return answerRinging()
        val room = session.roomList?.room(call.roomId) ?: return
        dismissIncoming()
        showCallScreen = true
        scope.launch { join(room, session, intent = if (call.voiceOnly) "audio" else "video", ring = false) }
    }

    @Suppress("UNUSED_PARAMETER")
    fun declineIncoming(session: MatrixSession) = declineRinging()

    fun dismissIncoming() {
        incoming?.let { stopAlerting(it) }
        ringtone?.stop()
        ringtone = null
        incoming = null
        pauseIfWokenForRing()
    }

    private fun hasPermission(permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    private suspend fun requestPermissions(permissions: List<String>) {
        val missing = permissions.filterNot(::hasPermission)
        if (missing.isEmpty()) return
        runCatching { permissionRequester?.invoke(missing.toTypedArray()) }
    }

    companion object {
        /** matrix.org's call server, offered as a backup for homeservers without one */
        const val MATRIX_ORG_CALL_SERVER = "https://livekit-jwt.call.matrix.org"
        private const val TAG = "WZCALL"
        /** Sent under Mudrix's name; the upstream name is still accepted from older clients */
        private val STREAM_WATCH_TOPIC = Namespace.mudrixKey("stream-watch")
        private val STREAM_WATCH_TOPICS = setOf(STREAM_WATCH_TOPIC, Namespace.upstreamKey("stream-watch"))
        private const val REACTION_VISIBLE_MILLIS = 3000L
        private const val CONNECT_TIMEOUT_MILLIS = 30_000L
        private const val LEAVE_WAIT_MILLIS = 5000L
        private const val ANSWER_WAIT_MILLIS = 20_000L
        private const val RING_FALLBACK_MILLIS = 30_000L
        private const val RING_RECHECK_MILLIS = 3_000L
        /** Names the sender in call data messages, which LiveKit loses when they are encrypted */
        private const val SENDER_KEY = "sender"
        private const val STALE_MEMBER_MILLIS = 20_000L
        private const val SUBSCRIBE_RETRY_MILLIS = 5000L
        private const val STATS_TIMEOUT_MILLIS = 3_000L

        val shared = CallManager()
    }
}
