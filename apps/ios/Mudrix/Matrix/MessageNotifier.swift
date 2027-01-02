import Foundation
import MudrixCore
import UIKit
import UserNotifications

@MainActor
final class MessageNotifier: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    var activeRoomId: String?
    @Published var roomToOpen: String?
    /// A space to open once the main tab view can show it (from a profile's mutual spaces)
    @Published var spaceToOpen: String?
    @Published var eventToFocus: (roomId: String, eventId: String)?
    /// A thread to open once its room is on screen (from the inbox or a thread reply's notification)
    @Published var threadToOpen: (roomId: String, rootId: String)?
    /// The reply to scroll to once its thread is open
    var replyToFocus: (rootId: String, eventId: String)?
    /// `roomToOpen` is an invite: the inbox opens instead, where it can be answered
    var inviteToOpen = false
    /// A tapped friend-request notification: the sender whose profile opens instead of the hidden room
    @Published var profileToOpen: String?
    /// `roomToOpen` comes from a message's notification: its chat opens, also in a voice room
    var opensChat = false
    @Published var accountToOpen: String?
    @Published var linkToOpen: String?
    /// The message a tapped notification was for, until it is in its room
    private var arriving: (userId: String?, roomId: String, eventId: String)?
    private var tapped: (roomId: String, at: Date, focuses: Bool)?
    private weak var prefs: AppPreferences?
    private weak var roomList: RoomListModel?
    private var subscription: Subscription?
    private var redactions: Subscription?

    override init() {
        super.init()
        // Set from launch, so a notification tapped while the app was closed still opens its room.
        UNUserNotificationCenter.current().delegate = self
        let reply = UNTextInputNotificationAction(identifier: "reply", title: String(localized: "timeline.reply"),
                                                  options: [], textInputButtonTitle: String(localized: "common.send"),
                                                  textInputPlaceholder: String(localized: "composer.typeMessage"))
        let markRead = UNNotificationAction(identifier: "markRead", title: String(localized: "common.markRead"))
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: NotificationPreviewBuilder.messageCategory, actions: [reply, markRead],
                                   intentIdentifiers: []),
            UNNotificationCategory(identifier: NotificationPreviewBuilder.readOnlyCategory, actions: [markRead],
                                   intentIdentifiers: []),
        ])
    }

    func start(roomList: RoomListModel, prefs: AppPreferences) {
        self.roomList = roomList
        self.prefs = prefs
        roomList.onMarkedRead = { [weak self] roomIds in self?.markedRead(roomIds) }
        UNUserNotificationCenter.current().delegate = self
        subscription?.cancel()
        subscription = roomList.client.watchNotifications { [weak self] notification in
            MainActor.assumeIsolated {
                guard let self else { return }
                Task { await self.notify(notification) }
            }
        }
        redactions?.cancel()
        if let userId = roomList.client.userId {
            // A deleted message takes its notification with it
            redactions = roomList.client.watchRedactions { redaction in
                Task { @MainActor in
                    await Self.remove(userId: userId) { Self.eventId(of: $0) == redaction.eventId }
                }
            }
        }
        if let arriving { Task { await catchUp(roomList.client, roomId: arriving.roomId) } }
        if prefs.notificationBanners || prefs.notificationSounds {
            Task { _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) }
        }
    }

    func stop() {
        updateBadge(0)
        subscription?.cancel()
        subscription = nil
        redactions?.cancel()
        redactions = nil
        roomList?.onMarkedRead = nil
        roomList = nil
    }

    /// Waits a few seconds at most until a tapped notification's message is in its room
    func catchUp(_ client: MudrixClient, roomId: String) async {
        guard let arriving, arriving.roomId == roomId, arriving.userId == nil || arriving.userId == client.userId
        else { return }
        do {
            try await client.catchUpRoom(roomId: roomId, eventId: arriving.eventId)
        } catch {
            Runtime.log("notifications", "couldn't catch up with the room: \(error)", warning: true)
        }
        if self.arriving?.eventId == arriving.eventId { self.arriving = nil }
    }

    /// The room was just opened at a message, not at the first unread one
    func opensAtMessage(_ roomId: String) -> Bool { isOpening(roomId) && tapped?.focuses == true }

    private func isOpening(_ roomId: String) -> Bool {
        tapped.map { $0.roomId == roomId && Date().timeIntervalSince($0.at) < 10 } ?? false
    }

    private func notify(_ notification: MudrixCore.Notification) async {
        guard let prefs, prefs.notificationBanners || prefs.notificationSounds,
              !isOnScreen(notification.roomId), !isOpening(notification.roomId) else { return }
        let content = UNMutableNotificationContent()
        let sender = notification.senderName ?? notification.sender
        // Like an invite, a friend request isn't a conversation yet: no sender prefix, no
        // reply/mark-read actions, and its title is the sender, not the hidden room
        let inviteLike = notification.kind == .invite || notification.kind == .friendRequest
        content.title = notification.kind == .friendRequest ? sender : (notification.roomName ?? sender)
        var text = NotificationText.text(of: notification)
        if text.isEmpty { text = String(localized: "common.newMessage") }
        // An invite's or friend request's text already names who sent it
        content.body = inviteLike || notification.isDirect || notification.roomName == nil
            ? text : "\(sender): \(text)"
        // Streamer mode keeps message text out of banners, so it does not end up on a stream
        if prefs.streamerModeActive { content.body = String(localized: "settings.privacy.streamer.notificationBody") }
        content.threadIdentifier = notification.roomId
        content.categoryIdentifier = inviteLike ? "" : NotificationPreviewBuilder.category(canPost: notification.canPost)
        // A mention, direct message or invite plays the mention sound, other messages the message sound
        let priority = notification.highlight || notification.isDirect
        var info = ["roomId": notification.roomId, "eventId": notification.eventId,
                    "priority": priority ? "1" : "0", "ts": String(notification.ts)]
        if let userId = roomList?.client.userId { info["userId"] = userId }
        if let threadId = notification.threadId { info["threadId"] = threadId }
        if notification.kind == .invite { info["invite"] = "1" }
        if notification.kind == .friendRequest {
            info["friendRequest"] = "1"
            info["friendRequestSender"] = notification.sender
        }
        if notification.highlight { info["mention"] = "1" }
        content.userInfo = info
        if prefs.notificationSounds && notification.sound { content.sound = Sounds.notificationSound(priority: priority) }
        if notification.highlight { content.interruptionLevel = .timeSensitive }
        let request = UNNotificationRequest(identifier: "\(info["userId"] ?? "")|\(notification.eventId)",
                                            content: await withAvatar(content, for: notification), trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
        Self.removeDeliveredPushes(eventId: notification.eventId)
    }

    /// The room is open and the app is in front: its messages need no notification (as on Android,
    /// a room left open in the background still notifies)
    private func isOnScreen(_ roomId: String) -> Bool {
        roomId == activeRoomId && UIApplication.shared.applicationState == .active
    }

    /// Shows a message a push told the app about
    func show(_ notification: MudrixCore.Notification) {
        Task { await notify(notification) }
    }

    func notifyMissedCall(_ call: IncomingCall) {
        guard let prefs, prefs.notificationBanners || prefs.notificationSounds,
              !isOnScreen(call.roomId) else { return }
        let content = UNMutableNotificationContent()
        content.title = call.roomName ?? call.senderName ?? call.sender
        content.body = L10n.format("call.missedFrom", call.senderName ?? call.sender)
        content.threadIdentifier = call.roomId
        var info = ["roomId": call.roomId]
        if let userId = roomList?.client.userId { info["userId"] = userId }
        content.userInfo = info
        if prefs.notificationSounds { content.sound = .default }
        let request = UNNotificationRequest(identifier: "\(info["userId"] ?? "")|missed|\(call.eventId)",
                                            content: content, trigger: nil)
        Task { try? await UNUserNotificationCenter.current().add(request) }
    }

    private func withAvatar(_ content: UNMutableNotificationContent,
                            for notification: MudrixCore.Notification) async -> UNNotificationContent {
        // An invite or friend request isn't a conversation yet: no picture for it
        guard notification.kind != .invite, notification.kind != .friendRequest,
              let client = roomList?.client else { return content }
        let roomAvatar = roomList?.room(id: notification.roomId)?.avatarUrl
        var avatar = roomAvatar
        if notification.isDirect, avatar == nil {
            // A message sent with a persona carries the persona's avatar
            if let persona = notification.senderAvatarUrl {
                avatar = persona
            } else {
                avatar = await MemberDirectory.shared.profile(notification.sender, in: notification.roomId, client: client).avatarUrl
            }
        }
        guard let avatar, let data = try? await client.thumbnail(mxc: avatar, width: 192, height: 192, crop: true) else { return content }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).png")
        guard (try? data.write(to: file)) != nil,
              let attachment = try? UNNotificationAttachment(identifier: "avatar", url: file,
                                                             options: [UNNotificationAttachmentOptionsTypeHintKey: "public.image"])
        else { return content }
        content.attachments = [attachment]
        return content
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let action = response.actionIdentifier
        let identifier = response.notification.request.identifier
        let text = (response as? UNTextInputNotificationResponse)?.userText
        let done = Unchecked(value: completionHandler)
        Task { @MainActor in
            defer { done.value() }
            guard let roomId = info["roomId"] as? String else { return }
            let userId = info["userId"] as? String
            switch action {
            case "reply":
                guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }
                let sent = await BackgroundSync.use("notification") {
                    await onAccount(userId) { client in
                        let timeline = try await client.timeline(roomId: roomId)
                        try await timeline.sendText(body: text)
                        try? await timeline.markAsRead(_private: self.prefs?.sendReadReceipts == false)
                    } active: {
                        await self.reply(text, in: roomId)
                    }
                }
                if sent, let userId { await Self.remove(userId: userId, roomId: roomId) }
            case "markRead":
                // Offline, or the room never showed up: it stays unread, so its notifications stay
                let read = await BackgroundSync.use("notification") {
                    await onAccount(userId) { client in
                        try await client.timeline(roomId: roomId).markAsRead(_private: self.prefs?.sendReadReceipts == false)
                        try? await client.setMarkedUnread(roomId: roomId, unread: false)
                    } active: {
                        guard let room = await self.room(roomId) else { return false }
                        return await self.roomList?.setRead(room, read: true) == true
                    }
                }
                guard read else { return }
                if let userId {
                    await Self.remove(userId: userId, roomId: roomId)
                } else {
                    center.removeDeliveredNotifications(withIdentifiers: [identifier])
                }
            default:
                let current = roomList?.client.userId ?? SessionStore.active()?.session.userId
                if let userId, userId != current { accountToOpen = userId }
                // A friend request opens the sender's profile, never its hidden friendship room:
                // no room, thread, event focus or catch-up, exactly unlike a message tap
                if info["friendRequest"] != nil,
                   let sender = info["friendRequestSender"] as? String, !sender.isEmpty {
                    inviteToOpen = false
                    opensChat = false
                    threadToOpen = nil
                    eventToFocus = nil
                    arriving = nil
                    profileToOpen = sender
                    return
                }
                // An invite opens the inbox; a thread reply opens its thread, which the room picks up once it
                // is on screen; a mention is scrolled to, anything else opens at the first unread message
                let eventId = info["eventId"] as? String
                let threadId = info["threadId"] as? String
                inviteToOpen = info["invite"] != nil
                threadToOpen = inviteToOpen ? nil : threadId.map { (roomId, $0) }
                opensChat = !inviteToOpen && eventId != nil
                let focuses = opensChat && threadId == nil && info["mention"] != nil
                eventToFocus = focuses ? eventId.map { (roomId, $0) } : nil
                tapped = (roomId, .now, focuses)
                arriving = inviteToOpen ? nil : eventId.map { (userId, roomId, $0) }
                if let client = roomList?.client, userId == nil || userId == client.userId {
                    Task { await self.catchUp(client, roomId: roomId) }
                }
                roomToOpen = roomId
            }
        }
    }

    private func room(_ roomId: String) async -> RoomSummary? {
        for _ in 0..<60 {
            if accountToOpen == nil, let room = roomList?.room(id: roomId) { return room }
            try? await Task.sleep(for: .milliseconds(250))
        }
        return nil
    }

    private func reply(_ text: String, in roomId: String) async -> Bool {
        guard await room(roomId) != nil, let timeline = try? await roomList?.client.timeline(roomId: roomId),
              (try? await timeline.sendText(body: text)) != nil else { return false }
        try? await timeline.markAsRead(_private: prefs?.sendReadReceipts == false)
        return true
    }

    /// Runs `active` for the account the app has open, after signing it in when iOS started the app for
    /// this, or `other` with a client of its own for another signed-in account. Says whether it worked.
    private func onAccount(_ userId: String?, other: (MudrixClient) async throws -> Void,
                           active: () async -> Bool) async -> Bool {
        let current = roomList?.client.userId ?? SessionStore.active()?.session.userId
        guard let userId, userId != current else {
            await AppServices.wake()
            return await active()
        }
        guard let stored = SessionStore.all().first(where: { $0.session.userId == userId }) else { return false }
        do {
            try await stored.withClient { client in
                let saving = client.watchSession { event in
                    guard case .refreshed(let refreshed) = event,
                          var latest = SessionStore.all().first(where: { $0.session.userId == userId }) else { return }
                    latest.session = refreshed.session
                    SessionStore.save(latest)
                }
                defer { saving.cancel() }
                try await other(client)
            }
            return true
        } catch {
            Runtime.log("notifications", "couldn't act for another account: \(error)", warning: true)
            return false
        }
    }

    /// Drops the notifications of one room, e.g. when it is opened
    func clear(roomId: String) {
        guard let userId = roomList?.client.userId else { return }
        Task { await Self.remove(userId: userId, roomId: roomId) }
    }

    /// Drops the notifications of the rooms that are read now, leaving unread ones alone
    func clearRead(_ rooms: [RoomSummary]) {
        guard let userId = roomList?.client.userId else { return }
        let seen = Dictionary(rooms.filter { $0.unreadCount == 0 && $0.mentionCount == 0 }
            .map { ($0.id, $0.latestEventTs ?? $0.lastActivity ?? 0) }, uniquingKeysWith: max)
        guard !seen.isEmpty else { return }
        Task {
            await Self.remove(userId: userId) { delivered in
                guard let roomId = Self.roomId(of: delivered), let latest = seen[roomId] else { return false }
                return NotificationDedup.isSeen(
                    latest: latest,
                    sent: NotificationDedup.timestamp(delivered.request.content.userInfo["ts"]),
                    delivered: Int(delivered.date.timeIntervalSince1970 * 1000))
            }
        }
    }

    /// Rooms just marked read in the app: their notifications go, and the badge drops now rather
    /// than when the room list catches up (which sets it again through `MainTabView`)
    private func markedRead(_ roomIds: [String]) {
        guard let roomList else { return }
        let ids = Set(roomIds)
        updateBadge(roomList.joinedRooms.filter { !ids.contains($0.id) }.reduce(0) { $0 + $1.unreadCount })
        guard let userId = roomList.client.userId else { return }
        Task {
            await Self.remove(userId: userId) { delivered in
                guard let roomId = Self.roomId(of: delivered) else { return false }
                return ids.contains(roomId)
            }
        }
    }

    private static func remove(userId: String, roomId: String) async {
        await remove(userId: userId) { Self.roomId(of: $0) == roomId }
    }

    private static func remove(userId: String, where matches: (UNNotification) -> Bool) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications()
            .filter { Self.userId(of: $0) == userId && matches($0) }
            .map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    /// The room of a delivered notification: the key the app and the service extension set, or the
    /// gateway's own on a push iOS showed untouched
    private static func roomId(of delivered: UNNotification) -> String? {
        let info = delivered.request.content.userInfo
        return (info["roomId"] as? String) ?? PushPayload.parse(info)?.roomId
    }

    /// The event of a delivered notification, read the same two ways as its room
    private static func eventId(of delivered: UNNotification) -> String? {
        let info = delivered.request.content.userInfo
        return (info["eventId"] as? String) ?? PushPayload.parse(info)?.eventId
    }

    /// The account a delivered notification belongs to, read the same two ways as its room
    private static func userId(of delivered: UNNotification) -> String? {
        let info = delivered.request.content.userInfo
        return (info["userId"] as? String) ?? PushPayload.parse(info)?.userId
    }

    /// Pushes that needed no notification, which the service extension can only show silently
    static func removeQuiet() async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications()
            .filter { $0.request.content.userInfo[NotificationPreviewBuilder.quietKey] as? Bool == true }
            .map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    static func removeDelivered(userId: String) {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
            // Local notifications carry `userId`; a gateway push iOS showed carries the pusher's `user_id`
            let ids = delivered.filter { Self.userId(of: $0) == userId }
                .map(\.request.identifier)
            center.removeDeliveredNotifications(withIdentifiers: ids)
        }
    }

    /// The still-scheduled requests of [userId] (reminders above all): sign-out takes them down
    /// too, delivered ones being only half of what could still show the old account's previews
    static func removePending(userId: String) {
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { pending in
            let ids = pending.filter { request in
                request.content.userInfo["userId"] as? String == userId
                    || request.identifier.hasPrefix("reminder|\(userId)|")
            }.map(\.identifier)
            if !ids.isEmpty { center.removePendingNotificationRequests(withIdentifiers: ids) }
        }
    }

    /// A push iOS already delivered for the event is the generic one; the local notice replaces it
    private static func removeDeliveredPushes(eventId: String) {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
            let ids = NotificationDedup.remoteDuplicates(
                of: delivered.map {
                    NotificationDedup.Delivered(
                        identifier: $0.request.identifier,
                        eventId: ($0.request.content.userInfo["event_id"] as? String)
                            ?? ($0.request.content.userInfo["eventId"] as? String),
                        isRemote: ($0.request.trigger is UNPushNotificationTrigger))
                },
                eventId: eventId)
            guard !ids.isEmpty else { return }
            center.removeDeliveredNotifications(withIdentifiers: ids)
        }
    }

    func updateBadge(_ count: Int) {
        UNUserNotificationCenter.current().setBadgeCount(count)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let done = Unchecked(value: completionHandler)
        let hasSound = notification.request.content.sound != nil
        let priority = notification.request.content.userInfo["priority"] as? String == "1"
        // The sync path shows its own notification for the same event, so the push adds nothing
        let suppress = NotificationDedup.suppressRemote(
            isRemote: (notification.request.trigger is UNPushNotificationTrigger),
            hasEventId: PushPayload.parse(notification.request.content.userInfo)?.eventId != nil)
        Task { @MainActor in
            guard !suppress else {
                done.value([])
                return
            }
            var options: UNNotificationPresentationOptions = []
            if prefs?.notificationBanners == true { options.formUnion([.banner, .list]) }
            // The app is on screen, so the chosen pack's sound is played here, at the volume setting
            // (and not at all while focused, unless the setting says so)
            if hasSound, prefs?.notificationSounds == true { Sounds.playMessage(priority: priority) }
            done.value(options)
        }
    }
}

private struct Unchecked<Value>: @unchecked Sendable {
    let value: Value
}
