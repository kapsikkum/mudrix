import Foundation
import MudrixCore

/// Comparing settings of the shape `{ theme, customThemes, messageLayout, language, preferences: { ... } }`.
/// The core owns the account data events and the merging; see docs/ACCOUNT-DATA-SYNC.md.
enum SettingsSync {
    static func object(_ value: JSONValue?) -> [String: JSONValue]? {
        if case .object(let fields)? = value { return fields }
        return nil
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

    /// The settings in `after` that differ from `before`, preferences one by one. Only these are
    /// applied when the account's settings change, so a choice made here that is not saved yet is not
    /// undone, and only these are saved, so another device's newer value for the rest is kept.
    static func changed(before: [String: JSONValue], after: [String: JSONValue]) -> [String: JSONValue] {
        func differing(_ new: [String: JSONValue], _ old: [String: JSONValue]) -> [String: JSONValue] {
            new.filter { stable($0.value) != stable(old[$0.key]) }
        }
        var out = differing(after, before)
        let prefs = differing(object(after["preferences"]) ?? [:], object(before["preferences"]) ?? [:])
        out["preferences"] = prefs.isEmpty ? nil : .object(prefs)
        return out
    }

    /// `settings` with `changes` (from `changed`) in it
    static func withChanges(_ settings: [String: JSONValue], _ changes: [String: JSONValue]) -> [String: JSONValue] {
        var out = settings.merging(changes) { _, new in new }
        let prefs = object(settings["preferences"]) ?? [:]
        out["preferences"] = .object(prefs.merging(object(changes["preferences"]) ?? [:]) { _, new in new })
        return out
    }
}

/// Keeps `AppPreferences` in step with what the core has for this device: the account's settings, or
/// the device's own while the sync is turned off. Local changes are saved after a short pause.
@MainActor
final class SettingsSyncer {
    private let client: MudrixClient
    private let prefs: AppPreferences
    private var subscription: Subscription?
    private var mediaPreviewSubscription: Subscription?
    private var pushTask: Task<Void, Never>?

    /// The settings as saved, with the ones on their way; nil until they are known
    private var saved: [String: JSONValue]?

    /// Nothing is saved for this account yet, so the first save sends every setting
    private var isNew = false
    private var syncedLoaded = false
    private var mediaPreviewMigrated = false
    private var latestMediaPreview: MediaPreviewConfig?

    /// Counts what `saved` was set to, so a failed save only undoes its own
    private var revision = 0

    init(client: MudrixClient, prefs: AppPreferences) {
        self.client = client
        self.prefs = prefs
    }

    func start() {
        subscription = client.watchSyncedSettings { [weak self] settings in
            MainActor.assumeIsolated { self?.received(settings) }
        }
        mediaPreviewSubscription = client.watchMediaPreviewConfig { [weak self] config in
            MainActor.assumeIsolated { self?.mediaPreviewReceived(config) }
        }
        prefs.onSyncedSettingsChange = { [weak self] in self?.schedulePush() }
    }

    func stop() {
        prefs.onSyncedSettingsChange = nil
        pushTask?.cancel()
        pushTask = nil
        subscription?.cancel()
        subscription = nil
        mediaPreviewSubscription?.cancel()
        mediaPreviewSubscription = nil
    }

    private func received(_ update: SyncedSettings) {
        let before = saved ?? [:]
        let now = prefs.sanitizeSettings(SettingsSync.object(update.settings) ?? [:])
        saved = now
        isNew = !update.saved
        syncedLoaded = true
        revision += 1
        prefs.applySettings(SettingsSync.changed(before: before, after: now))
        maybeMigrateMediaPreview()
        schedulePush()
    }

    private func mediaPreviewReceived(_ config: MediaPreviewConfig) {
        latestMediaPreview = config
        var patch: [String: JSONValue] = [:]
        if let visibility = config.mediaPreviews, MediaVisibility(rawValue: visibility) != nil {
            patch["mediaVisibility"] = .string(visibility)
        }
        if let show = config.inviteAvatars {
            patch["inviteAvatars"] = .bool(show)
        }
        if !patch.isEmpty {
            prefs.applySettings(["preferences": .object(patch)])
        }
        maybeMigrateMediaPreview()
    }

    private func maybeMigrateMediaPreview() {
        guard !mediaPreviewMigrated, syncedLoaded, let config = latestMediaPreview else { return }
        mediaPreviewMigrated = true
        guard config.mediaPreviews == nil, config.inviteAvatars == nil else { return }
        let savedPrefs = SettingsSync.object(saved?["preferences"])
        let visibility: String
        if case .string(let value)? = savedPrefs?["mediaVisibility"], MediaVisibility(rawValue: value) != nil {
            visibility = value
        } else {
            visibility = prefs.mediaVisibility.rawValue
        }
        let showInviteAvatars: Bool
        if case .bool(let flag)? = savedPrefs?["inviteAvatars"] {
            showInviteAvatars = flag
        } else {
            showInviteAvatars = prefs.inviteAvatars
        }
        Task { [client] in
            guard (try? await client.settingsSyncEnabled()) == true else { return }
            try? await client.setMediaPreviewConfig(mediaPreviews: visibility, inviteAvatars: showInviteAvatars)
        }
    }

    private func schedulePush() {
        guard saved != nil else { return }
        pushTask?.cancel()
        pushTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            // Not part of the task: a change made meanwhile must not cancel a save halfway
            Task { await self?.push() }
        }
    }

    private func push() async {
        guard let before = saved else { return }
        let wasNew = isNew
        let changes = SettingsSync.changed(before: wasNew ? [:] : before, after: prefs.settingsSnapshot())
        if changes.isEmpty { return }
        saved = SettingsSync.withChanges(before, changes)
        isNew = false
        revision += 1
        let own = revision
        do {
            try await client.updateSyncedSettings(changes: .object(changes))
        } catch {
            // The next change tries again
            guard revision == own else { return }
            saved = before
            isNew = wasNew
        }
    }
}
