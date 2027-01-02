import Foundation
import Intents
import Network
import UIKit
import MudrixCore

@MainActor
final class MatrixSession: ObservableObject {
    enum State: Equatable {
        case restoring
        case loggedOut
        case loggedIn
        case restoreFailed(String)
    }

    @Published private(set) var state: State = .restoring
    @Published private(set) var userId: String?
    @Published var displayName: String? { didSet { rememberProfile() } }
    @Published var avatarUrl: String? { didSet { rememberProfile() } }
    @Published private(set) var customStatus: CustomStatus?
    private var presence: Presence = .online
    private var statusExpiry: Task<Void, Never>?
    @Published private(set) var syncState: SyncState = .idle
    @Published private(set) var connectionLost = false
    private var networkAvailable = true
    private var lostTimer: Task<Void, Never>?
    private let pathMonitor = NWPathMonitor()
    @Published private(set) var encryption: EncryptionStatus?
    @Published private(set) var needsEncryptionSetup = false
    @Published private(set) var needsVerification = false
    /// This account's confirmation choices on this device, reloaded when the account starts
    @Published private(set) var confirmChoices: Set<ConfirmChoice> = []
    @Published private(set) var accounts: [Account] = []

    /// What an upload may be until the homeserver says (or when it will not say)
    static let defaultUploadLimit: Int64 = 15 * 1024 * 1024

    /// The largest upload the homeserver takes, in bytes
    @Published private(set) var uploadLimit: Int64 = MatrixSession.defaultUploadLimit

    struct Account: Identifiable, Equatable {
        let userId: String
        let displayName: String?
        let avatarUrl: String?
        var id: String { userId }
    }

    private(set) var client: MudrixClient?
    private(set) var roomList: RoomListModel?
    private(set) var media: MediaLoader?
    private var stored: StoredSession?
    private var isRestoring = false
    private var subscriptions: [Subscription] = []
    private var pendingLogin: (login: PendingLogin, folder: String, store: StoreConfig)?

    static let deviceName = "Mudrix iOS"

    /// The upstream base's sign-in redirect scheme: homeservers and client registrations made before
    /// the rename send the redirect back on it, and `ASWebAuthenticationSession` watches one scheme, so
    /// iOS sign-in stays on it (Android accepts both this and the new `chat.mudrix`).
    static let callbackScheme = "org.wizardchat"
    /// The schemes links from other apps use: the share extension opens `mudrix`, new sign-in
    /// redirect URIs use `chat.mudrix`.
    static let shareSchemes: Set<String> = ["mudrix", "chat.mudrix"]
    /// Every scheme `Info.plist` registers: the share ones plus `org.wizardchat`, which client
    /// registrations made before the rename still redirect on (the one `ASWebAuthenticationSession`
    /// watches, since it takes one scheme).
    static let urlSchemes: Set<String> = shareSchemes.union([callbackScheme])
    static let app = AppInfo(
        name: "Mudrix",
        clientUri: "https://github.com/kapsikkum/mudrix",
        logoUri: "https://github.com/kapsikkum/mudrix/raw/main/apps/desktop/src-tauri/icons/icon.png"
    )

    var requireClient: MudrixClient {
        get throws {
            guard let client else { throw WizardError.notSignedIn }
            return client
        }
    }

    /// Restores the saved account. `allowSignOut` is false for work the system started in the
    /// background: it must not sign an account out, so it stops at the failure screen instead.
    func restore(allowSignOut: Bool = true) async {
        await BackgroundSync.use("restore") { await restoreStored(allowSignOut: allowSignOut) }
    }

    private func restoreStored(allowSignOut: Bool) async {
        // The screen and a background refresh can both ask; only restore once
        guard client == nil, !isRestoring else {
            while isRestoring { try? await Task.sleep(for: .milliseconds(100)) }
            return
        }
        isRestoring = true
        defer { isRestoring = false }
        reloadAccounts()
        while let stored = SessionStore.active() {
            do {
                let client = try await MudrixClient.restore(session: stored.session, store: stored.store)
                SessionStore.setActive(stored.session.userId)
                start(client, stored: stored)
                return
            } catch let error as WizardError where error.errcode == "M_UNKNOWN_TOKEN" {
                // Only forget the account when the server says it's gone; anything else (offline,
                // a bug) keeps it so the user isn't signed out
                SessionStore.remove(stored.session.userId)
                Self.purgeAccount(stored.session.userId, deviceId: stored.session.deviceId)
                reloadAccounts()
            } catch let error as WizardError where error.code == "storeMissing" {
                // Without the app group the store can't be looked for in the right place, which says
                // nothing about the account: keep it and let the user retry
                guard allowSignOut, ShareInbox.isAvailable else {
                    state = .restoreFailed(error.localizedDescription)
                    return
                }
                // The store is gone, so nothing can use this session any more; ending it keeps it from
                // lingering as an unverified device. Offline or refused, nothing waits for it.
                let orphan = stored.session
                Task.detached { try? await MudrixClient.logoutSession(session: orphan) }
                SessionStore.remove(stored.session.userId)
                Self.purgeAccount(stored.session.userId, deviceId: stored.session.deviceId)
                reloadAccounts()
            } catch {
                state = .restoreFailed(error.localizedDescription)
                return
            }
        }
        state = .loggedOut
    }

    private func reloadAccounts() {
        accounts = SessionStore.all().map {
            Account(userId: $0.session.userId, displayName: $0.displayName, avatarUrl: $0.avatarUrl)
        }
    }

    func refreshAccountProfiles() async {
        guard let client else { return }
        for account in accounts where account.userId != userId {
            guard let profile = try? await client.userProfile(userId: account.userId) else { continue }
            SessionStore.updateProfile(account.userId, displayName: profile.displayName, avatarUrl: profile.avatarUrl)
        }
        reloadAccounts()
    }

    func switchAccount(to userId: String) async {
        guard userId != self.userId, !isRestoring, accounts.contains(where: { $0.userId == userId }) else { return }
        let outgoing = self.userId
        await close()
        if let outgoing { Self.discardAccountData(outgoing) }
        SessionStore.setActive(userId)
        state = .restoring
        await restore()
    }

    func retryRestore() async {
        state = .restoring
        await restore()
    }

    /// The way out when an account can't be opened: signs it out, and the next saved one takes over
    func signOutUnrestored() async {
        guard client == nil, !isRestoring, let stored = SessionStore.active() else { return }
        state = .restoring
        await logout(stored.session.userId)
        await restore()
    }

    func discover(_ server: String) async throws -> ServerInfo {
        try await MudrixClient.discover(server: server)
    }

    func login(server: String, identifier: LoginIdentifier, password: String) async throws {
        let (folder, store) = StoredSession.newStore()
        do {
            let client = try await MudrixClient.loginPassword(
                server: server, identifier: identifier, password: password,
                deviceName: Self.deviceName, store: store
            )
            await remember(client, folder: folder, store: store)
        } catch {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    func register(server: String, username: String, password: String) async throws {
        let (folder, store) = StoredSession.newStore()
        do {
            let client = try await MudrixClient.register(
                server: server, username: username, password: password,
                deviceName: Self.deviceName, token: nil, store: store
            )
            await remember(client, folder: folder, store: store)
        } catch {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    func loginWithQr(server: String, scanned: Data? = nil, control: QrLoginControl,
                     listener: @escaping @Sendable (QrLoginStatus) -> Void) async throws {
        let (folder, store) = StoredSession.newStore()
        do {
            let client = try await MudrixClient.loginWithQr(server: server, store: store, app: Self.app, scanned: scanned,
                                                            control: control, listener: listener)
            await remember(client, folder: folder, store: store)
        } catch {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    func startBrowserLogin(server: String, sso: IdentityProvider? = nil, createAccount: Bool = false) async throws -> URL {
        await cancelBrowserLogin()
        let (folder, store) = StoredSession.newStore()
        let redirect = "\(Self.callbackScheme):/callback"
        do {
            let login: PendingLogin
            if let sso {
                login = try await MudrixClient.startSsoLogin(server: server, store: store, redirectUri: redirect, idpId: sso.id)
            } else {
                login = try await MudrixClient.startOAuthLogin(
                    server: server, store: store, redirectUri: redirect, app: Self.app, createAccount: createAccount
                )
            }
            guard let url = URL(string: login.url) else { throw WizardError.invalidLoginUrl }
            pendingLogin = (login, folder, store)
            return url
        } catch {
            SessionStore.removeStore(folder)
            throw error
        }
    }

    func finishBrowserLogin(callbackUrl: URL) async throws {
        guard let pending = pendingLogin else { throw WizardError.noPendingLogin }
        pendingLogin = nil
        do {
            // The core checks the per-login nonce, which is in the query, so the URL goes on whole
            let client = try await pending.login.finish(callbackUrl: callbackUrl.absoluteString, deviceName: Self.deviceName)
            await remember(client, folder: pending.folder, store: pending.store)
        } catch {
            SessionStore.removeStore(pending.folder)
            throw error
        }
    }

    func cancelBrowserLogin() async {
        guard let pending = pendingLogin else { return }
        pendingLogin = nil
        try? await pending.login.abort()
        SessionStore.removeStore(pending.folder)
    }

    func resumeSync() async {
        guard let client else { return }
        await BackgroundSync.openStores()
        try? await client.startSync()
    }

    init() {
        // Shares waiting for an account that never came back are dropped when the app starts
        ShareInbox.expireStale()
        pathMonitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in self?.networkChanged(path.status == .satisfied) }
        }
        pathMonitor.start(queue: .global(qos: .utility))
    }

    private func networkChanged(_ available: Bool) {
        let regained = available && !networkAvailable
        networkAvailable = available
        updateConnection()
        if regained, syncState == .error || syncState == .offline, let client {
            Task { try? await client.startSync() }
        }
    }

    private func updateConnection() {
        let lost = state == .loggedIn && (!networkAvailable || [.offline, .error, .terminated].contains(syncState))
        if lost {
            guard !connectionLost, lostTimer == nil else { return }
            lostTimer = Task {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                connectionLost = true
                lostTimer = nil
            }
        } else if syncState == .running || state != .loggedIn {
            lostTimer?.cancel()
            lostTimer = nil
            connectionLost = false
        }
    }

    /// Sync stops on network errors; try again after a moment
    private func syncStateChanged(_ state: SyncState) {
        syncState = state
        updateConnection()
        guard state == .error || state == .offline, let client else { return }
        guard UIApplication.shared.applicationState != .background else { return }
        Task {
            try? await Task.sleep(for: .seconds(3))
            if self.syncState == .error || self.syncState == .offline { try? await client.startSync() }
        }
    }

    private func rememberProfile() {
        guard var stored, stored.displayName != displayName || stored.avatarUrl != avatarUrl else { return }
        stored.displayName = displayName
        stored.avatarUrl = avatarUrl
        self.stored = stored
        SessionStore.save(stored)
        reloadAccounts()
    }

    var excludesInsecureDevices: Bool { stored?.excludeInsecureDevices ?? false }

    /// The client reads this when it's built, so it applies after `restart()`
    func setExcludeInsecureDevices(_ exclude: Bool) {
        guard var stored else { return }
        stored.excludeInsecureDevices = exclude
        self.stored = stored
        SessionStore.save(stored)
    }

    /// Builds the client again from the stored session, like reloading the web app
    func restart() async {
        guard stored != nil else { return }
        await close()
        state = .restoring
        await restore()
    }

    func checkIdentity() {
        guard let client, let userId, let status = encryption, status.recovery != "unknown" else { return }
        Task { [weak self] in
            guard let hasIdentity = try? await client.userTrust(userId: userId).hasIdentity,
                  let self, self.client === client else { return }
            needsEncryptionSetup = !hasIdentity
            needsVerification = hasIdentity && encryption?.deviceVerified == false
        }
    }

    /// Remembers [choice] for the open account and this device; it never marks the device verified
    func choose(_ choice: ConfirmChoice) {
        guard let userId, let deviceId, !deviceId.isEmpty else { return }
        choice.write(userId, deviceId: deviceId)
        confirmChoices.insert(choice)
    }

    func logout() async {
        try? await client?.logout()
        if let stored { await forget(stored) }
    }

    /// Signs out of a saved account; the open one goes through `logout()` so the next one takes over
    func logout(_ userId: String) async {
        guard userId != self.userId else { return await logout() }
        guard let other = SessionStore.all().first(where: { $0.session.userId == userId }) else { return }
        try? await MudrixClient.logoutSession(session: other.session)
        SessionStore.remove(userId)
        // A saved account signs out through the same purge as the open one
        Self.purgeAccount(userId, deviceId: other.session.deviceId)
        reloadAccounts()
    }

    func applyPresence(_ visible: Bool, choice: PresenceChoice = .auto) async {
        presence = choice.presence(shared: visible)
        try? await client?.setPresence(presence: presence, statusMsg: customStatus?.text)
    }

    /// Sets or clears the custom status. `emoji` goes into the status field's own `emoji` key, as the web and
    /// Android write it; nil leaves a stored emoji as it is. An emoji without text becomes the text.
    func setCustomStatus(_ text: String, emoji: String? = nil, expiresAt: Date?) async throws {
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var emoji = emoji?.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty, let only = emoji, !only.isEmpty {
            trimmed = only
            emoji = ""
        }
        // An emoji that is all the text says is stored as the text alone
        if trimmed == emoji { emoji = "" }
        if trimmed.isEmpty {
            try await requireClient.clearCustomStatus(presence: presence)
            showCustomStatus(nil)
        } else {
            let millis = expiresAt.map { ($0.timeIntervalSince1970 * 1000).rounded() }
            try await requireClient.setCustomStatus(text: trimmed, expiresAt: millis, presence: presence)
            showCustomStatus(CustomStatus(text: trimmed, expiresAt: millis.map { Int($0) }))
            if let emoji { try await StatusFields.write(client: requireClient, emoji: emoji) }
        }
    }

    private func showCustomStatus(_ status: CustomStatus?) {
        statusExpiry?.cancel()
        let expiry = status?.expiresAt.map { Date(timeIntervalSince1970: Double($0) / 1000) }
        if let expiry, expiry <= .now {
            customStatus = nil
            return
        }
        customStatus = status
        guard let expiry else { return }
        statusExpiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(expiry.timeIntervalSinceNow))
            guard !Task.isCancelled, let self else { return }
            // Hidden here only: another device may have replaced the stored status, and every reader skips
            // an expired one. The presence message goes only while it is still this text.
            customStatus = nil
            guard let client, let userId,
                  (try? await client.presence(userId: userId))?.statusMsg == status?.text else { return }
            try? await client.setPresence(presence: presence, statusMsg: nil)
        }
    }

    func refreshProfile() async {
        guard let profile = try? await client?.ownProfile() else { return }
        displayName = profile.displayName
        avatarUrl = profile.avatarUrl
        showCustomStatus(profile.customStatus)
    }

    private func remember(_ client: MudrixClient, folder: String, store: StoreConfig) async {
        let stored = StoredSession(session: client.session, storeFolder: folder, passphrase: store.passphrase ?? "")
        let previous = userId
        await close()
        // Adding an account or signing in again moves away from the one that was active
        if let previous, previous != stored.session.userId { Self.discardAccountData(previous) }
        let replaced = SessionStore.all().first { $0.session.userId == stored.session.userId }
        if let replaced, replaced.storeFolder != folder { SessionStore.removeStore(replaced.storeFolder) }
        SessionStore.save(stored)
        SessionStore.setActive(stored.session.userId)
        reloadAccounts()
        start(client, stored: stored)
    }

    private func close() async {
        subscriptions.forEach { $0.cancel() }
        subscriptions = []
        roomList?.stop()
        roomList = nil
        media = nil
        let client = self.client
        self.client = nil
        stored = nil
        userId = nil
        displayName = nil
        avatarUrl = nil
        statusExpiry?.cancel()
        customStatus = nil
        presence = .online
        encryption = nil
        needsEncryptionSetup = false
        needsVerification = false
        confirmChoices = []
        syncState = .idle
        try? await client?.pause(finishSending: false)
    }

    private func start(_ client: MudrixClient, stored: StoredSession) {
        self.client = client
        self.stored = stored
        userId = client.userId
        confirmChoices = ConfirmChoiceStore().readAll(userId: stored.session.userId, deviceId: stored.session.deviceId)
        displayName = stored.displayName
        avatarUrl = stored.avatarUrl
        roomList = RoomListModel(client: client)
        media = MediaLoader(client: client, userId: stored.session.userId)
        uploadLimit = Self.defaultUploadLimit
        subscriptions = [
            client.watchSession { [weak self] event in
                MainActor.assumeIsolated { self?.sessionChanged(event) }
            },
            client.watchEncryptionStatus { [weak self] status in
                MainActor.assumeIsolated {
                    self?.encryption = status
                    self?.checkIdentity()
                }
            },
        ]
        Task { [weak self] in
            guard let self else { return }
            // The sync state and room list come from the sync service, so start it first;
            // offline at launch, keep trying until it starts
            while (try? await client.startSync()) == nil {
                guard self.client === client else { return }
                syncState = .offline
                try? await Task.sleep(for: .seconds(3))
            }
            guard self.client === client else { return }
            subscriptions.append(client.watchSyncState { [weak self] state in
                MainActor.assumeIsolated { self?.syncStateChanged(state) }
            })
            roomList?.start()
            encryption = try? await client.encryptionStatus()
            // The core asks the authenticated media config first and the legacy one only when the server lacks it
            if let size = (try? await client.serverCapabilities())?.uploadSize, size > 0, self.client === client {
                uploadLimit = Int64(size)
            }
            checkIdentity()
            await refreshProfile()
        }
        Task { [weak self] in await self?.refreshProfile() }
        // OAuth sign-ins often leave the session unnamed; a name the user chose is kept
        Task { try? await client.ensureDeviceName(name: Self.deviceName) }
        state = .loggedIn
    }

    private func sessionChanged(_ event: SessionEvent) {
        switch event {
        case .refreshed(let refreshed):
            guard var stored else { return }
            stored.session = refreshed.session
            self.stored = stored
            SessionStore.save(stored)
        case .invalid:
            if let stored { Task { await forget(stored) } }
        case .superseded:
            // The notification extension refreshed first: restore with the tokens it stored
            Task { await restart() }
        }
    }

    private func forget(_ stored: StoredSession) async {
        await close()
        SessionStore.remove(stored.session.userId)
        Self.purgeAccount(stored.session.userId, deviceId: stored.session.deviceId)
        reloadAccounts()
        state = .restoring
        await restore()
    }

    /// What the device kept for an account that signs out, is switched away from or is thrown out:
    /// drafts, decrypted media, shares still waiting to be sent, the rooms iOS suggests as share
    /// targets, its reminder and message notifications (scheduled ones included) and voice recordings.
    private static func discardAccountData(_ userId: String) {
        DraftStore.shared.clear(account: userId)
        MediaLoader.purge(account: userId)
        ShareSender.cancelPublishing(account: userId)
        ShareInbox.clear(account: userId)
        INInteraction.deleteAll(completion: nil)
        Reminders.cancelAll(for: userId)
        MessageNotifier.removePending(userId: userId)
        VoiceRecorder.purgeRecordings()
    }

    /// [discardAccountData] plus the account's own chat background, last chat, recent searches and shown notifications: the
    /// one cleanup a sign-out runs, whether the account was open or only saved on the device.
    /// Only a real sign-out drops the chat background, not switching away from the account.
    private static func purgeAccount(_ userId: String, deviceId: String?) {
        discardAccountData(userId)
        ConfirmChoice.forget(userId, deviceId: deviceId)
        AppPreferences.forgetChatBackground(userId)
        AppPreferences.forgetLastChat(userId)
        RecentSearches.forget(userId)
        MessageNotifier.removeDelivered(userId: userId)
    }
}

extension WizardError {
    static let notSignedIn = WizardError(code: "notSignedIn", message: String(localized: "common.somethingWentWrong"))
    static let invalidLoginUrl = WizardError(code: "homeserver", message: String(localized: "auth.oidcLoginFailed"))
    static let noPendingLogin = WizardError(code: "expired", message: String(localized: "auth.popupClosed"))
}
