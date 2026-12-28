package chat.mudrix.android.ui.composer

import android.os.Handler
import android.os.Looper
import java.io.File
import java.security.MessageDigest
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.SessionStore
import chat.mudrix.core.CoreJson

/**
 * The composer's drafts, one encrypted file per account in the no-backup area, like iOS's
 * `DraftStore`: another account on the device never sees them, and signing out (or switching
 * away) drops them. Drafts from before this store lived in the shared `composer` preferences
 * under `draft.<room>` keys, readable by every account; they are never migrated (nobody knows
 * whose they were), only removed.
 */
object DraftStore {
    private val serializer = MapSerializer(String.serializer(), String.serializer())

    private val cache = HashMap<String, MutableMap<String, String>>()
    private val dirty = HashSet<String>()
    // Lazy so the pure helpers (scope, key) stay usable off the Android runtime, in unit tests
    private val handler by lazy { Handler(Looper.getMainLooper()) }
    private val flushAll = Runnable { flush() }

    /** A stable, file-name-safe name for an account, shared with iOS's `AccountScope` */
    fun scope(userId: String): String =
        "user-" + MessageDigest.getInstance("SHA-256").digest(userId.encodeToByteArray())
            .joinToString("") { "%02x".format(it) }

    fun key(roomId: String, threadRoot: String? = null): String =
        threadRoot?.let { "draft.$roomId.$it" } ?: "draft.$roomId"

    /** The legacy global-preference draft keys in [keys]; none of them is kept for any account */
    internal fun legacyKeys(keys: Set<String>): List<String> = keys.filter { it.startsWith("draft.") }

    @Synchronized
    fun get(userId: String?, key: String): String? {
        if (userId.isNullOrEmpty()) return null
        val saved = drafts(userId)[key]?.takeIf { it.isNotEmpty() }
        if (saved != null) return saved
        // A pre-store draft: readable by every account, so it goes without being shown
        composerDefaults.edit().remove(key).apply()
        return null
    }

    /** Empty text forgets the draft at once; anything else reaches the disk after a short pause */
    @Synchronized
    fun set(userId: String?, key: String, text: String) {
        if (userId.isNullOrEmpty()) return
        val scope = scope(userId)
        val stored = drafts(userId)
        if (text.isEmpty()) {
            if (stored.remove(key) == null) return
            dirty += scope
            flush()
            return
        }
        if (stored[key] == text) return
        stored[key] = text
        dirty += scope
        handler.removeCallbacks(flushAll)
        handler.postDelayed(flushAll, WRITE_DELAY_MS)
    }

    /** Writes what is waiting now (leaving the room, or the account going away) */
    @Synchronized
    fun flush() {
        handler.removeCallbacks(flushAll)
        for (scope in dirty.toList()) write(scope)
    }

    /** Drops an account's drafts and any legacy global ones, when it signs out or is switched away from */
    @Synchronized
    fun clearAccount(userId: String) {
        val scope = scope(userId)
        handler.removeCallbacks(flushAll)
        dirty -= scope
        cache -= scope
        file(scope).delete()
        val legacy = legacyKeys(composerDefaults.all.keys)
        if (legacy.isNotEmpty()) {
            val editor = composerDefaults.edit()
            legacy.forEach { editor.remove(it) }
            editor.apply()
        }
    }

    private fun drafts(userId: String): MutableMap<String, String> {
        val scope = scope(userId)
        cache[scope]?.let { return it }
        val stored = runCatching {
            val bytes = file(scope).takeIf { it.exists() }?.readBytes() ?: return@runCatching mutableMapOf()
            val json = SessionStore.decipher(bytes)?.decodeToString() ?: return@runCatching mutableMapOf()
            CoreJson.decodeFromString(serializer, json).toMutableMap()
        }.getOrDefault(mutableMapOf())
        cache[scope] = stored
        return stored
    }

    private fun write(scope: String) {
        val stored = cache[scope] ?: run { dirty -= scope; return }
        runCatching {
            val target = file(scope)
            target.parentFile?.mkdirs()
            val tmp = File(target.path + ".tmp")
            tmp.writeBytes(SessionStore.encipher(CoreJson.encodeToString(serializer, stored).encodeToByteArray()))
            if (!tmp.renameTo(target)) tmp.delete()
            dirty -= scope
        }
        // Left dirty on failure; the next keystroke or flush tries again
    }

    private fun file(scope: String): File =
        File(File(MudrixApplication.instance.noBackupFilesDir, "drafts"), "$scope.bin")

    private const val WRITE_DELAY_MS = 400L
}
