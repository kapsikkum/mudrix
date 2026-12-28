import Foundation

/// Where the first load of a timeline stands, before any messages show. It keeps a slow load, an
/// empty room and a failed open apart, so the chat can say which one it is instead of leaving
/// skeleton rows on screen forever. Once messages (decryption failures included) or the start of
/// history arrive the load is ready, and those rows carry their own explanations.
enum InitialTimelineLoad: Equatable {
    case loading
    case slow
    case ready
    case failed(String)

    /// The slow timer fired: still waiting, with nothing delivered yet, means slow rather than failed
    static func slowIfStillWaiting(current: InitialTimelineLoad, hasItems: Bool, reachedStart: Bool) -> InitialTimelineLoad {
        guard current == .loading, !hasItems, !reachedStart else { return current }
        return .slow
    }

    /// Messages or the start of history arrived: the first load is done. A failure stays a failure,
    /// since nothing can be delivered without a timeline to deliver it
    static func readyIfDelivered(current: InitialTimelineLoad, hasItems: Bool, reachedStart: Bool) -> InitialTimelineLoad {
        guard (hasItems || reachedStart), !current.canRetry else { return current }
        return .ready
    }

    /// Whether Retry can be offered: only after the open itself failed, never while a load is running
    var canRetry: Bool {
        if case .failed = self { return true }
        return false
    }

    /// The state a retry starts from, or nil when there is nothing to retry
    static func retrying(current: InitialTimelineLoad) -> InitialTimelineLoad? {
        current.canRetry ? .loading : nil
    }
}
