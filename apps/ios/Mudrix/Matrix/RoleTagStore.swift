import MudrixCore
import SwiftUI

/// A room's role tags (`in.cinny.room.power_level_tags`, the format Cinny and Sable use) and who holds which. The app's
/// own `RoomRoles` is the Modern space roles around a room; this is the core's type of the same name.
typealias RoleTags = MudrixCore.RoomRoles

/// The role tags of the rooms that were asked about, kept current through state changes. Tags are cosmetic: a room
/// without the event keeps the usual Admin, Moderator and Member labels and no colours, and a Modern space's role
/// colours come before a tag's colour.
@MainActor
final class RoleTagStore: ObservableObject {
    static let shared = RoleTagStore()
    nonisolated static let tagsEvent = "in.cinny.room.power_level_tags"
    nonisolated static let watchedEvents: Set<String> = ["m.room.power_levels", tagsEvent]

    @Published private(set) var rooms: [String: RoleTags] = [:]
    private var client: MudrixClient?
    private var requested: Set<String> = []
    private var subscription: MudrixCore.Subscription?

    func start(_ client: MudrixClient?) {
        subscription?.cancel()
        subscription = nil
        rooms = [:]
        requested = []
        self.client = client
        guard let client else { return }
        subscription = client.watchStateChanges { [weak self] change in
            guard Self.watchedEvents.contains(change.eventType) else { return }
            Task { @MainActor in self?.changed(change.roomId) }
        }
    }

    /// The room's tags, loading them the first time they are asked for
    func roles(in roomId: String?) -> RoleTags? {
        guard let roomId else { return nil }
        if rooms[roomId] == nil, client != nil, requested.insert(roomId).inserted {
            Task { await refresh(roomId) }
        }
        return rooms[roomId]
    }

    /// The tags when the room has some of its own, nil when it shows the usual labels
    func named(in roomId: String?) -> RoleTags? {
        roles(in: roomId).flatMap { $0.hasEvent ? $0 : nil }
    }

    @discardableResult
    func refresh(_ roomId: String) async -> RoleTags? {
        guard let client else { return nil }
        requested.insert(roomId)
        guard let roles = try? await client.roomRoles(roomId: roomId), self.client === client else { return rooms[roomId] }
        if rooms[roomId] != roles { rooms[roomId] = roles }
        return roles
    }

    private func changed(_ roomId: String) {
        guard requested.contains(roomId) else { return }
        Task { await refresh(roomId) }
    }
}

extension MudrixCore.RoomRoles {
    /// Someone's role: their own power level's, or the room's default for people not listed
    func role(of userId: String) -> MemberRole {
        users.first { $0.userId == userId }?.role ?? defaultRole
    }

    /// The name a power level gets from the tags (`Int64.max` for the room's creators)
    func levelName(_ level: Int64) -> String? {
        let leveled = tags.filter { $0.level != nil }
        guard !leveled.isEmpty else { return nil }
        if level == .max, let founder = tags.first(where: { $0.level == nil }) { return founder.label }
        if let exact = leveled.first(where: { $0.level.map(Int64.init) == level }) { return exact.label }
        if let lower = leveled.filter({ Int64($0.level!) < level }).max(by: { $0.level! < $1.level! }) {
            return L10n.format("room.members.roleAtLevel", lower.label, "\(level)")
        }
        return L10n.format("room.members.levelFallback", "\(level)")
    }
}

extension DefaultRole {
    var title: String { L10n.format("room.members.\(rawValue)") }
}

enum RoleText {
    static func label(name: String?, defaultRole: DefaultRole?, level: Int?, exact: Bool) -> String {
        guard let base = name.flatMap({ $0.isEmpty ? nil : $0 }) ?? defaultRole?.title else {
            return L10n.format("room.members.levelFallback", level.map(String.init) ?? "∞")
        }
        guard !exact, let level else { return base }
        return L10n.format("room.members.roleAtLevel", base, "\(level)")
    }
}

extension MemberRole {
    var label: String { RoleText.label(name: name, defaultRole: defaultRole, level: level, exact: exact) }
    var shownColor: Color? { color.map { Color(hex: $0) } }
}

extension RoleTag {
    var label: String { RoleText.label(name: name, defaultRole: defaultRole, level: level, exact: true) }
    var shownColor: Color? { color.map { Color(hex: $0) } }
}

/// A role tag's icon: an emoji, or an image that is left out until it loads
struct RoleIconView: View {
    let icon: RoleIcon?
    let size: CGFloat
    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    var body: some View {
        if let icon {
            if icon.isImage {
                Group {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFit().frame(width: size, height: size)
                    }
                }
                .task(id: icon.key) { image = await mediaLoader?.thumbnail(icon.key, size: 96) }
            } else {
                Text(verbatim: icon.key).font(.system(size: size))
            }
        }
    }
}

/// The role capsule for a room with role tags: the tag's name, colour and icon
struct RoleTagBadge: View {
    let role: MemberRole
    @Environment(\.theme) private var theme

    var body: some View {
        let color = role.shownColor ?? theme.textMuted
        HStack(spacing: WZ.Space.space2) {
            RoleIconView(icon: role.icon, size: WZ.FontSize.sm)
            Text(verbatim: role.label)
                .font(.wizard(WZ.FontSize.xs, .semibold))
                .foregroundStyle(color)
        }
        .padding(.horizontal, WZ.Space.space3)
        .padding(.vertical, WZ.Space.space1)
        .background(color.opacity(0.15), in: Capsule())
        // Opaque below the tint, to read over any nameplate
        .background(theme.bgSecondary, in: Capsule())
    }
}
