package chat.mudrix.android.matrix

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.ui.tr
import chat.mudrix.core.ListDiff
import chat.mudrix.core.NotificationMode
import chat.mudrix.core.RoomSection
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.SpaceSummary
import chat.mudrix.core.Subscription
import chat.mudrix.core.MudrixClient

val RoomSummary.displayName: String get() = roomDisplayName(isDirect, dmUserName, name, canonicalAlias, id, dmUserId)

/** "(was Alice)" once everyone else has left, shown in italics */
val RoomSummary.title: String @Composable get() = if (isEmpty) tr("room.emptyWas", displayName) else displayName

/**
 * A DM is named after the other person: the SDK's own name reads "Empty Room (was X)" once they have left.
 * When their profile isn't known either, their username still says more than the room's id.
 */
internal fun roomDisplayName(
    isDirect: Boolean,
    dmUserName: String?,
    name: String?,
    canonicalAlias: String?,
    id: String,
    dmUserId: String? = null,
): String =
    (if (isDirect) dmUserName?.takeIf { it.isNotBlank() } else null)
        ?: name
        ?: canonicalAlias
        ?: (if (isDirect) dmUserId?.let(TimelineModel::localpart) else null)
        ?: id

/** Messages that notify under the room's notification setting (as on the web), or 1 when marked unread */
val RoomSummary.unreadCount: Int get() = if (unreadNotifications > 0) unreadNotifications.toInt() else if (markedUnread) 1 else 0
val RoomSummary.mentionCount: Int get() = unreadMentions.toInt()
/** Something new to read: unread main-timeline messages, a mention (threads included) or the marked-unread flag. Notification settings don't change it. */
val RoomSummary.isUnread: Boolean get() = unreadMentions > 0 || unreadMessages > 0 || markedUnread
/** "Mark as read" has something to do: the room or one of the user's threads in it is unread */
val RoomSummary.canMarkRead: Boolean get() = isUnread || unreadThreads > 0

sealed interface SidebarSelection {
    data object Home : SidebarSelection
    data object Dms : SidebarSelection
    data class Space(val id: String) : SidebarSelection
}

/** What a room or a group of rooms shows: a red badge with the unread mentions, else an accent dot when [unread] */
data class UnreadState(val unread: Boolean = false, val mentions: Int = 0) {
    val mention: Boolean get() = mentions > 0

    operator fun plus(other: UnreadState) = UnreadState(unread || other.unread, mentions + other.mentions)
}

class RoomListModel(val client: MudrixClient, private val scope: CoroutineScope) {
    var joinedRooms by mutableStateOf(listOf<RoomSummary>())
        private set
    var invites by mutableStateOf(listOf<RoomSummary>())
        private set

    /** Rooms you asked to join and are waiting on; they are not in [joinedRooms] */
    var knockedIds by mutableStateOf(setOf<String>())
        private set
    var mentionRooms by mutableStateOf(listOf<RoomSummary>())
        private set
    var spaces by mutableStateOf(listOf<SpaceSummary>())
        private set
    var allSpaces by mutableStateOf(listOf<SpaceSummary>())
        private set
    private val allSpaceList = mutableListOf<SpaceSummary>()
    var spaceRooms by mutableStateOf(mapOf<String, Set<String>>())
        private set
    var isLoaded by mutableStateOf(false)
        private set

    /** The rooms and what each space holds are known, so [spaceContaining] can answer */
    var spacesLoaded by mutableStateOf(false)
        private set
    private var spacesReceived = false
    var sections by mutableStateOf(listOf<RoomSection>())
        private set
    var roomTags by mutableStateOf(mapOf<String, Set<String>>())
        private set
    var favouriteOrder by mutableStateOf(mapOf<String, Double>())
        private set
    var homeOrder by mutableStateOf(listOf<String>())
        private set

    /** The whole list order: section tags, [ROOMS_ANCHOR] and [PEOPLE_ANCHOR] for the direct chats */
    var sectionOrder by mutableStateOf(listOf<String>())
        private set

    /** The DM screen's saved order, sections and pins (`io.github.kapsikkum.mudrix.room_list`) */
    var options by mutableStateOf(RoomListOptions())
        private set

    /** The spaces we are in and what they link to (from local state), refreshed shortly after rooms or spaces change */
    var graph by mutableStateOf(listOf<chat.mudrix.core.SpaceNode>())
        private set

    private var rooms = mutableListOf<RoomSummary>()
    private val spaceList = mutableListOf<SpaceSummary>()
    private var subscriptions = listOf<Subscription>()
    private var graphJob: Job? = null

    /** Unread mentions per room as the server counts them, for messages the local counts haven't loaded (see [refreshNotifications]) */
    private var serverMentions by mutableStateOf(mapOf<String, Int>())
    /** Rooms with unread thread replies, as the server's notifications show them */
    var threadRoomIds by mutableStateOf(setOf<String>())
        private set
    var notificationsLoaded by mutableStateOf(false)
        private set

    // The upstream base kept the order under its own name; it is read until the first save writes the Mudrix one
    private var mudrixHomeOrder: List<String>? = null
    private var upstreamHomeOrder: List<String>? = null

    fun start() {
        scope.launch { refreshNotifications() }
        subscriptions = listOf(
            client.watchRooms(5000) { diffs -> apply(diffs) },
            client.watchRoomSections { sections = it },
            client.watchRoomSectionOrder { sectionOrder = it },
            client.watchRoomAccountData("m.tag") { pairs -> applyTags(pairs) },
            client.watchAccountData(HOME_ORDER_EVENT) { content ->
                mudrixHomeOrder = roomIdsOf(content)
                homeOrder = mudrixHomeOrder ?: upstreamHomeOrder.orEmpty()
            },
            client.watchAccountData(UPSTREAM_HOME_ORDER_EVENT) { content ->
                upstreamHomeOrder = roomIdsOf(content)
                homeOrder = mudrixHomeOrder ?: upstreamHomeOrder.orEmpty()
            },
            client.watchAccountData(RoomListOptions.EVENT_TYPE) { content ->
                options = RoomListOptions.fromJson(content)
            },
            client.watchSpaces { diffs ->
                diffs.forEach { it.applyTo(spaceList) }
                spaces = spaceList.toList()
                spacesReceived = true
                refreshGraph()
            },
            client.watchAllSpaces { diffs ->
                diffs.forEach { it.applyTo(allSpaceList) }
                allSpaces = allSpaceList.toList()
            },
        )
    }

    fun stop() {
        subscriptions.forEach { it.cancel() }
        subscriptions = emptyList()
        graphJob?.cancel()
    }

    fun room(id: String): RoomSummary? = joinedRooms.firstOrNull { it.id == id }

    suspend fun accept(invite: RoomSummary) = client.acceptInvite(invite.id)

    suspend fun decline(invite: RoomSummary) = client.declineInvite(invite.id)

    private val notificationOverrides = mutableStateMapOf<String, NotificationMode?>()
    /** Called with a room id when its notification mode changes, so a ring can stop */
    var onNotificationModeChanged: ((String) -> Unit)? = null
    val linkNames = RoomLinkNames(client, scope)

    fun notificationMode(room: RoomSummary): NotificationMode? =
        if (room.id in notificationOverrides) notificationOverrides[room.id] else room.notificationMode

    suspend fun setNotificationMode(room: RoomSummary, mode: NotificationMode?) {
        val had = room.id in notificationOverrides
        val previous = notificationOverrides[room.id]
        notificationOverrides[room.id] = mode
        onNotificationModeChanged?.invoke(room.id)
        runCatching { client.setRoomNotificationMode(room.id, mode) }.onFailure {
            if (had) notificationOverrides[room.id] = previous else notificationOverrides.remove(room.id)
            onNotificationModeChanged?.invoke(room.id)
        }
    }

    /**
     * Marks a room read or unread; throws when the server refuses. Reading it goes through the client, not a timeline
     * (one would replace an open room's subscription), then drops its notifications and the server's mention count.
     */
    suspend fun setRead(room: RoomSummary, read: Boolean) {
        if (!read) {
            client.setMarkedUnread(room.id, true)
            return
        }
        markRead(room)
        clearMarkedUnread(room)
    }

    /** Sends the read receipts, then drops the room's notifications and mention count; throws when the server refuses */
    private suspend fun markRead(room: RoomSummary) {
        client.markRoomAsRead(room.id, !MudrixApplication.instance.prefs.sendReadReceipts)
        client.userId?.let { MessageNotifier.shared.clear(it, room.id) }
        forgetMentions(setOf(room.id))
    }

    /**
     * Drops the room's "marked unread" flag, only when it has one: sending the read receipts clears it in the core
     * too, so a request per room would only double the requests of a bulk mark-read.
     */
    private suspend fun clearMarkedUnread(room: RoomSummary) {
        if (room.markedUnread) client.setMarkedUnread(room.id, false)
    }

    suspend fun leave(room: RoomSummary) {
        runCatching { client.leave(room.id) }
    }

    /** Marks each room read, going on past failures; the first one is rethrown at the end */
    suspend fun markAsRead(rooms: List<RoomSummary>) {
        var failure: Exception? = null
        val done = mutableSetOf<String>()
        for (room in rooms) {
            try {
                markRead(room)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "couldn't mark ${room.id} as read", e)
                if (failure == null) failure = e
                continue
            }
            // Read (and its notifications gone) from here on, even if dropping the flag fails
            done += room.id
            try {
                clearMarkedUnread(room)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "couldn't drop the marked-unread flag of ${room.id}", e)
                if (failure == null) failure = e
            }
        }
        refreshNotifications()
        // The server may not have counted the new receipts yet
        forgetMentions(done)
        failure?.let { throw it }
    }

    /**
     * Marks rooms read in the model's scope, so closing the sheet or menu that asked doesn't stop it halfway.
     * Failures are logged.
     */
    fun markAsReadInBackground(rooms: List<RoomSummary>): Job = scope.launch {
        try {
            markAsRead(rooms)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "marking ${rooms.size} rooms as read failed", e)
        }
    }

    private fun forgetMentions(roomIds: Set<String>) {
        if (roomIds.isEmpty()) return
        serverMentions = serverMentions.withoutRooms(roomIds)
        mentionRooms = joinedRooms.filter { mentionCountOf(it) > 0 }
    }

    /** Unread mentions in the room: its own count, or the server's when that is higher */
    fun mentionCountOf(room: RoomSummary): Int = maxOf(room.mentionCount, serverMentions[room.id] ?: 0)

    /**
     * Asks the server for its notifications: the unread mentions, and the rooms with unread thread replies. The room
     * counts only see messages loaded since the app started, so older unread ones are found this way.
     */
    suspend fun refreshNotifications() {
        val highlights = runCatching { client.serverNotifications(true, NOTIFICATION_LIMIT) }.getOrNull()
        val all = runCatching { client.serverNotifications(false, NOTIFICATION_LIMIT) }.getOrNull()
        if (highlights != null) {
            serverMentions = highlights.filter { !it.read && it.threadRootId == null }.groupingBy { it.roomId }.eachCount()
        }
        if (all != null) {
            threadRoomIds = all.filter { !it.read && it.threadRootId != null }.mapTo(mutableSetOf()) { it.roomId }
        }
        notificationsLoaded = true
        mentionRooms = joinedRooms.filter { mentionCountOf(it) > 0 }
    }

    fun isJoined(roomId: String) = joinedRooms.any { it.id == roomId } || spaces.any { it.id == roomId }

    fun space(id: String): SpaceSummary? = spaces.firstOrNull { it.id == id }

    /** The header of a Modern category room [id]: its name (joined or not), its canonical alias, else [generic] */
    fun categoryHeaderOf(id: String, generic: String): String = categoryHeader(
        name = space(id)?.name ?: allSpaces.firstOrNull { it.id == id }?.name ?: room(id)?.name,
        canonicalAlias = room(id)?.canonicalAlias,
        generic = generic,
    )

    fun spaceContaining(roomId: String): SpaceSummary? =
        spaces.firstOrNull { spaceRooms[it.id]?.contains(roomId) == true } ?: createdIn[roomId]?.let(::space)

    /** The space of each room made here, which opens before the space's own list has it */
    private val createdIn = HashMap<String, String>()

    fun noteCreated(roomId: String, spaceId: String) {
        createdIn[roomId] = spaceId
    }

    /** The room's dot or mention badge, with the server's mention count when that is higher */
    fun unreadStateOf(room: RoomSummary): UnreadState {
        val mentions = mentionCountOf(room)
        return UnreadState(room.isUnread || mentions > 0, mentions)
    }

    fun unreadState(selection: SidebarSelection): UnreadState =
        rooms(selection).fold(UnreadState()) { state, room -> state + unreadStateOf(room) }

    fun rooms(selection: SidebarSelection): List<RoomSummary> = selectionRooms(selection).withoutArchived()

    /** Every room the selection covers, archived ones included; the list's groups split them */
    private fun selectionRooms(selection: SidebarSelection): List<RoomSummary> = when (selection) {
        SidebarSelection.Home -> {
            val inSpaces = spaceRooms.values.flatten().toSet()
            joinedRooms.filter { !it.isDirect && it.id !in inSpaces }
        }
        SidebarSelection.Dms -> joinedRooms.filter { it.isDirect }
        is SidebarSelection.Space -> {
            val ids = spaceRooms[selection.id] ?: emptySet()
            joinedRooms.filter { it.id in ids }
        }
    }

    /** The archived rooms of the screen, in the list's order; the Modern Home pane includes the DMs too */
    private fun archivedRooms(selection: SidebarSelection, includeDms: Boolean): List<RoomSummary> {
        val rooms =
            if (includeDms && selection == SidebarSelection.Home) {
                selectionRooms(SidebarSelection.Dms) + selectionRooms(selection)
            } else {
                selectionRooms(selection)
            }
        return rooms.filter { it.isArchived }.distinctBy { it.id }.sortedForRoomList(options)
    }

    /**
     * The list's groups. [includeDms] is the Modern shell's Home pane, or the Classic Home tab with
     * direct messages shown in Home, where the DMs and the rooms outside spaces share one screen.
     */
    fun groups(selection: SidebarSelection, includeDms: Boolean = false): List<RoomGroup> {
        val groups = when (selection) {
            SidebarSelection.Dms -> dmGroups()
            SidebarSelection.Home -> if (includeDms) modernHomeGroups() else roomGroups(selection, rooms(selection))
            is SidebarSelection.Space -> roomGroups(selection, rooms(selection))
        }
        return groups.withArchivedGroup(archivedRooms(selection, includeDms))
    }

    /** The DM screen: pinned DMs, favourites, then the rest in the chosen order. */
    private fun dmGroups(): List<RoomGroup> {
        val dms = rooms(SidebarSelection.Dms)
        val pinned = pinnedDms(dms)
        val pinnedIds = pinned.mapTo(mutableSetOf()) { it.id }
        val rest = dms.filter { it.id !in pinnedIds }
        val favourites =
            if (options.favouritesSection) rest.filter { it.isFavourite }.sortedWith(favouriteComparator())
            else emptyList()
        val favouriteIds = favourites.mapTo(mutableSetOf()) { it.id }
        return buildList {
            if (pinned.isNotEmpty()) add(RoomGroup(RoomGroup.Kind.Pinned, pinned))
            if (favourites.isNotEmpty()) add(RoomGroup(RoomGroup.Kind.Favourites, favourites))
            val others = rest.filter { it.id !in favouriteIds }.sortedForRoomList(options)
            if (others.isNotEmpty()) add(RoomGroup(RoomGroup.Kind.Dms, others))
        }
    }

    /** The Modern Home pane: pinned, favourites, DMs, then rooms, or one merged list. */
    private fun modernHomeGroups(): List<RoomGroup> {
        val dms = rooms(SidebarSelection.Dms)
        val home = rooms(SidebarSelection.Home)
        val pinned = pinnedDms(dms)
        val pinnedIds = pinned.mapTo(mutableSetOf()) { it.id }
        val favourites =
            if (options.favouritesSection) (dms + home).filter { it.id !in pinnedIds && it.isFavourite }.sortedWith(favouriteComparator())
            else emptyList()
        val favouriteIds = favourites.mapTo(mutableSetOf()) { it.id }
        val restDms = dms.filter { it.id !in pinnedIds && it.id !in favouriteIds }
        val restRooms = home.filter { it.id !in favouriteIds }
        val separate = options.separateRoomsAndDms || options.sort == RoomSortMode.Categorised
        return buildList {
            if (pinned.isNotEmpty()) add(RoomGroup(RoomGroup.Kind.Pinned, pinned))
            if (favourites.isNotEmpty()) add(RoomGroup(RoomGroup.Kind.Favourites, favourites))
            if (separate) {
                val dmGroup = restDms.takeIf { it.isNotEmpty() }?.let { RoomGroup(RoomGroup.Kind.Dms, it.sortedForRoomList(options)) }
                addAll(withDmsInListOrder(roomBlocks(SidebarSelection.Home, restRooms), dmGroup))
            } else {
                add(RoomGroup(RoomGroup.Kind.Rooms, (restDms + restRooms).sortedForRoomList(options)))
            }
        }
    }

    /**
     * Puts the direct messages where the account's list order has them ([PEOPLE_ANCHOR], as Element and the web
     * keep it): before the first section or rooms group listed after them, else above low priority. With no order
     * yet they stay first.
     */
    private fun withDmsInListOrder(blocks: List<RoomGroup>, dms: RoomGroup?): List<RoomGroup> {
        if (dms == null) return blocks
        val people = sectionOrder.indexOf(PEOPLE_ANCHOR)
        val at = if (people < 0) {
            0
        } else {
            val after = sectionOrder.drop(people + 1).toSet()
            blocks.indexOfFirst { it.isMovable && it.id in after }.takeIf { it >= 0 }
                ?: blocks.indexOfFirst { it.kind == RoomGroup.Kind.LowPriority }.takeIf { it >= 0 }
                ?: blocks.size
        }
        return blocks.toMutableList().apply { add(at, dms) }
    }

    /** Favourites, Matrix sections above and below the rooms, the rooms, then low priority. */
    private fun roomBlocks(selection: SidebarSelection, rooms: List<RoomSummary>): List<RoomGroup> {
        val context = sectionContext(selection)
        val favourites =
            if (options.favouritesSection) rooms.filter { it.isFavourite }.sortedWith(favouriteComparator())
            else emptyList()
        val favouriteIds = favourites.mapTo(mutableSetOf()) { it.id }
        val bySection = mutableMapOf<String, MutableList<RoomSummary>>()
        var rest = mutableListOf<RoomSummary>()
        val lowPriority = mutableListOf<RoomSummary>()
        for (room in rooms) {
            if (room.id in favouriteIds) continue
            val tag = sectionTag(room.id)
            if (tag != null) bySection.getOrPut(tag) { mutableListOf() }.add(room)
            else if (room.isLowPriority) lowPriority.add(room)
            else rest.add(room)
        }
        if (selection == SidebarSelection.Home && options.sort == RoomSortMode.Recent && homeOrder.isNotEmpty()) {
            val position = homeOrder.withIndex().associate { it.value to it.index }
            rest = rest.withIndex().sortedWith(
                compareBy<IndexedValue<RoomSummary>, Int?>(nullsLast()) { position[it.value.id] }.thenBy { it.index },
            ).map { it.value }.toMutableList()
        } else {
            rest = rest.sortedForRoomList(options).toMutableList()
        }
        val visible = sections.filter { it.tag in bySection || it.spaceId == context }
        fun block(above: Boolean) = visible.filter { it.aboveRooms == above }
            .map { RoomGroup(RoomGroup.Kind.Section(it), bySection[it.tag].orEmpty()) }
        return buildList {
            if (favourites.isNotEmpty()) add(RoomGroup(RoomGroup.Kind.Favourites, favourites))
            addAll(block(above = true))
            add(RoomGroup(RoomGroup.Kind.Rooms, rest))
            addAll(block(above = false))
            if (lowPriority.isNotEmpty()) {
                add(RoomGroup(RoomGroup.Kind.LowPriority, lowPriority.sortedForRoomList(options)))
            }
        }
    }

    private fun roomGroups(selection: SidebarSelection, rooms: List<RoomSummary>): List<RoomGroup> =
        roomBlocks(selection, rooms)

    private fun favouriteComparator(): Comparator<RoomSummary> =
        compareBy<RoomSummary, Double?>(nullsLast()) { favouriteOrder[it.id] }.thenBy { it.displayName.lowercase() }

    private fun pinnedDms(dms: List<RoomSummary>): List<RoomSummary> =
        options.pinnedUsers.mapNotNull { userId -> dms.firstOrNull { it.dmUserId == userId } }

    /**
     * Changes the DM screen's options in account data: [change] is applied to what the server has, so options set
     * elsewhere are kept, and nothing is written when it can't be read. The screen goes back when it can't be saved.
     */
    suspend fun changeOptions(change: (RoomListOptions) -> RoomListOptions) {
        val previous = options
        options = change(previous)
        runCatching {
            client.changeAccountData(listOf(RoomListOptions.EVENT_TYPE)) { content ->
                change(RoomListOptions.fromJson(content)).toJson()
            }
        }.onFailure { options = previous }
    }

    /** Pins or unpins a DM by its partner's user id, so the pin survives a room upgrade. */
    suspend fun setPinned(room: RoomSummary, pinned: Boolean) {
        val userId = room.dmUserId ?: return
        changeOptions { it.withPin(userId, pinned) }
    }

    fun isPinned(room: RoomSummary): Boolean = room.dmUserId?.let { it in options.pinnedUsers } == true

    fun sectionContext(selection: SidebarSelection) = (selection as? SidebarSelection.Space)?.id ?: HOME_SPACE

    fun sectionTag(roomId: String): String? {
        val tags = roomTags[roomId] ?: return null
        return sections.firstOrNull { it.tag in tags }?.tag
    }

    suspend fun moveGroup(anchor: String, offset: Int, groups: List<RoomGroup>) {
        val anchors = groups.filter { it.isMovable }.map { it.id }.toMutableList()
        val index = anchors.indexOf(anchor)
        if (index < 0 || index + offset !in anchors.indices) return
        java.util.Collections.swap(anchors, index, index + offset)
        client.setRoomSectionOrder(anchors)
    }

    suspend fun saveFavouriteOrder(roomIds: List<String>) {
        val count = roomIds.size.toDouble()
        val next = favouriteOrder.toMutableMap()
        roomIds.forEachIndexed { index, roomId ->
            val order = (index + 1) / (count + 1)
            if (next[roomId] == order) return@forEachIndexed
            next[roomId] = order
            favouriteOrder = next.toMap()
            runCatching { client.setFavouriteOrder(roomId, order) }
        }
    }

    suspend fun saveHomeOrder(roomIds: List<String>) {
        mudrixHomeOrder = roomIds
        homeOrder = roomIds
        runCatching { client.setAccountData(HOME_ORDER_EVENT, JsonObject(mapOf("rooms" to JsonArray(roomIds.map { JsonPrimitive(it) })))) }
    }

    private fun applyTags(pairs: List<List<JsonElement>>) {
        val tags = mutableMapOf<String, Set<String>>()
        val orders = mutableMapOf<String, Double>()
        for (pair in pairs) {
            val roomId = (pair.getOrNull(0) as? JsonPrimitive)?.content ?: continue
            val names = ((pair.getOrNull(1) as? JsonObject)?.get("tags") as? JsonObject) ?: continue
            tags[roomId] = names.keys
            ((names["m.favourite"] as? JsonObject)?.get("order") as? JsonPrimitive)?.doubleOrNull?.let { orders[roomId] = it }
        }
        roomTags = tags
        favouriteOrder = orders
    }

    private fun apply(diffs: List<ListDiff<RoomSummary>>) {
        val previousModes = joinedRooms.associate { it.id to notificationMode(it) }
        diffs.forEach { it.applyTo(rooms) }
        joinedRooms = rooms.filter { !it.isInvite && !it.isKnocked }
        knockedIds = rooms.filter { it.isKnocked && !it.isInvite }.mapTo(mutableSetOf()) { it.id }
        joinedRooms.forEach { room ->
            if (room.id in notificationOverrides && notificationOverrides[room.id] == room.notificationMode) {
                notificationOverrides.remove(room.id)
            }
        }
        joinedRooms.forEach { room ->
            if (previousModes[room.id] != notificationMode(room)) onNotificationModeChanged?.invoke(room.id)
        }
        invites = rooms.filter { it.isInvite }
        mentionRooms = joinedRooms.filter { mentionCountOf(it) > 0 }
        isLoaded = true
        refreshGraph()
    }

    /** The space graph comes from local state; refresh it shortly after rooms or spaces change */
    fun refreshGraph() {
        graphJob?.cancel()
        graphJob = scope.launch {
            if (spacesLoaded) delay(150)
            val graph = runCatching { client.spaceGraph() }.getOrNull() ?: return@launch
            this@RoomListModel.graph = graph
            val children = graph.associate { node -> node.spaceId to node.children.map { it.roomId } }
            fun descendants(id: String, seen: MutableSet<String>) {
                for (child in children[id].orEmpty()) if (seen.add(child)) descendants(child, seen)
            }
            spaceRooms = spaces.associate { space ->
                space.id to mutableSetOf<String>().also { descendants(space.id, it) }
            }
            if (isLoaded && spacesReceived) spacesLoaded = true
        }
    }
}

data class RoomGroup(val kind: Kind, val rooms: List<RoomSummary>) {
    sealed interface Kind {
        /** DMs whose partner is pinned in the room list options */
        data object Pinned : Kind
        data object Favourites : Kind
        data class Section(val section: RoomSection) : Kind

        /** The direct messages of the Modern Home pane, or the Classic DMs tab */
        data object Dms : Kind
        data object Rooms : Kind

        /** Rooms tagged `m.lowpriority` that are in no section; always last, not movable */
        data object LowPriority : Kind

        /** Rooms tagged `u.archived`; always last, not movable, and collapsed until opened */
        data object Archived : Kind
    }

    /** Sections and the room list itself can be moved up and down; the rest stay put */
    val isMovable: Boolean get() = kind == Kind.Rooms || kind is Kind.Section

    val id: String
        get() = when (kind) {
            Kind.Pinned -> "pinned"
            Kind.Favourites -> "favourites"
            Kind.Dms -> "dms"
            Kind.LowPriority -> "low-priority"
            Kind.Archived -> "archived"
            is Kind.Section -> kind.section.tag
            Kind.Rooms -> ROOMS_ANCHOR
        }
}

/** The rooms the main groups show: archived ones leave them for the [RoomGroup.Kind.Archived] group */
internal fun List<RoomSummary>.withoutArchived(): List<RoomSummary> = filter { !it.isArchived }

/** Appends the Archived group last, only when it has rooms */
internal fun List<RoomGroup>.withArchivedGroup(archived: List<RoomSummary>): List<RoomGroup> =
    if (archived.isEmpty()) this else this + RoomGroup(RoomGroup.Kind.Archived, archived)

/** The server's mention counts without the rooms just marked read */
internal fun Map<String, Int>.withoutRooms(roomIds: Set<String>): Map<String, Int> = filterKeys { it !in roomIds }

const val ROOMS_ANCHOR = "chats"

/** Where the direct chats in no section sit in the list order (Element's name for them) */
const val PEOPLE_ANCHOR = "im.vector.fake.direct"
private const val TAG = "RoomListModel"
const val HOME_SPACE = "home-space"
private const val NOTIFICATION_LIMIT = 100L
private val HOME_ORDER_EVENT = Namespace.mudrixKey("home_order")
private val UPSTREAM_HOME_ORDER_EVENT = Namespace.upstreamKey("home_order")

/** The room ids of a home order event; null when there is no such event */
private fun roomIdsOf(content: JsonElement?): List<String>? =
    (content as? JsonObject)?.let { event ->
        (event["rooms"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.orEmpty()
    }

/** Names of rooms the user isn't in, for links to them; each is asked of the server once, in the background */
class RoomLinkNames(private val client: MudrixClient, private val scope: CoroutineScope) {
    private val names = mutableStateMapOf<String, String>()
    private val started = mutableSetOf<String>()

    /** Goes up with each name that arrives, for text that is built once and must be rebuilt then */
    var version by mutableStateOf(0)
        private set

    fun name(roomId: String, via: List<String>): String? {
        names[roomId]?.let { return it }
        if (!started.add(roomId)) return null
        scope.launch {
            runCatching { client.roomLinkName(roomId, via.ifEmpty { null }) }.getOrNull()?.let {
                names[roomId] = it
                version++
            }
        }
        return null
    }
}
