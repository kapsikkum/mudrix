import Foundation

/// A room or space both people are in
struct MutualEntry: Identifiable, Equatable {
    let id: String
    let name: String
    let avatarUrl: String?
}

/// Rooms in common with someone, as their profile lists them
struct MutualRooms: Equatable {
    var rooms: [MutualEntry]
    var spaces: [MutualEntry]

    var isEmpty: Bool { rooms.isEmpty && spaces.isEmpty }
}

/// The rules of MSC2666 mutual rooms: the ids in an answer, sorted into the profile's two groups
enum MutualRoomsLookup {
    /// A joined room as the lookup needs it
    struct JoinedRoom: Equatable {
        let id: String
        let name: String?
        let avatarUrl: String?
        let isDirect: Bool
        let isSpace: Bool
    }

    /// The joined rooms and spaces among `ids`, by name; direct chats and unknown ids are left out
    static func entries(ids: [String], rooms: [JoinedRoom]) -> MutualRooms {
        let roomsById = Dictionary(rooms.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var foundRooms: [MutualEntry] = []
        var foundSpaces: [MutualEntry] = []
        var seen = Set<String>()
        for id in ids where seen.insert(id).inserted {
            guard let room = roomsById[id] else { continue }
            let name = room.name.flatMap { $0.isEmpty ? nil : $0 } ?? id
            if room.isSpace {
                foundSpaces.append(MutualEntry(id: id, name: name, avatarUrl: room.avatarUrl))
            } else if !room.isDirect {
                foundRooms.append(MutualEntry(id: id, name: name, avatarUrl: room.avatarUrl))
            }
        }
        func sorted(_ entries: [MutualEntry]) -> [MutualEntry] {
            entries.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        }
        return MutualRooms(rooms: sorted(foundRooms), spaces: sorted(foundSpaces))
    }
}
