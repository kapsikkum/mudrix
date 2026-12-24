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
import chat.mudrix.core.LoadState
import chat.mudrix.core.Subscription
import chat.mudrix.core.MudrixClient

/**
 * Settings in Matrix account data, compatible with the web app (`client/settingsSync.ts`): one
 * nested event `{ theme, customThemes, messageLayout, language, preferences: { ... } }`, plus one
 * per form factor for the settings that suit a screen more than a person ([FORM_FACTOR_PREFERENCES]).
 * Only non-secret appearance and behaviour choices belong here; the homeserver admin can read it.
 * See docs/ACCOUNT-DATA-SYNC.md.
 */
object SettingsSync {
    /** The current event */
    val SETTINGS_TYPE = Namespace.mudrixKey("settings")

    /** Where earlier Mudrix versions kept the settings; every save also writes it, and it is read first */
    val PREVIOUS_SETTINGS_TYPE = Namespace.legacyMudrixKey("settings")

    /** Every name a save writes */
    val WRITE_TYPES = listOf(SETTINGS_TYPE, PREVIOUS_SETTINGS_TYPE)

    /** The upstream base's flat settings, a fallback that is never written */
    val UPSTREAM_SETTINGS_TYPE = Namespace.upstreamKey("settings")

    /** The upstream base's older web app event */
    const val UPSTREAM_LEGACY_SETTINGS_TYPE = "io.gitlab.wizardchat.settings"

    /** Every account-wide settings event, best source first */
    val ACCOUNT_READ_TYPES = listOf(PREVIOUS_SETTINGS_TYPE, SETTINGS_TYPE, UPSTREAM_SETTINGS_TYPE, UPSTREAM_LEGACY_SETTINGS_TYPE)

    /** The settings shared by phones and tablets only (the web and desktop apps have `.desktop`) */
    val FORM_FACTOR_TYPE = Namespace.mudrixKey("settings.mobile")

    /** The upstream base's event for them, read only until the account has Mudrix settings */
    val UPSTREAM_FORM_FACTOR_TYPE = Namespace.upstreamKey("settings.mobile")

    /** Every settings event this device follows */
    val READ_TYPES = ACCOUNT_READ_TYPES + listOf(FORM_FACTOR_TYPE, UPSTREAM_FORM_FACTOR_TYPE)

    /** Preferences kept per form factor, the same keys as the web's `FORM_FACTOR_PREFERENCES` */
    val FORM_FACTOR_PREFERENCES = setOf(
        "groupImages", "chatDensity", "chatFontSize", "alignOwnRight", "uiDensity", "showLastMessage", "themedAppIcon",
    )

    /** The first account-wide settings event the account has, in the order of [ACCOUNT_READ_TYPES] */
    fun pick(contents: Map<String, JsonElement?>): JsonObject? =
        ACCOUNT_READ_TYPES.firstNotNullOfOrNull { contents[it] as? JsonObject }

    /** This form factor's event: Mudrix's, or the upstream base's while the account has no Mudrix settings yet */
    fun pickFormFactor(contents: Map<String, JsonElement?>): JsonObject? =
        contents[FORM_FACTOR_TYPE] as? JsonObject
            ?: (contents[UPSTREAM_FORM_FACTOR_TYPE] as? JsonObject)?.takeUnless { hasMudrixSettings(contents) }

    /** [settings] without the form factor preferences, and those preferences on their own */
    fun splitFormFactor(settings: JsonObject): Pair<JsonObject, JsonObject> {
        val prefs = settings["preferences"] as? JsonObject ?: return settings to JsonObject(emptyMap())
        val (own, shared) = prefs.entries.partition { it.key in FORM_FACTOR_PREFERENCES }
        val account = JsonObject(LinkedHashMap(settings).apply { put("preferences", JsonObject(shared.associate { it.key to it.value })) })
        return account to JsonObject(own.associate { it.key to it.value })
    }

    /**
     * The account-wide settings with this form factor's preferences on top. One not saved for this
     * form factor yet keeps following the account-wide copy (where earlier versions saved it), and
     * the first save copies it over.
     */
    fun combineFormFactor(account: JsonObject, formFactor: JsonObject?): JsonObject {
        val own = (formFactor?.get("preferences") as? JsonObject)?.filterKeys { it in FORM_FACTOR_PREFERENCES }.orEmpty()
        if (own.isEmpty()) return account
        val prefs = LinkedHashMap((account["preferences"] as? JsonObject).orEmpty()).apply { putAll(own) }
        return JsonObject(LinkedHashMap(account).apply { put("preferences", JsonObject(prefs)) })
    }

    /** Whether the account has saved Mudrix settings yet (as opposed to only the upstream base's) */
    fun hasMudrixSettings(contents: Map<String, JsonElement?>): Boolean =
        WRITE_TYPES.any { contents[it] is JsonObject }

    /** The same text for equal values, whatever the key order */
    fun stable(value: JsonElement?): String = when (value) {
        null, JsonNull -> "null"
        is JsonObject -> value.entries.sortedBy { it.key }.joinToString(",", "{", "}") { (k, v) -> "${JsonPrimitive(k)}:${stable(v)}" }
        is JsonArray -> value.joinToString(",", "[", "]") { stable(it) }
        else -> value.toString()
    }

    /**
     * The settings in [after] that differ from [before]. Only these are applied when the account's
     * settings change, so a choice made here that is not saved yet is not undone by them.
     */
    fun changed(before: JsonObject, after: JsonObject): JsonObject {
        fun differing(new: JsonObject, old: JsonObject?) = new.filter { (key, value) -> stable(value) != stable(old?.get(key)) }
        val out = LinkedHashMap(differing(after, before))
        (after["preferences"] as? JsonObject)?.let { prefs ->
            out["preferences"] = JsonObject(differing(prefs, before["preferences"] as? JsonObject))
        }
        return JsonObject(out)
    }

    /**
     * What to write to the settings event [type]: the content already stored there with only the
     * keys that differ from [current] replaced. Keys this version does not know (written by the
     * web app or a newer version) are kept. With no saved Mudrix settings yet ([writeAll]),
     * everything is written.
     */
    fun mergeForWrite(
        contents: Map<String, JsonElement?>,
        type: String,
        next: JsonObject,
        current: JsonObject,
        writeAll: Boolean,
    ): JsonObject {
        // A name nothing has been saved under yet starts from the other one, so it is not left partial
        val stored = (listOf(type) + WRITE_TYPES).firstNotNullOfOrNull { contents[it] as? JsonObject }
        val base = LinkedHashMap<String, JsonElement>(stored.orEmpty())
        fun changed(a: JsonElement?, b: JsonElement?) = writeAll || stable(a) != stable(b)

        for ((key, value) in next) {
            if (key == "preferences") continue
            if (changed(value, current[key])) base[key] = value
        }
        val nextPrefs = next["preferences"] as? JsonObject
        if (nextPrefs != null) {
            val currentPrefs = current["preferences"] as? JsonObject
            val prefs = LinkedHashMap<String, JsonElement>((base["preferences"] as? JsonObject).orEmpty())
            for ((key, value) in nextPrefs) {
                if (changed(value, currentPrefs?.get(key))) prefs[key] = value
            }
            base["preferences"] = JsonObject(prefs)
        }
        return JsonObject(base)
    }

    /** What to write to this form factor's event; with nothing stored yet ([writeAll]) every one of its preferences */
    fun mergeFormFactorForWrite(stored: JsonObject?, next: JsonObject, current: JsonObject, writeAll: Boolean): JsonObject {
        val base = LinkedHashMap<String, JsonElement>(stored.orEmpty())
        val prefs = LinkedHashMap<String, JsonElement>((base["preferences"] as? JsonObject).orEmpty())
        for ((key, value) in next) {
            if (key in FORM_FACTOR_PREFERENCES && (writeAll || stable(value) != stable(current[key]))) prefs[key] = value
        }
        base["preferences"] = JsonObject(prefs)
        return JsonObject(base)
    }

    /**
     * The writes that bring the account in line with [next], this device's settings ([current] is
     * the account's, as [SettingsSyncer] reads them): the account-wide events under both names when
     * an account-wide setting changed, and this form factor's event when one of its settings changed.
     * The first save writes everything, and so does the first one for this form factor.
     */
    fun planWrites(contents: Map<String, JsonElement?>, next: JsonObject, current: JsonObject): List<Pair<String, JsonObject>> {
        // Until the first save there is no Mudrix event, only (maybe) the upstream base's copy to carry over
        val hasSaved = hasMudrixSettings(contents)
        val (nextAccount, nextOwn) = splitFormFactor(next)
        val (currentAccount, currentOwn) = splitFormFactor(current)
        val writes = ArrayList<Pair<String, JsonObject>>()
        if (!hasSaved || stable(nextAccount) != stable(currentAccount)) {
            // Under the current name and the one earlier versions read, so devices not updated yet keep following
            WRITE_TYPES.mapTo(writes) { type -> type to mergeForWrite(contents, type, nextAccount, currentAccount, !hasSaved) }
        }
        val stored = contents[FORM_FACTOR_TYPE] as? JsonObject
        if (stored == null || stable(nextOwn) != stable(currentOwn)) {
            writes += FORM_FACTOR_TYPE to mergeFormFactorForWrite(stored, nextOwn, currentOwn, writeAll = stored == null)
        }
        return writes
    }
}

/**
 * Remembers what this device saved until the server sends it back. Without it, the answer to an
 * earlier save would undo a choice made since.
 */
class OwnSaves {
    private val pending = HashMap<String, List<String>>()

    fun add(type: String, content: JsonElement) {
        pending[type] = pending[type].orEmpty() + SettingsSync.stable(content)
    }

    /** The save did not reach the server */
    fun remove(type: String, content: JsonElement) {
        pending[type] = pending[type].orEmpty() - SettingsSync.stable(content)
    }

    /** Whether [content], just received, is one of our saves with a newer one still on its way */
    fun isOutdated(type: String, content: JsonElement?): Boolean {
        val saves = pending[type].orEmpty()
        val index = saves.indexOf(SettingsSync.stable(content))
        if (index < 0) return false
        val newer = saves.drop(index + 1)
        pending[type] = newer
        return newer.isNotEmpty()
    }
}

/**
 * Keeps [prefs] and the account's settings in step: applies what the account has (live), and
 * writes local changes after a short pause.
 */
class SettingsSyncer(
    private val client: MudrixClient,
    private val prefs: AppPreferences,
    private val scope: CoroutineScope,
) {
    private val contents = HashMap<String, JsonElement?>()
    private val ownSaves = OwnSaves()
    private var subscriptions: List<Subscription> = emptyList()
    private var pushJob: Job? = null

    /** Whether the account's data has loaded; nothing is written before, or an empty account would be taken for a new one */
    private var ready = false

    fun start() {
        subscriptions = SettingsSync.READ_TYPES.map { type ->
            client.watchAccountData(type) { content ->
                scope.launch {
                    if (ownSaves.isOutdated(type, content)) return@launch
                    val before = accountSettings()
                    contents[type] = content
                    applyRemote(before)
                    if (ready) schedulePush()
                }
            }
        } + client.watchLoadState { state ->
            if (state != LoadState.loading) scope.launch { becomeReady() }
        }
        prefs.onSyncedSettingsChange = { if (ready) schedulePush() }
    }

    private suspend fun becomeReady() {
        if (ready) return
        val before = accountSettings()
        for (type in SettingsSync.READ_TYPES) {
            if (type !in contents) contents[type] = runCatching { client.cachedAccountData(type) }.getOrNull()
        }
        ready = true
        applyRemote(before)
        schedulePush()
    }

    fun stop() {
        prefs.onSyncedSettingsChange = null
        pushJob?.cancel()
        subscriptions.forEach { it.cancel() }
        subscriptions = emptyList()
    }

    /** The account's settings for this device as far as they are known here, this form factor's included */
    private fun accountSettings() = SettingsSync.combineFormFactor(
        SettingsSync.pick(contents)?.let(prefs::sanitizeSettings) ?: JsonObject(emptyMap()),
        SettingsSync.pickFormFactor(contents)?.let(prefs::sanitizeSettings),
    )

    private fun applyRemote(before: JsonObject) =
        prefs.applySettings(SettingsSync.changed(before, accountSettings()))

    private fun schedulePush() {
        pushJob?.cancel()
        pushJob = scope.launch {
            delay(PUSH_DELAY_MS)
            push()
        }
    }

    private suspend fun push() {
        val writes = SettingsSync.planWrites(contents, prefs.settingsSnapshot(), accountSettings())
        if (writes.isEmpty()) return
        // Counts as stored right away: the copies come back one after the other, and the first one
        // alone would look like the account still had the old settings
        val stored = HashMap(contents)
        for ((type, content) in writes) {
            contents[type] = content
            ownSaves.add(type, content)
        }
        for ((type, content) in writes) {
            if (runCatching { client.setAccountData(type, content) }.isFailure) {
                // The next change tries again
                ownSaves.remove(type, content)
                if (contents[type] == content) contents[type] = stored[type]
            }
        }
    }

    private companion object {
        const val PUSH_DELAY_MS = 500L
    }
}
