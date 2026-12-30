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

    /// What a finished pass comes to, from what is still owed (`remaining` targets) and how many
    /// rooms it could resolve (`resolved`): nothing owed is sent, nothing resolved yet is pending
    /// (quietly), anything in between failed with a trimmed item left queued
    nonisolated static func outcome(remaining: Int, resolved: Int) -> Outcome {
        if remaining == 0 { return .sent }
        return resolved > 0 ? .failed : .pending
    }

    /// Whether retrying [error] can never succeed: the server refused the share itself, or the
    /// local file is gone. Network, rate-limit and server failures stay retryable.
    nonisolated static func isPermanentFailure(_ error: Error?) -> Bool {
        guard let error else { return false }
        if let wizard = error as? WizardError {
            if let errcode = wizard.errcode {
                return ["M_TOO_LARGE", "M_FORBIDDEN", "M_NOT_FOUND", "M_BAD_JSON", "M_INVALID_PARAM",
                        "M_UNRECOGNIZED", "M_UNSUPPORTED_ROOM_VERSION", "M_INCOMPATIBLE_ROOM_VERSION",
                        "M_BAD_STATE", "M_GUEST_ACCESS_FORBIDDEN"].contains(errcode)
            }
            return ["unknownRoom", "invalidId", "unsupported"].contains(wizard.code)
        }
        if error is URLError || error is CancellationError { return false }
        let nsError = error as NSError
        if nsError.domain == NSCocoaErrorDomain { return nsError.code != NSUserCancelledError }
        return error is ImagePrep.PrepareError
    }

    static func sendPending(roomList: RoomListModel, notifier: MessageNotifier, prefs: AppPreferences,
                            uploadLimit: Int64, handoff: Bool = false, openRoomId: String? = nil) async {
        // Only the original handoff from the share sheet opens the single target room, once;
        // automatic retries pass no room id
        if let openRoomId, let room = roomList.room(id: openRoomId) {
            openRoom(room.id, notifier: notifier)
        }
        guard !busy else { return }
        busy = true
        defer { busy = false }
        guard let account = roomList.client.userId else { return }
        // Shared photos and videos follow the Media settings like the ones picked in the composer
        let prep = UploadPrep(prefs: prefs, maxUploadBytes: uploadLimit)
        // Shares from an account that never came back are dropped rather than sent by this one
        ShareInbox.expireStale()
        let pending = ShareInbox.pending().filter {
            ShareInbox.belongsToAccount(owner: $0.account, account: account)
        }
        if !pending.isEmpty { await BackgroundSync.openStores() }
        for item in pending {
            // What is still owed, trimmed and persisted as each piece lands: a retry (or a kill
            // mid-send) resends only the rooms and files that never arrived, never the successes
            var current: ShareInbox.Item? = item
            let targets = item.effectiveTargets
            var resolved = 0
            var sentRooms: [RoomSummary] = []
            var permanentFailure = false
            func markSent(roomId: String, files: Set<String>, textSent: Bool) {
                guard let before = current else { return }
                if let updated = before.removingSent(roomId: roomId, sentFiles: files, textSent: textSent) {
                    current = updated
                    ShareInbox.update(updated)
                } else {
                    current = nil
                }
            }
            for target in targets {
                guard !permanentFailure else { break }
                guard let now = current, now.effectiveTargets.contains(where: { $0.roomId == target.roomId }) else { continue }
                guard let room = roomList.room(id: target.roomId) else {
                    // A loaded room list that no longer has the room: the account left it
                    if roomList.isLoaded { permanentFailure = true }
                    continue
                }
                resolved += 1
                let timeline = TimelineModel(client: roomList.client, roomId: room.id)
                await timeline.start()
                var roomFailed = false
                for name in target.files {
                    guard !permanentFailure else { break }
                    guard let url = ShareInbox.fileURL(name, in: item) else {
                        roomFailed = true
                        permanentFailure = true
                        break
                    }
                    if await timeline.sendFile(at: url, prep: prep) {
                        markSent(roomId: target.roomId, files: [name], textSent: false)
                    } else {
                        roomFailed = true
                        if isPermanentFailure(timeline.sendFailure) { permanentFailure = true }
                    }
                }
                if !permanentFailure, let text = target.text {
                    if await timeline.send(text) {
                        markSent(roomId: target.roomId, files: [], textSent: true)
                    } else {
                        roomFailed = true
                        if isPermanentFailure(timeline.sendFailure) { permanentFailure = true }
                    }
                }
                guard !permanentFailure else { break }
                if !roomFailed {
                    sentRooms.append(room)
                    let avatar = room.avatarUrl.flatMap(ShareInbox.avatarFile).flatMap { UIImage(contentsOfFile: $0.path) }
                    donate(room, avatar: avatar)
                }
            }
            if permanentFailure {
                ShareInbox.remove(item)
                CopyToast.shared.show(L10n.format("timeline.sendFailedGeneric"), .error)
                continue
            }
            // Only a share owed nowhere any more is done with: a failed send keeps its (trimmed) item queued
            switch outcome(remaining: current?.effectiveTargets.count ?? 0, resolved: resolved) {
            case .sent:
                ShareInbox.remove(item)
                if sentRooms.count == 1 {
                    CopyToast.shared.show(L10n.format("share.sentTo", sentRooms[0].displayName))
                } else if !sentRooms.isEmpty {
                    CopyToast.shared.show(L10n.plural("share.sentToRooms", count: sentRooms.count, sentRooms.count))
                }
            case .failed:
                if let current { ShareInbox.update(current) }
                if handoff { CopyToast.shared.show(L10n.format("timeline.sendFailedGeneric"), .error) }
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
    /// The account [avatarTask] publishes for
    private static var publishedAccount: String?

    /// Stops the room list and avatar task of an account that signs out or is replaced
    static func cancelPublishing(account: String) {
        guard publishedAccount == account else { return }
        avatarTask?.cancel()
        avatarTask = nil
        publishedAccount = nil
    }

    /// The rooms the share sheet lists, with the avatars it can show (fetched here, as the extension has no client)
    static func publishRooms(_ roomList: RoomListModel) {
        let rooms = Array(roomList.joinedRooms.prefix(200))
        let client = roomList.client
        guard let account = client.userId else { return }
        func save() {
            ShareInbox.saveRooms(rooms.map { room in
                let avatar = room.avatarUrl.flatMap { url in
                    ShareInbox.avatarFile(url).map { FileManager.default.fileExists(atPath: $0.path) } == true ? url : nil
                }
                return ShareInbox.RoomEntry(id: room.id, name: room.displayName, isDirect: room.isDirect, avatar: avatar,
                                            avatarId: room.avatarId)
            }, account: account)
        }
        avatarTask?.cancel()
        publishedAccount = account
        save()
        avatarTask = Task {
            let urls = Set(rooms.compactMap(\.avatarUrl))
            var fetched = false
            for url in urls {
                guard !Task.isCancelled else { return }
                guard let file = ShareInbox.avatarFile(url), !FileManager.default.fileExists(atPath: file.path) else { continue }
                guard let data = try? await client.thumbnail(mxc: url, width: 96, height: 96, crop: true) else { continue }
                guard !Task.isCancelled else { return }
                ShareInbox.saveAvatar(data, for: url)
                fetched = true
            }
            guard !Task.isCancelled else { return }
            ShareInbox.keepAvatars(urls)
            if fetched {
                guard !Task.isCancelled else { return }
                save()
            }
        }
    }
}
