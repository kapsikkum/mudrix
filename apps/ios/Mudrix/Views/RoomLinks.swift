import SwiftUI
import MudrixCore

enum RoomLinks {
    private static let prefix = "https://matrix.to/#/"

    /// A room (by ID or alias) a link points at, and the message in it when the link is to one
    struct Permalink {
        let id: String
        let eventId: String?
    }

    /// `matrix:` URIs (MSC2312) to a user, room or message, as they appear in plain text
    static let matrixURIPattern = try? NSRegularExpression(
        pattern: #"matrix:(?://[^/\s]+/)?(?:u|user|r|room|roomid)/[^\s<>"')]*[^\s<>"').,!?;:]"#,
        options: .caseInsensitive
    )
    private static let matrixURIParts = try? NSRegularExpression(
        pattern: #"^matrix:(?://[^/]*/)?([a-z]+)/([^/?#]+)(?:/(?:e|event)/([^/?#]+))?/?(?:\?([^#]*))?$"#,
        options: .caseInsensitive
    )
    private static let matrixURISigils = ["u": "@", "user": "@", "r": "#", "room": "#", "roomid": "!"]

    /// The matrix.to link for a `matrix:` URI, with its `via` servers; nil for anything else
    static func matrixTo(_ uri: String) -> String? {
        let ns = uri as NSString
        guard let match = matrixURIParts?.firstMatch(in: uri, range: NSRange(location: 0, length: ns.length)),
              let sigil = matrixURISigils[ns.substring(with: match.range(at: 1)).lowercased()] else { return nil }
        func part(_ index: Int) -> String? {
            let range = match.range(at: index)
            guard range.location != NSNotFound else { return nil }
            let raw = ns.substring(with: range)
            return raw.removingPercentEncoding ?? raw
        }
        guard let rawId = part(2) else { return nil }
        let id = sigil + rawId.drop { "@#!".contains($0) }
        let event = part(3).map { "/$" + $0.drop { $0 == "$" } } ?? ""
        let via = (part(4) ?? "").split(separator: "&").filter { $0.hasPrefix("via=") && $0.count > 4 }
        return prefix + id + event + (via.isEmpty ? "" : "?" + via.joined(separator: "&"))
    }

    static func permalink(_ link: String) -> Permalink? {
        let decoded = (matrixTo(link) ?? link).replacingOccurrences(of: "%23", with: "#")
        guard decoded.hasPrefix(prefix) else { return nil }
        let path = decoded.dropFirst(prefix.count).split(separator: "?", maxSplits: 1).first.map(String.init) ?? ""
        let parts = path.split(separator: "/", omittingEmptySubsequences: false).map { $0.removingPercentEncoding ?? String($0) }
        guard let id = parts.first, id.hasPrefix("!") || (id.hasPrefix("#") && id.contains(":")), id.count > 1 else { return nil }
        guard parts.count > 1, !parts[1].isEmpty else { return Permalink(id: id, eventId: nil) }
        return parts[1].hasPrefix("$") ? Permalink(id: id, eventId: parts[1]) : nil
    }

    static func userId(_ link: String) -> String? {
        let url = matrixTo(link) ?? link
        guard url.hasPrefix(prefix + "@") else { return nil }
        let raw = String(url.dropFirst(prefix.count).prefix { $0 != "?" && $0 != "/" })
        let id = raw.removingPercentEncoding ?? raw
        return id.contains(":") ? id : nil
    }

    /// The room or space a link points at, when it isn't a link to a message
    static func target(_ link: String) -> String? {
        guard let permalink = permalink(link), permalink.eventId == nil else { return nil }
        return permalink.id
    }

    static func viaServers(_ link: String) -> [String] {
        let url = matrixTo(link) ?? link
        guard let query = url.split(separator: "?", maxSplits: 1).dropFirst().first else { return [] }
        return query.split(separator: "&").compactMap { item in
            guard item.hasPrefix("via="), item.count > 4 else { return nil }
            let server = String(item.dropFirst(4))
            return server.removingPercentEncoding ?? server
        }
    }

    /// The name of the room a link points at: a joined room or space, else (for a bare room ID link) asked of the server
    @MainActor
    static func knownName(_ link: String, text: String, roomList: RoomListModel?) -> String? {
        guard let target = permalink(link)?.id else { return nil }
        if let room = roomList?.joinedRooms.first(where: { $0.id == target || $0.canonicalAlias == target }) { return room.name }
        if let space = roomList?.allSpaces.first(where: { $0.id == target }) { return space.name }
        guard target.hasPrefix("!"), isBare(link, text: text) else { return nil }
        return roomList?.linkNames.name(target, via: viaServers(link))
    }

    private static func shortId(_ id: String) -> String {
        let bare = id.dropFirst().split(separator: ":", maxSplits: 1).first.map(String.init) ?? ""
        return bare.count > 8 ? String(bare.prefix(8)) + "…" : bare
    }

    /// An ordinary web link: not a matrix.to link to a person, room or message
    static func isWeb(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "")
            && permalink(url.absoluteString) == nil && MessageText.mentionedUser(url) == nil
    }

    /// Whether a link's text is just the link itself, so a pill may replace it
    static func isBare(_ link: String, text: String) -> Bool {
        text == link || text.hasPrefix("http") || text.hasPrefix("matrix.to") || text.hasPrefix("matrix:")
    }

    /// The pill text for a link to a room or a message ("#room", "Message in #room", "Message"), or nil when the
    /// link keeps its own text (a message link the sender gave words to)
    static func pillLabel(_ link: String, text: String, name: String?) -> String? {
        guard let target = permalink(link) else { return nil }
        let bare = isBare(link, text: text)
        if target.eventId != nil {
            guard bare else { return nil }
            if let name { return L10n.format("link.messageIn", name.hasPrefix("#") ? name : "#" + name) }
            return target.id.hasPrefix("#") ? L10n.format("link.messageIn", target.id) : String(localized: "link.message")
        }
        if let name { return name.hasPrefix("#") ? name : "#" + name }
        if bare { return target.id.hasPrefix("#") ? target.id : "#" + shortId(target.id) }
        return text.hasPrefix("#") || text.hasPrefix("!") ? text : "#" + text
    }

    /// A link to a message, with the room's and the sender's servers as `via` so others can reach it
    static func eventLink(roomId: String, eventId: String, sender: String) -> String {
        var servers: [String] = []
        for id in [roomId, sender] {
            if let colon = id.firstIndex(of: ":") {
                let server = String(id[id.index(after: colon)...])
                if !servers.contains(server) { servers.append(server) }
            }
        }
        let query = servers.map { "via=" + $0 }.joined(separator: "&")
        return prefix + roomId + "/" + eventId + (query.isEmpty ? "" : "?" + query)
    }

    static func link(_ room: RoomSummary) -> String {
        if let alias = room.canonicalAlias { return prefix + alias }
        return prefix + room.id + via(room.id)
    }

    static func link(_ space: SpaceSummary) -> String { prefix + space.id + via(space.id) }

    private static func via(_ id: String) -> String {
        guard let colon = id.firstIndex(of: ":") else { return "" }
        return "?via=" + id[id.index(after: colon)...]
    }

    /// A joined room or space opens (scrolled to the linked message, if any); anything else shows its preview, where
    /// joining is asked for. A link to a message in `currentRoomId` just scrolls to it.
    @MainActor
    static func open(_ link: String, roomList: RoomListModel?, opener: RoomOpener, preview: RoomPreviewAction,
                     currentRoomId: String? = nil, focus: (_ roomId: String, _ eventId: String) -> Void = { _, _ in }) {
        guard let target = permalink(link) else { return }
        if let known = roomList?.joinedRooms.first(where: { $0.id == target.id || $0.canonicalAlias == target.id }) {
            if known.id != currentRoomId { opener.open(known.id, known.isSpace) }
            if let eventId = target.eventId, !known.isSpace { focus(known.id, eventId) }
        } else if let known = roomList?.allSpaces.first(where: { $0.id == target.id }) {
            opener.open(known.id, true)
        } else {
            preview(RoomPreviewRequest((matrixTo(link) ?? link).replacingOccurrences(of: "%23", with: "#"), fromLink: true))
        }
    }
}

/// Names of rooms the user isn't in, for links to them; each is asked of the server once, in the background
@MainActor @Observable
final class RoomLinkNames {
    @ObservationIgnored private let client: MudrixClient
    @ObservationIgnored private var started: Set<String> = []
    private var names: [String: String] = [:]

    init(client: MudrixClient) {
        self.client = client
    }

    func name(_ roomId: String, via: [String]) -> String? {
        if let name = names[roomId] { return name }
        guard started.insert(roomId).inserted else { return nil }
        Task { [client] in
            guard let name = try? await client.roomLinkName(roomId: roomId, via: via.isEmpty ? nil : via) else { return }
            names[roomId] = name
        }
        return nil
    }
}

struct RoomOpener {
    var open: (_ id: String, _ isSpace: Bool) -> Void = { _, _ in }
}

private struct RoomOpenerKey: EnvironmentKey {
    static let defaultValue = RoomOpener()
}

extension EnvironmentValues {
    var roomOpener: RoomOpener {
        get { self[RoomOpenerKey.self] }
        set { self[RoomOpenerKey.self] = newValue }
    }
}
