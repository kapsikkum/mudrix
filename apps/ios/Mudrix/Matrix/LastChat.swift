import MudrixCore

/// The chat that was open last, which the app starts in when the setting asks for it
enum LastChat {
    /// The room whose chat `path` shows; nil in a list or on a voice room's call page
    static func shown(_ path: [Route], isVoice: (String) -> Bool) -> String? {
        switch path.last {
        case .chat(let id): id
        case .room(let id): isVoice(id) ? nil : id
        case .space, nil: nil
        }
    }

    /// The `saved` room, unless it was left or archived since
    static func toOpen(_ saved: String?, joined: [RoomSummary]) -> String? {
        joined.first { $0.id == saved && !$0.isArchived }?.id
    }
}
