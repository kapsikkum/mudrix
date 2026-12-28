import Foundation
import Intents
import MudrixCore
import UIKit

@MainActor
enum ShareSender {
    private static var busy = false

    enum Outcome: Equatable {
        /// Every target was sent to: the queued item goes and the share is reported sent
        case sent
        /// Something failed: the item stays queued and the failure is shown instead
        case failed
        /// No target could be resolved yet: the item stays queued, quietly
        case pending
    }

    /// What a finished pass over [resolved] rooms, [sent] of them reached, comes to
    nonisolated static func outcome(resolved: Int, sent: Int, failed: Bool) -> Outcome {
        guard resolved > 0 else { return .pending }
        return failed || sent < resolved ? .failed : .sent
    }

    static func sendPending(roomList: RoomListModel, notifier: MessageNotifier, prefs: AppPreferences,
                            uploadLimit: Int64) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        // Shared photos and videos follow the Media settings like the ones picked in the composer
        let prep = UploadPrep(prefs: prefs, maxUploadBytes: uploadLimit)
        // Shares from an account that never came back are dropped rather than sent by this one
        ShareInbox.expireStale()
        let pending = ShareInbox.pending()
        if !pending.isEmpty { await BackgroundSync.openStores() }
        for item in pending {
            let rooms = item.targets.compactMap { roomList.room(id: $0) }
            guard !rooms.isEmpty else { continue }
            // Only a share to a single room opens it
            if rooms.count == 1 { openRoom(rooms[0].id, notifier: notifier) }
            var failed = false
            var sent = 0
            for room in rooms {
                let timeline = TimelineModel(client: roomList.client, roomId: room.id)
                await timeline.start()
                var roomFailed = false
                for name in item.files {
                    guard let url = ShareInbox.fileURL(name, in: item) else { roomFailed = true; continue }
                    if !await timeline.sendFile(at: url, prep: prep) { roomFailed = true }
                }
                if let text = item.text, !await timeline.send(text) { roomFailed = true }
                if roomFailed {
                    failed = true
                } else {
                    sent += 1
                    let avatar = room.avatarUrl.flatMap(ShareInbox.avatarFile).flatMap { UIImage(contentsOfFile: $0.path) }
                    donate(room, avatar: avatar)
                }
            }
            // Only a share that reached every room is done with: a failed send keeps its item queued
            switch outcome(resolved: rooms.count, sent: sent, failed: failed) {
            case .sent:
                ShareInbox.remove(item)
                CopyToast.shared.show(rooms.count == 1
                    ? L10n.format("share.sentTo", rooms[0].displayName)
                    : L10n.plural("share.sentToRooms", count: rooms.count, rooms.count))
            case .failed:
                CopyToast.shared.show(L10n.format("timeline.sendFailedGeneric"), .error)
            case .pending:
                break
            }
        }
    }

    /// Tells iOS a message went to this room, so the share sheet suggests it as a direct share target
    static func donate(_ room: RoomSummary, avatar: UIImage?) {
        let image = avatar?.pngData().map(INImage.init(imageData:))
        let recipient = INPerson(personHandle: INPersonHandle(value: room.id, type: .unknown), nameComponents: nil,
                                 displayName: room.displayName, image: room.isDirect ? image : nil,
                                 contactIdentifier: nil, customIdentifier: room.id)
        let intent = INSendMessageIntent(recipients: [recipient], outgoingMessageType: .outgoingMessageText, content: nil,
                                         speakableGroupName: room.isDirect ? nil : INSpeakableString(spokenPhrase: room.displayName),
                                         conversationIdentifier: room.id, serviceName: nil, sender: nil, attachments: nil)
        if !room.isDirect, let image { intent.setImage(image, forParameterNamed: \.speakableGroupName) }
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .outgoing
        interaction.donate(completion: nil)
    }

    private static var avatarTask: Task<Void, Never>?

    /// The rooms the share sheet lists, with the avatars it can show (fetched here, as the extension has no client)
    static func publishRooms(_ roomList: RoomListModel) {
        let rooms = Array(roomList.joinedRooms.prefix(200))
        let client = roomList.client
        func save() {
            ShareInbox.saveRooms(rooms.map { room in
                let avatar = room.avatarUrl.flatMap { url in
                    ShareInbox.avatarFile(url).map { FileManager.default.fileExists(atPath: $0.path) } == true ? url : nil
                }
                return ShareInbox.RoomEntry(id: room.id, name: room.displayName, isDirect: room.isDirect, avatar: avatar,
                                            avatarId: room.avatarId)
            })
        }
        save()
        avatarTask?.cancel()
        avatarTask = Task {
            let urls = Set(rooms.compactMap(\.avatarUrl))
            var fetched = false
            for url in urls {
                guard !Task.isCancelled else { return }
                guard let file = ShareInbox.avatarFile(url), !FileManager.default.fileExists(atPath: file.path),
                      let data = try? await client.thumbnail(mxc: url, width: 96, height: 96, crop: true) else { continue }
                ShareInbox.saveAvatar(data, for: url)
                fetched = true
            }
            guard !Task.isCancelled else { return }
            ShareInbox.keepAvatars(urls)
            if fetched { save() }
        }
    }
}
