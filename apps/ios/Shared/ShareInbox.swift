import Foundation

enum ShareInbox {
    // Per build (Config/Signing.xcconfig), since app groups belong to one Apple team. Sideloading renames the group
    // to <group>.<TEAMID>: AltStore lists it in ALTAppGroups, SideStore only in the bundle's provisioning profile,
    // so the first of those this process can open wins. Every target compiles this file, so it is the one lookup.
    static let group: String = {
        let configured = Bundle.main.object(forInfoDictionaryKey: "WZAppGroup") as? String ?? "group.chat.mudrix.mobile"
        let renamed = Bundle.main.object(forInfoDictionaryKey: "ALTAppGroups") as? [String] ?? []
        return ([configured] + renamed + profileGroups).first {
            FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) != nil
        } ?? configured
    }()

    /// The app groups the embedded provisioning profile grants; empty on App Store builds, which have none
    private static var profileGroups: [String] {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url),
              let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex),
              let plist = try? PropertyListSerialization.propertyList(
                  from: data[start.lowerBound..<end.upperBound], format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any]
        else { return [] }
        return entitlements["com.apple.security.application-groups"] as? [String] ?? []
    }

    /// How long a share waits for the app before it is dropped (nobody sent it)
    static let outboxLifetime: TimeInterval = 7 * 24 * 60 * 60

    struct RoomEntry: Codable, Identifiable, Hashable {
        let id: String
        let name: String
        let isDirect: Bool
        var avatar: String? = nil
        /// Picks the placeholder colour (the other person of a DM); missing in lists saved by older versions
        var avatarId: String? = nil
        /// Whether the user can post there; missing in lists saved by older versions, which counts as yes
        var canPost: Bool? = nil
    }

    struct Item: Codable, Identifiable {
        /// What one room is still owed: the files not yet sent to it, and its text while that is unsent.
        /// A room no longer listed here has received everything, so a retry never resends to it.
        struct PendingTarget: Codable, Equatable {
            let roomId: String
            var files: [String]
            var text: String?
        }

        let id: UUID
        let roomId: String
        /// Every room the share goes to; missing in items queued before a share could go to several
        var roomIds: [String]? = nil
        let text: String?
        let files: [String]
        /// The account whose share sheet queued the share; missing in items queued by older
        /// versions
        var account: String? = nil
        /// Per-room progress once a send has partly succeeded; missing in items queued by older versions,
        /// which are then owed the whole share in every room
        var pendingTargets: [PendingTarget]? = nil

        var targets: [String] { roomIds ?? [roomId] }

        /// The rooms still to send to, with what each is still owed
        var effectiveTargets: [PendingTarget] {
            pendingTargets ?? targets.map { PendingTarget(roomId: $0, files: files, text: text) }
        }

        /// This item with `roomId`'s sent files (and its text, if `textSent`) no longer owed to it;
        /// nil when nothing is owed anywhere any more. The original `text`/`files` stay as the record
        /// of what was shared; only the per-room remainder changes.
        func removingSent(roomId: String, sentFiles: Set<String>, textSent: Bool) -> Item? {
            var remaining = effectiveTargets
            guard remaining.contains(where: { $0.roomId == roomId }) else { return self }
            for index in remaining.indices where remaining[index].roomId == roomId {
                remaining[index].files.removeAll { sentFiles.contains($0) }
                if textSent { remaining[index].text = nil }
            }
            remaining.removeAll { $0.roomId == roomId && $0.files.isEmpty && $0.text == nil }
            if remaining.isEmpty { return nil }
            return Item(id: id, roomId: self.roomId, roomIds: roomIds, text: text, files: files,
                        account: account, pendingTargets: remaining)
        }
    }

    static func saveTheme(_ name: String) {
        UserDefaults(suiteName: group)?.set(name, forKey: "theme")
    }

    static var theme: WZ.Theme {
        UserDefaults(suiteName: group)?.string(forKey: "theme").flatMap(WZ.Theme.init(rawValue:)) ?? .default
    }

    /// Streamer mode hides private details; the notification service extension can't read the app's
    /// own settings, so the app mirrors the flag here
    static func saveHideContent(_ hidden: Bool) {
        UserDefaults(suiteName: group)?.set(hidden, forKey: "hideNotificationContent")
    }

    static var hideContent: Bool {
        UserDefaults(suiteName: group)?.bool(forKey: "hideNotificationContent") ?? false
    }

    /// Notification sounds: the gateway's alert always plays the system sound, so the extension
    /// silences it when the app's own settings would not have played one
    static func saveNotificationSounds(_ enabled: Bool) {
        UserDefaults(suiteName: group)?.set(enabled, forKey: "notificationSounds")
    }

    static var notificationSounds: Bool {
        UserDefaults(suiteName: group)?.object(forKey: "notificationSounds") as? Bool ?? true
    }

    private static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    }

    /// Whether this build has an app group at all: a sideloading certificate without one can't share the
    /// store, the room list or the outbox between the app and its extensions
    static var isAvailable: Bool { container != nil }

    private static var outbox: URL? { container?.appendingPathComponent("Outbox", isDirectory: true) }


    /// The published room list with the account whose share sheet it is
    struct StoredRooms: Codable {
        var account: String?
        var rooms: [RoomEntry]
    }

    /// Whether [account] may send a share queued by [owner]. Shares from older versions have no owner:
    /// they can only be this account's when it is the only one on the device.
    static func belongsToAccount(owner: String?, account: String, onlyAccount: Bool) -> Bool {
        owner == account || (owner == nil && onlyAccount)
    }

    /// Whether an entry owned by [owner] is removed when [account] signs out. Ownerless entries
    /// cannot be attributed to a remaining account, so the next sign-out drops them too.
    static func clearsOnSignOut(owner: String?, account: String) -> Bool {
        owner == nil || owner == account
    }

    /// The room names the share sheet lists. They are not messages, and the notification service
    /// reads them while the phone is locked, so they only get the after-first-unlock class.
    static func saveRooms(_ rooms: [RoomEntry], account: String) {
        guard let url = container?.appendingPathComponent("rooms.json"),
              let data = try? JSONEncoder().encode(StoredRooms(account: account, rooms: rooms)) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        excludeFromBackup(url)
    }

    private static var avatars: URL? { container?.appendingPathComponent("Avatars", isDirectory: true) }

    /// Where a room avatar (its mxc URL) is kept for the share sheet's room list
    static func avatarFile(_ mxc: String) -> URL? {
        avatars?.appendingPathComponent(String(mxc.map { $0.isLetter || $0.isNumber ? $0 : "_" }))
    }

    /// Room avatars are like the room names: read before the app has run, so after-first-unlock only
    static func saveAvatar(_ data: Data, for mxc: String) {
        guard let avatars, let file = avatarFile(mxc) else { return }
        try? FileManager.default.createDirectory(at: avatars, withIntermediateDirectories: true)
        excludeFromBackup(avatars)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// Deletes the avatars of rooms no longer listed
    static func keepAvatars(_ mxcs: Set<String>) {
        guard let avatars, let files = try? FileManager.default.contentsOfDirectory(at: avatars, includingPropertiesForKeys: nil) else { return }
        let kept = Set(mxcs.compactMap { avatarFile($0)?.lastPathComponent })
        for file in files where !kept.contains(file.lastPathComponent) { try? FileManager.default.removeItem(at: file) }
    }

    static func loadRoomsWithAccount() -> (account: String?, rooms: [RoomEntry]) {
        guard let stored = storedRooms() else { return (nil, []) }
        return (stored.account, stored.rooms)
    }

    private static func storedRooms() -> StoredRooms? {
        guard let url = container?.appendingPathComponent("rooms.json"),
              let data = try? Data(contentsOf: url) else { return nil }
        return decodeRooms(data)
    }

    /// Reads both the current `{ account, rooms }` and the bare array older versions wrote
    static func decodeRooms(_ data: Data) -> StoredRooms? {
        if let stored = try? JSONDecoder().decode(StoredRooms.self, from: data) { return stored }
        guard let rooms = try? JSONDecoder().decode([RoomEntry].self, from: data) else { return nil }
        return StoredRooms(account: nil, rooms: rooms)
    }


    @discardableResult
    static func enqueue(roomIds: [String], text: String?, files: [URL], account: String?) throws -> Item {
        guard let first = roomIds.first else { throw CocoaError(.fileNoSuchFile) }
        let outbox = try preparedOutbox()
        let id = UUID()
        let folder = outbox.appendingPathComponent(id.uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        protect(folder)
        var names: [String] = []
        for (index, file) in files.enumerated() {
            // A folder per file keeps the original name, which is the name the file is sent with
            let subfolder = folder.appendingPathComponent("\(index)", isDirectory: true)
            try FileManager.default.createDirectory(at: subfolder, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
            protect(subfolder)
            let name = "\(index)/\(file.lastPathComponent)"
            let copy = folder.appendingPathComponent(name)
            try FileManager.default.copyItem(at: file, to: copy)
            protect(copy)
            names.append(name)
        }
        let item = Item(id: id, roomId: first, roomIds: roomIds, text: text, files: names, account: account)
        let itemFile = folder.appendingPathComponent("item.json")
        try JSONEncoder().encode(item).write(to: itemFile, options: [.atomic, .completeFileProtection])
        protect(itemFile)
        return item
    }

    static func pending() -> [Item] {
        guard let outbox, let folders = try? FileManager.default.contentsOfDirectory(
            at: outbox, includingPropertiesForKeys: [.creationDateKey]) else { return [] }
        return folders.compactMap { folder in
            guard let data = try? Data(contentsOf: folder.appendingPathComponent("item.json")) else { return nil }
            return try? JSONDecoder().decode(Item.self, from: data)
        }
    }

    static func fileURL(_ name: String, in item: Item) -> URL? {
        outbox?.appendingPathComponent(item.id.uuidString).appendingPathComponent(name)
    }

    /// Rewrites a queued item with its remaining per-room progress, so a retry (or a kill mid-send)
    /// only ever sends what is still owed
    static func update(_ item: Item) {
        guard let itemFile = outbox?.appendingPathComponent(item.id.uuidString)
            .appendingPathComponent("item.json"),
              let data = try? JSONEncoder().encode(item) else { return }
        try? data.write(to: itemFile, options: [.atomic, .completeFileProtection])
        protect(itemFile)
    }

    static func remove(_ item: Item) {
        guard let folder = outbox?.appendingPathComponent(item.id.uuidString) else { return }
        try? FileManager.default.removeItem(at: folder)
    }

    /// Drops shares nobody sent within `age` (an account that never came back): called when the app
    /// starts, so they do not sit on the device forever.
    static func expireStale(now: Date = Date(), olderThan age: TimeInterval = ShareInbox.outboxLifetime) {
        guard let outbox, let folders = try? FileManager.default.contentsOfDirectory(
            at: outbox, includingPropertiesForKeys: [.creationDateKey, .contentModificationDateKey]) else { return }
        for folder in folders {
            let values = try? folder.resourceValues(forKeys: [.creationDateKey, .contentModificationDateKey])
            let created = values?.creationDate ?? values?.contentModificationDate
            guard let created, now.timeIntervalSince(created) > age else { continue }
            try? FileManager.default.removeItem(at: folder)
        }
    }

    /// Forgets what the share sheet keeps for an account that signs out: its queued shares and,
    /// when it owns the published list, its room names and avatars. Another account's data stays.
    static func clear(account: String) {
        if let outbox, let folders = try? FileManager.default.contentsOfDirectory(
            at: outbox, includingPropertiesForKeys: nil) {
            for folder in folders {
                guard let data = try? Data(contentsOf: folder.appendingPathComponent("item.json")),
                      let item = try? JSONDecoder().decode(Item.self, from: data) else { continue }
                guard clearsOnSignOut(owner: item.account, account: account) else { continue }
                try? FileManager.default.removeItem(at: folder)
            }
        }
        let stored = storedRooms()
        if stored == nil || clearsOnSignOut(owner: stored?.account, account: account) {
            if let rooms = container?.appendingPathComponent("rooms.json") {
                try? FileManager.default.removeItem(at: rooms)
            }
            if let avatars { try? FileManager.default.removeItem(at: avatars) }
        }
    }

    private static func preparedOutbox() throws -> URL {
        guard let outbox else { throw CocoaError(.fileNoSuchFile) }
        if !FileManager.default.fileExists(atPath: outbox.path) {
            try FileManager.default.createDirectory(at: outbox, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
        }
        protect(outbox)
        return outbox
    }

    /// Shared photos and text are private: locked when the phone is locked, and not in a backup.
    private static func protect(_ url: URL) {
        try? FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        excludeFromBackup(url)
    }

    private static func excludeFromBackup(_ url: URL) {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
    }
}
