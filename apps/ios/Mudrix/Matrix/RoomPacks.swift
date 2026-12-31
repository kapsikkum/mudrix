import Foundation
import MudrixCore

/// A room's packs, each kept under the older and the final event name (MSC2545), as the web's
/// `sendPackStateEvents` does
enum RoomPacks {
    typealias Pack = (key: String, content: [String: Any])

    /// One pack out of its state events: what an earlier one says wins, and a later one fills in what is missing
    static func merge(_ contents: [[String: Any]]) -> [String: Any] {
        guard var merged = contents.first else { return [:] }
        for content in contents.dropFirst() {
            var next = content.merging(merged) { _, first in first }
            for field in ["pack", "images"] {
                next[field] = part(content, field).merging(part(merged, field)) { _, first in first }
            }
            merged = next
        }
        return merged
    }

    /// The packs of each type's events, the older name first; a deleted one has neither fields nor images left
    static func parse(_ eventsByType: [[Pack]]) -> [Pack] {
        let events = eventsByType.flatMap { $0 }
        return Dictionary(grouping: events, by: \.key)
            .map { key, found in (key: key, content: merge(found.map(\.content))) }
            .filter { !part($0.content, "pack").isEmpty || !part($0.content, "images").isEmpty }
    }

    /// Writes the pack under every name that doesn't have it yet, so saving again after a failure sends only what
    /// is missing
    @MainActor
    static func save(_ content: JSONValue, current: (_ type: String) async -> JSONValue?,
                     send: (_ type: String) async throws -> Void) async throws {
        for type in CosmeticPacks.roomPackTypes {
            if await current(type) == content { continue }
            try await PackUpload.withRateLimitRetry { try await send(type) }
        }
    }

    private static func part(_ content: [String: Any], _ field: String) -> [String: Any] {
        content[field] as? [String: Any] ?? [:]
    }

    /// The save that runs last, for the next one to wait for
    @MainActor fileprivate static var lastSave: Task<Void, Error>?
}

extension MatrixSession {
    func roomPacks(in roomId: String) async -> [RoomPacks.Pack] {
        // Both names in one request: with only one of them read, saving would put its older copy over the other
        let events = (try? await client?.stateEventsOfTypes(roomId: roomId, eventTypes: CosmeticPacks.roomPackTypes)) ?? []
        return RoomPacks.parse(CosmeticPacks.roomPackTypes.map { type -> [RoomPacks.Pack] in
            events.compactMap { event -> RoomPacks.Pack? in
                guard event.count == 3, event[0].string == type, let key = event[1].string,
                      let content = event[2].any as? [String: Any] else { return nil }
                return (key: key, content: content)
            }
        })
    }

    func canEditRoomPacks(in roomId: String) async -> Bool {
        for type in CosmeticPacks.roomPackTypes {
            guard await canSendState(type, in: roomId) else { return false }
        }
        return true
    }

    /// Saves a pack. One save at a time, and in a task of its own, so leaving the screen doesn't stop it between
    /// the names.
    func saveRoomPack(_ content: [String: Any], key: String, in roomId: String) async throws {
        let client = try requireClient
        let value = JSONValue(any: content)
        let previous = RoomPacks.lastSave
        let save = Task<Void, Error> { @MainActor in
            _ = await previous?.result
            try await RoomPacks.save(value, current: { type in
                (try? await client.stateEvent(roomId: roomId, eventType: type, stateKey: key)) ?? nil
            }, send: { type in
                try await client.setStateEvent(roomId: roomId, eventType: type, stateKey: key, content: value)
            })
        }
        RoomPacks.lastSave = save
        try await save.value
    }
}
