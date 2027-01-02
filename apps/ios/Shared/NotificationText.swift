import Foundation
import MudrixCore

/// What a message notification says: the message's text, or what was sent when it has none ("Sent an
/// image"). Compiled into the app and the notification service extension, so a message reads the same
/// whichever of the two shows it.
enum NotificationText {
    /// The text without the sender's name; empty for a message whose text isn't known
    static func text(of notification: MudrixCore.Notification) -> String {
        switch notification.kind {
        case .invite: return L10n.format("common.inviteNotification", notification.senderName ?? notification.sender)
        case .friendRequest: return L10n.format("common.friendRequestNotification", notification.senderName ?? notification.sender)
        case .poll: return L10n.format("common.pollNotification", notification.body)
        case .image: return String(localized: "common.imageNotification")
        case .video: return String(localized: "common.videoNotification")
        case .audio: return String(localized: "common.audioNotification")
        case .voice: return String(localized: "common.voiceNotification")
        case .file: return String(localized: "common.fileNotification")
        case .location: return String(localized: "common.locationNotification")
        case .liveLocation: return String(localized: "common.liveLocationNotification")
        case .sticker: return String(localized: "common.stickerNotification")
        case .message: return notification.spoiler ? String(localized: "common.spoilerNotification") : notification.body
        }
    }
}
