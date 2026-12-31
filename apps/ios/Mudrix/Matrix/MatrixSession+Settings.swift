import Foundation
import Security
import MudrixCore

extension MatrixSession {
    var isOAuthAccount: Bool { client?.session.oauthClientId != nil }
    var deviceId: String? { client?.session.deviceId }

    func accountManagementUrl() async -> URL? {
        guard let string = try? await client?.accountManagementUrl() else { return nil }
        return URL(string: string)
    }

    func setDisplayName(_ name: String) async throws {
        try await requireClient.setDisplayName(name: name)
        displayName = name
    }

    func setAvatar(_ data: Data, mimeType: String) async throws {
        avatarUrl = try await requireClient.setAvatar(bytes: data, mimetype: mimeType)
    }

    func removeAvatar() async throws {
        try await requireClient.removeAvatar()
        avatarUrl = nil
    }

    /// Runs an account operation protected by user-interactive auth: first without, then with the
    /// password the screen already asked for, if the server wants confirmation.
    private func withPassword(_ password: String?, _ run: (UiaAuth?) async throws -> UiaOutcome) async throws {
        guard case .authRequired(let challenge) = try await run(nil) else { return }
        guard let password, !password.isEmpty else {
            throw WizardError(code: "passwordRequired", message: String(localized: "settings.account.authMethodUnsupported"))
        }
        if case .authRequired = try await run(.password(UiaAuth.Password(password: password, session: challenge.session))) {
            throw WizardError(code: "invalidCredentials", message: String(localized: "auth.errors.credentials"))
        }
    }

    func changePassword(current: String, new: String) async throws {
        let client = try requireClient
        try await withPassword(current) { try await client.changePasswordWithAuth(newPassword: new, auth: $0) }
    }

    func emailAddresses() async throws -> [String] {
        try await requireClient.emailAddresses().filter { $0.medium == "email" }.map(\.address)
    }

    func requestEmailToken(_ email: String) async throws -> (sid: String, secret: String) {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let secret = bytes.map { String(format: "%02x", $0) }.joined()
        let sid = try await requireClient.requestEmailToken(email: email, secret: secret, attempt: 1)
        return (sid, secret)
    }

    func addEmail(sid: String, secret: String, password: String?) async throws {
        let client = try requireClient
        try await withPassword(password) { try await client.addEmailWithAuth(secret: secret, sid: sid, auth: $0) }
    }

    func removeEmail(_ email: String) async throws {
        try await requireClient.removeEmail(address: email)
    }

    func deactivateAccount(password: String, eraseData: Bool) async throws {
        let client = try requireClient
        try await withPassword(password) { try await client.deactivateAccountWithAuth(erase: eraseData, auth: $0) }
        await logout()
    }

    func deleteDevices(_ deviceIds: [String], password: String?) async throws {
        let client = try requireClient
        try await withPassword(password) { try await client.deleteDevicesWithAuth(deviceIds: deviceIds, auth: $0) }
    }

    func uploadMedia(_ data: Data, mimeType: String) async throws -> String {
        try await requireClient.uploadMedia(data: data, mimetype: mimeType)
    }

    /// Returns whether the key also verified this device; false means it held only the message backup.
    func recover(with recoveryKey: String) async throws -> Bool {
        let client = try requireClient
        try await client.recover(recoveryKey: recoveryKey.trimmingCharacters(in: .whitespacesAndNewlines))
        return try await client.encryptionStatus().deviceVerified
    }

    func hasEncryptionIdentity() async -> Bool? {
        guard let client, let userId else { return nil }
        return try? await client.userTrust(userId: userId).hasIdentity
    }

    /// A new encryption identity; OAuth accounts approve it on their account page (`approve`),
    /// others confirm with their password
    func resetIdentity(password: String?, approve: @escaping @Sendable (URL) -> Void) async throws {
        let client = try requireClient
        try await withPassword(password) { auth in
            try await client.resetIdentityWithAuth(auth: auth) { url in
                if let url = URL(string: url) { approve(url) }
            }
        }
    }

    func canLinkDevices() async -> Bool {
        guard isOAuthAccount, let server = client?.session.homeserverUrl else { return false }
        return (try? await MudrixClient.discover(server: server).qrLoginByScanning) ?? false
    }

    func linkDevice(scanned: Data?, control: QrLoginControl, listener: @escaping @Sendable (QrLoginStatus) -> Void) async throws {
        try await requireClient.grantLoginWithQr(scanned: scanned, control: control, listener: listener)
    }

    func cancelIdentityReset() async {
        try? await client?.cancelIdentityReset()
    }

    func enableRecovery() async throws -> String {
        try await requireClient.enableRecovery()
    }

    func resetRecoveryKey() async throws -> String {
        try await requireClient.resetRecoveryKey()
    }

    func createRoom(name: String, topic: String?, isPublic: Bool, encrypted: Bool, isVoice: Bool,
                    alias: String?, spaceId: String?, federate: Bool = true, spaceMembers: Bool = false,
                    founders: [String] = [], roomVersion: String? = nil, isSpace: Bool = false,
                    listStyle: RoomListStyle? = nil) async throws -> String {
        let roomId = try await requireClient.createRoom(options: CreateRoomOptions(
            name: name, topic: topic, isPublic: isPublic, alias: isPublic ? alias : nil,
            isSpace: isSpace, isVoice: isVoice, parentSpaceId: spaceId, invite: founders, encrypted: encrypted && !isPublic && !isSpace,
            federate: federate, access: spaceMembers && spaceId != nil ? "restricted" : nil,
            founders: founders, roomVersion: founders.isEmpty ? nil : roomVersion,
            powerLevels: isSpace ? SpaceModern.newSpacePowerLevels : nil,
            initialState: isSpace && spaceId == nil ? listStyle.map(SpaceModern.creationState) : nil
        ))
        if let spaceId { roomList?.noteCreated(roomId, in: spaceId) }
        return roomId
    }

    /// The rooms a new space can start with: a chat and a voice room its members may join
    func createStarterRooms(in spaceId: String, federate: Bool) async throws {
        for (name, isVoice) in [(String(localized: "space.create.starterChat"), false), (String(localized: "space.create.starterVoice"), true)] {
            _ = try await createRoom(name: name, topic: nil, isPublic: false, encrypted: true, isVoice: isVoice,
                                     alias: nil, spaceId: spaceId, federate: federate, spaceMembers: true)
        }
    }

    func foundersRoomVersion() async -> String? {
        guard let capabilities = try? await client?.serverCapabilities() else { return nil }
        if Int(capabilities.defaultRoomVersion) ?? 0 >= 12 { return capabilities.defaultRoomVersion }
        return capabilities.roomVersions.contains { $0.first == "12" } ? "12" : nil
    }

    func startDirectMessage(with userId: String) async throws -> String {
        try await requireClient.startDm(userId: userId)
    }

    func join(_ idOrAliasOrLink: String, via servers: [String] = []) async throws -> String {
        let (target, via) = Self.joinTarget(idOrAliasOrLink, via: servers)
        return try await requireClient.join(idOrAlias: target, via: via)
    }

    /// The room ID or alias a pasted ID, alias or matrix.to link points at, with the servers to go through
    nonisolated static func joinTarget(_ idOrAliasOrLink: String, via servers: [String] = []) -> (String, [String]) {
        var target = idOrAliasOrLink.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = target.range(of: "matrix.to/#/") {
            target = String(target[range.upperBound...])
        }
        var via = servers
        if let query = target.firstIndex(of: "?") {
            let params = URLComponents(string: "x:/" + target[query...])?.queryItems ?? []
            via += params.filter { $0.name == "via" }.compactMap(\.value)
            target = String(target[..<query])
        }
        target = target.removingPercentEncoding ?? target
        return (target, via)
    }

    func addChild(_ roomId: String, to spaceId: String) async throws {
        try await requireClient.addToSpace(spaceId: spaceId, childId: roomId, suggested: false)
    }

    func searchUsers(_ term: String) async -> [UserResult] {
        guard let client, !term.isEmpty else { return [] }
        return (try? await client.searchUsers(query: term, limit: 20)) ?? []
    }

    func profile(of userId: String) async -> UserProfile? {
        try? await client?.userProfile(userId: userId)
    }

    func presence(of userId: String) async -> Presence? {
        guard let client, !userId.isEmpty else { return nil }
        return await PresenceCache.shared.state(of: userId, client: client)
    }

    func ignore(_ userId: String) async throws {
        try await requireClient.ignoreUser(userId: userId)
    }
}

extension MatrixSession {
    func stateEvents(_ eventType: String, in roomId: String) async -> [(key: String, content: [String: Any])] {
        guard let pairs = try? await client?.stateEventsOfType(roomId: roomId, eventType: eventType) else { return [] }
        return pairs.compactMap { pair in
            guard pair.count == 2, let key = pair[0].string, let content = pair[1].any as? [String: Any] else { return nil }
            return (key, content)
        }
    }

    func setStateEvent(_ eventType: String, key: String, content: [String: Any], in roomId: String) async throws {
        try await requireClient.setStateEvent(roomId: roomId, eventType: eventType, stateKey: key, content: JSONValue(any: content))
    }

    /// Whether the user may send a state event of `eventType` in the room, as the core reads the power levels
    func canSendState(_ eventType: String, in roomId: String) async -> Bool {
        (try? await client?.canSendState(roomId: roomId, eventType: eventType)) ?? false
    }
}

extension MatrixSession {
    func accountDataJSON(_ eventType: String) async -> [String: Any]? {
        guard let value = try? await client?.accountData(eventType: eventType) else { return nil }
        return value.any as? [String: Any]
    }

    func setAccountDataJSON(_ eventType: String, _ content: [String: Any]) async throws {
        try await requireClient.setAccountData(eventType: eventType, content: JSONValue(any: content))
    }

    /// An event that is about to be changed and written back: nil when the account has none, and a failed read
    /// throws, so it is never taken for an empty event
    func readAccountData(_ eventType: String) async throws -> [String: Any]? {
        let value: JSONValue?
        do {
            value = try await requireClient.accountData(eventType: eventType)
        } catch {
            throw AccountDataUnreadable(underlying: error)
        }
        guard let value else { return nil }
        guard let content = value.any as? [String: Any] else { throw AccountDataUnreadable() }
        return content
    }

    /// Reads the event, lets `change` return the content to write (nil writes nothing) and writes it. Changes run
    /// one after another, and nothing is written when the read fails. Returns what was written.
    @discardableResult
    func changeAccountData(_ eventType: String,
                           _ change: @escaping @MainActor ([String: Any]?) throws -> [String: Any]?) async throws -> [String: Any]? {
        try await AccountDataQueue.shared.run { [self] () async throws -> [String: Any]? in
            guard let content = try change(try await readAccountData(eventType)) else { return nil }
            try await setAccountDataJSON(eventType, content)
            return content
        }
    }

    /// `changeAccountData` for the personal pack, which holds your own emoji, stickers and cosmetics
    @discardableResult
    func changePersonalPack(_ change: @escaping @MainActor ([String: Any]?) throws -> [String: Any]?) async throws -> [String: Any]? {
        try await changeAccountData(CosmeticPacks.userPackType, change)
    }
}

extension MudrixClient {
    /// What the server has under the first of `types` that exists: an older name is read only when the newer one
    /// does not exist, and a failed read throws instead of looking like an empty list
    func firstAccountData(_ types: [String]) async throws -> JSONValue? {
        for type in types {
            if let content = try await accountData(eventType: type) { return content }
        }
        return nil
    }

    /// Changes a document that is kept as one whole list (saved messages, reminders, GIF favourites, private notes):
    /// reads it from the server, lets `change` edit its own entry (nil writes nothing) and writes the result under
    /// the first of `types`. Changes run one after another, and nothing is written when the read fails.
    /// Returns what was written.
    @MainActor
    @discardableResult
    func changeAccountData(_ types: [String],
                           _ change: @escaping @MainActor (JSONValue?) -> JSONValue?) async throws -> JSONValue? {
        let type = types[0]
        return try await AccountDataQueue.shared.run { [self] () async throws -> JSONValue? in
            guard let next = change(try await firstAccountData(types)) else { return nil }
            try await setAccountData(eventType: type, content: next)
            return next
        }
    }
}

/// The account data could not be read as it is, so a change would have replaced something it cannot see
struct AccountDataUnreadable: LocalizedError {
    var underlying: Error?

    var errorDescription: String? { underlying?.localizedDescription ?? String(localized: "settings.cosmetics.unreadable") }
}

/// Runs account data changes one at a time, so two quick changes cannot overwrite each other
@MainActor
final class AccountDataQueue {
    static let shared = AccountDataQueue()

    private var tail: Task<Void, Never>?

    func run<T>(_ work: @escaping @MainActor () async throws -> T) async throws -> T {
        let previous = tail
        let task = Task { () -> Result<T, Error> in
            await previous?.value
            do { return .success(try await work()) } catch { return .failure(error) }
        }
        tail = Task { _ = await task.value }
        return try await task.value.get()
    }
}
