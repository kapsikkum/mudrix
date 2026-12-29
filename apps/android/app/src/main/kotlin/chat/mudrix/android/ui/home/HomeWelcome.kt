package chat.mudrix.android.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.settings.CosmeticsSettings
import chat.mudrix.android.ui.settings.ProfileSettings
import chat.mudrix.android.ui.settings.SessionsSheet
import chat.mudrix.android.ui.settings.WhatsNew
import chat.mudrix.android.ui.settings.WhatsNewSheet
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.delay
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.FriendActivities
import chat.mudrix.android.matrix.FriendCandidate
import chat.mudrix.android.matrix.ProfileActivity
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.matrix.mentionCount
import chat.mudrix.android.matrix.unreadCount
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.MentionBadge
import chat.mudrix.android.ui.UnreadDot
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.trPlural
import chat.mudrix.core.RoomSummary
import chat.mudrix.tokens.WZ

/** How many of the latest rooms "Jump back in" lists */
private const val RECENT_ROOMS = 3

/** How often the friends panel looks for a new activity, like the web's `REFRESH_MS` */
private const val FRIEND_REFRESH_MS = 2 * 60_000L

/** The rooms to jump back into: joined, not spaces, newest activity first */
internal fun recentRooms(rooms: List<RoomSummary>): List<RoomSummary> =
    rooms.filter { !it.isSpace && it.lastActivity != null }.sortedByDescending { it.lastActivity }.take(RECENT_ROOMS)

/** How many release-note bullets the What's new tile shows */
private const val NOTES_SHOWN = 4

/** The first bullets of the newest section of release notes as plain text (links, code and emphasis stripped) */
internal fun noteHighlights(markdown: String, limit: Int = NOTES_SHOWN): List<String> {
    val notes = mutableListOf<String>()
    var sections = 0
    for (line in markdown.lineSequence()) {
        // Only the first section (what is new); the next one lists fixes
        if (Regex("""^##\s""").containsMatchIn(line)) sections++
        if (sections > 1) break
        val bullet = Regex("""^\s*[-*]\s+(.+)$""").find(line) ?: continue
        notes += bullet.groupValues[1]
            .replace(Regex("""\[([^\]]+)]\([^)]*\)"""), "$1")
            .replace(Regex("""[`*_]"""), "")
            .trim()
        if (notes.size >= limit) break
    }
    return notes
}

/** The top of the Home list: what needs catching up on and the latest rooms */
@Composable
fun HomeWelcome(
    roomList: RoomListModel,
    onOpenInbox: (() -> Unit)?,
) {
    val session = LocalSession.current
    val navigator = LocalNavigator.current
    val invites = roomList.invites
    val mentions = roomList.mentionRooms
    val recent = recentRooms(roomList.joinedRooms)
    // The friends panel: direct chats in list order, one per person, checked for a live activity
    val friends = remember(roomList.joinedRooms) {
        FriendActivities.candidates(
            roomList.joinedRooms.filter { it.isDirect }.mapNotNull { room ->
                room.dmUserId?.let { userId ->
                    FriendCandidate(userId, room.id, room.dmUserName ?: room.displayName, room.dmUserAvatar)
                }
            },
        )
    }
    var friendActivities by remember { mutableStateOf(mapOf<String, List<ProfileActivity>>()) }
    LaunchedEffect(friends, session.client) {
        val client = session.client ?: return@LaunchedEffect
        while (true) {
            val found = HashMap<String, List<ProfileActivity>>()
            for (friend in friends) {
                val fields = runCatching { client.profileFields(friend.userId) }.getOrNull() ?: continue
                val live = ProfileFields.live(ProfileFields.parse(fields).activities)
                if (live.isNotEmpty()) found[friend.userId] = live
            }
            friendActivities = found
            delay(FRIEND_REFRESH_MS)
        }
    }
    val friendRows = remember(friends, friendActivities) { FriendActivities.feed(friends, friendActivities).take(FriendActivities.SHOWN) }
    var sheet by remember { mutableStateOf<SetupSheet?>(null) }
    when (sheet) {
        SetupSheet.sessions -> SessionsSheet { sheet = null }
        SetupSheet.account -> WizardSheet({ sheet = null }) {
            var cosmetics by remember { mutableStateOf(false) }
            Box(Modifier.fillMaxWidth().fillMaxHeight(0.92f)) {
                if (cosmetics) CosmeticsSettings { cosmetics = false } else ProfileSettings({ sheet = null }) { cosmetics = true }
            }
        }
        null -> Unit
    }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        // Finish setting up: a profile picture, and a session that is not verified yet (nothing shows while it is still loading)
        val needsPicture = session.avatarUrl == null
        val needsVerification = session.encryption?.let { !it.deviceVerified } == true
        if (needsPicture || needsVerification) {
            Heading(tr("timeline.home.setupHeading"), null, null)
            if (needsPicture) {
                CardRow(tr("timeline.home.profileTitle"), null, tr("timeline.home.profileDesc"), 0, false, icon = "camera") { sheet = SetupSheet.account }
            }
            if (needsVerification) {
                CardRow(tr("verification.session.title"), null, tr("timeline.home.encryptionDesc"), 0, false, icon = "shield-warning", warning = true) { sheet = SetupSheet.sessions }
            }
        }
        if ((invites.isNotEmpty() || mentions.isNotEmpty()) && onOpenInbox != null) {
            Heading(tr("timeline.home.catchUpHeading"), tr("timeline.home.inboxLink"), onOpenInbox)
            invites.take(3).forEach { invite ->
                CardRow(invite.displayName, invite.avatarUrl, tr("timeline.home.invitation"), 0, false, initial = !invite.isDirect, avatarId = invite.avatarId) { onOpenInbox() }
            }
            mentions.take(3).forEach { room ->
                CardRow(room.displayName, room.avatarUrl, tr("inbox.youWereMentioned"), roomList.mentionCountOf(room), true, initial = !room.isDirect, avatarId = room.avatarId) { navigator.openRoom(room.id) }
            }
        }
        // People we have a direct chat with who are playing or listening to something right now
        if (friends.isNotEmpty() && friendRows.isNotEmpty()) {
            Heading(tr("timeline.home.friendsHeading"), null, null)
            friendRows.forEach { friend ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(WZ.Radius.lg))
                        .background(theme.fill)
                        .clickable { navigator.openRoom(friend.roomId) }
                        .padding(WZ.Space.space4),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                ) {
                    Avatar(friend.name, friend.avatarUrl, WZ.SizeAvatar.sm, id = friend.userId)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
                        Text(
                            friend.name,
                            style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                            color = theme.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        friend.activities.forEach { activity ->
                            Text(
                                chat.mudrix.android.ui.cosmetics.activityLine(activity),
                                style = wizardFont(WZ.FontSize.sm),
                                color = theme.textMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
        if (recent.isNotEmpty()) {
            Heading(tr("timeline.home.recentHeading"), null, null)
            recent.forEach { room ->
                val label = when {
                    room.isDirect -> tr("timeline.home.dmLabel")
                    room.isVoice -> tr("timeline.home.voiceLabel")
                    else -> tr("timeline.home.roomLabel")
                }
                val mentioned = roomList.mentionCountOf(room)
                // Counts what the room list's dot shows: muted rooms too, but not thread replies
                val unread = if (mentioned > 0) mentioned else maxOf(room.unreadMessages.toInt(), if (room.markedUnread) 1 else 0)
                CardRow(room.displayName, room.avatarUrl, label, unread, mentioned > 0, initial = !room.isDirect, avatarId = room.avatarId) { navigator.openRoom(room.id) }
            }
        }
    }
}

/** The end of the Home list, below the rooms: ways to start something and what the last update brought */
@Composable
fun HomeFooter(onNewMessage: () -> Unit, onCreateSpace: (() -> Unit)?, onExplore: (() -> Unit)?) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val whatsNew = remember { WhatsNew.latest(context) }
    val highlights = remember(whatsNew) { whatsNew?.let { noteHighlights(it.markdown) }.orEmpty() }
    var readingNotes by remember { mutableStateOf(false) }
    if (readingNotes && whatsNew != null) WhatsNewSheet(whatsNew) { readingNotes = false }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        // "Get started": a new message, a new or joined space and the directory
        Heading(tr("timeline.home.startHeading"), null, null)
        CardRow(tr("timeline.startDm"), null, tr("timeline.home.dmDesc"), 0, false, icon = "chat-circle") { onNewMessage() }
        SpaceCards(onCreateSpace, onExplore)
        if (whatsNew != null) {
            Row(Modifier.fillMaxWidth().padding(top = WZ.Space.space3), verticalAlignment = Alignment.CenterVertically) {
                Text(tr("timeline.home.whatsNewHeading"), Modifier.weight(1f), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
                Text(
                    whatsNew.version,
                    Modifier.clip(androidx.compose.foundation.shape.CircleShape).background(theme.bgActive).padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1),
                    style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold),
                    color = theme.accent,
                )
            }
            Column(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(WZ.Radius.lg)).background(theme.fill).padding(WZ.Space.space4),
                verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
            ) {
                highlights.forEach { note ->
                    Text("• $note", style = wizardFont(WZ.FontSize.sm), color = theme.textPrimary, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
                Text(
                    tr("timeline.home.readAll"),
                    Modifier.clickable { readingNotes = true },
                    style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                    color = theme.accent,
                )
            }
        }
    }
}

/** The ways to get a space: make or join one, or look through the directory */
@Composable
internal fun SpaceCards(onCreateSpace: (() -> Unit)?, onExplore: (() -> Unit)?) {
    if (onCreateSpace != null) {
        CardRow(tr("space.chooseCreateJoin"), null, tr("timeline.home.spaceDesc"), 0, false, icon = "stack") { onCreateSpace() }
    }
    if (onExplore != null) {
        CardRow(tr("timeline.home.exploreTitle"), null, tr("timeline.home.exploreDesc"), 0, false, icon = "compass") { onExplore() }
    }
}

private enum class SetupSheet { account, sessions }

@Composable
private fun Heading(title: String, action: String?, onAction: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth().padding(top = WZ.Space.space3), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
        if (action != null && onAction != null) {
            Text(action, Modifier.clickable(onClick = onAction), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.accent)
        }
    }
}

@Composable
private fun CardRow(title: String, avatarUrl: String?, subtitle: String, unread: Int, mention: Boolean, icon: String? = null, warning: Boolean = false, initial: Boolean = false, avatarId: String? = null, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(WZ.Radius.lg))
            .background(theme.fill)
            .clickable(onClick = onClick)
            .padding(WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        if (icon != null) {
            PhIcon(icon, size = WZ.SizeIcon.lg, tint = if (warning) theme.warningColor else theme.accent)
        } else {
            Avatar(title, avatarUrl, WZ.SizeAvatar.sm, initial = initial, id = avatarId)
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                if (unread > 0 && !mention) "$subtitle · ${trPlural("timeline.home.unreadBadge", unread, unread)}" else subtitle,
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        when {
            mention -> MentionBadge(unread)
            unread > 0 -> UnreadDot()
        }
    }
}
