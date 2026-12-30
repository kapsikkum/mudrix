import Foundation
import MudrixCore

/// One thing a person is playing or listening to (`io.github.kapsikkum.mudrix.activity`)
struct ProfileActivity: Equatable {
    let type: String
    let name: String
    let details: String
    /// Milliseconds since 1970, 0 when unknown
    let startedAt: Int64
    let expiresAt: Int64
}

/// What a profile shows beyond name and picture; `profileFields.ts` and `profileCosmetics.ts` in Swift
struct ExtendedProfile: Equatable {
    var bio = ""
    var pronouns: [String] = []
    var timezone: String?
    var activities: [ProfileActivity] = []
    var accent: String?
    var avatarDecoration: CosmeticValue?
    var profileEffect: CosmeticValue?
    var nameplate: CosmeticValue?
    var profileFrame: CosmeticValue?
    var isMudrixUser = false
    /// The custom status (`io.github.kapsikkum.mudrix.status`): its emoji and text, empty when unset
    var statusEmoji = ""
    var statusText = ""
    /// Milliseconds since 1970 after which the status no longer shows, 0 when it never runs out
    var statusExpiresAt: Int64 = 0
}

/// A cosmetic that was picked and is being saved: `value` is nil when it was taken off
struct CosmeticDraft: Equatable {
    let value: CosmeticValue?
}

extension ExtendedProfile {
    /// What the profile wears of one kind
    func worn(_ kind: CosmeticKind) -> CosmeticValue? {
        switch kind {
        case .decoration: return avatarDecoration
        case .effect: return profileEffect
        case .nameplate: return nameplate
        case .profileFrame: return profileFrame
        }
    }

    /// The profile wearing `value` of one kind instead
    func wearing(_ value: CosmeticValue?, as kind: CosmeticKind) -> ExtendedProfile {
        var next = self
        switch kind {
        case .decoration: next.avatarDecoration = value
        case .effect: next.profileEffect = value
        case .nameplate: next.nameplate = value
        case .profileFrame: next.profileFrame = value
        }
        return next
    }

    /// The profile with the picks that are still being saved on top
    func applying(_ drafts: [CosmeticKind: CosmeticDraft]) -> ExtendedProfile {
        var next = self
        for (kind, draft) in drafts { next = next.wearing(draft.value, as: kind) }
        return next
    }
}

enum ProfileFields {
    /// The profile fields (stable and legacy name) a cosmetic kind is stored in
    static func keys(for kind: CosmeticKind) -> [String] {
        switch kind {
        case .decoration: return decorationKeys
        case .effect: return effectKeys
        case .nameplate: return nameplateKeys
        case .profileFrame: return frameKeys
        }
    }

    static let bio = "m.biography"
    static let bioUnstable = "gay.fomx.biography"
    static let pronouns = "m.pronouns"
    static let pronounsUnstable = "io.fsky.nyx.pronouns"
    static let tz = "m.tz"
    static let bioKeys = [bio, bioUnstable]
    static let pronounKeys = [pronouns, pronounsUnstable]

    static let maxBioChars = 2048
    static let maxBioLines = 40
    static let maxPronounEntries = 5
    static let maxPronounChars = 32
    static let maxActivities = 3
    private static let maxActivityChars = 80
    private static let maxStatusTextChars = 80
    private static let maxStatusEmojiChars = 32

    static let accentPresets = ["#5865f2", "#3b82f6", "#14b8a6", "#22c55e", "#eab308", "#f97316", "#ef4444", "#ec4899", "#a855f7", "#64748b"]

    private static func mudrix(_ name: String) -> [String] {
        [Namespace.mudrixKey(name), Namespace.legacyMudrixKey(name)]
    }

    static let accentKeys = mudrix("accent")
    static let decorationKeys = mudrix("avatar_decoration")
    static let effectKeys = mudrix("profile_effect")
    static let nameplateKeys = mudrix("nameplate")
    static let frameKeys = mudrix("profile_frame")
    static let isUserKeys = mudrix("is_user")
    static let activityKeys = mudrix("activity")

    /// The status field Matrix clients share (MSC4426): read when Mudrix has no text of its own, never written
    static let sharedStatusKey = "org.matrix.msc4426.status"

    /// Where the upstream base keeps it: read last, never written
    static let upstreamStatusKey = Namespace.upstreamKey("status")

    private static func first(_ raw: [String: JSONValue], _ keys: [String]) -> JSONValue? {
        for key in keys {
            if let value = raw[key], value != .null { return value }
        }
        return nil
    }

    private static func isControl(_ scalar: Unicode.Scalar) -> Bool {
        let value = scalar.value
        return value <= 0x09 || (0x0B...0x1F).contains(value) || (0x7F...0x9F).contains(value)
            || (0x202A...0x202E).contains(value) || (0x2066...0x2069).contains(value)
    }

    /// Control and bidi characters become spaces
    private static func stripControl(_ text: String) -> String {
        let space: Unicode.Scalar = " "
        var scalars = String.UnicodeScalarView()
        for scalar in text.unicodeScalars { scalars.append(isControl(scalar) ? space : scalar) }
        return String(scalars)
    }

    private static func collapseSpaces(_ text: String) -> String {
        text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    /// At most `max` code points
    private static func limit(_ text: String, _ max: Int) -> String {
        var scalars = String.UnicodeScalarView()
        scalars.append(contentsOf: text.unicodeScalars.prefix(max))
        return String(scalars)
    }

    private static func trimEnd(_ line: Substring) -> String {
        var text = line
        while let last = text.last, last.isWhitespace { text = text.dropLast() }
        return String(text)
    }

    /// CRLF to LF, control and bidi characters to spaces, blank runs collapsed, trimmed and capped
    static func sanitizeBio(_ text: String) -> String {
        let unified = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        var lines: [String] = []
        var blankRun = 0
        for raw in stripControl(unified).split(separator: "\n", omittingEmptySubsequences: false) {
            let line = trimEnd(raw)
            if line.isEmpty {
                blankRun += 1
                if blankRun > 1 { continue }
            } else {
                blankRun = 0
            }
            lines.append(line)
            if lines.count >= maxBioLines { break }
        }
        while let head = lines.first, head.isEmpty { lines.removeFirst() }
        while let tail = lines.last, tail.isEmpty { lines.removeLast() }
        return limit(lines.joined(separator: "\n"), maxBioChars)
    }

    private static func stripHtml(_ html: String) -> String {
        html
            .replacingOccurrences(of: "<\\s*(br|/p|/div|/li)\\b[^>]*>", with: "\n", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&amp;", with: "&")
    }

    /// Plain text from an MSC4440 value (`{ "m.text": [{ body, mimetype? }] }`) or a bare string
    static func parseBio(_ value: JSONValue?) -> String {
        if let text = value?.string { return sanitizeBio(text) }
        guard case .array(let entries)? = value?["m.text"] else { return "" }
        var html = ""
        for entry in entries {
            if let bare = entry.string {
                let cleaned = sanitizeBio(bare)
                if !cleaned.isEmpty { return cleaned }
                continue
            }
            guard let body = entry["body"]?.string else { continue }
            if entry["mimetype"]?.string?.lowercased() == "text/html" {
                if html.isEmpty { html = sanitizeBio(stripHtml(body)) }
                continue
            }
            let cleaned = sanitizeBio(body)
            if !cleaned.isEmpty { return cleaned }
        }
        return html
    }

    static func bioValue(_ text: String) -> JSONValue {
        .object(["m.text": .array([.object(["body": .string(text)])])])
    }

    static func sanitizePronoun(_ text: String) -> String {
        limit(collapseSpaces(stripControl(text)), maxPronounChars)
    }

    static func parsePronouns(_ value: JSONValue?) -> [String] {
        guard case .array(let entries)? = value else { return [] }
        var out: [String] = []
        for entry in entries {
            guard let raw = entry.string ?? entry["summary"]?.string else { continue }
            let cleaned = sanitizePronoun(raw)
            if !cleaned.isEmpty, !out.contains(cleaned) { out.append(cleaned) }
            if out.count >= maxPronounEntries { break }
        }
        return out
    }

    static func pronounsValue(_ pronouns: [String]) -> JSONValue {
        .array(pronouns.map { .object(["language": .string("en"), "summary": .string($0)]) })
    }

    /// "she/her, they/them" to a list
    static func parsePronounInput(_ input: String) -> [String] {
        let parts = input.split(whereSeparator: { $0 == "," || $0 == ";" || $0 == "\n" })
        return parsePronouns(.array(parts.map { JSONValue.string(String($0)) }))
    }

    static func isValidTimeZone(_ tz: String?) -> Bool {
        guard let tz, !tz.isEmpty, tz.count <= 64 else { return false }
        return TimeZone(identifier: tz) != nil
    }

    /// `#rrggbb` in lower case from `rgb`, `#rgb`, `rrggbb` or `#rrggbb`
    static func normalizeHex(_ value: String?) -> String? {
        guard var hex = value?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        if hex.hasPrefix("#") { hex.removeFirst() }
        guard hex.count == 3 || hex.count == 6, hex.allSatisfy({ $0.isHexDigit }) else { return nil }
        hex = hex.lowercased()
        if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
        return "#" + hex
    }

    private static func activityText(_ value: JSONValue?) -> String {
        limit(collapseSpaces(stripControl(value?.string ?? "")), maxActivityChars)
    }

    private static func positive(_ value: JSONValue?) -> Int64 {
        guard let number = value?.number, number > 0, number.isFinite else { return 0 }
        return Int64(number)
    }

    static func parseActivities(_ value: JSONValue?) -> [ProfileActivity] {
        let items: [JSONValue]
        switch value {
        case nil, .null?: items = []
        case .array(let list)?: items = list
        case let single?: items = [single]
        }
        var out: [ProfileActivity] = []
        for item in items {
            guard item.object != nil,
                  let type = item["type"]?.string, type == "playing" || type == "listening" else { continue }
            let name = activityText(item["name"])
            // No expiry is a client that does not renew it; showing nothing beats showing it forever
            let expires = positive(item["expires"])
            guard !name.isEmpty, expires > 0 else { continue }
            out.append(ProfileActivity(type: type, name: name, details: activityText(item["details"]),
                                       startedAt: positive(item["started"]), expiresAt: expires))
        }
        return Array(out.prefix(maxActivities))
    }

    /// The activities that have not run out yet
    static func live(_ activities: [ProfileActivity], now: Date = Date()) -> [ProfileActivity] {
        let ms = Int64(now.timeIntervalSince1970 * 1000)
        return activities.filter { $0.expiresAt > ms }
    }

    /// What a profile's Activity tab shows before it can show activities (#408)
    enum ActivityState { case loading, empty, unavailable, shown }

    /// The Activity tab's state from the profile request's outcome: still waiting, the request
    /// failed, it answered with no live activity, or it answered with some. A blank tab never
    /// has to guess which of these it is.
    static func activityState(loaded: Bool, failed: Bool, liveCount: Int) -> ActivityState {
        if failed { return .unavailable }
        if !loaded { return .loading }
        return liveCount > 0 ? .shown : .empty
    }

    /// Only an id or a pack value is read from a profile, never anything that could become a URL
    static func parse(_ raw: JSONValue?) -> ExtendedProfile {
        guard let object = raw?.object else { return ExtendedProfile() }
        var profile = ExtendedProfile()
        profile.bio = bioKeys.map { parseBio(object[$0]) }.first { !$0.isEmpty } ?? ""
        profile.pronouns = pronounKeys.map { parsePronouns(object[$0]) }.first { !$0.isEmpty } ?? []
        if let zone = object[tz]?.string, isValidTimeZone(zone) { profile.timezone = zone }
        profile.activities = parseActivities(first(object, activityKeys))
        profile.accent = normalizeHex(first(object, accentKeys)?.string)
        profile.avatarDecoration = CosmeticPacks.parseDecoration(first(object, decorationKeys))
        profile.profileEffect = CosmeticPacks.parseEffect(first(object, effectKeys))
        profile.nameplate = CosmeticPacks.parseNameplate(first(object, nameplateKeys))
        profile.profileFrame = CosmeticPacks.parseFrame(first(object, frameKeys))
        profile.isMudrixUser = first(object, isUserKeys)?.bool == true
        parseStatus(object, into: &profile)
        return profile
    }

    /// The first live status with an emoji or text of the Mudrix field, the shared field and the upstream
    /// name. The older Mudrix name only stands in for a missing current one: beside it, it is a copy that
    /// may be out of date.
    private static func parseStatus(_ object: [String: JSONValue], into profile: inout ExtendedProfile) {
        let own = StatusFields.keys.first { object[$0] != nil && object[$0] != .null }
        for key in [own, sharedStatusKey, upstreamStatusKey].compactMap({ $0 }) {
            guard let status = object[key], status.object != nil else { continue }
            var found = ExtendedProfile()
            if key == sharedStatusKey {
                applyStatus(status, expires: positive(status["org.wizardchat.expires_at"]), to: &found)
                // The emoji only fills in for a status without one, as other clients want one
                if status["org.wizardchat.no_emoji"]?.bool == true { found.statusEmoji = "" }
                // A lone emoji is stored as the text too
                if found.statusText == found.statusEmoji { found.statusText = "" }
            } else {
                applyStatus(status, expires: expiry(of: status), to: &found)
            }
            guard liveStatus(found) != nil else { continue }
            profile.statusEmoji = found.statusEmoji
            profile.statusText = found.statusText
            profile.statusExpiresAt = found.statusExpiresAt
            return
        }
    }

    /// When a stored status expires, from `expires` (what Mudrix writes) or `expires_at` (what earlier
    /// core versions wrote); 0 when it never does
    static func expiry(of status: JSONValue) -> Int64 {
        let expires = positive(status["expires"])
        return expires > 0 ? expires : positive(status["expires_at"])
    }

    private static func applyStatus(_ status: JSONValue, expires: Int64, to profile: inout ExtendedProfile) {
        let emoji = stripControl(status["emoji"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        profile.statusEmoji = emoji.count <= maxStatusEmojiChars ? emoji : ""
        profile.statusText = limit(collapseSpaces(stripControl(status["text"]?.string ?? "")), maxStatusTextChars)
        profile.statusExpiresAt = expires
    }

    /// The status as one line ("emoji text"), or nil when there is none or it has run out
    static func liveStatus(_ profile: ExtendedProfile, now: Date = Date()) -> String? {
        if profile.statusExpiresAt > 0, profile.statusExpiresAt <= Int64(now.timeIntervalSince1970 * 1000) { return nil }
        let line = [profile.statusEmoji, profile.statusText].filter { !$0.isEmpty }.joined(separator: " ")
        return line.isEmpty ? nil : line
    }

    /// The clock in `tz` and how many hours it is ahead of (positive) or behind the viewer's zone
    static func localTime(_ tz: String, now: Date = Date(), viewer: TimeZone = .current) -> (time: String, offsetHours: Double)? {
        guard let zone = TimeZone(identifier: tz) else { return nil }
        let formatter = DateFormatter()
        formatter.timeZone = zone
        formatter.timeStyle = .short
        formatter.dateStyle = .none
        let offset = Double(zone.secondsFromGMT(for: now) - viewer.secondsFromGMT(for: now)) / 3600
        return (formatter.string(from: now), offset)
    }

    // MARK: Known homeserver software

    struct KnownSoftware: Equatable {
        let label: String
        /// 0xRRGGBB
        let color: UInt32
        let glyph: String
    }

    private static let known: [String: KnownSoftware] = [
        "synapse": KnownSoftware(label: "Synapse", color: 0x0DBD8B, glyph: "S"),
        "dendrite": KnownSoftware(label: "Dendrite", color: 0x6C5CE7, glyph: "D"),
        "conduit": KnownSoftware(label: "Conduit", color: 0xF59E0B, glyph: "C"),
        "conduwuit": KnownSoftware(label: "Conduwuit", color: 0xEC008C, glyph: "Cw"),
        "continuwuity": KnownSoftware(label: "Continuwuity", color: 0xF472B6, glyph: "Ct"),
        "tuwunel": KnownSoftware(label: "Tuwunel", color: 0xF472B6, glyph: "T"),
        "grapevine": KnownSoftware(label: "Grapevine", color: 0xA855F7, glyph: "G"),
        "construct": KnownSoftware(label: "Construct", color: 0x64748B, glyph: "Co"),
        "telodendria": KnownSoftware(label: "Telodendria", color: 0x84CC16, glyph: "Te"),
        "palpo": KnownSoftware(label: "Palpo", color: 0xEF4444, glyph: "P"),
    ]

    /// Unknown servers get a neutral badge with their initial
    static func describeSoftware(_ name: String) -> KnownSoftware {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if let found = known[trimmed.lowercased()] { return found }
        let initial = trimmed.first.map { String($0).uppercased() } ?? "?"
        return KnownSoftware(label: String(trimmed.prefix(32)), color: 0x6B7280, glyph: initial)
    }

    static func serverName(of userId: String) -> String {
        userId.split(separator: ":", omittingEmptySubsequences: false).dropFirst().joined(separator: ":")
    }

    // MARK: Private notes (`user_notes` account data)

    static let maxNoteLength = 1000
    static let notesType = Namespace.mudrixKey("user_notes")
    static let legacyNotesType = Namespace.legacyMudrixKey("user_notes")
    static let notesTypes = [notesType, legacyNotesType]

    static func parseNotes(_ content: JSONValue?) -> [String: String] {
        guard let notes = content?["notes"]?.object else { return [:] }
        var out: [String: String] = [:]
        for (id, value) in notes {
            if let text = value.string, !text.isEmpty { out[id] = String(text.prefix(maxNoteLength)) }
        }
        return out
    }

    static func notesValue(_ notes: [String: String]) -> JSONValue {
        .object(["notes": .object(notes.mapValues { JSONValue.string($0) })])
    }
}
