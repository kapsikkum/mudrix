package chat.mudrix.android.matrix

import android.content.Context
import chat.mudrix.android.MudrixApplication

/**
 * A choice the user made instead of confirming this device. The choice is UX state only: it
 * suppresses the confirmation prompt or banner and never marks the device verified.
 *
 * Stored per account with the device it was made on, so a new device or another account asks
 * again. Kept in Android's own preferences, not synced to other devices.
 */
enum class ConfirmChoice {
    skipped,
    bannerDismissed;

    /** True only when the stored device is the current, non-blank device */
    fun matchesDevice(storedDevice: String?, deviceId: String): Boolean =
        deviceId.isNotEmpty() && storedDevice == deviceId

    fun read(userId: String, deviceId: String): Boolean = ConfirmChoiceStore.read(this, userId, deviceId)

    fun write(userId: String, deviceId: String) = ConfirmChoiceStore.write(this, userId, deviceId)

    companion object {
        fun forget(userId: String, deviceId: String? = null) = ConfirmChoiceStore.forget(userId, deviceId)
    }
}

/**
 * The per-account confirmation choices. Storage is passed in so the matching, migration and
 * sign-out rules can be tested without Android preferences.
 */
class ConfirmChoiceBook(
    private val readDevice: (String) -> String?,
    private val writeDevice: (String, String) -> Unit,
    private val removeKey: (String) -> Unit,
    private val legacySkip: () -> String?,
    private val clearLegacySkip: () -> Unit,
) {
    fun read(choice: ConfirmChoice, userId: String, deviceId: String): Boolean {
        if (userId.isEmpty() || deviceId.isEmpty()) return false
        val key = key(choice, userId)
        val stored = readDevice(key)
        if (stored != null) return choice.matchesDevice(stored, deviceId)
        if (choice != ConfirmChoice.skipped) return false
        // Older versions kept one skip for every account. Adopt it only for the account on the
        // exact device it names, then consume it so no other account can inherit it.
        val legacy = legacySkip()
        if (!choice.matchesDevice(legacy, deviceId)) return false
        writeDevice(key, deviceId)
        clearLegacySkip()
        return true
    }

    fun readAll(userId: String, deviceId: String): Set<ConfirmChoice> =
        ConfirmChoice.entries.filter { read(it, userId, deviceId) }.toSet()

    fun write(choice: ConfirmChoice, userId: String, deviceId: String) {
        if (userId.isEmpty() || deviceId.isEmpty()) return
        writeDevice(key(choice, userId), deviceId)
        if (choice == ConfirmChoice.skipped && legacySkip() == deviceId) clearLegacySkip()
    }

    /** Removes the account's choices; the old unkeyed skip too when it names the signing-out device */
    fun forget(userId: String, deviceId: String? = null) {
        if (userId.isEmpty()) return
        ConfirmChoice.entries.forEach { removeKey(key(it, userId)) }
        if (!deviceId.isNullOrEmpty() && legacySkip() == deviceId) clearLegacySkip()
    }

    companion object {
        fun key(choice: ConfirmChoice, userId: String) = "${choice.name}::$userId"
    }
}

/** The app's store of [ConfirmChoice]s: a small preferences file keyed by choice and account. */
object ConfirmChoiceStore {
    private const val PREFS = "confirm_choice"

    private val defaults by lazy {
        MudrixApplication.instance.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    private fun book() = ConfirmChoiceBook(
        readDevice = { defaults.getString(it, null) },
        writeDevice = { key, device -> defaults.edit().putString(key, device).apply() },
        removeKey = { defaults.edit().remove(it).apply() },
        legacySkip = { MudrixApplication.instance.prefs.legacyVerifySkippedDevice },
        clearLegacySkip = { MudrixApplication.instance.prefs.clearLegacyVerifySkippedDevice() },
    )

    fun read(choice: ConfirmChoice, userId: String, deviceId: String): Boolean =
        book().read(choice, userId, deviceId)

    fun readAll(userId: String, deviceId: String): Set<ConfirmChoice> =
        book().readAll(userId, deviceId)

    fun write(choice: ConfirmChoice, userId: String, deviceId: String) =
        book().write(choice, userId, deviceId)

    fun forget(userId: String, deviceId: String? = null) =
        book().forget(userId, deviceId)
}
