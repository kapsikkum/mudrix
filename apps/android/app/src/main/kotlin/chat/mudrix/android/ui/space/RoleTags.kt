package chat.mudrix.android.ui.space

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.TextUnit
import kotlinx.coroutines.channels.Channel
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.LocalSession
import chat.mudrix.android.ui.L10n
import chat.mudrix.core.DefaultRole
import chat.mudrix.core.MemberRole
import chat.mudrix.core.MudrixClient
import chat.mudrix.core.RoleIcon
import chat.mudrix.core.RoleTag
import chat.mudrix.core.RoomRoles as RoleTags

/*
 * Role tags: names, colours and icons for power levels, kept in a room's `in.cinny.room.power_level_tags` state (the
 * format Cinny and Sable use). They are cosmetic. A room without the event keeps the usual Admin, Moderator and Member
 * labels and no colours; a Modern space's role colours come before a tag's colour.
 */

/** State events that change a room's role tags or who holds them */
val ROLE_TAG_EVENTS = setOf("m.room.power_levels", "in.cinny.room.power_level_tags")

/** Someone's role: their own power level's, or the room's default for people not listed */
fun RoleTags.roleOf(userId: String): MemberRole = users.firstOrNull { it.userId == userId }?.role ?: defaultRole

/** The role tags when the room has some of its own, null when it shows the usual labels */
val RoleTags?.named: RoleTags? get() = this?.takeIf { it.hasEvent }

private fun defaultRoleKey(role: DefaultRole) = "room.members.${role.name}"

fun tagName(name: String?, defaultRole: DefaultRole?): String? =
    name?.takeIf { it.isNotBlank() } ?: defaultRole?.let { L10n.format(defaultRoleKey(it)) }

/** A member's role as text: the tag's name, with the level when it is between two tags */
fun roleLabel(role: MemberRole): String {
    val base = tagName(role.name, role.defaultRole) ?: return L10n.format("room.members.levelFallback", "${role.level ?: "∞"}")
    val level = role.level
    return if (role.exact || level == null) base else L10n.format("room.members.roleAtLevel", base, "$level")
}

fun tagLabel(tag: RoleTag): String = tagName(tag.name, tag.defaultRole) ?: L10n.format("room.members.levelFallback", "${tag.level ?: "∞"}")

/** The name a power level gets from the room's tags (`Long.MAX_VALUE` for its creators) */
fun RoleTags.levelName(level: Long): String? {
    val leveled = tags.filter { it.level != null }
    if (leveled.isEmpty()) return null
    if (level == Long.MAX_VALUE) tags.firstOrNull { it.level == null }?.let { return tagLabel(it) }
    leveled.firstOrNull { it.level == level }?.let { return tagLabel(it) }
    val lower = leveled.filter { it.level!! < level }.maxByOrNull { it.level!! }
    return lower?.let { L10n.format("room.members.roleAtLevel", tagLabel(it), "$level") }
        ?: L10n.format("room.members.levelFallback", "$level")
}

/** Loads a room's role tags and loads them again whenever they or the power levels change */
suspend fun watchRoleTags(client: MudrixClient, roomId: String, onTags: (RoleTags) -> Unit) {
    val changes = Channel<Unit>(Channel.CONFLATED)
    val subscription = client.watchStateChanges { if (it.roomId == roomId && it.eventType in ROLE_TAG_EVENTS) changes.trySend(Unit) }
    try {
        runCatching { client.roomRoles(roomId) }.getOrNull()?.let(onTags)
        for (change in changes) runCatching { client.roomRoles(roomId) }.getOrNull()?.let(onTags)
    } finally {
        subscription.cancel()
    }
}

/** A room's role tags, kept current */
@Composable
fun rememberRoleTags(roomId: String?): RoleTags? {
    val client = LocalSession.current.client
    var tags by remember(roomId) { mutableStateOf<RoleTags?>(null) }
    LaunchedEffect(roomId, client) {
        if (roomId == null || client == null) return@LaunchedEffect
        watchRoleTags(client, roomId) { tags = it }
    }
    return tags
}

/** A role tag's icon: an emoji, or an image that is left out when it can't be loaded */
@Composable
fun RoleIconView(icon: RoleIcon, fontSize: TextUnit, modifier: Modifier = Modifier) {
    if (!icon.isImage) {
        Text(icon.key, modifier, style = TextStyle(fontSize = fontSize), maxLines = 1)
        return
    }
    val size = with(LocalDensity.current) { (fontSize * 1.2f).toDp() }
    val media = LocalMedia.current
    var image by remember(icon.key) { mutableStateOf(media?.cachedThumbnail(icon.key)) }
    var failed by remember(icon.key) { mutableStateOf(false) }
    LaunchedEffect(icon.key, media) {
        if (image != null) return@LaunchedEffect
        image = media?.thumbnail(icon.key, 96)
        failed = image == null
    }
    if (failed) return
    Box(modifier.size(size)) {
        image?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit) }
    }
}
