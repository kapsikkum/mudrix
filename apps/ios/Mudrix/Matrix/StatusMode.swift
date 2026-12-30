import Combine
import Foundation
import MudrixCore

/// The dot colour a custom status can ask for (`profileCosmetics.ts`'s `StatusMode`): busy (`dnd`) or idle.
/// Android calls the same values `ProfileFields.STATUS_IDLE` and `ProfileFields.STATUS_DND`.
enum StatusMode: String, CaseIterable {
    case idle
    case dnd
}

/// The `mode` of the `mudrix.status` profile field. The field holds a custom status (`text`, `emoji`,
/// `expires`) that other clients write, so the mode is read and written around whatever is there.
enum StatusFields {
    /// The current name, then the one earlier Mudrix versions used (Android's `ProfileFields.STATUS_KEYS`)
    static let keys = [Namespace.mudrixKey("status"), Namespace.legacyMudrixKey("status")]

    /// Whether a stored status field has run out; its mode goes with it, like its text
    static func isExpired(_ value: JSONValue, now: Date = Date()) -> Bool {
        let expires = ProfileFields.expiry(of: value)
        return expires > 0 && expires <= Int64(now.timeIntervalSince1970 * 1000)
    }

    /// The mode a stored status field carries, if any
    static func mode(of value: JSONValue?, now: Date = Date()) -> StatusMode? {
        guard let value, let fields = value.object, !isExpired(value, now: now) else { return nil }
        return fields["mode"]?.string.flatMap(StatusMode.init(rawValue:))
    }

    /// The account's status field under the first of its names that has one. A failed read throws, so a
    /// write never starts from a field it could not see and drops what is there.
    private static func storedField(client: MudrixClient, userId: String) async throws -> JSONValue? {
        for key in keys {
            if let stored = try await client.profileField(userId: userId, field: key) { return stored }
        }
        return nil
    }

    /// The field with `mode` replaced and every other key left as it was; nil when nothing would be left
    /// to store, which clears the field
    static func value(mode: StatusMode?, in current: JSONValue?) -> JSONValue? {
        var fields = current?.object ?? [:]
        if let mode {
            fields["mode"] = .string(mode.rawValue)
        } else {
            fields.removeValue(forKey: "mode")
        }
        let hasText = fields["text"]?.string?.isEmpty == false
        let hasEmoji = fields["emoji"]?.string?.isEmpty == false
        return hasText || hasEmoji || fields["mode"] != nil ? .object(fields) : nil
    }

    /// The mode the account's own status field has; nil when it has none or cannot be read
    static func read(client: MudrixClient) async -> StatusMode? {
        guard let userId = client.userId else { return nil }
        let mode = await read(client: client, userId: userId)
        // The shell's own avatar follows what this read found
        await MainActor.run { StatusModeStore.shared.set(mode) }
        return mode
    }

    /// The mode another person's status field has; nil when it has none or cannot be read
    static func read(client: MudrixClient, userId: String) async -> StatusMode? {
        for key in keys {
            let stored = (try? await client.profileField(userId: userId, field: key)) ?? nil
            if let stored { return mode(of: stored) }
        }
        return nil
    }

    /// Writes the mode under both names so a client that knows only one of them sees it. Succeeds when at
    /// least one write lands, like Android's `writeProfileField`; throws when none does.
    static func write(client: MudrixClient, mode: StatusMode?) async throws {
        guard let userId = client.userId else { return }
        let stored = try await storedField(client: client, userId: userId)
        let current = stored.flatMap { isExpired($0) ? nil : $0 }
        guard let next = value(mode: mode, in: current) else {
            // Nothing but the mode was there, so the whole status goes
            for key in keys { try? await client.deleteProfileField(field: key) }
            await MainActor.run { StatusModeStore.shared.set(nil) }
            return
        }
        var landed = 0
        var failure: Error?
        for key in keys {
            do {
                try await client.setProfileField(field: key, value: next)
                landed += 1
            } catch {
                failure = error
            }
        }
        if landed == 0, let failure { throw failure }
        await MainActor.run { StatusModeStore.shared.set(mode) }
    }

    /// Longest emoji kept, like Android's `ProfileFields.sanitizeStatusEmoji`
    private static let maxEmojiChars = 32

    /// The emoji a stored status field carries, or "" when it has none or an implausibly long one
    static func emoji(of value: JSONValue?) -> String {
        let emoji = value?.object?["emoji"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return emoji.utf16.count <= maxEmojiChars ? emoji : ""
    }

    /// The field with `emoji` replaced (or removed when empty) and every other key left as it was; nil
    /// when nothing would be left to store
    static func value(emoji: String, in current: JSONValue?) -> JSONValue? {
        var fields = current?.object ?? [:]
        let emoji = emoji.trimmingCharacters(in: .whitespacesAndNewlines)
        if emoji.isEmpty {
            fields.removeValue(forKey: "emoji")
        } else {
            fields["emoji"] = .string(emoji)
        }
        let hasText = fields["text"]?.string?.isEmpty == false
        return hasText || !emoji.isEmpty || fields["mode"] != nil ? .object(fields) : nil
    }

    /// The emoji someone's status field has; "" when it has none or cannot be read
    static func readEmoji(client: MudrixClient, userId: String) async -> String {
        for key in keys {
            let stored = (try? await client.profileField(userId: userId, field: key)) ?? nil
            if let stored { return emoji(of: stored) }
        }
        return ""
    }

    /// Writes the emoji into the account's own status field under both names, keeping the text, expiry and
    /// mode stored there; succeeds when at least one write lands
    static func write(client: MudrixClient, emoji: String) async throws {
        guard let userId = client.userId else { return }
        let current = try await storedField(client: client, userId: userId)
        let wanted = emoji.trimmingCharacters(in: .whitespacesAndNewlines)
        // Nothing changes (the usual case of saving a status without an emoji): skip the writes, which
        // would otherwise copy the whole status into the older field name on every save
        let stored = current?.object?["emoji"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if stored == wanted { return }
        guard let next = value(emoji: emoji, in: current) else {
            for key in keys { try? await client.deleteProfileField(field: key) }
            return
        }
        var landed = 0
        var failure: Error?
        for key in keys {
            do {
                try await client.setProfileField(field: key, value: next)
                landed += 1
            } catch {
                failure = error
            }
        }
        if landed == 0, let failure { throw failure }
    }

    /// The colour a presence dot takes once the status mode is applied, like the web's
    /// `dotPresenceFor` and Android's `DotPresence`: being offline wins, then busy, then idle
    static func dot(_ presence: Presence?, mode: StatusMode?) -> DotPresence? {
        if presence == .offline { return .offline }
        switch mode {
        case .dnd: return .dnd
        case .idle: return .unavailable
        case nil: return presence.map { DotPresence($0) }
        }
    }
}

/// A presence dot with the custom-status mode applied; Android's `DotPresence`. `Presence` in the core
/// has no busy state, so the busy dot is this app's own.
enum DotPresence: String, CaseIterable {
    case online
    case unavailable
    case offline
    case dnd

    init(_ presence: Presence) {
        switch presence {
        case .online: self = .online
        case .unavailable: self = .unavailable
        case .offline: self = .offline
        }
    }
}

/// The account's own custom-status mode, kept here as it is read and written so the avatar in the shell
/// follows a change without asking the server again. Other people's modes are read where they are drawn.
@MainActor
final class StatusModeStore: ObservableObject {
    static let shared = StatusModeStore()

    @Published private(set) var own: StatusMode?

    func set(_ mode: StatusMode?) {
        own = mode
    }

    /// Reads the account's mode once for a session
    func load(client: MudrixClient) async {
        own = await StatusFields.read(client: client)
    }
}

/// A status whose emoji is part of its text (written by clients without a separate emoji): the first
/// character is split off when it is an emoji
enum StatusEmoji {
    static func split(_ text: String) -> (emoji: String, rest: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first, isEmoji(first) else { return ("", trimmed) }
        return (String(first), String(trimmed.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// The emoji and the rest as one line; a status that is only an emoji is stored as the text too, so it
    /// is not shown twice
    static func join(_ emoji: String, _ rest: String) -> String {
        let rest = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        return [emoji, rest == emoji ? "" : rest].filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Whether the text is a single emoji and nothing else, shown larger
    static func isEmojiOnly(_ text: String?) -> Bool {
        guard let text else { return false }
        let parts = split(text)
        return !parts.emoji.isEmpty && parts.rest.isEmpty
    }

    private static func isEmoji(_ character: Character) -> Bool {
        guard let scalar = character.unicodeScalars.first else { return false }
        return scalar.properties.isEmojiPresentation
            || (scalar.properties.isEmoji && character.unicodeScalars.count > 1)
    }
}
