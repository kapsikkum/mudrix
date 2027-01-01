package chat.mudrix.android.matrix

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import chat.mudrix.core.MediaPreviewConfig
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.Subscription
import chat.mudrix.core.SyncedSettings

/**
 * Comparing settings of the shape `{ theme, customThemes, messageLayout, language, preferences: { ... } }`.
 * The core owns the account data events and the merging; see docs/ACCOUNT-DATA-SYNC.md.
 */
object SettingsSync {
    /** The same text for equal values, whatever the key order */
    fun stable(value: JsonElement?): String = when (value) {
        null, JsonNull -> "null"
        is JsonObject -> value.entries.sortedBy { it.key }.joinToString(",", "{", "}") { (k, v) -> "${JsonPrimitive(k)}:${stable(v)}" }
        is JsonArray -> value.joinToString(",", "[", "]") { stable(it) }
        else -> value.toString()
    }

    /**
     * The settings in [after] that differ from [before], preferences one by one. Only these are
     * applied when the account's settings change, so a choice made here that is not saved yet is not
     * undone, and only these are saved, so another device's newer value for the rest is kept.
     */
    fun changed(before: JsonObject, after: JsonObject): JsonObject {
        fun differing(new: JsonObject, old: JsonObject?) = new.filter { (key, value) -> stable(value) != stable(old?.get(key)) }
        val out = LinkedHashMap(differing(after, before))
        out.remove("preferences")
        val prefs = (after["preferences"] as? JsonObject)?.let { differing(it, before["preferences"] as? JsonObject) }.orEmpty()
        if (prefs.isNotEmpty()) out["preferences"] = JsonObject(prefs)
        return JsonObject(out)
    }

    /** [settings] with [changes] (from [changed]) in it */
    fun withChanges(settings: JsonObject, changes: JsonObject): JsonObject {
        val prefs = (settings["preferences"] as? JsonObject).orEmpty() + (changes["preferences"] as? JsonObject).orEmpty()
        return JsonObject(settings + changes + ("preferences" to JsonObject(prefs)))
    }
}

/**
 * Keeps [prefs] in step with what the core has for this device: the account's settings, or the
 * device's own while the sync is turned off. Local changes are saved after a short pause.
 */
class SettingsSyncer(
    private val client: MudrixClient,
    private val prefs: AppPreferences,
    private val scope: CoroutineScope,
) {
    /** The settings as saved, with the ones on their way; null until they are known */
    private var saved: JsonObject? = null

    /** Nothing is saved for this account yet, so the first save sends every setting */
    private var isNew = false
    private var syncedLoaded = false
    private var mediaPreviewMigrated = false
    private var latestMediaPreview: MediaPreviewConfig? = null
    private var subscription: Subscription? = null
    private var mediaPreviewSubscription: Subscription? = null
    private var pushJob: Job? = null

    fun start() {
        subscription = client.watchSyncedSettings { settings -> scope.launch { received(settings) } }
        mediaPreviewSubscription = client.watchMediaPreviewConfig { config -> scope.launch { mediaPreviewReceived(config) } }
        prefs.onSyncedSettingsChange = { schedulePush() }
    }

    fun stop() {
        prefs.onSyncedSettingsChange = null
        pushJob?.cancel()
        subscription?.cancel()
        subscription = null
        mediaPreviewSubscription?.cancel()
        mediaPreviewSubscription = null
    }

    private fun received(update: SyncedSettings) {
        val before = saved ?: JsonObject(emptyMap())
        val now = prefs.sanitizeSettings(update.settings as? JsonObject ?: JsonObject(emptyMap()))
        saved = now
        isNew = !update.saved
        syncedLoaded = true
        prefs.applySettings(SettingsSync.changed(before, now))
        maybeMigrateMediaPreview()
        schedulePush()
    }

    private fun mediaPreviewReceived(config: MediaPreviewConfig) {
        latestMediaPreview = config
        val patch = buildJsonObject {
            put(
                "preferences",
                buildJsonObject {
                    config.mediaPreviews?.takeIf { it in MEDIA_VISIBILITY_VALUES }?.let { put("mediaVisibility", it) }
                    config.inviteAvatars?.let { put("inviteAvatars", it) }
                },
            )
        }
        if ((patch["preferences"] as? JsonObject)?.isNotEmpty() == true) {
            prefs.applySettings(patch)
        }
        maybeMigrateMediaPreview()
    }

    private fun maybeMigrateMediaPreview() {
        if (mediaPreviewMigrated || !syncedLoaded) return
        val config = latestMediaPreview ?: return
        mediaPreviewMigrated = true
        if (config.mediaPreviews != null || config.inviteAvatars != null) return
        val savedPrefs = saved?.get("preferences") as? JsonObject
        val visibility = (savedPrefs?.get("mediaVisibility") as? JsonPrimitive)
            ?.takeIf { it.isString && it.content in MEDIA_VISIBILITY_VALUES }
            ?.content ?: prefs.mediaVisibility.name
        val showInviteAvatars = (savedPrefs?.get("inviteAvatars") as? JsonPrimitive)
            ?.takeIf { !it.isString }?.content?.toBooleanStrictOrNull() ?: prefs.inviteAvatars
        scope.launch {
            if (runCatching { client.settingsSyncEnabled() }.getOrDefault(false)) {
                runCatching { client.setMediaPreviewConfig(visibility, showInviteAvatars) }
            }
        }
    }

    private fun schedulePush() {
        if (saved == null) return
        pushJob?.cancel()
        pushJob = scope.launch {
            delay(PUSH_DELAY_MS)
            // Not part of the job: a change made meanwhile must not cancel a save halfway
            scope.launch { push() }
        }
    }

    private suspend fun push() {
        val before = saved ?: return
        val wasNew = isNew
        val changes = SettingsSync.changed(if (wasNew) JsonObject(emptyMap()) else before, prefs.settingsSnapshot())
        if (changes.isEmpty()) return
        val now = SettingsSync.withChanges(before, changes)
        saved = now
        isNew = false
        if (runCatching { client.updateSyncedSettings(changes) }.isFailure && saved === now) {
            // The next change tries again
            saved = before
            isNew = wasNew
        }
    }

    private companion object {
        const val PUSH_DELAY_MS = 500L
        val MEDIA_VISIBILITY_VALUES = setOf("always", "private", "never")
    }
}
