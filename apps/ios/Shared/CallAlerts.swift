import MudrixCore

/// Whether a call in a room with this notification mode may ring or notify. A room not synced yet may.
func incomingCallMayAlert(_ notificationMode: NotificationMode?) -> Bool {
    guard let notificationMode else { return true }
    return notificationMode != .mute
}
