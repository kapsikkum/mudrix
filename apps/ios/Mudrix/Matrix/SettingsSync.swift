import Foundation
import MudrixCore

/// Settings in Matrix account data, compatible with the web app (`client/settingsSync.ts`): one
/// nested event `{ theme, customThemes, messageLayout, language, preferences: { ... } }`, plus one
/// per form factor for the settings that suit a screen more than a person (`formFactorPreferences`).
/// Only non-secret appearance and behaviour choices belong here; the homeserver admin can read it.
/// See docs/ACCOUNT-DATA-SYNC.md.
enum SettingsSync {
    /// The current event
    static let settingsType = Namespace.mudrixKey("settings")

    /// Where earlier Mudrix versions kept the settings; every save also writes it, and it is read first
    static let previousSettingsType = Namespace.legacyMudrixKey("settings")

    /// Every name a save writes
    static let writeTypes = [settingsType, previousSettingsType]

    /// The upstream base's flat settings, a fallback that is never written
    static let upstreamSettingsType = Namespace.upstreamKey("settings")

    /// The upstream base's older web app event
    static let upstreamLegacySettingsType = "io.gitlab.wizardchat.settings"

    /// Every account-wide settings event, best source first
    static let accountReadTypes = [previousSettingsType, settingsType, upstreamSettingsType, upstreamLegacySettingsType]

    /// The settings shared by phones and tablets only (the web and desktop apps have `.desktop`)
    static let formFactorType = Namespace.mudrixKey("settings.mobile")

    /// The upstream base's event for them, read only until the account has Mudrix settings
    static let upstreamFormFactorType = Namespace.upstreamKey("settings.mobile")

    /// Every settings event this device follows
    static let readTypes = accountReadTypes + [formFactorType, upstreamFormFactorType]

    /// Preferences kept per form factor, the same keys as the web's `FORM_FACTOR_PREFERENCES`
    static let formFactorPreferences: Set<String> = [
        "groupImages", "chatDensity", "chatFontSize", "alignOwnRight", "uiDensity", "showLastMessage", "themedAppIcon",
    ]

    static func object(_ value: JSONValue?) -> [String: JSONValue]? {
        if case .object(let fields)? = value { return fields }
        return nil
    }

    /// The first account-wide settings event the account has, in the order of `accountReadTypes`
    static func pick(_ contents: [String: JSONValue]) -> [String: JSONValue]? {
        for type in accountReadTypes {
            if let fields = object(contents[type]) { return fields }
        }
        return nil
    }

    /// This form factor's event: Mudrix's, or the upstream base's while the account has no Mudrix settings yet
    static func pickFormFactor(_ contents: [String: JSONValue]) -> [String: JSONValue]? {
        if let own = object(contents[formFactorType]) { return own }
        return hasMudrixSettings(contents) ? nil : object(contents[upstreamFormFactorType])
    }

    /// `settings` without the form factor preferences, and those preferences on their own
    static func splitFormFactor(_ settings: [String: JSONValue]) -> (account: [String: JSONValue], formFactor: [String: JSONValue]) {
        guard let prefs = object(settings["preferences"]) else { return (settings, [:]) }
        var account = settings
        account["preferences"] = .object(prefs.filter { !formFactorPreferences.contains($0.key) })
        return (account, prefs.filter { formFactorPreferences.contains($0.key) })
    }

    /// The account-wide settings with this form factor's preferences on top. One not saved for this
    /// form factor yet keeps following the account-wide copy (where earlier versions saved it), and
    /// the first save copies it over.
    static func combineFormFactor(_ account: [String: JSONValue], _ formFactor: [String: JSONValue]?) -> [String: JSONValue] {
        let own = (object(formFactor?["preferences"]) ?? [:]).filter { formFactorPreferences.contains($0.key) }
        if own.isEmpty { return account }
        var combined = account
        combined["preferences"] = .object((object(account["preferences"]) ?? [:]).merging(own) { _, new in new })
        return combined
    }

    /// Whether the account has saved Mudrix settings yet (as opposed to only the upstream base's)
    static func hasMudrixSettings(_ contents: [String: JSONValue]) -> Bool {
        writeTypes.contains { object(contents[$0]) != nil }
    }

    /// The same text for equal values, whatever the key order
    static func stable(_ value: JSONValue?) -> String {
        guard let value else { return "null" }
        switch value {
        case .null:
            return "null"
        case .bool(let flag):
            return flag ? "true" : "false"
        case .number(let number):
            if number == number.rounded() && abs(number) < 1e15 { return String(Int(number)) }
            return String(number)
        case .string(let text):
            return quoted(text)
        case .array(let items):
            return "[" + items.map { stable($0) }.joined(separator: ",") + "]"
        case .object(let fields):
            let parts = fields.keys.sorted().map { quoted($0) + ":" + stable(fields[$0]) }
            return "{" + parts.joined(separator: ",") + "}"
        }
    }

    private static func quoted(_ text: String) -> String {
        let escaped = text.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        return "\"" + escaped + "\""
    }

    /// The settings in `after` that differ from `before`. Only these are applied when the account's
    /// settings change, so a choice made here that is not saved yet is not undone by them.
    static func changed(before: [String: JSONValue], after: [String: JSONValue]) -> [String: JSONValue] {
        func differing(_ new: [String: JSONValue], _ old: [String: JSONValue]) -> [String: JSONValue] {
            new.filter { stable($0.value) != stable(old[$0.key]) }
        }
        var out = differing(after, before)
        if let prefs = object(after["preferences"]) {
            out["preferences"] = .object(differing(prefs, object(before["preferences"]) ?? [:]))
        }
        return out
    }

    /// What to write to the settings event `type`: the content already stored there with only the
    /// keys that differ from `current` replaced. Keys this version does not know (written by the
    /// web app or a newer version) are kept. With no saved Mudrix settings yet (`writeAll`),
    /// everything is written.
    static func mergeForWrite(contents: [String: JSONValue], type: String, next: [String: JSONValue],
                              current: [String: JSONValue], writeAll: Bool) -> [String: JSONValue] {
        // A name nothing has been saved under yet starts from the other one, so it is not left partial
        var base: [String: JSONValue] = [:]
        for name in [type] + writeTypes {
            if let fields = object(contents[name]) {
                base = fields
                break
            }
        }
        func changed(_ a: JSONValue?, _ b: JSONValue?) -> Bool {
            writeAll || stable(a) != stable(b)
        }
        for (key, value) in next where key != "preferences" {
            if changed(value, current[key]) { base[key] = value }
        }
        if let nextPrefs = object(next["preferences"]) {
            let currentPrefs = object(current["preferences"]) ?? [:]
            var prefs = object(base["preferences"]) ?? [:]
            for (key, value) in nextPrefs {
                if changed(value, currentPrefs[key]) { prefs[key] = value }
            }
            base["preferences"] = .object(prefs)
        }
        return base
    }

    /// What to write to this form factor's event; with nothing stored yet (`writeAll`) every one of its preferences
    static func mergeFormFactorForWrite(stored: [String: JSONValue]?, next: [String: JSONValue],
                                        current: [String: JSONValue], writeAll: Bool) -> [String: JSONValue] {
        var base = stored ?? [:]
        var prefs = object(base["preferences"]) ?? [:]
        for (key, value) in next where formFactorPreferences.contains(key) {
            if writeAll || stable(value) != stable(current[key]) { prefs[key] = value }
        }
        base["preferences"] = .object(prefs)
        return base
    }

    /// The writes that bring the account in line with `next`, this device's settings (`current` is
    /// the account's, as `SettingsSyncer` reads them): the account-wide events under both names when
    /// an account-wide setting changed, and this form factor's event when one of its settings changed.
    /// The first save writes everything, and so does the first one for this form factor.
    static func planWrites(contents: [String: JSONValue], next: [String: JSONValue],
                           current: [String: JSONValue]) -> [(String, [String: JSONValue])] {
        // Until the first save there is no Mudrix event, only (maybe) the upstream base's copy to carry over
        let hasSaved = hasMudrixSettings(contents)
        let nextParts = splitFormFactor(next)
        let currentParts = splitFormFactor(current)
        var writes: [(String, [String: JSONValue])] = []
        if !hasSaved || stable(.object(nextParts.account)) != stable(.object(currentParts.account)) {
            // Under the current name and the one earlier versions read, so devices not updated yet keep following
            for type in writeTypes {
                writes.append((type, mergeForWrite(contents: contents, type: type, next: nextParts.account,
                                                   current: currentParts.account, writeAll: !hasSaved)))
            }
        }
        let stored = object(contents[formFactorType])
        if stored == nil || stable(.object(nextParts.formFactor)) != stable(.object(currentParts.formFactor)) {
            writes.append((formFactorType, mergeFormFactorForWrite(stored: stored, next: nextParts.formFactor,
                                                                   current: currentParts.formFactor,
                                                                   writeAll: stored == nil)))
        }
        return writes
    }
}

/// Remembers what this device saved until the server sends it back. Without it, the answer to an
/// earlier save would undo a choice made since.
struct OwnSaves {
    private var pending: [String: [String]] = [:]

    mutating func add(_ type: String, _ content: JSONValue) {
        pending[type, default: []].append(SettingsSync.stable(content))
    }

    /// The save did not reach the server
    mutating func remove(_ type: String, _ content: JSONValue) {
        let text = SettingsSync.stable(content)
        pending[type]?.removeAll { $0 == text }
    }

    /// Whether `content`, just received, is one of our saves with a newer one still on its way
    mutating func isOutdated(_ type: String, _ content: JSONValue?) -> Bool {
        let saves = pending[type] ?? []
        guard let index = saves.firstIndex(of: SettingsSync.stable(content)) else { return false }
        let newer = Array(saves[(index + 1)...])
        pending[type] = newer
        return !newer.isEmpty
    }
}

/// Keeps `AppPreferences` and the account's settings in step: applies what the account has
/// (live), and writes local changes after a short pause.
@MainActor
final class SettingsSyncer {
    private let client: MudrixClient
    private let prefs: AppPreferences
    private var contents: [String: JSONValue] = [:]
    private var ownSaves = OwnSaves()
    private var subscriptions: [Subscription] = []
    private var pushTask: Task<Void, Never>?

    /// Whether the account's data has loaded; nothing is written before, or an empty account
    /// would be taken for a new one
    private var ready = false

    init(client: MudrixClient, prefs: AppPreferences) {
        self.client = client
        self.prefs = prefs
    }

    func start() {
        var watches: [Subscription] = SettingsSync.readTypes.map { type in
            client.watchAccountData(eventType: type) { [weak self] content in
                MainActor.assumeIsolated { self?.received(type, content) }
            }
        }
        watches.append(client.watchLoadState { [weak self] state in
            if state != .loading {
                Task { @MainActor in await self?.becomeReady() }
            }
        })
        subscriptions = watches
        prefs.onSyncedSettingsChange = { [weak self] in
            guard let self, self.ready else { return }
            self.schedulePush()
        }
        Task { await becomeReady() }
    }

    func stop() {
        prefs.onSyncedSettingsChange = nil
        pushTask?.cancel()
        pushTask = nil
        subscriptions.forEach { $0.cancel() }
        subscriptions = []
    }

    private func received(_ type: String, _ content: JSONValue?) {
        if ownSaves.isOutdated(type, content) { return }
        let before = accountSettings
        contents[type] = content
        applyRemote(since: before)
        if ready { schedulePush() }
    }

    private func becomeReady() async {
        guard !ready else { return }
        var failed = false
        let before = accountSettings
        for type in SettingsSync.readTypes where contents[type] == nil {
            do {
                if let value = try await client.accountData(eventType: type) {
                    contents[type] = value
                }
            } catch {
                failed = true
            }
        }
        guard !failed, !ready else { return }
        ready = true
        applyRemote(since: before)
        schedulePush()
    }

    /// The account's settings for this device as far as they are known here, this form factor's included
    private var accountSettings: [String: JSONValue] {
        SettingsSync.combineFormFactor(
            SettingsSync.pick(contents).map(prefs.sanitizeSettings) ?? [:],
            SettingsSync.pickFormFactor(contents).map(prefs.sanitizeSettings)
        )
    }

    private func applyRemote(since before: [String: JSONValue]) {
        prefs.applySettings(SettingsSync.changed(before: before, after: accountSettings))
    }

    private func schedulePush() {
        pushTask?.cancel()
        pushTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            await self?.push()
        }
    }

    private func push() async {
        let writes = SettingsSync.planWrites(contents: contents, next: prefs.settingsSnapshot(), current: accountSettings)
        if writes.isEmpty { return }
        // Counts as stored right away: the copies come back one after the other, and the first one
        // alone would look like the account still had the old settings
        let stored = contents
        for (type, content) in writes {
            contents[type] = .object(content)
            ownSaves.add(type, .object(content))
        }
        for (type, content) in writes {
            do {
                try await client.setAccountData(eventType: type, content: .object(content))
            } catch {
                // The next change tries again
                ownSaves.remove(type, .object(content))
                if SettingsSync.stable(contents[type]) == SettingsSync.stable(.object(content)) {
                    contents[type] = stored[type]
                }
            }
        }
    }
}
