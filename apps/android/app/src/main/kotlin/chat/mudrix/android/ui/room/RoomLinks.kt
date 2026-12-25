package chat.mudrix.android.ui.room

import android.net.Uri
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.home.Navigator
import chat.mudrix.android.ui.home.RoomPreviewRequest
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.SpaceSummary

object RoomLinks {
    private const val PREFIX = "https://matrix.to/#/"

    /** A room (by ID or alias) a link points at, and the message in it when the link is to one */
    data class Permalink(val id: String, val eventId: String?)

    /** `matrix:` URIs (MSC2312) to a user, room or message, as they appear in plain text */
    val matrixUriPattern = Regex("""matrix:(?://[^/\s]+/)?(?:u|user|r|room|roomid)/[^\s<>"')]*[^\s<>"').,!?;:]""", RegexOption.IGNORE_CASE)
    private val matrixUriParts = Regex("""^matrix:(?://[^/]*/)?([a-z]+)/([^/?#]+)(?:/(?:e|event)/([^/?#]+))?/?(?:\?([^#]*))?$""", RegexOption.IGNORE_CASE)
    private val matrixUriSigils = mapOf("u" to "@", "user" to "@", "r" to "#", "room" to "#", "roomid" to "!")

    /** The matrix.to link for a `matrix:` URI, with its `via` servers; null for anything else */
    fun matrixTo(uri: String): String? {
        val match = matrixUriParts.matchEntire(uri.trim()) ?: return null
        val sigil = matrixUriSigils[match.groupValues[1].lowercase()] ?: return null
        val id = sigil + Uri.decode(match.groupValues[2]).trimStart('@', '#', '!')
        val event = match.groupValues[3].takeIf { it.isNotEmpty() }?.let { "/\$" + Uri.decode(it).trimStart('$') } ?: ""
        val via = match.groupValues[4].split('&').filter { it.startsWith("via=") && it.length > 4 }
        return PREFIX + id + event + if (via.isEmpty()) "" else "?" + via.joinToString("&")
    }

    fun permalink(link: String): Permalink? {
        val url = matrixTo(link) ?: link
        if (!url.startsWith(PREFIX)) return null
        val path = url.removePrefix(PREFIX).substringBefore('?')
        val parts = path.split('/').map { Uri.decode(it) }
        val id = parts.firstOrNull() ?: return null
        if (id.length < 2 || !(id.startsWith('!') || (id.startsWith('#') && id.contains(':')))) return null
        val second = parts.getOrNull(1)
        if (second.isNullOrEmpty()) return Permalink(id, null)
        return if (second.startsWith('$')) Permalink(id, second) else null
    }

    /** The room or space a link points at, when it isn't a link to a message */
    fun target(url: String): String? = permalink(url)?.takeIf { it.eventId == null }?.id

    /** Whether a link's text is just the link itself, so a pill may replace it */
    fun isBare(url: String, text: String): Boolean =
        text == url || text.startsWith("http") || text.startsWith("matrix.to") || text.startsWith("matrix:")

    /** An ordinary web link: not a matrix.to link to a person, room or message */
    fun isWeb(link: String): Boolean =
        (link.startsWith("https://", ignoreCase = true) || link.startsWith("http://", ignoreCase = true)) &&
            permalink(link) == null && userId(link) == null

    /** The user a matrix.to link or `matrix:` URI points at */
    fun userId(link: String): String? {
        val url = matrixTo(link) ?: link
        if (!url.startsWith(PREFIX)) return null
        val id = Uri.decode(url.removePrefix(PREFIX).substringBefore('?').substringBefore('/'))
        return id.takeIf { it.startsWith('@') && it.contains(':') }
    }

    /**
     * The pill text for a link to a room or a message ("#room", "Message in #room", "Message"), or null when
     * the link keeps its own text (a message link the sender gave words to)
     */
    fun pillLabel(url: String, text: String, name: String?): String? {
        val target = permalink(url) ?: return null
        val bare = isBare(url, text)
        if (target.eventId != null) {
            if (!bare) return null
            if (name != null) return L10n.format("link.messageIn", roomLabel(name))
            return if (target.id.startsWith('#')) L10n.format("link.messageIn", target.id) else L10n.format("link.message")
        }
        if (name != null) return roomLabel(name)
        if (bare) return if (target.id.startsWith('#')) target.id else "#" + shortId(target.id)
        return if (text.startsWith("#") || text.startsWith("!")) text else "#$text"
    }

    /** A link to a message, with the room's and the sender's servers as `via` so others can reach it */
    fun eventLink(roomId: String, eventId: String, sender: String): String {
        val servers = listOf(roomId, sender).mapNotNull { id -> id.substringAfter(':', "").takeIf { it.isNotEmpty() } }.distinct()
        val query = servers.joinToString("&") { "via=$it" }
        return PREFIX + roomId + "/" + eventId + if (query.isEmpty()) "" else "?$query"
    }

    fun viaServers(link: String): List<String> =
        (matrixTo(link) ?: link).substringAfter('?', "").split('&')
            .filter { it.startsWith("via=") && it.length > 4 }
            .map { Uri.decode(it.removePrefix("via=")) }

    /** The name of the room a link points at: a joined room or space, else (for a bare room ID link) asked of the server */
    fun knownName(url: String, text: String, roomList: RoomListModel?): String? {
        val target = permalink(url)?.id ?: return null
        roomList?.joinedRooms?.firstOrNull { it.id == target || it.canonicalAlias == target }?.let { return it.name }
        roomList?.allSpaces?.firstOrNull { it.id == target }?.let { return it.name }
        if (!target.startsWith('!') || !isBare(url, text)) return null
        return roomList?.linkNames?.name(target, viaServers(url))
    }

    private fun shortId(id: String): String {
        val bare = id.drop(1).substringBefore(':')
        return if (bare.length > 8) bare.take(8) + "…" else bare
    }

    private fun roomLabel(name: String): String = if (name.startsWith('#')) name else "#$name"

    fun link(room: RoomSummary): String {
        room.canonicalAlias?.let { return PREFIX + it }
        return PREFIX + room.id + via(room.id)
    }

    fun link(space: SpaceSummary): String = PREFIX + space.id + via(space.id)

    private fun via(id: String): String = id.substringAfter(':', "").takeIf { it.isNotEmpty() }?.let { "?via=$it" } ?: ""

    /**
     * Opens a joined room or space (scrolled to the linked message, if any), or the preview of one the user
     * isn't in. A link to a message in [currentRoomId] just scrolls to it.
     */
    fun open(url: String, roomList: RoomListModel?, navigator: Navigator, currentRoomId: String? = null) {
        val target = permalink(url) ?: return
        val roomId = roomList?.joinedRooms?.firstOrNull { it.id == target.id || it.canonicalAlias == target.id }?.id
            ?: roomList?.allSpaces?.firstOrNull { it.id == target.id }?.id
        if (roomId == null) {
            navigator.preview(RoomPreviewRequest.parse(matrixTo(url) ?: url))
            return
        }
        val isSpace = roomList?.allSpaces?.any { it.id == roomId } == true || roomList?.room(roomId)?.isSpace == true
        when {
            isSpace -> navigator.openSpace(roomId)
            roomId != currentRoomId -> navigator.openRoom(roomId)
        }
        if (!isSpace && target.eventId != null) MessageNotifier.shared.eventToFocus = roomId to target.eventId
    }
}
