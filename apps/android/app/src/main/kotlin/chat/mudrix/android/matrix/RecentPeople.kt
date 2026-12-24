package chat.mudrix.android.matrix

import android.content.Context
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import chat.mudrix.android.MudrixApplication
import chat.mudrix.core.UserResult

/**
 * People this account recently started a DM with or invited, kept on this device only and per account, for the
 * "Recent" section of the user picker. The account's direct chats, newest first, fill in after them.
 */
object RecentPeople {
    const val LIMIT = 20
    private val serializer = ListSerializer(UserResult.serializer())
    private val prefs by lazy { MudrixApplication.instance.getSharedPreferences("recent_people", Context.MODE_PRIVATE) }

    private fun key(session: MatrixSession) = session.userId?.let { "${Namespace.mudrixKey("recent_people")}.$it" }

    private fun stored(session: MatrixSession): List<UserResult> {
        val key = key(session) ?: return emptyList()
        return prefs.getString(key, null)?.let { runCatching { Json.decodeFromString(serializer, it) }.getOrNull() } ?: emptyList()
    }

    /** Puts [users] first, most recent first, keeping at most [LIMIT] */
    fun record(session: MatrixSession, users: List<UserResult>) {
        val key = key(session) ?: return
        if (users.isEmpty()) return
        val ids = users.map { it.userId }.toSet()
        val list = (users + stored(session).filter { it.userId !in ids }).take(LIMIT)
        prefs.edit().putString(key, Json.encodeToString(serializer, list)).apply()
    }

    /** The recorded people, then the other people of direct chats by latest activity, each once */
    fun suggestions(session: MatrixSession): List<UserResult> {
        val dms = (session.roomList?.joinedRooms ?: emptyList())
            .filter { it.isDirect && it.dmUserId != null }
            .sortedByDescending { it.lastActivity ?: 0L }
            .map { UserResult(it.dmUserId!!, it.dmUserName ?: it.name, it.dmUserAvatar ?: it.avatarUrl) }
        return (stored(session) + dms).distinctBy { it.userId }
    }
}
