import Foundation

/// The "Exclude insecure sessions" switch while its reload prompt is up. The new value is only
/// pending until the person chooses Reload now; Cancel goes back to the saved value, so nothing
/// is persisted (and nothing changes at the next start) unless they confirm.
struct ExcludeInsecureChange: Equatable {
    /// The setting as stored now
    let saved: Bool
    /// The switch's position, which differs from `saved` only while the prompt is up
    let pending: Bool

    init(saved: Bool, pending: Bool? = nil) {
        self.saved = saved
        self.pending = pending ?? saved
    }

    /// Whether applying the pending value needs the reload the prompt offers
    var needsReload: Bool { pending != saved }

    /// The switch moved: the saved value does not change yet
    func toggling(to value: Bool) -> ExcludeInsecureChange {
        ExcludeInsecureChange(saved: saved, pending: value)
    }

    /// Cancel in the prompt: the switch goes back to the saved value, which was never overwritten
    var afterCancel: Bool { saved }

    /// Reload now in the prompt: this pending value is the one to store
    var afterConfirm: Bool { pending }
}
