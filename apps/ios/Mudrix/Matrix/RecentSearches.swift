import Foundation

/// What each account searched for lately. Kept only on this device: one protected file per account, left out of
/// backups, and removed when the account signs out.
enum RecentSearches {
    private static let limit = 8

    /// The list with `query` as the newest. A single character isn't worth keeping.
    static func adding(_ query: String, to terms: [String]) -> [String] {
        let term = query.trimmingCharacters(in: .whitespaces)
        guard term.count >= 2 else { return terms }
        let others = terms.filter { $0.caseInsensitiveCompare(term) != .orderedSame }
        return Array(([term] + others).prefix(limit))
    }

    static func all(for userId: String?) -> [String] {
        guard let userId, let data = try? Data(contentsOf: file(userId)) else { return [] }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    static func add(_ query: String, for userId: String?) {
        guard let userId, let data = try? JSONEncoder().encode(adding(query, to: all(for: userId))) else { return }
        var url = file(userId)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, .completeFileProtection])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }

    static func forget(_ userId: String) {
        try? FileManager.default.removeItem(at: file(userId))
    }

    private static func file(_ userId: String) -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("recent-searches", isDirectory: true)
            .appendingPathComponent(AccountScope.folderName(userId) + ".json")
    }
}
