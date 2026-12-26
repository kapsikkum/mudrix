import Foundation
import MudrixCore

/// The Inbox thread list's All / My tabs, as the web's `ThreadListPanel` filter
enum ThreadFilter: CaseIterable {
    case all, my
}

/// Which threads a filter shows, and the labels and empty text that go with it
enum ThreadList {
    static func titleKey(_ filter: ThreadFilter) -> String {
        filter == .my ? "timeline.threadsMy" : "timeline.threadsAll"
    }

    static func emptyKey(_ filter: ThreadFilter) -> String {
        filter == .my ? "timeline.threadListEmptyMy" : "timeline.threadListEmpty"
    }

    /// The threads a filter shows, newest first. "My" is the threads you started or wrote in (the core's
    /// `participated`), and the order is by the latest reply, falling back to the root's own time.
    static func visible(_ threads: [ThreadInfo], _ filter: ThreadFilter) -> [ThreadInfo] {
        threads
            .filter { filter == .all || $0.participated }
            .sorted { ($0.latestTimestamp ?? $0.timestamp) > ($1.latestTimestamp ?? $1.timestamp) }
    }
}
