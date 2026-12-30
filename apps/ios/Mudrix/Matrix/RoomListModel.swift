import Foundation
import MudrixCore

/// A DM is named after the other person: the SDK's own name reads "Empty Room (was X)" once they have left.
/// When their profile isn't known either, their username still says more than the room's id.
func roomDisplayName(isDirect: Bool, dmUserName: String?, dmUserId: String? = nil, name: String?, canonicalAlias: String?,
                     id: String) -> String {
    if isDirect, let partner = dmUserName, !partner.isEmpty { return partner }
    return name ?? canonicalAlias ?? (isDirect ? dmUserId.map(TimelineModel.localpart) : nil) ?? id
}

extension RoomSummary: @retroactive Identifiable {
    var displayName: String {
        roomDisplayName(isDirect: isDirect, dmUserName: dmUserName, dmUserId: dmUserId, name: name,
                        canonicalAlias: canonicalAlias, id: id)
    }
    /// "(was Alice)" once everyone else has left, shown in italics
    var title: String { isEmpty ? L10n.format("room.emptyWas", displayName) : displayName }
    /// Messages that notify under the room's notification setting (as on the web), or 1 when marked unread
    var unreadCount: Int { unreadNotifications > 0 ? unreadNotifications : markedUnread ? 1 : 0 }
    var mentionCount: Int { unreadMentions }
    /// Something new to read: unread main-timeline messages, a mention (threads included) or the
    /// marked-unread flag. Notification settings don't change it.
    var isUnread: Bool { unreadMentions > 0 || unreadMessages > 0 || markedUnread }
    /// "Mark as read" has something to do: the room or one of the user's threads in it is unread
    var canMarkRead: Bool { isUnread || unreadThreads > 0 }
}

extension SpaceSummary: @retroactive Identifiable {}

enum SidebarSelection: Hashable {
    case home
    case dms
    case space(String)
}

struct RoomGroup: Identifiable {
    enum Kind {
        /// DMs whose partner is pinned in the room list options
        case pinned
        case favourites
        case section(RoomSection)
        /// The direct messages of the Modern Home pane, or the Classic DMs tab
        case dms
        case rooms
        /// Rooms flagged low priority that are in no section; always last, not movable
        case lowPriority
        /// Rooms tagged `u.archived`; always last, not movable, and collapsed until opened
        case archived
        /// The rooms of one subspace of the open space, under the subspace's name; not movable
        case subspace(SpaceSection)
    }

    let kind: Kind
    let rooms: [RoomSummary]

    var isSection: Bool { if case .section = kind { true } else { false } }

    var id: String {
        switch kind {
        case .pinned: "pinned"
        case .favourites: "favourites"
        case .section(let section): section.tag
        case .dms: "dms"
        case .rooms: RoomListModel.roomsAnchor
        case .lowPriority: "low-priority"
        case .archived: "archived"
        case .subspace(let section): section.spaceId
        }
    }
}

/// What a room or a group of rooms shows: a red badge with the unread mentions, else an accent dot
/// when `unread`
struct UnreadState {
    var unread = false
    var mentions = 0
    var mention: Bool { mentions > 0 }

    mutating func add(_ other: UnreadState) {
        unread = unread || other.unread
        mentions += other.mentions
    }
}

@MainActor
final class RoomListModel: ObservableObject {
    @Published private(set) var joinedRooms: [RoomSummary] = [] { didSet { roomsCache = [:] } }
    @Published private(set) var invites: [RoomSummary] = []
    /// Rooms asked to join by knocking, waiting for an answer
    @Published private(set) var knockedIds: Set<String> = []
    @Published private(set) var mentionRooms: [RoomSummary] = []
    /// Notification settings just picked here, shown until the room list catches up (as on the web)
    @Published private var notificationOverrides: [String: NotificationMode?] = [:]
    @Published private(set) var spaces: [SpaceSummary] = []
    /// The space tree (children with their `order`), for the Modern list and the roles chain
    @Published private(set) var graph: [SpaceNode] = []
    @Published private(set) var spaceRooms: [String: Set<String>] = [:] { didSet { roomsCache = [:] } }
    /// The space of each room made here, which opens before the space's own list has it
    private var createdIn: [String: String] = [:]
    /// Each space's room list split by subspace (the space itself first), from the core
    @Published private(set) var spaceSections: [String: [SpaceSection]] = [:]
    /// Every joined space, subspaces included
    @Published private(set) var allSpaces: [SpaceSummary] = []
    @Published private(set) var isLoaded = false
    /// What the app icon's badge shows
    var unreadTotal: Int { joinedRooms.reduce(0) { $0 + Int($1.unreadCount) } }
    @Published private(set) var sections: [RoomSection] = []
    @Published private(set) var roomTags: [String: Set<String>] = [:]
    @Published private(set) var favouriteOrder: [String: Double] = [:]
    @Published private(set) var homeOrder: [String] = []
    /// The whole list order: section tags, `roomsAnchor` and `peopleAnchor` for the direct chats
    @Published private(set) var sectionOrder: [String] = []
    weak var prefs: AppPreferences?
    /// The DM screen's saved order, sections and pins (`io.github.kapsikkum.mudrix.room_list`)
    @Published private(set) var options = RoomListOptions()
    /// Unread mentions per room as the server counts them, for messages the local counts haven't loaded (see `refreshNotifications()`).
    @Published private(set) var serverMentions: [String: Int] = [:]
    /// Rooms with unread thread replies, as the server's notifications show them.
    @Published private(set) var threadRoomIds: Set<String> = []
    /// Told the rooms just marked read here (`MessageNotifier` clears their notifications and the badge)
    var onMarkedRead: (@MainActor ([String]) -> Void)?
    /// Told when a room's notification mode changes, so a ring can stop or start
    var onNotificationModeChanged: (@MainActor (String) -> Void)?

    static let roomsAnchor = "chats"
    /// Where the direct chats in no section sit in the list order (Element's name for them)
    static let peopleAnchor = "im.vector.fake.direct"
    static let homeSpace = "home-space"
    private static let notificationLimit = 100
    private static let homeOrderEvent = Namespace.mudrixKey("home_order")
    /// The upstream base kept the order under its own name; it is read until the first save writes the Mudrix one
    private static let upstreamHomeOrderEvent = Namespace.upstreamKey("home_order")
    private var mudrixHomeOrder: [String]?
    private var upstreamHomeOrder: [String]?

    let client: MudrixClient
    /// Names of rooms the user isn't in, for links to them
    let linkNames: RoomLinkNames
    private var rooms: [RoomSummary] = []
    /// rooms(for:) runs for every space in the sidebar and again for the open list on each evaluation;
    /// it only changes with the rooms or the space graph
    private var roomsCache: [SidebarSelection: [RoomSummary]] = [:]
    private var subscriptions: [Subscription] = []
    private var graphTask: Task<Void, Never>?
    /// Room updates kept back while a room slides in or out
    private var heldDiffs: [ListDiff<RoomSummary>]?
    private var notificationsTask: Task<Void, Never>?
    private var roomsReceived = false
    private var spacesReceived = false

    init(client: MudrixClient) {
        self.client = client
        linkNames = RoomLinkNames(client: client)
    }

    func start() {
        notificationsTask = Task { [weak self] in await self?.refreshNotifications() }
        subscriptions = [
            client.watchRooms(pageSize: 5000) { [weak self] diffs in
                MainActor.assumeIsolated { self?.apply(diffs) }
            },
            client.watchRoomSections { [weak self] sections in
                MainActor.assumeIsolated { self?.sections = sections }
            },
            client.watchRoomSectionOrder { [weak self] order in
                MainActor.assumeIsolated { self?.sectionOrder = order }
            },
            client.watchRoomAccountData(eventType: "m.tag") { [weak self] pairs in
                MainActor.assumeIsolated { self?.applyTags(pairs) }
            },
            client.watchAccountData(eventType: Self.homeOrderEvent) { [weak self] content in
                MainActor.assumeIsolated {
                    self?.mudrixHomeOrder = Self.roomIds(in: content)
                    self?.updateHomeOrder()
                }
            },
            client.watchAccountData(eventType: Self.upstreamHomeOrderEvent) { [weak self] content in
                MainActor.assumeIsolated {
                    self?.upstreamHomeOrder = Self.roomIds(in: content)
                    self?.updateHomeOrder()
                }
            },
            client.watchAccountData(eventType: RoomListOptions.eventType) { [weak self] content in
                MainActor.assumeIsolated { self?.options = RoomListOptions(content: content) }
            },
            client.watchSpaces { [weak self] diffs in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    diffs.forEach { $0.apply(to: &self.spaces) }
                    self.spacesReceived = true
                    self.refreshGraph()
                }
            },
            client.watchAllSpaces { [weak self] diffs in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    diffs.forEach { $0.apply(to: &self.allSpaces) }
                }
            },
        ]
    }

    func stop() {
        subscriptions.forEach { $0.cancel() }
        subscriptions = []
        graphTask?.cancel()
        notificationsTask?.cancel()
        notificationsTask = nil
        serverMentions = [:]
        threadRoomIds = []
    }

    func room(id: String) -> RoomSummary? {
        joinedRooms.first { $0.id == id }
    }

    func accept(_ invite: RoomSummary) async throws {
        try await client.acceptInvite(roomId: invite.id)
    }

    func decline(_ invite: RoomSummary) async throws {
        try await client.declineInvite(roomId: invite.id)
    }

    /// Whether the change reached the server. A failed read (e.g. offline) leaves the room's
    /// notifications, mentions and badge alone, since the room is still unread there.
    @discardableResult
    func setRead(_ room: RoomSummary, read: Bool) async -> Bool {
        guard read else {
            do {
                try await client.setMarkedUnread(roomId: room.id, unread: true)
                return true
            } catch {
                NSLog("RoomList: couldn't mark %@ unread: %@", room.id, String(describing: error))
                return false
            }
        }
        guard await sendRead(room) else { return false }
        markedRead([room.id])
        return true
    }

    /// Sends the read receipt through the client itself: a timeline built here would replace the
    /// open room's sync subscription. Whether the receipt was sent: only then is the room read.
    private func sendRead(_ room: RoomSummary) async -> Bool {
        do {
            try await client.markRoomAsRead(roomId: room.id, _private: prefs?.sendReadReceipts == false)
        } catch {
            NSLog("RoomList: couldn't mark %@ read: %@", room.id, String(describing: error))
            return false
        }
        // The receipt drops the "marked unread" flag as well; this only makes sure of it, so a
        // failure here doesn't make the read itself fail
        if room.markedUnread {
            do {
                try await client.setMarkedUnread(roomId: room.id, unread: false)
            } catch {
                NSLog("RoomList: couldn't clear the unread mark of %@: %@", room.id, String(describing: error))
            }
        }
        return true
    }

    /// The server's mention counts for the rooms are stale now, and their notifications and the
    /// badge follow at once instead of waiting for the room list to catch up
    private func markedRead(_ roomIds: [String]) {
        for id in roomIds { serverMentions[id] = nil }
        mentionRooms = joinedRooms.filter { mentionCount(of: $0) > 0 }
        onMarkedRead?(roomIds)
    }

    func notificationMode(of room: RoomSummary) -> NotificationMode? {
        if let override = notificationOverrides[room.id] { return override }
        return room.notificationMode
    }

    func setNotificationMode(_ room: RoomSummary, _ mode: NotificationMode?) async {
        let previous = notificationOverrides[room.id]
        notificationOverrides[room.id] = .some(mode)
        onNotificationModeChanged?(room.id)
        do {
            try await client.setRoomNotificationMode(roomId: room.id, mode: mode)
        } catch {
            notificationOverrides[room.id] = previous
            onNotificationModeChanged?(room.id)
        }
    }

    func leave(_ room: RoomSummary) async {
        try? await client.leave(roomId: room.id)
    }

    func markAsRead(_ rooms: [RoomSummary]) async {
        var read: [String] = []
        for room in rooms {
            if await sendRead(room) { read.append(room.id) }
        }
        if !read.isEmpty { markedRead(read) }
        await refreshNotifications()
    }

    /// Unread mentions in the room: its own count, or the server's when that is higher
    func mentionCount(of room: RoomSummary) -> Int {
        max(room.mentionCount, serverMentions[room.id] ?? 0)
    }

    /// Asks the server for its notifications: the unread mentions, and the rooms with unread thread replies.
    /// The room counts only see messages loaded since the app started, so older unread ones are found this way.
    func refreshNotifications() async {
        let highlights = try? await client.serverNotifications(highlights: true, limit: Self.notificationLimit)
        let all = try? await client.serverNotifications(highlights: false, limit: Self.notificationLimit)
        guard !Task.isCancelled else { return }
        if let highlights {
            serverMentions = Dictionary(
                highlights.filter { !$0.read && $0.threadRootId == nil }.map { ($0.roomId, 1) },
                uniquingKeysWith: +
            )
        }
        if let all {
            threadRoomIds = Set(all.filter { !$0.read && $0.threadRootId != nil }.map(\.roomId))
        }
        mentionRooms = joinedRooms.filter { mentionCount(of: $0) > 0 }
    }

    var allJoinedRooms: [RoomSummary] { joinedRooms }

    func isJoined(_ roomId: String) -> Bool {
        joinedRooms.contains { $0.id == roomId } || spaces.contains { $0.id == roomId }
    }

    func space(id: String) -> SpaceSummary? {
        spaces.first { $0.id == id }
    }

    func space(containing roomId: String) -> SpaceSummary? {
        spaces.first { spaceRooms[$0.id]?.contains(roomId) == true } ?? createdIn[roomId].flatMap { space(id: $0) }
    }

    func noteCreated(_ roomId: String, in spaceId: String) {
        createdIn[roomId] = spaceId
    }

    /// The room's dot or mention badge, with the server's mention count when that is higher
    func unreadState(of room: RoomSummary) -> UnreadState {
        let mentions = mentionCount(of: room)
        return UnreadState(unread: room.isUnread || mentions > 0, mentions: mentions)
    }

    func unreadState(of selection: SidebarSelection) -> UnreadState {
        rooms(for: selection).reduce(into: UnreadState()) { $0.add(unreadState(of: $1)) }
    }

    /// The rooms the selection covers, archived ones left out; the list's Archived group holds those
    func rooms(for selection: SidebarSelection) -> [RoomSummary] {
        withoutArchived(selectionRooms(for: selection))
    }

    /// Every room the selection covers, archived ones included (the Modern list reads their state too)
    func roomsIncludingArchived(for selection: SidebarSelection) -> [RoomSummary] {
        selectionRooms(for: selection)
    }

    /// Every room the selection covers, archived ones included; the list's groups split them
    private func selectionRooms(for selection: SidebarSelection) -> [RoomSummary] {
        if let cached = roomsCache[selection] { return cached }
        let result = computeRooms(for: selection)
        roomsCache[selection] = result
        return result
    }

    /// The archived rooms of the screen, in the list's order; the Modern Home pane includes the DMs too
    private func archivedRooms(for selection: SidebarSelection, includeDms: Bool) -> [RoomSummary] {
        var rooms = selectionRooms(for: selection)
        if includeDms, selection == .home { rooms += selectionRooms(for: .dms) }
        var seen = Set<String>()
        return rooms.filter { $0.isArchived && seen.insert($0.id).inserted }.sortedForRoomList(options)
    }

    private func computeRooms(for selection: SidebarSelection) -> [RoomSummary] {
        switch selection {
        case .home:
            let inSpaces = spaceRooms.values.reduce(into: Set<String>()) { $0.formUnion($1) }
            return joinedRooms.filter { !$0.isDirect && !inSpaces.contains($0.id) }
        case .dms:
            return joinedRooms.filter(\.isDirect)
        case .space(let id):
            let ids = spaceRooms[id] ?? []
            return joinedRooms.filter { ids.contains($0.id) }
        }
    }

    /// The list's groups. `includeDms` is the Modern shell's Home pane, or the Classic Home tab with
    /// direct messages shown in Home, where the DMs and the rooms outside spaces share one screen.
    /// The Archived group is appended last, only when it has rooms.
    func groups(for selection: SidebarSelection, includeDms: Bool = false) -> [RoomGroup] {
        let groups: [RoomGroup]
        switch selection {
        case .dms:
            groups = dmGroups()
        case .home:
            groups = includeDms ? modernHomeGroups() : roomBlocks(.home, rooms: rooms(for: .home))
        case .space:
            groups = roomBlocks(selection, rooms: rooms(for: selection))
        }
        return withArchivedGroup(groups, archivedRooms(for: selection, includeDms: includeDms))
    }

    /// The DM screen: pinned DMs, favourites, then the rest in the chosen order.
    private func dmGroups() -> [RoomGroup] {
        let dms = rooms(for: .dms)
        let pinned = pinnedDms(dms)
        let pinnedIds = Set(pinned.map(\.id))
        let rest = dms.filter { !pinnedIds.contains($0.id) }
        let favourites = options.favouritesSection ? sortedFavourites(rest.filter(\.isFavourite)) : []
        let favouriteIds = Set(favourites.map(\.id))
        var groups: [RoomGroup] = []
        if !pinned.isEmpty { groups.append(RoomGroup(kind: .pinned, rooms: pinned)) }
        if !favourites.isEmpty { groups.append(RoomGroup(kind: .favourites, rooms: favourites)) }
        let others = rest.filter { !favouriteIds.contains($0.id) }.sortedForRoomList(options)
        if !others.isEmpty { groups.append(RoomGroup(kind: .dms, rooms: others)) }
        return groups
    }

    /// The Modern Home pane: pinned, favourites, DMs, then rooms, or one merged list.
    private func modernHomeGroups() -> [RoomGroup] {
        let dms = rooms(for: .dms)
        let home = rooms(for: .home)
        let pinned = pinnedDms(dms)
        let pinnedIds = Set(pinned.map(\.id))
        let favourites = options.favouritesSection
            ? sortedFavourites((dms + home).filter { !pinnedIds.contains($0.id) && $0.isFavourite })
            : []
        let favouriteIds = Set(favourites.map(\.id))
        let restDms = dms.filter { !pinnedIds.contains($0.id) && !favouriteIds.contains($0.id) }
        let restRooms = home.filter { !favouriteIds.contains($0.id) }
        let separate = options.separateRoomsAndDms || options.sort == .categorised
        var groups: [RoomGroup] = []
        if !pinned.isEmpty { groups.append(RoomGroup(kind: .pinned, rooms: pinned)) }
        if !favourites.isEmpty { groups.append(RoomGroup(kind: .favourites, rooms: favourites)) }
        if separate {
            let dmGroup = restDms.isEmpty ? nil : RoomGroup(kind: .dms, rooms: restDms.sortedForRoomList(options))
            groups += withDmsInListOrder(roomBlocks(.home, rooms: restRooms), dmGroup)
        } else {
            groups.append(RoomGroup(kind: .rooms, rooms: (restDms + restRooms).sortedForRoomList(options)))
        }
        return groups
    }

    /// Puts the direct messages where the account's list order has them (`peopleAnchor`, as Element and the web
    /// keep it): before the first section or rooms group listed after them, else above low priority. With no order
    /// yet they stay first.
    private func withDmsInListOrder(_ blocks: [RoomGroup], _ dms: RoomGroup?) -> [RoomGroup] {
        guard let dms else { return blocks }
        var result = blocks
        guard let people = sectionOrder.firstIndex(of: Self.peopleAnchor) else {
            result.insert(dms, at: 0)
            return result
        }
        let after = Set(sectionOrder[(people + 1)...])
        func movable(_ group: RoomGroup) -> Bool {
            switch group.kind {
            case .section, .rooms: return true
            default: return false
            }
        }
        func isLowPriority(_ group: RoomGroup) -> Bool {
            if case .lowPriority = group.kind { return true }
            return false
        }
        let at = blocks.firstIndex { movable($0) && after.contains($0.id) }
            ?? blocks.firstIndex { isLowPriority($0) }
            ?? blocks.count
        result.insert(dms, at: at)
        return result
    }

    /// Favourites, Matrix sections above and below the rooms, the rooms, then low priority.
    private func roomBlocks(_ selection: SidebarSelection, rooms: [RoomSummary]) -> [RoomGroup] {
        let context = sectionContext(selection)
        let favourites = options.favouritesSection ? sortedFavourites(rooms.filter(\.isFavourite)) : []
        let favouriteIds = Set(favourites.map(\.id))
        var bySection: [String: [RoomSummary]] = [:]
        var rest: [RoomSummary] = []
        var lowPriority: [RoomSummary] = []
        for room in rooms where !favouriteIds.contains(room.id) {
            let tag = sectionTag(of: room.id)
            if RoomMenu.inLowPriorityGroup(flagged: room.isLowPriority, isFavourite: room.isFavourite, sectionTag: tag) {
                lowPriority.append(room)
            } else if let tag {
                bySection[tag, default: []].append(room)
            } else {
                rest.append(room)
            }
        }
        if selection == .home, options.sort == .recent, !homeOrder.isEmpty {
            let position = Dictionary(homeOrder.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
            rest = rest.enumerated().sorted { a, b in
                switch (position[a.element.id], position[b.element.id]) {
                case let (x?, y?): return x < y
                case (_?, nil): return true
                case (nil, _?): return false
                default: return a.offset < b.offset
                }
            }.map(\.element)
        } else {
            rest = rest.sortedForRoomList(options)
        }
        let visible = sections.filter { bySection[$0.tag] != nil || $0.spaceId == context }
        func block(above: Bool) -> [RoomGroup] {
            visible.filter { $0.aboveRooms == above }.map { RoomGroup(kind: .section($0), rooms: bySection[$0.tag] ?? []) }
        }
        // A space's rooms that belong to one of its subspaces get a group per subspace, in the list's own order
        var subspaces: [RoomGroup] = []
        if case .space(let id) = selection, let spaceSections = spaceSections[id], spaceSections.count > 1 {
            var claimed = Set<String>()
            for section in spaceSections.dropFirst() {
                let ids = Set(section.roomIds)
                let rooms = rest.filter { ids.contains($0.id) }
                claimed.formUnion(rooms.map(\.id))
                if !rooms.isEmpty { subspaces.append(RoomGroup(kind: .subspace(section), rooms: rooms)) }
            }
            rest = rest.filter { !claimed.contains($0.id) }
        }
        var groups: [RoomGroup] = []
        if !favourites.isEmpty { groups.append(RoomGroup(kind: .favourites, rooms: favourites)) }
        groups += block(above: true)
        groups.append(RoomGroup(kind: .rooms, rooms: rest))
        groups += block(above: false)
        groups += subspaces
        if !lowPriority.isEmpty {
            groups.append(RoomGroup(kind: .lowPriority, rooms: lowPriority.sortedForRoomList(options)))
        }
        return groups
    }

    private func sortedFavourites(_ rooms: [RoomSummary]) -> [RoomSummary] {
        rooms.sorted { a, b in
            switch (favouriteOrder[a.id], favouriteOrder[b.id]) {
            case let (x?, y?) where x != y: return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.displayName.localizedCompare(b.displayName) == .orderedAscending
            }
        }
    }

    private func pinnedDms(_ dms: [RoomSummary]) -> [RoomSummary] {
        options.pinnedUsers.compactMap { id in dms.first { $0.dmUserId == id } }
    }

    /// Changes the DM screen's options in account data: `change` is applied to what the server has, so options set
    /// elsewhere are kept, and nothing is written when it cannot be read. The screen goes back when it cannot be saved.
    func changeOptions(_ change: @escaping (inout RoomListOptions) -> Void) async {
        let previous = options
        var next = previous
        change(&next)
        options = next
        do {
            try await client.changeAccountData([RoomListOptions.eventType]) { content in
                var server = RoomListOptions(content: content)
                change(&server)
                return server.content
            }
        } catch {
            options = previous
        }
    }

    /// Pins or unpins a DM by its partner's user id, so the pin survives a room upgrade.
    func setPinned(_ room: RoomSummary, pinned: Bool) async {
        guard let userId = room.dmUserId else { return }
        await changeOptions { $0 = $0.withPin(userId, pinned: pinned) }
    }

    func isPinned(_ room: RoomSummary) -> Bool {
        guard let userId = room.dmUserId else { return false }
        return options.pinnedUsers.contains(userId)
    }

    func sectionContext(_ selection: SidebarSelection) -> String {
        if case .space(let id) = selection { return id }
        return Self.homeSpace
    }

    func sectionTag(of roomId: String) -> String? {
        guard let tags = roomTags[roomId] else { return nil }
        return sections.first { tags.contains($0.tag) }?.tag
    }

    func moveGroup(_ anchor: String, by offset: Int, in groups: [RoomGroup]) async throws {
        var anchors = groups.compactMap { group -> String? in
            switch group.kind {
            case .pinned, .favourites, .dms, .lowPriority, .archived, .subspace: return nil
            default: return group.id
            }
        }
        guard let index = anchors.firstIndex(of: anchor), anchors.indices.contains(index + offset) else { return }
        anchors.swapAt(index, index + offset)
        try await client.setRoomSectionOrder(tags: anchors)
    }

    func saveFavouriteOrder(_ roomIds: [String]) async {
        let count = Double(roomIds.count)
        for (index, roomId) in roomIds.enumerated() {
            let order = Double(index + 1) / (count + 1)
            guard favouriteOrder[roomId] != order else { continue }
            favouriteOrder[roomId] = order
            try? await client.setFavouriteOrder(roomId: roomId, order: order)
        }
    }

    private static func roomIds(in content: JSONValue?) -> [String]? {
        guard case .object(let fields)? = content, case .array(let rooms)? = fields["rooms"] else { return nil }
        return rooms.compactMap { item in
            if case .string(let id) = item { return id }
            return nil
        }
    }

    private func updateHomeOrder() {
        homeOrder = mudrixHomeOrder ?? upstreamHomeOrder ?? []
    }

    func saveHomeOrder(_ roomIds: [String]) async {
        mudrixHomeOrder = roomIds
        homeOrder = roomIds
        try? await client.setAccountData(eventType: Self.homeOrderEvent,
                                         content: .object(["rooms": .array(roomIds.map { .string($0) })]))
    }

    private func applyTags(_ pairs: [[JSONValue]]) {
        var tags: [String: Set<String>] = [:]
        var orders: [String: Double] = [:]
        for pair in pairs {
            guard pair.count == 2, case .string(let roomId) = pair[0],
                  case .object(let content) = pair[1], case .object(let names)? = content["tags"] else { continue }
            tags[roomId] = Set(names.keys)
            if case .object(let favourite)? = names["m.favourite"], case .number(let order)? = favourite["order"] {
                orders[roomId] = order
            }
        }
        roomTags = tags
        favouriteOrder = orders
    }

    func holdUpdates(_ hold: Bool) {
        if hold {
            heldDiffs = heldDiffs ?? []
        } else if let diffs = heldDiffs {
            heldDiffs = nil
            if !diffs.isEmpty { apply(diffs) }
        }
    }

    private func apply(_ diffs: [ListDiff<RoomSummary>]) {
        guard heldDiffs == nil else {
            heldDiffs?.append(contentsOf: diffs)
            return
        }
        var previousModes: [String: NotificationMode] = [:]
        for room in joinedRooms {
            if let mode = notificationMode(of: room) { previousModes[room.id] = mode }
        }
        diffs.forEach { $0.apply(to: &rooms) }
        joinedRooms = rooms.filter { !$0.isInvite && !$0.isKnocked }
        knockedIds = Set(rooms.filter { $0.isKnocked && !$0.isInvite }.map(\.id))
        notificationOverrides = notificationOverrides.filter { id, mode in
            joinedRooms.first { $0.id == id }?.notificationMode != mode
        }
        for room in joinedRooms where previousModes[room.id] != notificationMode(of: room) {
            onNotificationModeChanged?(room.id)
        }
        invites = rooms.filter(\.isInvite)
        mentionRooms = joinedRooms.filter { mentionCount(of: $0) > 0 }
        roomsReceived = true
        refreshGraph()
    }

    /// The space graph comes from local state; refresh it shortly after rooms or spaces change
    func refreshGraph() {
        graphTask?.cancel()
        let delay: Duration = isLoaded ? .milliseconds(150) : .zero
        graphTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard let self, !Task.isCancelled else { return }
            defer { if !self.isLoaded && self.roomsReceived && self.spacesReceived { self.isLoaded = true } }
            guard let graph = try? await self.client.spaceGraph() else { return }
            let children = Dictionary(graph.map { ($0.spaceId, $0.children.map(\.roomId)) }, uniquingKeysWith: { a, _ in a })
            func descendants(of id: String, seen: inout Set<String>) {
                for child in children[id] ?? [] where seen.insert(child).inserted {
                    descendants(of: child, seen: &seen)
                }
            }
            if graph != self.graph { self.graph = graph }
            let spaceRooms = Dictionary(uniqueKeysWithValues: self.spaces.map { space in
                var seen = Set<String>()
                descendants(of: space.id, seen: &seen)
                return (space.id, seen)
            })
            if spaceRooms != self.spaceRooms { self.spaceRooms = spaceRooms }
            guard let sections = try? await self.client.spaceSections(spaceIds: self.spaces.map(\.id)), !Task.isCancelled else { return }
            let bySpace = Dictionary(sections.map { ($0.spaceId, $0.sections) }, uniquingKeysWith: { a, _ in a })
            if bySpace != self.spaceSections { self.spaceSections = bySpace }
        }
    }
}

/// The rooms the main groups show: archived ones leave them for the Archived group
func withoutArchived(_ rooms: [RoomSummary]) -> [RoomSummary] {
    rooms.filter { !$0.isArchived }
}

/// Appends the Archived group last, only when it has rooms
func withArchivedGroup(_ groups: [RoomGroup], _ archived: [RoomSummary]) -> [RoomGroup] {
    guard !archived.isEmpty else { return groups }
    return groups + [RoomGroup(kind: .archived, rooms: archived)]
}
