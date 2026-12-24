import MudrixCore

extension RoomSummary {
    /// The id a room's placeholder colour comes from: the other person of a DM, so it matches their own avatar
    var avatarId: String { isDirect ? (dmUserId ?? id) : id }
}
