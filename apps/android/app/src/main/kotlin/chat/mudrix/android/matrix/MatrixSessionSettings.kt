package chat.mudrix.android.matrix

import android.net.Uri
import java.security.SecureRandom
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import chat.mudrix.android.ui.L10n
import chat.mudrix.core.CreateRoomOptions
import chat.mudrix.core.UiaAuth
import chat.mudrix.core.UiaOutcome
import chat.mudrix.core.UserProfile
import chat.mudrix.core.UserResult
import chat.mudrix.core.WizardError

val MatrixSession.isOAuthAccount: Boolean get() = client?.session?.oauthClientId != null
val MatrixSession.deviceId: String? get() = client?.session?.deviceId

suspend fun MatrixSession.accountManagementUrl(): String? = runCatching { client?.accountManagementUrl() }.getOrNull()

suspend fun MatrixSession.setDisplayName(name: String) {
    requireClient.setDisplayName(name)
    setProfile(name, avatarUrl)
}

suspend fun MatrixSession.setAvatar(data: ByteArray, mimeType: String) {
    setProfile(displayName, requireClient.setAvatar(data, mimeType))
}

suspend fun MatrixSession.removeAvatar() {
    requireClient.removeAvatar()
    setProfile(displayName, null)
}

/**
 * Runs an account operation protected by user-interactive auth: first without, then with the
 * password the screen already asked for, if the server wants confirmation.
 */
private suspend fun withPassword(password: String?, run: suspend (UiaAuth?) -> UiaOutcome) {
    val challenge = run(null) as? UiaOutcome.AuthRequired ?: return
    if (password.isNullOrEmpty()) throw WizardError("passwordRequired", L10n.format("settings.account.authMethodUnsupported"))
    if (run(UiaAuth.Password(password, challenge.session)) is UiaOutcome.AuthRequired) {
        throw WizardError("invalidCredentials", L10n.format("auth.errors.credentials"))
    }
}

suspend fun MatrixSession.changePassword(current: String, new: String) {
    withPassword(current) { requireClient.changePasswordWithAuth(new, it) }
}

suspend fun MatrixSession.emailAddresses(): List<String> =
    requireClient.emailAddresses().filter { it.medium == "email" }.map { it.address }

/** Asks the server to mail a confirmation link; returns the session id and client secret */
suspend fun MatrixSession.requestEmailToken(email: String): Pair<String, String> {
    val bytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
    val secret = bytes.joinToString("") { "%02x".format(it) }
    val sid = requireClient.requestEmailToken(email, secret, 1)
    return sid to secret
}

suspend fun MatrixSession.addEmail(sid: String, secret: String, password: String?) {
    withPassword(password) { requireClient.addEmailWithAuth(secret, sid, null, it) }
}

suspend fun MatrixSession.removeEmail(email: String) {
    requireClient.removeEmail(email)
}

suspend fun MatrixSession.deactivateAccount(password: String, eraseData: Boolean) {
    withPassword(password) { requireClient.deactivateAccountWithAuth(eraseData, it) }
    logout()
}

suspend fun MatrixSession.deleteDevices(deviceIds: List<String>, password: String?) {
    withPassword(password) { requireClient.deleteDevicesWithAuth(deviceIds, it) }
}

suspend fun MatrixSession.uploadMedia(data: ByteArray, mimeType: String): String = requireClient.uploadMedia(data, mimeType)

/** Returns whether the key also verified this device; false means it held only the message backup. */
suspend fun MatrixSession.recover(recoveryKey: String): Boolean {
    val client = requireClient
    client.recover(recoveryKey.trim())
    return client.encryptionStatus().deviceVerified
}

suspend fun MatrixSession.enableRecovery(): String = requireClient.enableRecovery()

suspend fun MatrixSession.resetIdentity(password: String?, approve: (String) -> Unit) {
    val client = requireClient
    withPassword(password) { client.resetIdentityWithAuth(it, approve) }
}

suspend fun MatrixSession.cancelIdentityReset() {
    runCatching { client?.cancelIdentityReset() }
}

suspend fun MatrixSession.resetRecoveryKey(): String = requireClient.resetRecoveryKey()

suspend fun MatrixSession.hasEncryptionIdentity(): Boolean? {
    val userId = userId ?: return null
    return runCatching { client?.userTrust(userId)?.hasIdentity }.getOrNull()
}

suspend fun MatrixSession.createRoom(
    name: String,
    topic: String?,
    isPublic: Boolean,
    encrypted: Boolean,
    isVoice: Boolean,
    alias: String?,
    spaceId: String?,
    federate: Boolean = true,
    spaceMembers: Boolean = false,
    founders: List<String> = emptyList(),
    roomVersion: String? = null,
    isSpace: Boolean = false,
    listStyle: RoomListStyle? = null,
): String = requireClient.createRoom(
    CreateRoomOptions(
        name = name,
        topic = topic,
        isPublic = isPublic,
        alias = if (isPublic) alias else null,
        isSpace = isSpace,
        isVoice = isVoice,
        parentSpaceId = spaceId,
        invite = founders,
        encrypted = encrypted && !isPublic && !isSpace,
        federate = federate,
        access = if (spaceMembers && spaceId != null) "restricted" else null,
        founders = founders,
        roomVersion = if (founders.isEmpty()) null else roomVersion,
        powerLevels = if (isSpace) SpaceModern.newSpacePowerLevels else null,
        // A sub-space follows the list style of the space it is in
        initialState = if (isSpace && spaceId == null) listStyle?.let(SpaceModern::creationState) else null,
    ),
).also { roomId -> if (spaceId != null) roomList?.noteCreated(roomId, spaceId) }

/** The rooms a new space can start with: a chat and a voice room its members may join */
suspend fun MatrixSession.createStarterRooms(spaceId: String, chat: String, voice: String, federate: Boolean) {
    for ((name, isVoice) in listOf(chat to false, voice to true)) {
        createRoom(name, null, isPublic = false, encrypted = true, isVoice, null, spaceId, federate = federate, spaceMembers = true)
    }
}

suspend fun MatrixSession.foundersRoomVersion(): String? {
    val capabilities = runCatching { client?.serverCapabilities() }.getOrNull() ?: return null
    if ((capabilities.defaultRoomVersion.toIntOrNull() ?: 0) >= 12) return capabilities.defaultRoomVersion
    return if (capabilities.roomVersions.any { it.firstOrNull() == "12" }) "12" else null
}

suspend fun MatrixSession.startDirectMessage(userId: String): String = requireClient.startDm(userId)

/** Joins by room id, alias or matrix.to link (its `via` servers included) */
suspend fun MatrixSession.join(idOrAliasOrLink: String, via: List<String> = emptyList()): String {
    var target = idOrAliasOrLink.trim()
    target.indexOf("matrix.to/#/").takeIf { it >= 0 }?.let { target = target.substring(it + "matrix.to/#/".length) }
    val servers = via.toMutableList()
    val query = target.indexOf('?')
    if (query >= 0) {
        val params = Uri.parse("x:/" + target.substring(query))
        servers += runCatching { params.getQueryParameters("via") }.getOrNull().orEmpty()
        target = target.substring(0, query)
    }
    target = runCatching { Uri.decode(target) }.getOrDefault(target)
    return requireClient.join(target, servers)
}

suspend fun MatrixSession.addChild(roomId: String, spaceId: String) {
    requireClient.addToSpace(spaceId, roomId, false)
}

suspend fun MatrixSession.searchUsers(term: String): List<UserResult> {
    val client = client ?: return emptyList()
    if (term.isEmpty()) return emptyList()
    return runCatching { client.searchUsers(term, 20) }.getOrDefault(emptyList())
}

/**
 * Writes or deletes one logical profile field under all of its key names (stable and unstable), so a client
 * that only knows one of them sees it. Succeeds when at least one write lands; deleting a key that was never
 * set may fail, which is not an error.
 */
suspend fun MatrixSession.writeProfileField(keys: List<String>, value: JsonElement?) {
    val client = requireClient
    val failures = keys.mapNotNull { key ->
        runCatching { if (value == null) client.deleteProfileField(key) else client.setProfileField(key, value) }.exceptionOrNull()
    }
    if (value != null && failures.size == keys.size) throw failures.first()
}

/**
 * Writes the custom status mode, keeping the emoji, text and expiry other clients stored. A field that
 * cannot be read fails the write, as it would otherwise start from nothing and drop what is there.
 */
suspend fun MatrixSession.writeStatusMode(mode: String?) {
    val client = requireClient
    val userId = client.userId ?: return
    val current = ProfileFields.STATUS_KEYS.firstNotNullOfOrNull { key ->
        client.profileField(userId, key)?.takeIf { it !is JsonNull }
    }.let { ProfileFields.activeStatus(ProfileFields.parseStatus(it)) }
    val next = current?.copy(mode = mode) ?: mode?.let { ProfileStatus(mode = it) }
    writeProfileField(ProfileFields.STATUS_KEYS, ProfileFields.statusValue(next))
}

/**
 * Marks the account as one that uses Mudrix (the `is_user` profile field other clients show as a badge); done
 * once per account and device, and only on servers with extended profiles.
 */
suspend fun MatrixSession.ensureMudrixUserFlag() {
    val client = client ?: return
    val userId = client.userId ?: return
    val defaults = chat.mudrix.android.MudrixApplication.instance.getSharedPreferences("profile", android.content.Context.MODE_PRIVATE)
    val done = "userFlagSet.$userId"
    if (defaults.getBoolean(done, false)) return
    val current = runCatching { client.profileField(userId, ProfileFields.IS_USER_KEYS.first()) }.getOrNull()
    if ((current as? JsonPrimitive)?.content != "true") {
        if (!runCatching { client.supportsExtendedProfiles() }.getOrDefault(false)) return
        if (runCatching { writeProfileField(ProfileFields.IS_USER_KEYS, JsonPrimitive(true)) }.isFailure) return
    }
    defaults.edit().putBoolean(done, true).apply()
}

suspend fun MatrixSession.profile(userId: String): UserProfile? = runCatching { client?.userProfile(userId) }.getOrNull()

suspend fun MatrixSession.ignore(userId: String) {
    requireClient.ignoreUser(userId)
}

/** Every state event of a type in a room, as (state key, content) */
suspend fun MatrixSession.stateEvents(eventType: String, roomId: String): List<Pair<String, JsonObject>> {
    val pairs = runCatching { client?.stateEventsOfType(roomId, eventType) }.getOrNull() ?: return emptyList()
    return pairs.mapNotNull { pair ->
        if (pair.size != 2) return@mapNotNull null
        val key = (pair[0] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return@mapNotNull null
        val content = pair[1] as? JsonObject ?: return@mapNotNull null
        key to content
    }
}

suspend fun MatrixSession.setStateEvent(eventType: String, key: String, content: JsonElement, roomId: String) {
    requireClient.setStateEvent(roomId, eventType, key, content)
}

/** Whether the user may send a state event of [eventType] in the room, as the core reads the power levels */
suspend fun MatrixSession.canSendState(eventType: String, roomId: String): Boolean =
    runCatching { client?.canSendState(roomId, eventType) }.getOrNull() ?: false

suspend fun MatrixSession.accountDataJSON(eventType: String): JsonObject? =
    runCatching { client?.accountData(eventType) }.getOrNull() as? JsonObject

suspend fun MatrixSession.setAccountDataJSON(eventType: String, content: JsonObject) {
    requireClient.setAccountData(eventType, content)
}
