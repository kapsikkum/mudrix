package chat.mudrix.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.zIndex
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.CallManager
import chat.mudrix.android.matrix.ExtendedProfile
import chat.mudrix.android.matrix.MemberDirectory
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.matrix.ignore
import chat.mudrix.android.matrix.memberProfile
import chat.mudrix.android.matrix.profile
import chat.mudrix.android.matrix.startDirectMessage
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.WizardSearchField
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.Note
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.SecondaryButton
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.copyToClipboard
import chat.mudrix.android.ui.cosmetics.ProfileCosmeticsCache
import chat.mudrix.android.ui.home.LocalNavigator
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.trPlural
import chat.mudrix.android.matrix.SpaceModern
import chat.mudrix.android.ui.space.RoleIconView
import chat.mudrix.android.ui.space.named
import chat.mudrix.android.ui.space.parseHexColor
import chat.mudrix.android.ui.space.rememberRoleTags
import chat.mudrix.android.ui.space.rememberRoomRoles
import chat.mudrix.android.ui.space.roleLabel
import chat.mudrix.android.ui.space.roleOf
import chat.mudrix.android.ui.space.tagLabel
import chat.mudrix.core.HomeserverSoftware
import chat.mudrix.core.Member
import chat.mudrix.core.MemberEntry
import chat.mudrix.core.MemberRole
import chat.mudrix.tokens.WZ

/** A room's members grouped by role (a page inside room info or space settings) */
@Composable
internal fun MembersScreen(roomId: String, onBack: () -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var members by remember { mutableStateOf(listOf<Member>()) }
    var nonMembers by remember { mutableStateOf(listOf<Member>()) }
    val nonMemberProfiles = remember(roomId) { mutableStateMapOf<String, MemberDirectory.Profile>() }
    var loaded by remember { mutableStateOf(false) }
    var search by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<String?>(null) }
    var showInvite by remember { mutableStateOf(false) }
    var canInvite by remember { mutableStateOf(false) }
    var canKick by remember { mutableStateOf(false) }
    var knockers by remember { mutableStateOf(listOf<MemberEntry>()) }
    var knockError by remember { mutableStateOf<String?>(null) }
    var banned by remember { mutableStateOf(listOf<MemberEntry>()) }

    suspend fun load() {
        val client = session.client ?: return
        members = runCatching { client.members(roomId) }.getOrDefault(emptyList())
        val permissions = runCatching { client.roomDetails(roomId) }.getOrNull()?.permissions
        canInvite = permissions?.invite ?: false
        canKick = permissions?.kick ?: false
        knockers = if (canInvite || canKick) runCatching { client.membersInState(roomId, "knock") }.getOrDefault(emptyList()) else emptyList()
        banned = if (permissions?.ban == true) runCatching { client.membersInState(roomId, "ban") }.getOrDefault(emptyList()) else emptyList()
        nonMembers = if (permissions?.changePermissions == true) runCatching { client.roleHoldersOutside(roomId) }.getOrDefault(emptyList()) else emptyList()
        loaded = true
    }
    LaunchedEffect(roomId) { load() }

    // Filtering and sorting thousands of members happens when the list or the search changes, not on every recomposition
    val roomRoles = rememberRoomRoles(roomId)
    val management = rememberRoleManagement(roomId)
    var assigning by remember { mutableStateOf<Member?>(null) }
    val groups = remember(members, search, roomRoles) {
        val filtered = if (search.isEmpty()) {
            members
        } else {
            members.filter { (it.displayName ?: "").contains(search, ignoreCase = true) || it.userId.contains(search, ignoreCase = true) }
        }
        val joined = filtered.filter { !it.isInvite }
        fun role(member: Member) = if (member.level >= 100) 0 else if (member.level >= 50) 1 else 2
        fun sorted(list: List<Member>) = list.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
        val builtin = roomRoles.roles.builtin
        // Roles marked "show separately" get their own heading above the power level groups, in the order of the roles
        val hoisted = roomRoles.roles.roles.filter { it.hoist }
        val placed = mutableSetOf<String>()
        val separate = hoisted.map { role ->
            val people = joined.filter { it.userId !in placed && roomRoles.roles.byUser[it.userId]?.any { held -> held.id == role.id } == true }
            placed += people.map { it.userId }
            Triple("role-${role.id}", role.name, sorted(people))
        }
        val rest = joined.filter { it.userId !in placed }
        // A room with role tags groups people by its tags, highest first; an emoji icon leads the heading
        val tagged = roomRoles.tags.named
        val levelGroups = if (tagged != null) {
            rest.groupBy { tagged.roleOf(it.userId) }
                .toList()
                .sortedByDescending { (role, _) -> role.level ?: Long.MAX_VALUE }
                .map { (role, list) ->
                    val icon = role.icon?.takeIf { !it.isImage }?.key
                    Triple("tag-${role.level}-${role.exact}", listOfNotNull(icon, roleLabel(role)).joinToString(" "), sorted(list))
                }
        } else {
            listOf(
                Triple("room.members.admins", builtin[SpaceModern.Builtin.Admin]?.name ?: L10n.format("room.members.admins"), sorted(rest.filter { role(it) == 0 })),
                Triple("room.members.moderators", builtin[SpaceModern.Builtin.Moderator]?.name ?: L10n.format("room.members.moderators"), sorted(rest.filter { role(it) == 1 })),
                Triple("common.members", builtin[SpaceModern.Builtin.Member]?.name ?: L10n.format("common.members"), sorted(rest.filter { role(it) == 2 })),
            )
        }
        (separate + levelGroups + listOf(
            Triple("room.members.invited", L10n.format("room.members.invited"), sorted(filtered.filter { it.isInvite })),
        )).filter { it.third.isNotEmpty() }
    }
    val bannedMatches = remember(banned, search) {
        val filtered = if (search.isEmpty()) {
            banned
        } else {
            banned.filter { (it.displayName ?: "").contains(search, ignoreCase = true) || it.userId.contains(search, ignoreCase = true) }
        }
        filtered.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.displayName ?: it.userId })
    }
    // Leaving a room drops the name from its member list
    LaunchedEffect(nonMembers) {
        nonMembers.filter { it.displayName == null && it.userId !in nonMemberProfiles }.forEach { member ->
            launch { nonMemberProfiles[member.userId] = session.memberProfile(member.userId, null) }
        }
    }
    val nonMemberMatches = nonMembers
        .map { member ->
            val profile = nonMemberProfiles[member.userId]
            member.copy(displayName = member.displayName ?: profile?.name, avatarUrl = member.avatarUrl ?: profile?.avatarUrl)
        }
        .filter { search.isEmpty() || (it.displayName ?: "").contains(search, ignoreCase = true) || it.userId.contains(search, ignoreCase = true) }
        .sortedWith(compareByDescending<Member> { it.level }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.name })

    SheetPage {
        WizardTopBar(tr("common.members"), onBack = onBack)
        WizardSearchField(
            search,
            { search = it },
            tr("room.settings.members.searchMembers"),
            Modifier.padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3),
        )
        Box(Modifier.weight(1f)) {
            FormList {
                if (canInvite) {
                    item {
                        GroupedSection {
                            ActionRow(tr("room.members.invite"), "user-plus", { showInvite = true })
                        }
                    }
                }
                if (knockers.isNotEmpty()) {
                    lazyGroupedSection("knock", "${L10n.format("room.members.pending")}  ${knockers.size}", knockers, { it.userId }) { knocker ->
                        PersonRow(knocker.displayName, knocker.userId, knocker.avatarUrl, { selected = knocker.userId }) {
                            if (canKick) {
                                chat.mudrix.android.ui.BarButton("x-circle", tr("room.members.reject"), {
                                    scope.launch {
                                        try {
                                            session.requireClient.rejectKnock(roomId, knocker.userId)
                                            load()
                                        } catch (e: Exception) {
                                            knockError = L10n.format("room.members.rejectFailed", errorText(e))
                                        }
                                    }
                                }, tint = theme.danger, size = WZ.SizeIcon.md)
                            }
                            if (canInvite) {
                                chat.mudrix.android.ui.BarButton("check", tr("common.accept"), {
                                    scope.launch {
                                        try {
                                            session.requireClient.acceptKnock(roomId, knocker.userId)
                                            load()
                                        } catch (e: Exception) {
                                            knockError = errorText(e)
                                        }
                                    }
                                }, tint = theme.accent, size = WZ.SizeIcon.md)
                            }
                        }
                    }
                    item { ErrorText(knockError) }
                }
                groups.forEach { (id, title, list) ->
                    lazyGroupedSection(id, "$title  ${list.size}", list, { it.userId }) { member ->
                        MemberRow(
                            member,
                            roomRoles.colorOf(member.userId),
                            roomRoles.tagRoleOf(member.userId).takeIf { !member.isInvite },
                            onAssign = if (management.canManage && management.modern && management.roles.roles.isNotEmpty() && !member.isInvite) ({ assigning = member }) else null,
                        ) { selected = member.userId }
                    }
                }
                if (nonMemberMatches.isNotEmpty()) {
                    lazyGroupedSection("nonMembers", "${L10n.format("room.members.nonMembers")}  ${nonMemberMatches.size}", nonMemberMatches, { it.userId }) { member ->
                        PersonRow(
                            member.displayName,
                            member.userId,
                            member.avatarUrl,
                            { selected = member.userId },
                            subtitle = roomRoles.tags.named?.let { roleLabel(it.roleOf(member.userId)) } ?: roleName(member.level),
                        )
                    }
                }
                // Only for people who may ban: they can open someone here and unban them
                if (bannedMatches.isNotEmpty()) {
                    lazyGroupedSection("ban", "${L10n.format("room.members.banned")}  ${bannedMatches.size}", bannedMatches, { it.userId }) { entry ->
                        PersonRow(entry.displayName, entry.userId, entry.avatarUrl, { selected = entry.userId }, subtitle = entry.reason?.takeIf { it.isNotBlank() })
                    }
                }
            }
            if (!loaded) Spinner(Modifier.align(Alignment.Center))
        }
    }

    assigning?.let { member ->
        AssignRolesDialog(roomId, member.userId, member.name, management) { assigning = null }
    }
    selected?.let { userId ->
        UserProfileSheet(userId, roomId, onDismiss = { selected = null }, onChanged = { scope.launch { load() } })
    }
    if (showInvite) {
        UserPickerSheet(UserPickerMode.Invite, { showInvite = false }, roomId, onDone = { scope.launch { load() } })
    }
}

@Composable
private fun MemberRow(
    member: Member,
    nameColor: androidx.compose.ui.graphics.Color?,
    tagRole: MemberRole?,
    onAssign: (() -> Unit)? = null,
    onClick: () -> Unit,
) {
    val session = LocalSession.current
    val own = member.userId == session.userId
    // Other people's status comes from the same cached profile request the row's cosmetics use
    var status by remember(member.userId) { mutableStateOf(ProfileCosmeticsCache.peek(member.userId)?.status) }
    LaunchedEffect(member.userId, session.client) {
        val client = session.client ?: return@LaunchedEffect
        if (!own && !member.isInvite) status = ProfileCosmeticsCache.get(client, member.userId)?.status
    }
    val statusLine = if (own) {
        session.customStatus?.takeIf { (it.expiresAt ?: Long.MAX_VALUE) > System.currentTimeMillis() }?.text
    } else {
        ProfileFields.activeStatus(status)?.let { listOf(it.emoji, it.text).filter(String::isNotEmpty).joinToString(" ") }
    }?.takeIf { it.isNotBlank() }
    PersonRow(member.displayName, member.userId, member.avatarUrl, onClick, nameColor = nameColor, subtitle = statusLine) {
        if (tagRole != null) RoleBadge(tagRole) else RoleBadge(member.level)
        if (onAssign != null) {
            chat.mudrix.android.ui.BarButton("plus", tr("room.settings.roles.assign"), onAssign, size = WZ.SizeIcon.md)
        }
    }
}

private enum class ProfileAction { Kick, Ban, Ignore, Report }

/**
 * A user's profile and actions. [fullScreen] shows the same content as a page with no sheet handle or bar,
 * for a host that is a full-screen route and provides its own back navigation.
 */
@Composable
fun UserProfileSheet(
    userId: String,
    roomId: String?,
    onDismiss: () -> Unit,
    onChanged: () -> Unit = {},
    onOpenSettings: (() -> Unit)? = null,
    fullScreen: Boolean = false,
) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val navigator = LocalNavigator.current
    val closeParents = LocalCloseParents.current
    val scope = rememberCoroutineScope()
    var extended by remember { mutableStateOf(ExtendedProfile()) }
    // Whether the extended-profile request answered (or failed), so the Activity tab can tell
    // loading, no activity and unavailable apart instead of showing a blank page (#408)
    var extendedLoaded by remember(userId) { mutableStateOf(false) }
    var extendedFailed by remember(userId) { mutableStateOf(false) }
    var software by remember { mutableStateOf<HomeserverSoftware?>(null) }
    var name by remember { mutableStateOf<String?>(null) }
    var avatarUrl by remember { mutableStateOf<String?>(null) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var presenceState by remember { mutableStateOf<String?>(null) }
    var rights by remember { mutableStateOf(RoleRights(0, false)) }
    var level by remember { mutableStateOf(0L) }
    val roleTags = rememberRoleTags(roomId).named
    var isMember by remember { mutableStateOf(false) }
    var isNonMember by remember { mutableStateOf(false) }
    var canInvite by remember { mutableStateOf(false) }
    var canKick by remember { mutableStateOf(false) }
    var canBan by remember { mutableStateOf(false) }
    var canRemoveMessages by remember { mutableStateOf(false) }
    var messagesToRemove by remember { mutableStateOf(listOf<String>()) }
    var canInviteHere by remember { mutableStateOf(false) }
    var canReject by remember { mutableStateOf(false) }
    var knocking by remember { mutableStateOf(false) }
    var ban by remember { mutableStateOf<MemberEntry?>(null) }
    var canUnban by remember { mutableStateOf(false) }
    var confirmUnban by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf<ProfileAction?>(null) }
    var reason by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var reloads by remember { mutableIntStateOf(0) }
    val isMe = userId == session.userId
    var tab by remember { mutableStateOf(ProfileTab.Details) }
    var modMenu by remember { mutableStateOf(false) }
    val mutual = rememberMutualRooms(userId, enabled = !isMe)
    val dmRoom = session.roomList?.joinedRooms?.firstOrNull { it.isDirect && it.dmUserId == userId }

    LaunchedEffect(userId, roomId, reloads) {
        val client = session.client
        isNonMember = false
        canInvite = false
        extendedLoaded = false
        extendedFailed = false
        val member = if (roomId != null && client != null) {
            runCatching { client.members(roomId) }.getOrNull()?.firstOrNull { it.userId == userId }
        } else {
            null
        }
        if (roomId != null && client != null && member != null) {
            name = member.displayName
            avatarUrl = member.avatarUrl
            level = member.level
            isMember = true
            rights = RoleRights.load(client, roomId)
            if (!isMe) {
                runCatching { client.roomDetails(roomId) }.getOrNull()?.permissions?.let { permissions ->
                    canKick = permissions.kick && level < rights.ownLevel
                    canBan = permissions.ban && level < rights.ownLevel
                    canRemoveMessages = permissions.redactOthers && level < rights.ownLevel
                }
            }
        }
        if (roomId != null && client != null && !isMe) {
            knocking = runCatching { client.membersInState(roomId, "knock") }.getOrNull()?.any { it.userId == userId } == true
            if (knocking) {
                runCatching { client.roomDetails(roomId) }.getOrNull()?.permissions?.let {
                    canInviteHere = it.invite
                    canReject = it.kick
                }
            }
            ban = if (member == null && !knocking) {
                runCatching { client.membersInState(roomId, "ban") }.getOrNull()?.firstOrNull { it.userId == userId }
            } else {
                null
            }
            ban?.let { entry ->
                name = name ?: entry.displayName
                avatarUrl = avatarUrl ?: entry.avatarUrl
                canUnban = runCatching { client.roomDetails(roomId) }.getOrNull()?.permissions?.ban == true
            }
            val nonMember = if (member == null && !knocking && ban == null) {
                runCatching { client.roleHoldersOutside(roomId) }.getOrNull()?.firstOrNull { it.userId == userId }
            } else {
                null
            }
            if (nonMember != null) {
                name = nonMember.displayName
                avatarUrl = nonMember.avatarUrl
                level = nonMember.level
                rights = RoleRights.load(client, roomId)
                isNonMember = true
                runCatching { client.roomDetails(roomId) }.getOrNull()?.permissions?.let { permissions ->
                    canInvite = permissions.invite
                    canBan = permissions.ban && level < rights.ownLevel
                    canRemoveMessages = permissions.redactOthers && level < rights.ownLevel
                }
            }
        }
        // The whole profile in one request; a server without extended profiles just has nothing extra.
        // The outcome is kept either way, so the Activity tab distinguishes a failure from an
        // honest "no activity" (#408)
        val fields = client?.let { c -> runCatching { c.profileFields(userId) } }
        if (fields?.isSuccess == true) {
            extended = ProfileFields.parse(fields.getOrThrow())
            extendedLoaded = true
        } else {
            extendedFailed = true
        }
        presenceState = client?.let { c -> runCatching { c.presence(userId) }.getOrNull() }?.state?.name
        run {
            session.profile(userId)?.let { profile ->
                name = name ?: profile.displayName
                avatarUrl = avatarUrl ?: profile.avatarUrl
                statusText = profile.customStatus?.takeIf { (it.expiresAt ?: Long.MAX_VALUE) > System.currentTimeMillis() }?.text
            }
        }
    }

    LaunchedEffect(userId, prefs.showHomeserverSoftware) {
        software = null
        if (!prefs.showHomeserverSoftware) return@LaunchedEffect
        val server = ProfileFields.serverNameOf(userId).ifEmpty { return@LaunchedEffect }
        software = session.client?.let { c -> runCatching { c.homeserverSoftware(server) }.getOrNull() }
    }

    fun message() {
        scope.launch {
            busy = true
            try {
                val room = session.startDirectMessage(userId)
                onDismiss()
                closeParents()
                navigator.openRoom(room)
            } catch (e: Exception) {
                error = errorText(e)
            } finally {
                busy = false
            }
        }
    }

    fun call() {
        val room = dmRoom ?: return
        val calls = CallManager.shared
        onDismiss()
        closeParents()
        calls.showCallScreen = true
        if (!calls.isInCall(room.id)) calls.launchJoin(room, session, "audio", ring = true)
    }

    fun invite() {
        val room = roomId ?: return
        scope.launch {
            busy = true
            try {
                session.requireClient.invite(room, userId)
                onChanged()
                onDismiss()
            } catch (e: Exception) {
                error = errorText(e)
            } finally {
                busy = false
            }
        }
    }

    fun answerKnock(accept: Boolean) {
        val roomId = roomId ?: return
        scope.launch {
            busy = true
            try {
                if (accept) session.requireClient.acceptKnock(roomId, userId) else session.requireClient.rejectKnock(roomId, userId)
                onChanged()
                onDismiss()
            } catch (e: Exception) {
                error = errorText(e)
            } finally {
                busy = false
            }
        }
    }

    fun prepareRemoval() {
        val roomId = roomId ?: return
        scope.launch {
            val ids = runCatching { session.requireClient.recentUserMessages(roomId, userId) }.getOrDefault(emptyList())
            if (ids.isEmpty()) CopyToast.show(L10n.format("profile.noMessagesToRemove"), CopyToast.Kind.note) else messagesToRemove = ids
        }
    }

    fun removeMessages(ids: List<String>) {
        val roomId = roomId ?: return
        scope.launch {
            busy = true
            try {
                session.requireClient.redactEvents(roomId, ids)
            } catch (e: Exception) {
                error = L10n.format("profile.removeMessagesFailed", errorText(e))
            } finally {
                busy = false
            }
        }
    }

    fun unban() {
        val roomId = roomId ?: return
        scope.launch {
            busy = true
            try {
                session.requireClient.unban(roomId, userId)
                onChanged()
                onDismiss()
            } catch (e: Exception) {
                error = L10n.format("room.members.unbanFailed", errorText(e))
            } finally {
                busy = false
            }
        }
    }

    fun perform(action: ProfileAction) {
        val why = reason.ifEmpty { null }
        reason = ""
        if (action == ProfileAction.Report) {
            // Goes to the reporter's homeserver admins; the profile stays open
            scope.launch {
                try {
                    session.requireClient.reportUser(userId, why.orEmpty())
                    CopyToast.show(L10n.format("settings.account.reportUserSuccess"))
                } catch (e: Exception) {
                    error = L10n.format("settings.account.reportUserFailed", errorText(e))
                }
            }
            return
        }
        scope.launch {
            try {
                when (action) {
                    ProfileAction.Kick -> if (roomId != null) session.requireClient.kick(roomId, userId, why)
                    ProfileAction.Ban -> if (roomId != null) session.requireClient.ban(roomId, userId, why)
                    ProfileAction.Ignore -> session.ignore(userId)
                    ProfileAction.Report -> Unit
                }
                onChanged()
                onDismiss()
            } catch (e: Exception) {
                error = errorText(e)
            }
        }
    }

    val body: @Composable ColumnScope.() -> Unit = {
        val cosmetics = chat.mudrix.android.ui.cosmetics.resolveCosmetics(extended)
        val moderation = buildList {
            if (!isMe) {
                if (canRemoveMessages) add(MenuItem(tr("profile.removeMessages"), "eraser", destructive = true) { if (!busy) prepareRemoval() })
                if (canKick) add(MenuItem(tr("room.members.kick"), "user-minus", destructive = true) { confirm = ProfileAction.Kick })
                if (canBan) add(MenuItem(tr("room.members.ban"), "prohibit", destructive = true) { confirm = ProfileAction.Ban })
                add(MenuItem(tr("profile.ignoreUser"), "eye-slash", destructive = true) { confirm = ProfileAction.Ignore })
                add(MenuItem(tr("settings.account.reportUser"), "flag", destructive = true) { confirm = ProfileAction.Report })
            }
        }
        val menuItems = listOf(
            MenuItem(tr("profile.copyId"), "copy") { copyToClipboard(userId, L10n.format("common.copied")) },
            MenuItem(tr("common.copyLink"), "link-simple") { copyToClipboard("https://matrix.to/#/$userId", L10n.format("common.copied")) },
        ) + moderation.mapIndexed { index, item -> if (index == 0) item.copy(divider = true) else item }
        val pronouns = extended.pronouns.joinToString(", ")
        val identity = listOf(userId, pronouns).filter { it.isNotEmpty() }.joinToString(" • ")
        // One count for both the header line and the Mutual tab's badge: rooms plus spaces, so the two
        // cannot disagree
        val mutualCount = mutual?.let { it.rooms.size + it.spaces.size } ?: 0
        val mutualLine = mutual?.let { found ->
            if (found.isEmpty) tr("profile.mutualEmpty") else trPlural("profile.mutualRooms", mutualCount, mutualCount)
        }
        FormList {
            item {
                chat.mudrix.android.ui.cosmetics.FrameBox(cosmetics?.frame.orEmpty(), Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        // Above the nameplate, so the lower half of the avatar that overlaps it is not washed out
                        Box(Modifier.fillMaxWidth().zIndex(1f)) {
                            Box(Modifier.fillMaxWidth().aspectRatio(BANNER_RATIO).background(theme.fill)) {
                                ProfileBanner(userId)
                                chat.mudrix.android.ui.cosmetics.EffectOverlay(
                                    cosmetics?.effect,
                                    chat.mudrix.android.ui.cosmetics.rememberEffectIntro(cosmetics?.effect),
                                    Modifier.matchParentSize(),
                                )
                            }
                            ProfileMenuButton(
                                modMenu,
                                { modMenu = it },
                                menuItems,
                                if (fullScreen) {
                                    // Level with the page's back button
                                    Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(WZ.Space.space3)
                                } else {
                                    // Inside the banner, clear of the sheet's rounded top corner that used to clip it
                                    Modifier.align(Alignment.TopEnd).padding(top = WZ.Space.space8, end = WZ.Space.space4)
                                },
                            )
                            Box(
                                Modifier.align(Alignment.BottomStart).padding(start = WZ.Space.space6).offset(y = WZ.SizeAvatar.xl / 2),
                                contentAlignment = Alignment.BottomEnd,
                            ) {
                                AccentAvatar(userId, name ?: userId, avatarUrl, extended.accent, cosmetics?.decoration)
                                if (prefs.showPresenceDots) {
                                    chat.mudrix.android.ui.cosmetics.PresenceDot(
                                        ProfileFields.effectiveDotPresence(
                                            presenceState,
                                            ProfileFields.activeStatus(extended.status)?.mode,
                                        ),
                                        WZ.SizeAvatar.xl,
                                        Modifier.padding(WZ.Space.space2),
                                    )
                                }
                            }
                        }
                        // The area under the banner is the plain sheet surface: the profile sheet shows the
                        // banner only. Nameplate art stays where the web draws it, on member and DM rows.
                        Column(
                            Modifier
                                .fillMaxWidth()
                                .padding(
                                    start = WZ.Space.space6,
                                    end = WZ.Space.space6,
                                    top = WZ.SizeAvatar.xl / 2 + WZ.Space.space3,
                                    bottom = WZ.Space.space4,
                                ),
                            verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                        ) {
                            Text(
                                name ?: userId,
                                style = wizardFont(WZ.FontSize.xxl, FontWeight.Bold),
                                color = theme.textPrimary,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                                Text(
                                    identity,
                                    Modifier.weight(1f, fill = false),
                                    style = wizardFont(WZ.FontSize.md),
                                    color = theme.textMuted,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (isMember || isNonMember) {
                                    if (roleTags != null) RoleBadge(roleTags.roleOf(userId)) else RoleBadge(level)
                                }
                            }
                            statusText?.let {
                                Text(it, style = wizardFont(WZ.FontSize.md), color = theme.textSecondary)
                            }
                            ProfileBadges(extended.isMudrixUser, software)
                            mutualLine?.let {
                                Text(
                                    it,
                                    Modifier.clickable { tab = ProfileTab.Mutual },
                                    style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                                    color = theme.accent,
                                )
                            }
                            if (!isMe) {
                                Row(Modifier.fillMaxWidth().padding(top = WZ.Space.space1), horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                                    ProfileActionButton(tr("profile.message"), ::message, Modifier.weight(1f), enabled = !busy)
                                    if (dmRoom != null) ProfileActionButton(tr("timeline.voiceCall"), ::call, Modifier.weight(1f), enabled = !busy)
                                }
                            }
                            if (isMe && onOpenSettings != null) {
                                SecondaryButton(tr("common.settings"), onOpenSettings, Modifier.padding(top = WZ.Space.space1))
                            }
                        }
                    }
                }
            }
            item { ProfileTabs(tab, mutualCount) { tab = it } }
            when (tab) {
                ProfileTab.Details -> {
                    item { Column(Modifier.padding(horizontal = WZ.Space.space6)) { ProfileAbout(extended, name ?: userId) } }
                    if (canInvite) {
                        item {
                            GroupedSection {
                                ActionRow(tr("common.invite"), "user-plus", ::invite, enabled = !busy)
                            }
                        }
                    }
                    if (roomId != null && (isMember || isNonMember) && rights.canChange(level, isMe)) {
                        item {
                            GroupedSection {
                                RoleMenu(roomId, userId, level, rights, roleTags) {
                                    reloads++
                                    onChanged()
                                }
                            }
                        }
                    }
                    if (extended.timezone != null) {
                        item {
                            GroupedSection {
                                Box(Modifier.padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4)) {
                                    ProfileLocalTime(extended)
                                }
                            }
                        }
                    }
                    if (!isMe) item { ProfileVerification(userId) }
                    if (!isMe) item { ProfileNote(userId) }
                    if (roomId != null && knocking && (canInviteHere || canReject)) {
                        item {
                            GroupedSection(header = tr("room.members.pending")) {
                                if (canInviteHere) {
                                    ActionRow(tr("common.accept"), "check", {
                                        answerKnock(true)
                                    }, enabled = !busy)
                                }
                                if (canInviteHere && canReject) RowDivider()
                                if (canReject) {
                                    ActionRow(tr("room.members.reject"), "x-circle", {
                                        answerKnock(false)
                                    }, theme.danger, enabled = !busy)
                                }
                            }
                        }
                    }
                    ban?.takeIf { roomId != null && canUnban }?.let { entry ->
                        item {
                            GroupedSection(header = tr("room.members.banned"), footer = entry.reason?.takeIf { it.isNotBlank() }) {
                                ActionRow(tr("room.members.unban"), "arrow-counter-clockwise", { confirmUnban = true }, enabled = !busy)
                            }
                        }
                    }
                }
                ProfileTab.Activity -> item {
                    val live = ProfileFields.live(extended.activities)
                    Column(Modifier.padding(horizontal = WZ.Space.space6)) {
                        when (ProfileFields.activityState(extendedLoaded, extendedFailed, live.size)) {
                            ProfileFields.ActivityState.loading -> Row(
                                Modifier.fillMaxWidth().padding(vertical = WZ.Space.space6),
                                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3, Alignment.CenterHorizontally),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Spinner(size = WZ.SizeIcon.sm)
                                Text(tr("common.loading"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                            }
                            ProfileFields.ActivityState.unavailable -> Column(
                                Modifier.padding(vertical = WZ.Space.space6),
                                verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                            ) {
                                Text(tr("profile.activity.unavailable"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
                                Text(tr("profile.activity.unavailableBody"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                            }
                            ProfileFields.ActivityState.empty -> Note(
                                tr("profile.activity.empty"),
                                Modifier.padding(vertical = WZ.Space.space6),
                            )
                            ProfileFields.ActivityState.shown -> ProfileActivities(live)
                        }
                    }
                }
                ProfileTab.Mutual -> item {
                    MutualRoomsList(mutual) { entry, isSpace ->
                        onDismiss()
                        closeParents()
                        if (isSpace) navigator.openSpace(entry.id) else navigator.openRoom(entry.id)
                    }
                }
            }
            item { ErrorText(error) }
        }
    }
    if (fullScreen) {
        SheetPage(body)
    } else {
        // No bar of its own: the sheet closes by swipe, outside tap or back, and the banner starts
        // directly under the drag handle. The sheet keeps most of the screen's height even while
        // the profile is still loading or a tab is empty, so its tabs never sink to the bottom
        // edge as the content comes and goes (#408)
        WizardSheet(onDismiss) { Column(Modifier.fillMaxHeight(0.85f)) { body() } }
    }

    if (messagesToRemove.isNotEmpty()) {
        val who = name ?: userId
        val ids = messagesToRemove
        ConfirmDialog(
            title = L10n.format("profile.removeMessagesConfirmTitle", who),
            confirmLabel = L10n.plural("profile.removeMessagesConfirmButton", ids.size, ids.size),
            onConfirm = { removeMessages(ids) },
            onDismiss = { messagesToRemove = emptyList() },
            message = L10n.plural("profile.removeMessagesConfirmBody", ids.size, ids.size, who),
        )
    }

    if (confirmUnban) {
        val who = name ?: userId
        ConfirmDialog(
            title = L10n.format("room.members.unbanConfirm", who),
            confirmLabel = tr("room.members.unban"),
            onConfirm = ::unban,
            onDismiss = { confirmUnban = false },
            message = L10n.format("room.members.unbanConfirmMessage", who),
            destructive = false,
        )
    }

    confirm?.let { action ->
        val who = name ?: userId
        val title = when (action) {
            ProfileAction.Kick -> L10n.format("room.members.kickConfirm", who)
            ProfileAction.Ban -> L10n.format("room.members.banConfirm", who)
            ProfileAction.Ignore -> L10n.format("profile.ignoreUserConfirmTitle", who)
            ProfileAction.Report -> L10n.format("settings.account.reportUserTitle")
        }
        val label = when (action) {
            ProfileAction.Kick -> tr("room.members.kick")
            ProfileAction.Ban -> tr("room.members.ban")
            ProfileAction.Ignore -> tr("profile.ignoreUser")
            ProfileAction.Report -> tr("timeline.reportShort")
        }
        TextFieldDialog(
            title,
            reason,
            { reason = it },
            tr("common.reasonOptional"),
            label,
            onConfirm = { perform(action) },
            onDismiss = { confirm = null },
            destructive = true,
            showField = action != ProfileAction.Ignore,
            message = if (action == ProfileAction.Report) tr("settings.account.reportUserDesc") else null,
        )
    }
}

/** A profile action on a solid surface, so it reads over any nameplate */
@Composable
private fun ProfileActionButton(text: String, onClick: () -> Unit, modifier: Modifier, enabled: Boolean) {
    Box(modifier.clip(CircleShape).background(theme.bgTertiary)) {
        SecondaryButton(text, onClick, enabled = enabled, color = theme.textPrimary)
    }
}

/** The tabs of a profile, as the web's full profile splits its card */
private enum class ProfileTab(val labelKey: String) {
    Details("profile.tabs.details"),
    Activity("profile.tabs.activity"),
    Mutual("profile.tabs.mutualRooms"),
}

/** The tab strip under the header, the mutual one carrying how many rooms and spaces there are */
@Composable
private fun ProfileTabs(selected: ProfileTab, mutualCount: Int, onSelect: (ProfileTab) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space3)
            .clip(CircleShape)
            .background(theme.fill)
            .padding(WZ.Space.space1),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1),
    ) {
        ProfileTab.entries.forEach { tab ->
            val active = tab == selected
            Row(
                Modifier
                    .weight(1f)
                    .height(WZ.Space.space10)
                    .clip(CircleShape)
                    .background(if (active) theme.bgTertiary else Color.Transparent)
                    .clickable { onSelect(tab) },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2, Alignment.CenterHorizontally),
            ) {
                Text(
                    tr(tab.labelKey),
                    style = wizardFont(WZ.FontSize.sm, if (active) FontWeight.SemiBold else FontWeight.Normal),
                    color = if (active) theme.textPrimary else theme.textMuted,
                    maxLines = 1,
                )
                if (tab == ProfileTab.Mutual && mutualCount > 0) {
                    Text(
                        if (mutualCount > 99) "99+" else "$mutualCount",
                        Modifier.clip(CircleShape).background(if (active) theme.accent else theme.textMuted).padding(horizontal = WZ.Space.space2),
                        style = wizardFont(WZ.FontSize.xs, FontWeight.Bold),
                        color = theme.textOnAccent,
                    )
                }
            }
        }
    }
}

/** The "..." button over the banner: the moderation actions, then copying the ID and the link */
@Composable
private fun ProfileMenuButton(expanded: Boolean, onExpanded: (Boolean) -> Unit, items: List<MenuItem>, modifier: Modifier) {
    Box(modifier.clip(CircleShape).background(theme.bgPrimary.copy(alpha = 0.6f))) {
        BarButton("dots-three", tr("common.more"), { onExpanded(true) }, weight = PhWeight.bold, tint = theme.textPrimary)
        WizardMenu(expanded, { onExpanded(false) }, items)
    }
}

/** What the signed-in user may do with roles in a room */
internal data class RoleRights(val ownLevel: Long, val canEditLevels: Boolean) {
    fun canChange(targetLevel: Long, isSelf: Boolean) = canEditLevels && (isSelf || targetLevel < ownLevel)

    fun canAssign(level: Long) = canEditLevels && level <= ownLevel

    companion object {
        suspend fun load(client: chat.mudrix.core.MudrixClient?, roomId: String): RoleRights {
            val details = runCatching { client?.roomDetails(roomId) }.getOrNull() ?: return RoleRights(0, false)
            return RoleRights(details.ownPowerLevel ?: Long.MAX_VALUE, details.permissions.changePermissions)
        }
    }
}

internal enum class RoleLevel(val value: Long, val titleKey: String, val whoKey: String) {
    Member(0, "room.members.member", "room.members.everyone"),
    Moderator(50, "room.members.moderator", "room.members.moderators"),
    Admin(100, "room.members.admin", "room.members.admins"),
    ;

    companion object {
        fun closest(level: Long) = if (level >= 100) Admin else if (level >= 50) Moderator else Member
    }
}

/** The name of a power level: creator, admin, moderator, member or a custom number */
internal fun roleName(level: Long): String = when {
    level == Long.MAX_VALUE -> L10n.format("room.members.owner")
    level >= 100 -> L10n.format("room.members.admin")
    level >= 50 -> L10n.format("room.members.moderator")
    level == 0L -> L10n.format("room.members.member")
    else -> L10n.format("room.members.customLevel", "$level")
}

/** The role row in a profile; picking a level that can't be undone asks first. A room's role tags name the levels. */
@Composable
private fun RoleMenu(
    roomId: String,
    userId: String,
    currentLevel: Long,
    rights: RoleRights,
    roleTags: chat.mudrix.core.RoomRoles?,
    onChanged: () -> Unit,
) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(false) }
    var confirmLevel by remember { mutableStateOf<Long?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val isSelf = userId == session.userId
    val options = roleTags?.tags?.mapNotNull { tag -> tag.level?.let { Triple(it, tagLabel(tag), tag) } }?.takeIf { it.isNotEmpty() }
        ?: RoleLevel.entries.map { Triple(it.value, L10n.format(it.titleKey), null) }

    fun set(level: Long) {
        scope.launch {
            try {
                session.requireClient.setPowerLevel(roomId, userId, level.toDouble())
                error = null
                onChanged()
            } catch (e: Exception) {
                error = errorText(e)
            }
        }
    }

    Box {
        GroupedRow(tr("room.members.role"), icon = "shield-check", iconTint = theme.control, onClick = { expanded = true }) {
            Text(
                roleTags?.let { roleLabel(it.roleOf(userId)) } ?: roleName(currentLevel),
                style = wizardFont(WZ.FontSize.lg),
                color = theme.textMuted,
            )
        }
        PickMenu(
            expanded,
            { expanded = false },
            options.sortedByDescending { it.first }.map { (level, title, tag) ->
                PickItem(
                    title,
                    checked = currentLevel == level,
                    enabled = rights.canAssign(level),
                    color = parseHexColor(tag?.color),
                    icon = tag?.icon?.let { icon -> @Composable { RoleIconView(icon, WZ.FontSize.lg) } },
                ) {
                    // Making someone your equal, or lowering yourself, can't be undone by you
                    if ((level >= rights.ownLevel && !isSelf) || (isSelf && level < currentLevel)) {
                        confirmLevel = level
                    } else {
                        set(level)
                    }
                }
            },
        )
    }
    ErrorText(error)
    confirmLevel?.let { level ->
        ConfirmDialog(
            title = tr(if (isSelf) "room.members.selfDemoteTitle" else "room.members.equalLevelTitle"),
            confirmLabel = tr("room.members.changeRole"),
            onConfirm = { set(level) },
            onDismiss = { confirmLevel = null },
            message = tr(if (isSelf) "room.members.selfDemoteWarning" else "room.members.equalLevelWarning"),
        )
    }
}
