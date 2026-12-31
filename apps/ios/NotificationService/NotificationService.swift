import Foundation
import UserNotifications
import MudrixCore

/// Fills in a push before iOS shows it: the decrypted message and the keys a tap needs, or the
/// room's name from the app group when the message itself can't be reached.
///
/// iOS runs this extension even after the app was force-quit, as long as the push carries an
/// `aps.alert` and `mutable-content` (silent `content-available` pushes are not delivered at all
/// after a force-quit, which is why nothing used to show).
///
/// It restores the account over the app's store in the app group, with a lock holder name of its
/// own, and asks the core for the pushed event without starting a sync. The generic alert the
/// pusher registers is what the user gets when that is impossible: another account's push, a
/// message whose keys this process can't get, or no answer before the deadline. See
/// docs/DECISIONS.md ("Notifications after a force-quit").
final class NotificationService: UNNotificationServiceExtension {
    /// The SDK's lock holder name for this process; the app keeps the default (`main`)
    private static let processName = "notification-service"
    private static let deadline: Duration = .seconds(20)
    /// How long a message waits, once it is ready, for the check of which rooms were read elsewhere
    private static let readCheckWait: Duration = .seconds(1)

    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var best: UNNotificationContent?
    private var deadlineTask: Task<Void, Never>?
    private let stores = OpenStores()

    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        lock.lock()
        self.contentHandler = contentHandler
        lock.unlock()

        keep(Self.content(for: request))
        guard let payload = PushPayload.parse(request.content.userInfo) else {
            deliver()
            return
        }
        if let roomId = payload.roomId, let eventId = payload.eventId {
            Task { await self.enrich(payload: payload, roomId: roomId, eventId: eventId, request: request) }
        } else {
            // A push about the counts only: still a chance to take down what was read elsewhere
            Task {
                // Nothing shown means nothing to take down; otherwise any of those rooms does for the store
                if let userId = payload.userId,
                   let shown = await Self.deliveredNotifications(userId: userId).compactMap(Self.roomId(of:)).first,
                   let restored = try? await self.client(for: payload, roomId: shown) {
                    _ = await Self.clearRead(client: restored.0, userId: restored.1, pushedRoom: nil)
                }
                await self.finish()
            }
        }
        deadlineTask = Task {
            guard (try? await Task.sleep(for: Self.deadline)) != nil else { return }
            await self.finish()
        }
    }

    override func serviceExtensionTimeWillExpire() {
        // iOS is about to take the notification: show the best there is rather than nothing
        let closed = DispatchSemaphore(value: 0)
        Task.detached { [stores] in
            await stores.close()
            closed.signal()
        }
        _ = closed.wait(timeout: .now() + 0.5)
        deliver()
    }

    /// Replaces the generic text with what the message says, over the store the app writes
    private func enrich(payload: PushPayload, roomId: String, eventId: String,
                        request: UNNotificationRequest) async {
        // However this ends, the fallback that `didReceive` kept is already a valid answer
        await lookUp(payload: payload, roomId: roomId, eventId: eventId, request: request)
        await finish()
    }

    private func lookUp(payload: PushPayload, roomId: String, eventId: String,
                        request: UNNotificationRequest) async {
        do {
            guard let restored = try await client(for: payload, roomId: roomId) else { return }
            let (client, userId) = restored
            // Earlier skipped pushes were only shown because iOS had to: they go now
            await Self.removeQuiet()
            // The app may have notified this message itself while it was going to the background
            if await Self.isDelivered(eventId: eventId) {
                keepQuiet()
                return
            }
            // Someone calling: who it is, loud and time-sensitive, instead of a message. Handing the ring
            // to CallKit from here takes Apple's notification filtering entitlement, which Mudrix's
            // builds don't have, so a ring shows as this notification.
            if let call = try? await client.expectRing(roomId: roomId, eventId: eventId) {
                // Kept first: if iOS cuts the lookup short, the call still shows
                keep(Self.callContent(call, userId: userId, request: request))
                let mode: NotificationMode? = try? await client.roomNotificationMode(roomId: roomId)
                if incomingCallMayAlert(mode) {
                    Runtime.log("notifications", "push \(eventId) is a call, \(call.ring ? "ringing" : "started")")
                } else {
                    keepQuiet()
                    Runtime.log("notifications", "push \(eventId) is a call in a muted room")
                }
                return
            }
            // Rooms read on another device since their notifications came: those go, and so does this push
            // when its own room is one of them (APNs holds low-priority pushes back)
            let checking = Task { await Self.clearRead(client: client, userId: userId, pushedRoom: roomId) }
            switch try await Self.message(client: client, userId: userId, roomId: roomId, eventId: eventId,
                                          request: request) {
            case .show(let content): keep(content)
            // Not worth a notification (a reaction, an edit, a deleted message)
            case .skip: keepQuiet()
            case nil: break
            }
            // Ready: give the read check a moment more, then show it either way
            Task {
                try? await Task.sleep(for: Self.readCheckWait)
                await self.finish()
            }
            if await checking.value { keepQuiet() }
        } catch {
            // What `didReceive` kept stands: the room's name over the generic text
            Runtime.log("notifications", "push \(eventId) failed, showing the fallback: \(error)", warning: true)
        }
    }

    /// What becomes of a push whose event the core could look at
    private enum Outcome {
        case show(UNNotificationContent)
        /// The event isn't worth a notification
        case skip
    }

    /// The pushed message as a notification, `.skip` when it needs none, or nil when the fallback has to do
    private static func message(client: MudrixClient, userId: String, roomId: String, eventId: String,
                                request: UNNotificationRequest) async throws -> Outcome? {
        guard let message = try await client.pushedNotificationFromExtension(roomId: roomId, eventId: eventId)
        else { return .skip }
        guard !message.encrypted, let content = request.content.mutableCopy() as? UNMutableNotificationContent
        else { return nil }
        let preview = NotificationPreviewBuilder.message(
            roomId: message.roomId, eventId: message.eventId, userId: userId,
            sender: message.sender, senderName: message.senderName, roomName: message.roomName,
            body: NotificationText.text(of: message), isDirect: message.isDirect, highlight: message.highlight,
            ts: message.ts, threadId: message.threadId, isInvite: message.kind == .invite,
            isFriendRequest: message.kind == .friendRequest, canPost: message.canPost,
            hideContent: ShareInbox.hideContent)
        content.title = preview.title
        content.body = preview.body
        content.threadIdentifier = preview.threadIdentifier ?? ""
        // An invite or friend request carries no reply/mark-read actions (the preview's nil
        // category); an empty identifier is no category, where a message keeps its actions
        let inviteLike = message.kind == .invite || message.kind == .friendRequest
        content.categoryIdentifier = inviteLike ? "" : (preview.categoryIdentifier ?? NotificationPreviewBuilder.messageCategory)
        var info: [AnyHashable: Any] = [:]
        for (key, value) in preview.userInfo { info[key] = value }
        content.userInfo = info
        // The app's notifications follow this setting; the gateway's alert can't, so do it here
        if !ShareInbox.notificationSounds { content.sound = nil }
        if message.highlight { content.interruptionLevel = .timeSensitive }
        return .show(content)
    }

    /// A call's notification: "<caller> calling" for a ring, "<caller> started a call" otherwise
    private static func callContent(_ call: IncomingCall, userId: String,
                                    request: UNNotificationRequest) -> UNNotificationContent {
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        let name = call.senderName ?? call.sender
        let preview = NotificationPreviewBuilder.message(
            roomId: call.roomId, eventId: call.eventId, userId: userId, sender: call.sender,
            senderName: call.senderName, roomName: call.roomName,
            body: call.ring ? L10n.format("call.isCalling", name) : L10n.plain("call.event.started", name),
            isDirect: true, highlight: call.ring, canPost: rooms(for: userId)[call.roomId]?.canPost ?? true,
            hideContent: false)
        content.title = preview.title
        content.body = preview.body
        content.threadIdentifier = preview.threadIdentifier ?? ""
        content.categoryIdentifier = preview.categoryIdentifier ?? NotificationPreviewBuilder.messageCategory
        var info: [AnyHashable: Any] = [:]
        for (key, value) in preview.userInfo { info[key] = value }
        content.userInfo = info
        content.sound = ShareInbox.notificationSounds ? .default : nil
        if call.ring { content.interruptionLevel = .timeSensitive }
        return content
    }

    // Without Apple's notification filtering entitlement every push is shown: iOS puts the push's own
    // alert and sound up for empty content. A push that needs no notification goes to Notification
    // Center silently instead, marked so the next push takes it down.
    /// Shows what was kept so far without a sound or a banner, for the next push to remove
    private func keepQuiet() {
        lock.lock()
        let current = best
        lock.unlock()
        let quiet = (current?.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        quiet.sound = nil
        quiet.interruptionLevel = .passive
        quiet.userInfo[NotificationPreviewBuilder.quietKey] = true
        keep(quiet)
    }

    private static func removeQuiet() async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications()
            .filter { $0.request.content.userInfo[NotificationPreviewBuilder.quietKey] as? Bool == true }
            .map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    /// Whether a notification for the event is up already
    private static func isDelivered(eventId: String) async -> Bool {
        await UNUserNotificationCenter.current().deliveredNotifications().contains { delivered in
            let info = delivered.request.content.userInfo
            return ((info["eventId"] as? String) ?? PushPayload.parse(info)?.eventId) == eventId
        }
    }

    /// The account's client over the app's store, or nil when this process can't open it
    private func client(for payload: PushPayload, roomId: String) async throws -> (MudrixClient, String)? {
        // Without a shared app group this process can't open the app's store, and restoring over a store of
        // its own could refresh the tokens and sign the app out
        guard ShareInbox.isAvailable else { return nil }
        guard let userId = payload.userId, let stored = SharedSessionStore.account(userId: userId) else { return nil }
        var store = stored.store
        // The app moves the store on its first launch: opening the path here would create an empty
        // store that the app would later prefer over the real one
        guard FileManager.default.fileExists(atPath: store.location) else { return nil }
        // Keeps this process's store writes apart from the running app's
        store.processName = Self.processName
        // Loads only the pushed room, with low-memory store settings, to stay within the extension's limits
        store.pushRoom = roomId
        let client = try await MudrixClient.restore(session: stored.session, store: store)
        await stores.opened(client)
        return (client, userId)
    }

    /// Takes down the account's notifications for rooms that have nothing unread left (read on
    /// another device): with the app closed nothing else would notice. Says whether the pushed room
    /// is one of them.
    private static func clearRead(client: MudrixClient, userId: String, pushedRoom: String?) async -> Bool {
        let center = UNUserNotificationCenter.current()
        let delivered = await Self.deliveredNotifications(userId: userId)
        var rooms = Set(delivered.compactMap(Self.roomId(of:)))
        if let pushedRoom { rooms.insert(pushedRoom) }
        guard !rooms.isEmpty, let read = try? await client.readRooms(roomIds: Array(rooms)) else { return false }
        let readSet = Set(read)
        let ids = delivered.filter { Self.roomId(of: $0).map(readSet.contains) == true }.map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
        return pushedRoom.map(readSet.contains) ?? false
    }

    private static func deliveredNotifications(userId: String) async -> [UNNotification] {
        await UNUserNotificationCenter.current().deliveredNotifications().filter { Self.userId(of: $0) == userId }
    }

    /// The room of a delivered notification: the key the app and this extension set, or the
    /// gateway's own on a push iOS showed untouched
    private static func roomId(of delivered: UNNotification) -> String? {
        let info = delivered.request.content.userInfo
        return (info["roomId"] as? String) ?? PushPayload.parse(info)?.roomId
    }

    /// The account a delivered notification belongs to, read the same two ways as its room
    private static func userId(of delivered: UNNotification) -> String? {
        let info = delivered.request.content.userInfo
        return (info["userId"] as? String) ?? PushPayload.parse(info)?.userId
    }

    private func keep(_ content: UNNotificationContent) {
        lock.lock()
        best = content
        lock.unlock()
    }

    /// Closes the stores first: iOS suspends the extension once it has the content, and kills a process
    /// it suspends while a file in the app group is locked
    private func finish() async {
        await stores.close()
        deliver()
    }

    /// Hands the content to iOS, once: whichever of the few callers comes first wins
    private func deliver() {
        lock.lock()
        let handler = contentHandler
        let content = best
        contentHandler = nil
        lock.unlock()
        deadlineTask?.cancel()
        guard let handler else { return }
        handler(content ?? UNMutableNotificationContent())
    }

    private static func content(for request: UNNotificationRequest) -> UNNotificationContent {
        let payload = PushPayload.parse(request.content.userInfo)
        let preview = NotificationPreviewBuilder.fallback(
            payload: payload,
            alertTitle: request.content.title,
            alertBody: request.content.body,
            rooms: Self.rooms(for: payload?.userId),
            hideContent: Self.hideContent)
        // Keeps the sound, badge and interruption level the gateway chose
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            return request.content
        }
        content.title = preview.title
        content.body = preview.body
        content.threadIdentifier = preview.threadIdentifier ?? ""
        content.categoryIdentifier = preview.categoryIdentifier ?? NotificationPreviewBuilder.messageCategory
        var info: [AnyHashable: Any] = [:]
        for (key, value) in preview.userInfo { info[key] = value }
        content.userInfo = info
        // The app's notifications follow this setting; the gateway's alert can't, so do it here
        if !ShareInbox.notificationSounds { content.sound = nil }
        return content
    }

    /// The room names the app publishes for the share extension; a room it doesn't know (new,
    /// or joined after the app last ran) keeps the gateway's text
    private static func rooms(for userId: String?) -> [String: NotificationPreview.Room] {
        let stored = ShareInbox.loadRoomsWithAccount()
        // The list is one account's; another account in the same room may be allowed to post
        let isOther = userId != nil && stored.account != nil && stored.account != userId
        return stored.rooms.reduce(into: [:]) { rooms, room in
            rooms[room.id] = NotificationPreview.Room(name: room.name, isDirect: room.isDirect,
                                                      canPost: isOther || room.canPost ?? true)
        }
    }

    /// Streamer mode hides private details; the app mirrors the setting into the app group
    private static var hideContent: Bool { ShareInbox.hideContent }
}

private actor OpenStores {
    private var client: MudrixClient?
    private var closed = false

    func opened(_ client: MudrixClient) async {
        self.client = client
        if closed { await close() }
    }

    func close() async {
        closed = true
        try? await client?.pause(finishSending: false)
    }
}
