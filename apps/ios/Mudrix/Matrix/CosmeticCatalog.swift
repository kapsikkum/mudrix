import Foundation

/// One pack and the items of it that the page lists
struct CosmeticPackEntry: Equatable, Identifiable {
    let pack: CosmeticPack
    let items: [CosmeticPackItem]

    var id: String { "\(pack.roomId ?? "")|\(pack.stateKey)" }
}

/// One worn cosmetic, as a chip that takes it off
struct CosmeticChip: Equatable {
    let kind: CosmeticKind
    let url: String
}

/// What Settings > Cosmetics lists for one kind, in the order it is drawn
struct CosmeticLayout: Equatable {
    var uploads: [CosmeticPackItem] = []
    /// The My uploads group is drawn: always without a search, else only when one of them matches
    var showsUploads = true
    /// The Upload tile in front of the uploads: not while searching
    var showsUploadTile = true
    var added: [CosmeticPackEntry] = []
    var builtin: [CosmeticPackItem] = []
    var more: [CosmeticPackEntry] = []

    var isEmpty: Bool { uploads.isEmpty && added.isEmpty && builtin.isEmpty && more.isEmpty }
}

/// The pure rules of the Cosmetics page: what is listed, searched, shown and named (`Cosmetics.tsx` on the web)
enum CosmeticCatalog {
    /// A group shows this many items until you ask for the rest
    static let firstItems = 24
    /// The search field appears for a kind with more items than this
    static let searchFrom = 12

    static func needle(_ query: String) -> String {
        query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// The items whose name has `query` in it; all of them when the pack's name has it, or when there is no query
    static func matching(_ items: [CosmeticPackItem], packName: String = "", query: String) -> [CosmeticPackItem] {
        let text = needle(query)
        guard !text.isEmpty, !packName.lowercased().contains(text) else { return items }
        return items.filter { $0.name.lowercased().contains(text) }
    }

    private static func entries(_ packs: [CosmeticPack], kind: CosmeticKind, query: String) -> [CosmeticPackEntry] {
        packs.compactMap { pack in
            let items = matching(CosmeticPacks.items(of: pack, kind: kind), packName: pack.displayName, query: query)
            return items.isEmpty ? nil : CosmeticPackEntry(pack: pack, items: items)
        }
    }

    static func layout(kind: CosmeticKind, query: String, uploads: CosmeticPack?, added: [CosmeticPack],
                       more: [CosmeticPack], builtin: [CosmeticPackItem]) -> CosmeticLayout {
        let searching = !needle(query).isEmpty
        let own = matching(uploads.map { CosmeticPacks.items(of: $0, kind: kind) } ?? [], query: query)
        return CosmeticLayout(uploads: own, showsUploads: !searching || !own.isEmpty, showsUploadTile: !searching,
                              added: entries(added, kind: kind, query: query),
                              builtin: matching(builtin, query: query),
                              more: entries(more, kind: kind, query: query))
    }

    /// How many items of a kind there are to wear, which decides whether the search field is worth showing
    static func total(kind: CosmeticKind, uploads: CosmeticPack?, packs: [CosmeticPack], builtin: [CosmeticPackItem]) -> Int {
        let all = (uploads.map { [$0] } ?? []) + packs
        return all.reduce(builtin.count) { $0 + CosmeticPacks.items(of: $1, kind: kind).count }
    }

    static func showsSearch(total: Int) -> Bool { total > searchFrom }

    /// The first items of a group, or all of them
    static func visible(_ items: [CosmeticPackItem], showAll: Bool) -> [CosmeticPackItem] {
        showAll ? items : Array(items.prefix(firstItems))
    }

    static func isAdded(_ pack: CosmeticPack, in subscribed: Set<CosmeticPackRef>) -> Bool {
        guard let roomId = pack.roomId else { return false }
        return subscribed.contains(CosmeticPackRef(roomId: roomId, stateKey: pack.stateKey))
    }

    /// The packs you added, and the others, each in the order given
    static func split(_ packs: [CosmeticPack], subscribed: Set<CosmeticPackRef>) -> (added: [CosmeticPack], more: [CosmeticPack]) {
        (packs.filter { isAdded($0, in: subscribed) }, packs.filter { !isAdded($0, in: subscribed) })
    }

    /// Every pack once (the first read of it wins), by name
    static func merged(_ lists: [[CosmeticPack]]) -> [CosmeticPack] {
        var seen: Set<String> = []
        var packs: [CosmeticPack] = []
        for pack in lists.joined() where seen.insert("\(pack.roomId ?? "")|\(pack.stateKey)").inserted {
            packs.append(pack)
        }
        return packs.sorted { $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending }
    }

    /// The cosmetics that come with Mudrix, as items whose `url` is their id
    static func builtinItems(_ kind: CosmeticKind) -> [CosmeticPackItem] {
        let ids: [String]
        switch kind {
        case .decoration: ids = CosmeticPacks.decorationIds
        case .effect: ids = CosmeticPacks.effectIds.filter(BuiltinEffectArt.draws)
        case .nameplate: ids = CosmeticPacks.nameplateIds
        case .profileFrame: ids = CosmeticPacks.frameIds
        }
        return ids.map { id in
            CosmeticPackItem(shortcode: id, name: CosmeticPacks.label(of: id, kind: kind), url: id, kind: kind,
                             palette: nil, pieces: [])
        }
    }

    /// One chip per worn cosmetic
    static func chips(of profile: ExtendedProfile) -> [CosmeticChip] {
        CosmeticKind.allCases.compactMap { kind in
            guard let url = profile.worn(kind)?.url, !url.isEmpty else { return nil }
            return CosmeticChip(kind: kind, url: url)
        }
    }

    /// The name of a worn cosmetic, looked up in the built-in set and the packs; nil when none has it
    static func name(of url: String, kind: CosmeticKind, builtin: [CosmeticPackItem], packs: [CosmeticPack]) -> String? {
        if let item = builtin.first(where: { $0.url == url }) { return item.name }
        for pack in packs {
            if let item = pack.items.first(where: { $0.kind == kind && $0.url == url }) { return item.name }
        }
        return nil
    }
}

/// Counts the picks of each kind, so of several that follow each other quickly only the last is saved
struct CosmeticWearTurns: Equatable {
    private var turns: [CosmeticKind: Int] = [:]

    mutating func next(_ kind: CosmeticKind) -> Int {
        let turn = (turns[kind] ?? 0) + 1
        turns[kind] = turn
        return turn
    }

    func isLast(_ kind: CosmeticKind, _ turn: Int) -> Bool { turns[kind] == turn }
}
