import Foundation
import MudrixCore

/// Recently used emoji, kept in the `m.recent_emoji` account data like the web, so they're the
/// same on every device. They also fill the quick reactions, like the keyboard's Frequently Used.
@MainActor
final class RecentEmoji: ObservableObject {
    /// Element X writes entries with only `emoji` and a use count; the web adds a label and the
    /// image of custom emoji. Either is read, and both fields are written.
    struct Entry: Codable, Equatable {
        var emoji: String
        var label: String?
        var url: String?
        var total: Int?
    }

    @Published private(set) var entries: [Entry] = []

    private static let eventType = "m.recent_emoji"
    nonisolated private static let limit = 30
    private static let quickCount = 6
    private static let defaultReactions = ["👍", "❤️", "😂", "😮", "😢", "🎉"]

    private var client: MudrixClient?
    private var subscription: Subscription?
    private var saveTask: Task<Void, Never>?
    /// Set while a pick is waiting to be written, so an older copy from the server doesn't undo it
    private var unsaved = false
    /// Picks not written yet, oldest first
    private var pending: [Use] = []
    private var saving = false

    var quickReactions: [String] {
        var seen = Set<String>()
        let recent = entries.filter { $0.url == nil }.map(\.emoji)
        return (recent + Self.defaultReactions).filter { seen.insert($0).inserted }.prefix(Self.quickCount).map { $0 }
    }

    func start(client: MudrixClient) {
        self.client = client
        subscription = client.watchAccountData(eventType: Self.eventType) { [weak self] content in
            MainActor.assumeIsolated { self?.apply(content) }
        }
        Task { apply(try? await client.accountData(eventType: Self.eventType)) }
    }

    func stop() {
        subscription?.cancel()
        subscription = nil
        saveTask?.cancel()
        pending = []
        unsaved = false
        client = nil
        entries = []
    }

    func use(_ emoji: String, label: String, url: String? = nil) {
        entries = Self.using(entries, emoji: emoji, label: label, url: url)
        pending.append(Use(emoji: emoji, label: label, url: url))
        unsaved = true
        scheduleSave(after: 1)
    }

    /// Several picks in a row become one account data write
    private func scheduleSave(after seconds: Double) {
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard let self, !Task.isCancelled else { return }
            // A new pick cancels the wait above, not a write that has started
            Task { await self.save() }
        }
    }

    /// Applies the picks that are not saved yet to the list the server has now and writes it. A read that fails
    /// writes nothing and the picks stay pending, so a short server problem cannot replace the list with only them.
    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        while let client, !pending.isEmpty {
            let uses = pending
            do {
                let written = try await client.changeAccountData([Self.eventType]) { content in
                    var list = Self.parse(content)
                    for use in uses { list = Self.using(list, emoji: use.emoji, label: use.label, url: use.url) }
                    return Self.content(list)
                }
                // Signing out meanwhile emptied the list
                guard self.client === client else { return }
                pending.removeFirst(uses.count)
                if pending.isEmpty, let written { apply(written, force: true) }
            } catch {
                if self.client === client { scheduleSave(after: 30) }
                return
            }
        }
        unsaved = !pending.isEmpty
    }

    private func apply(_ content: JSONValue?, force: Bool = false) {
        guard force || !unsaved, case .array(_)? = content?["recent_emoji"] else { return }
        entries = Self.parse(content)
    }

    private struct Use {
        let emoji: String
        let label: String
        let url: String?
    }

    /// The list after one more use of `emoji`, which goes first
    nonisolated static func using(_ entries: [Entry], emoji: String, label: String, url: String?) -> [Entry] {
        let total = (entries.first { $0.emoji == emoji }?.total ?? 0) + 1
        var next = entries.filter { $0.emoji != emoji }
        next.insert(Entry(emoji: emoji, label: label, url: url, total: total), at: 0)
        return Array(next.prefix(Self.limit))
    }

    nonisolated static func parse(_ content: JSONValue?) -> [Entry] {
        guard case .array(let list)? = content?["recent_emoji"] else { return [] }
        return withPictures(list.compactMap { item in
            guard let data = try? JSONEncoder().encode(item) else { return nil }
            return try? JSONDecoder().decode(Entry.self, from: data)
        })
    }

    /// Some clients save a custom emoji as only its image address. Such an entry gets the address as its picture
    /// and a short name from it, or counts for the entry that already has that picture.
    nonisolated private static func withPictures(_ entries: [Entry]) -> [Entry] {
        func isAddress(_ entry: Entry) -> Bool { entry.url == nil && entry.emoji.hasPrefix("mxc://") }
        let named = entries.filter { !isAddress($0) }
        var out: [Entry] = []
        for var entry in entries {
            if isAddress(entry) {
                let address = entry.emoji
                let label = address.components(separatedBy: "/").last ?? ""
                let emoji = ":\(label):"
                if label.isEmpty || (named + out).contains(where: { $0.url == address || $0.emoji == emoji }) { continue }
                entry = Entry(emoji: emoji, label: label, url: address, total: entry.total)
            } else if let url = entry.url,
                      let uses = entries.filter({ isAddress($0) && $0.emoji == url }).compactMap(\.total).max() {
                entry.total = max(uses, entry.total ?? 1)
            }
            out.append(entry)
        }
        return out
    }

    nonisolated static func content(_ entries: [Entry]) -> JSONValue? {
        guard let data = try? JSONEncoder().encode(["recent_emoji": entries]) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }
}
