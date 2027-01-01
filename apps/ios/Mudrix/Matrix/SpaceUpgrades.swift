import Foundation
import MudrixCore

/// What upgrading a space means for the app: what to say about it, and where the old space's place went
enum SpaceUpgrades {
    /// A translation key with what fills its placeholders
    struct Line: Equatable {
        let key: String
        let args: [String]

        init(_ key: String, _ args: String...) {
            self.key = key
            self.args = args
        }

        var text: String { L10n.args(key, args) }
    }

    /// What the question before an upgrade says, one paragraph per consequence
    static func warning(_ info: SpaceUpgradeInfo, version: SpaceVersion) -> [Line] {
        var lines = [Line("space.upgrade.confirm")]
        if info.members > 0 { lines.append(Line("space.upgrade.confirmMembers")) }
        if version.permanentOwner { lines.append(Line("space.upgrade.confirmOwner")) }
        if !info.outOfReach.isEmpty {
            lines.append(Line("space.upgrade.confirmOutOfReach", info.outOfReach.joined(separator: ", ")))
        }
        return lines
    }

    /// What an upgrade left behind; nothing when everything came along
    static func missing(_ result: SpaceUpgrade) -> [Line] {
        var lines: [Line] = []
        if !result.notMoved.isEmpty {
            lines.append(Line("space.upgrade.notMoved", result.notMoved.joined(separator: ", ")))
        }
        if !result.outOfReach.isEmpty {
            lines.append(Line("space.upgrade.outOfReach", result.outOfReach.joined(separator: ", ")))
        }
        if !result.finished { lines.append(Line("space.upgrade.finishing")) }
        return lines
    }

    static func failure(_ error: Error) -> Line {
        switch (error as? WizardError)?.code {
        case "spaceUpgradeRunning": return Line("space.upgrade.errorRunning")
        case "spaceAlreadyUpgraded": return Line("space.upgrade.errorUpgraded")
        default: return Line("space.upgrade.stopped", error.localizedDescription)
        }
    }

    /// Upgraded spaces whose replacement is joined, with the id of that one
    static func replaced(_ spaces: [SpaceSummary]) -> [String: String] {
        var result: [String: String] = [:]
        for space in spaces {
            for old in space.replaces { result[old] = space.id }
        }
        return result
    }

    /// Keys that start with a space's id, like the closed groups of its list, under the new space's id
    static func followKeys(_ keys: Set<String>, _ replaced: [String: String]) -> Set<String> {
        Set(keys.map { key in
            let id = key.range(of: "::").map { String(key[..<$0.lowerBound]) } ?? key
            guard let next = replaced[id] else { return key }
            return next + key.dropFirst(id.count)
        })
    }
}
