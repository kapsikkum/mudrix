import Foundation
import MudrixCore

/// "Block all invites" (MSC4380): the account data event a homeserver reads to reject invites
enum InviteBlocking {
    /// Whether a stored event asks the homeserver to block every invite
    static func isBlocked(_ content: JSONValue?) -> Bool {
        guard case .object(let fields)? = content, case .string(let action)? = fields["default_action"] else { return false }
        return action == "block"
    }

    /// The account data content for the chosen state
    static func content(blocked: Bool) -> JSONValue {
        blocked ? .object(["default_action": .string("block")]) : .object([:])
    }
}
