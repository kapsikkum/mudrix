package chat.mudrix.android.matrix

import android.net.ConnectivityManager
import android.net.Network
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.push.KeepAliveService
import chat.mudrix.android.push.Push
import chat.mudrix.android.push.PushProvider
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.composer.DraftStore
import chat.mudrix.android.ui.composer.VoiceRecorder
import chat.mudrix.core.AppInfo
import chat.mudrix.core.CustomStatus
import chat.mudrix.core.EncryptionStatus
import chat.mudrix.core.IdentityProvider
import chat.mudrix.core.LoginIdentifier
import chat.mudrix.core.PendingLogin
import chat.mudrix.core.Presence
import chat.mudrix.core.QrLoginControl
import chat.mudrix.core.QrLoginStatus
import chat.mudrix.core.ServerInfo
import chat.mudrix.core.SessionEvent
import chat.mudrix.core.StoreConfig
import chat.mudrix.core.Subscription
import chat.mudrix.core.SyncState
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.WizardError

class MatrixSession(private val scope: CoroutineScope = MainScope()) {
    sealed interface State {
        data object Restoring : State
        data object LoggedOut : State
        data object LoggedIn : State
        data class RestoreFailed(val message: String) : State
    }

    var state by mutableStateOf<State>(State.Restoring)
        private set
    var userId by mutableStateOf<String?>(null)
        private set
    var displayName by mutableStateOf<String?>(null)
        private set
    var avatarUrl by mutableStateOf<String?>(null)
        private set
    var customStatus by mutableStateOf<CustomStatus?>(null)
        private set
    private var presence = Presence.online
    private var statusExpiry: Job? = null
    var accounts by mutableStateOf<List<Account>>(emptyList())
        private set
    var isAddingAccount by mutableStateOf(false)
    var syncState by mutableStateOf(SyncState.idle)
        private set
    var connectionLost by mutableStateOf(false)
        private set
    private var networkAvailable = true
    private var lostTimer: Job? = null
    var encryption by mutableStateOf<EncryptionStatus?>(null)
        private set
    var needsEncryptionSetup by mutableStateOf(false)
        private set
    var needsVerification by mutableStateOf(false)
        private set
    /** This account's confirmation choices on this device, reloaded when the account starts */
    var confirmChoices by mutableStateOf(emptySet<ConfirmChoice>())
        private set

    var client: MudrixClient? = null
        private set
    var roomList by mutableStateOf<RoomListModel?>(null)
        private set
    var media: MediaLoader? = null
        private set

    /** The largest upload the homeserver takes, in bytes; [DEFAULT_UPLOAD_LIMIT] until it has been asked (or when it will not say) */
    var uploadLimit by mutableLongStateOf(DEFAULT_UPLOAD_LIMIT)
        private set
    private var uploadLimitKnown = false

    /** [uploadLimit] when the server said it, so an upload is only refused for a limit that exists */
    val knownUploadLimit: Long? get() = uploadLimit.takeIf { uploadLimitKnown }

    private var stored: StoredSession? = null
    private var isRestoring = false
    /** Leaving and reopening the app quickly would otherwise start the sync while it is still stopping */
    private val syncSwitch = Mutex()
    private var subscriptions = listOf<Subscription>()
    private var pendingLogin: Triple<PendingLogin, String, StoreConfig>? = null

    data class Account(val userId: String, val displayName: String?, val avatarUrl: String?)

    val requireClient: MudrixClient
        get() = client ?: throw WizardError("notSignedIn", L10n.format("common.somethingWentWrong"))

    suspend fun restore() {
        // The screen and a background refresh can both ask; only restore once
        if (client != null || isRestoring) {
            while (isRestoring) delay(100)
            return
        }
        toCompletion { restoreActive() }
    }

    private suspend fun restoreActive() {
        isRestoring = true
        try {
            reloadAccounts()
            while (true) {
                val stored = SessionStore.active() ?: break
                try {
                    val client = SessionClients.restore(stored)
                    SessionStore.setActive(stored.session.userId)
                    start(client, stored)
                    return
                } catch (error: WizardError) {
                    // Only forget the account when the server says it's gone, or this device lost the
                    // account's encryption store; anything else (offline, a bug) keeps it so the user isn't
                    // signed out
                    if (error.errcode != "M_UNKNOWN_TOKEN" && error.code != "storeMissing") {
                        state = State.RestoreFailed(error.message)
                        return
                    }
                    if (error.code == "storeMissing") {
                        // The session can't be used any more; ending it keeps it from lingering as an
                        // unverified device. Offline or refused, nothing waits for it.
                        val orphan = stored.session
                        Push.forget(orphan.userId)
                        scope.launch { runCatching { MudrixClient.logoutSession(orphan) } }
                    }
                    SessionStore.remove(stored.session.userId)
                    purgeAccount(stored.session.userId, stored.session.deviceId)
                    reloadAccounts()
                }
            }
            state = State.LoggedOut
        } finally {
            isRestoring = false
        }
    }

    private fun reloadAccounts() {
        accounts = SessionStore.all().map { Account(it.session.userId, it.displayName, it.avatarUrl) }
    }

    suspend fun switchAccount(userId: String) {
        if (userId == this.userId || isRestoring || accounts.none { it.userId == userId }) return
        toCompletion {
            val outgoing = this.userId
            close()
            // The cache is shared by every account, so the next one must not find the last one's files
            if (outgoing != null) discardAccountData(outgoing)
            SessionStore.setActive(userId)
            state = State.Restoring
            restore()
        }
    }

    /**
     * Runs [block] to its end even when the caller goes away. Changing the account takes down the screen that asked
     * for it, and stopping halfway would leave the app without any account open.
     */
    private suspend fun <T> toCompletion(block: suspend () -> T): T = withContext(NonCancellable) { block() }

    suspend fun refreshAccountProfiles() {
        val client = client ?: return
        for (account in accounts) {
            if (account.userId == userId) continue
            val profile = runCatching { client.userProfile(account.userId) }.getOrNull() ?: continue
            SessionStore.updateProfile(account.userId, profile.displayName, profile.avatarUrl)
        }
        reloadAccounts()
    }

    fun setProfile(displayName: String?, avatarUrl: String?) {
        this.displayName = displayName
        this.avatarUrl = avatarUrl
        val stored = stored ?: return
        if (stored.displayName == displayName && stored.avatarUrl == avatarUrl) return
        val updated = stored.copy(displayName = displayName, avatarUrl = avatarUrl)
        this.stored = updated
        SessionStore.save(updated)
        reloadAccounts()
    }

    val excludesInsecureDevices: Boolean get() = stored?.excludeInsecureDevices ?: false

    fun setExcludeInsecureDevices(exclude: Boolean) {
        val updated = stored?.copy(excludeInsecureDevices = exclude) ?: return
        stored = updated
        SessionStore.save(updated)
    }

    suspend fun restart() {
        val userId = stored?.session?.userId ?: return
        toCompletion {
            close()
            SessionClients.remove(userId)
            state = State.Restoring
            restore()
        }
    }

    suspend fun retryRestore() = toCompletion {
        state = State.Restoring
        restore()
    }

    /** The way out when an account can't be opened: signs it out, and the next saved one takes over */
    suspend fun signOutUnrestored() {
        if (client != null || isRestoring) return
        val stored = SessionStore.active() ?: return
        toCompletion {
            state = State.Restoring
            logout(stored.session.userId)
            restore()
        }
    }

    suspend fun discover(server: String): ServerInfo = MudrixClient.discover(server)

    suspend fun login(server: String, identifier: LoginIdentifier, password: String) {
        val (folder, store) = StoredSession.newStore()
        try {
            val client = MudrixClient.loginPassword(server, identifier, password, DEVICE_NAME, store)
            remember(client, folder, store)
        } catch (error: Exception) {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    suspend fun register(server: String, username: String, password: String) {
        val (folder, store) = StoredSession.newStore()
        try {
            val client = MudrixClient.register(server, username, password, DEVICE_NAME, null, store)
            remember(client, folder, store)
        } catch (error: Exception) {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    /** Signs this device in through one that is signed in (MSC4108): scans its QR code, or shows one when `scanned` is null */
    suspend fun loginWithQr(server: String, scanned: ByteArray?, control: QrLoginControl, onStatus: (QrLoginStatus) -> Unit) {
        val (folder, store) = StoredSession.newStore()
        try {
            val client = MudrixClient.loginWithQr(server, store, APP, scanned, control, onStatus)
            remember(client, folder, store)
        } catch (error: Exception) {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    /** Lets a new device sign in through this one */
    suspend fun linkDevice(scanned: ByteArray?, control: QrLoginControl, onStatus: (QrLoginStatus) -> Unit) =
        requireClient.grantLoginWithQr(scanned, control, onStatus)

    /** The server's sign-in page to open in a browser tab; it redirects back to `REDIRECT_URI` */
    suspend fun startBrowserLogin(server: String, sso: IdentityProvider? = null, createAccount: Boolean = false): String {
        cancelBrowserLogin()
        val (folder, store) = StoredSession.newStore()
        try {
            val login = if (sso != null) {
                MudrixClient.startSsoLogin(server, store, REDIRECT_URI, sso.id)
            } else {
                MudrixClient.startOAuthLogin(server, store, REDIRECT_URI, APP, createAccount)
            }
            pendingLogin = Triple(login, folder, store)
            return login.url
        } catch (error: Exception) {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    suspend fun finishBrowserLogin(callbackUrl: String) {
        val (login, folder, store) = pendingLogin
            ?: throw WizardError("expired", L10n.format("auth.popupClosed"))
        pendingLogin = null
        try {
            val client = login.finish(callbackUrl, DEVICE_NAME)
            remember(client, folder, store)
        } catch (error: Exception) {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    suspend fun cancelBrowserLogin() {
        val (login, folder) = pendingLogin ?: return
        pendingLogin = null
        runCatching { login.abort() }
        SessionStore.removeStore(folder)
    }

    /** Leaving the app: stop syncing so coming back starts a fresh connection. Calls keep syncing. */
    suspend fun pauseSync(keepRunning: Boolean): Unit = syncSwitch.withLock {
        // Back on the screen while this waited its turn
        if (keepRunning || onScreen()) return@withLock
        runCatching { client?.stopSync() }
    }

    /** Doesn't go by `syncState`: it still says running while a stop is under way. Starting a running sync does nothing. */
    suspend fun resumeSync(): Unit = syncSwitch.withLock {
        runCatching { client?.startSync() }
    }

    private fun onScreen() = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    init {
        val manager = MudrixApplication.instance.getSystemService(ConnectivityManager::class.java)
        networkAvailable = manager?.activeNetwork != null
        manager?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                scope.launch { networkChanged(true) }
            }

            override fun onLost(network: Network) {
                scope.launch { networkChanged(false) }
            }
        })
    }

    private fun networkChanged(available: Boolean) {
        val regained = available && !networkAvailable
        networkAvailable = available
        updateConnection()
        val client = client ?: return
        if (regained && (syncState == SyncState.error || syncState == SyncState.offline)) {
            scope.launch { runCatching { client.startSync() } }
        }
    }

    private fun updateConnection() {
        val loggedIn = state == State.LoggedIn
        val lost = loggedIn && (!networkAvailable || syncState in listOf(SyncState.offline, SyncState.error, SyncState.terminated))
        if (lost) {
            if (connectionLost || lostTimer != null) return
            lostTimer = scope.launch {
                delay(2000)
                connectionLost = true
                lostTimer = null
            }
        } else if (syncState == SyncState.running || !loggedIn) {
            lostTimer?.cancel()
            lostTimer = null
            connectionLost = false
        }
    }

    /** Sync stops on network errors; try again after a moment */
    private fun syncStateChanged(state: SyncState) {
        syncState = state
        updateConnection()
        val client = client ?: return
        if (state != SyncState.error && state != SyncState.offline) return
        if (!onScreen()) return
        scope.launch {
            delay(3000)
            if (syncState == SyncState.error || syncState == SyncState.offline) runCatching { client.startSync() }
        }
    }

    suspend fun logout() = toCompletion {
        runCatching { client?.logout() }
        stored?.let { forget(it) }
        Unit
    }

    /** Signs out of a saved account; the open one goes through [logout] so the next one takes over */
    suspend fun logout(userId: String) {
        if (userId == this.userId) return logout()
        val other = SessionStore.all().firstOrNull { it.session.userId == userId } ?: return
        SessionClients.remove(userId)
        runCatching { MudrixClient.logoutSession(other.session) }
        Push.forget(userId)
        SessionStore.remove(userId)
        purgeAccount(userId, other.session.deviceId)
        reloadAccounts()
    }

    suspend fun applyPresence(visible: Boolean, choice: PresenceChoice = PresenceChoice.auto) {
        presence = choice.presence(visible)
        runCatching { client?.setPresence(presence, customStatus?.text) }
    }

    suspend fun setCustomStatus(text: String, expiresAt: Long?) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) {
            requireClient.clearCustomStatus(presence)
            showCustomStatus(null)
        } else {
            requireClient.setCustomStatus(trimmed, expiresAt?.toDouble(), presence)
            showCustomStatus(CustomStatus(trimmed, expiresAt))
        }
    }

    private fun showCustomStatus(status: CustomStatus?) {
        statusExpiry?.cancel()
        val expiresAt = status?.expiresAt
        if (expiresAt != null && expiresAt <= System.currentTimeMillis()) {
            customStatus = null
            return
        }
        customStatus = status
        if (expiresAt == null) return
        statusExpiry = scope.launch {
            delay(expiresAt - System.currentTimeMillis())
            // Hidden here only: another device may have replaced the stored status, and every reader
            // skips an expired one. The presence message goes only while it is still this text.
            customStatus = null
            val client = client ?: return@launch
            val me = userId ?: return@launch
            if (runCatching { client.presence(me) }.getOrNull()?.statusMsg == status?.text) {
                runCatching { client.setPresence(presence, null) }
            }
        }
    }

    suspend fun refreshProfile() {
        val client = client ?: return
        val profile = runCatching { client.ownProfile() }.getOrNull() ?: return
        if (this.client === client) {
            setProfile(profile.displayName, profile.avatarUrl)
            showCustomStatus(profile.customStatus)
        }
    }

    private suspend fun remember(client: MudrixClient, folder: String, store: StoreConfig) = toCompletion {
        val stored = StoredSession(client.session, folder, store.passphrase ?: "")
        val previous = userId
        close()
        // Signing in replaces whoever was active, so the shared cache must not carry their files over
        if (previous != null && previous != stored.session.userId) discardAccountData(previous) else clearDecryptedCaches()
        SessionStore.all().firstOrNull { it.session.userId == stored.session.userId }
            ?.takeIf { it.storeFolder != folder }
            ?.let { SessionStore.removeStore(it.storeFolder) }
        SessionStore.save(stored)
        SessionStore.setActive(stored.session.userId)
        SessionClients.add(client)
        reloadAccounts()
        isAddingAccount = false
        start(client, stored)
    }

    private suspend fun close() {
        CallManager.shared.signedOut()
        ShareShortcuts.clear(MudrixApplication.instance)
        // The reminders' timers belong to the account being closed; a pending one must not fire for the next
        Reminders.shared.stop()
        subscriptions.forEach { it.cancel() }
        subscriptions = emptyList()
        roomList?.stop()
        roomList = null
        // Member names and avatars are cached per account: the next account must not see the last one's
        MemberDirectory.reset()
        media = null
        val client = client
        this.client = null
        stored = null
        userId = null
        displayName = null
        avatarUrl = null
        statusExpiry?.cancel()
        customStatus = null
        encryption = null
        needsEncryptionSetup = false
        needsVerification = false
        confirmChoices = emptySet()
        syncState = SyncState.idle
        runCatching { client?.stopSync() }
    }

    private fun start(client: MudrixClient, stored: StoredSession) {
        this.client = client
        this.stored = stored
        userId = client.userId
        confirmChoices = ConfirmChoiceStore.readAll(stored.session.userId, stored.session.deviceId)
        displayName = stored.displayName
        avatarUrl = stored.avatarUrl
        val roomList = RoomListModel(client, scope)
        this.roomList = roomList
        roomList.onNotificationModeChanged = { roomId -> CallManager.shared.notificationModeChanged(roomId) }
        media = MediaLoader(client)
        uploadLimit = DEFAULT_UPLOAD_LIMIT
        uploadLimitKnown = false
        // OAuth sign-ins often leave the session unnamed; a name the user chose is kept
        scope.launch { runCatching { client.ensureDeviceName(DEVICE_NAME) } }
        subscriptions = listOf(
            client.watchSession { sessionChanged(it) },
            client.watchEncryptionStatus {
                encryption = it
                checkIdentity(client, it)
            },
        )
        scope.launch {
            // The sync state and room list come from the sync service, so start it first; offline
            // at launch, keep trying until it starts
            while (runCatching { client.startSync() }.isFailure) {
                if (this@MatrixSession.client !== client) return@launch
                syncState = SyncState.offline
                delay(3000)
            }
            if (this@MatrixSession.client !== client) return@launch
            subscriptions = subscriptions + client.watchSyncState { syncStateChanged(it) }
            roomList.start()
            encryption = runCatching { client.encryptionStatus() }.getOrNull()
            checkIdentity(client, encryption)
            refreshProfile()
            // The core asks the authenticated media config first and the legacy one only when the server lacks it
            runCatching { client.serverCapabilities().uploadSize }.getOrNull()?.takeIf { it > 0 }?.let {
                if (this@MatrixSession.client === client) {
                    uploadLimit = it
                    uploadLimitKnown = true
                }
            }
            Push.register()
            PushProvider.apply(MudrixApplication.instance)
            KeepAliveService.apply(MudrixApplication.instance)
        }
        state = State.LoggedIn
    }

    /** Remembers [choice] for the open account and this device; it never marks the device verified */
    fun choose(choice: ConfirmChoice) {
        val userId = userId ?: return
        val deviceId = stored?.session?.deviceId ?: return
        if (deviceId.isEmpty()) return
        choice.write(userId, deviceId)
        confirmChoices = confirmChoices + choice
    }

    fun checkIdentity(client: MudrixClient? = this.client, status: EncryptionStatus? = encryption) {
        val userId = userId ?: return
        if (client == null || status == null || status.recovery == "unknown") return
        scope.launch {
            val hasIdentity = runCatching { client.userTrust(userId).hasIdentity }.getOrNull() ?: return@launch
            if (this@MatrixSession.client !== client) return@launch
            needsEncryptionSetup = !hasIdentity
            needsVerification = hasIdentity && encryption?.deviceVerified == false
        }
    }

    private fun sessionChanged(event: SessionEvent) {
        when (event) {
            is SessionEvent.Refreshed -> {
                val updated = stored?.copy(session = event.session) ?: return
                stored = updated
                scope.launch(Dispatchers.IO) { SessionStore.save(updated) }
            }
            is SessionEvent.Invalid -> stored?.let { scope.launch { forget(it) } }
            // Another client on this store refreshed first: restore with the tokens it stored
            SessionEvent.Superseded -> if (client != null) scope.launch { restart() }
        }
    }

    private suspend fun forget(stored: StoredSession) {
        close()
        SessionClients.remove(stored.session.userId)
        Push.forget(stored.session.userId)
        SessionStore.remove(stored.session.userId)
        purgeAccount(stored.session.userId, stored.session.deviceId)
        reloadAccounts()
        KeepAliveService.apply(MudrixApplication.instance)
        state = State.Restoring
        restore()
    }

    /**
     * What the device kept for an account that is switched away from: its drafts, the shared
     * decrypted caches (media, share inbox and voice recordings — every account reads the same
     * folders, so they go wholesale) and its delivered notifications, reminders included.
     * The timers themselves stop in [close]. Used by every path that leaves an account behind.
     */
    private suspend fun discardAccountData(userId: String) {
        DraftStore.clearAccount(userId)
        MessageNotifier.shared.removeDelivered(userId)
        clearDecryptedCaches()
    }

    /** [discardAccountData] plus the account's own preferences: the one cleanup a sign-out runs, active or saved */
    private suspend fun purgeAccount(userId: String, deviceId: String?) {
        discardAccountData(userId)
        ConfirmChoice.forget(userId, deviceId)
        MudrixApplication.instance.prefs.forgetChatBackground(userId)
        MudrixApplication.instance.prefs.forgetLastChat(userId)
        MudrixApplication.instance.prefs.forgetRecentSearches(userId)
    }

    /**
     * Removes what a signed-out account leaves readable on disk: decrypted attachments and thumbnails,
     * soundboard clips, files shared in from other apps, and the room-key export/import temporaries
     * (`ui/settings/RoomKeysSettings.kt`). An ordinary launch keeps them, so this runs only when an
     * account is signed out, switched away from, or found invalid.
     */
    private suspend fun clearDecryptedCaches() = withContext(Dispatchers.IO) {
        val cache = MudrixApplication.instance.cacheDir
        DECRYPTED_CACHES.forEach { File(cache, it).deleteRecursively() }
        // Voice recordings are files of their own in the cache root, not a folder
        cache.listFiles()?.filter { VoiceRecorder.isVoiceFile(it.name) }?.forEach { it.delete() }
    }

    companion object {
        /** What the web app assumes until the server says otherwise */
        const val DEFAULT_UPLOAD_LIMIT = 15L * 1024 * 1024
        const val DEVICE_NAME = "Mudrix Android"
        /** The redirect scheme new sign-ins are registered with */
        const val CALLBACK_SCHEME = "chat.mudrix"

        /**
         * The upstream base's redirect scheme: sign-in pages and client registrations made before the
         * rename still send the redirect back on it, and the manifest keeps its intent filter, so those
         * sign-ins finish too.
         */
        const val UPSTREAM_CALLBACK_SCHEME = "org.wizardchat"

        /** Every scheme a sign-in redirect can come back on */
        val CALLBACK_SCHEMES = setOf(CALLBACK_SCHEME, UPSTREAM_CALLBACK_SCHEME)

        const val REDIRECT_URI = "$CALLBACK_SCHEME:/callback"
        val APP = AppInfo(
            name = "Mudrix",
            clientUri = "https://github.com/kapsikkum/mudrix",
            logoUri = "https://github.com/kapsikkum/mudrix/raw/main/apps/desktop/src-tauri/icons/icon.png",
        )

        /**
         * Cache entries holding decrypted content or exported keys. `media` is the decrypted
         * attachment cache (`MediaLoader`), `soundboard` the call clips, `share` files shared in from
         * other apps (`ShareActivity`), and the two files are the temporary room-key export and
         * import from `RoomKeysSettings`. They are removed together with the store folder, not on an
         * ordinary restart.
         */
        private val DECRYPTED_CACHES = listOf(
            "media",
            "soundboard",
            "share",
            "room-keys-export.txt",
            "room-keys-import.txt",
        )
    }
}
