import Foundation
import MudrixCore

/// People this account recently started a DM with or invited, kept on this device only and per account, for the
/// "Recent" section of the user picker (Android's `RecentPeople`). The account's direct chats, newest first, fill in
/// after them.
@MainActor
enum RecentPeople {
    static let limit = 20

    private static func key(_ session: MatrixSession) -> String? {
        session.userId.map { "\(Namespace.mudrixKey("recent_people")).\($0)" }
    }

    private static func stored(_ session: MatrixSession) -> [UserResult] {
        guard let key = key(session), let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([UserResult].self, from: data)) ?? []
    }

    /// Puts `users` first, most recent first, keeping at most `limit`
    static func record(_ users: [UserResult], session: MatrixSession) {
        guard let key = key(session), !users.isEmpty else { return }
        let ids = Set(users.map(\.userId))
        let list = Array((users + stored(session).filter { !ids.contains($0.userId) }).prefix(limit))
        guard let data = try? JSONEncoder().encode(list) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    /// The recorded people, then the other people of direct chats by latest activity, each once
    static func suggestions(_ session: MatrixSession) -> [UserResult] {
        let dms = (session.roomList?.allJoinedRooms ?? [])
            .filter { $0.isDirect && $0.dmUserId != nil }
            .sorted { ($0.lastActivity ?? 0) > ($1.lastActivity ?? 0) }
            .compactMap { room in
                room.dmUserId.map {
                    UserResult(userId: $0, displayName: room.dmUserName ?? room.name, avatarUrl: room.dmUserAvatar ?? room.avatarUrl)
                }
            }
        var seen = Set<String>()
        return (stored(session) + dms).filter { seen.insert($0.userId).inserted }
    }
}
