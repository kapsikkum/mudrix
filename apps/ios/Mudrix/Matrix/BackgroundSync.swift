import UIKit

/// Keeps syncing for a short while after leaving the app, so room keys, tokens and rooms are current
/// when the next push arrives and the notification service extension has less to catch up on. The
/// background refreshes every 15 minutes are `Push`'s app refresh task, which both push modes use.
@MainActor
enum BackgroundSync {
    private static let lingerTime: Duration = .seconds(20)
    private static var linger: Task<Void, Never>?
    private static var returned = false

    /// The app went to the background: sync a little longer, then pause unless `keepRunning` says
    /// otherwise (calls need room events). iOS may end the extra time early, which pauses straight away.
    static func leave(session: MatrixSession, keepRunning: @escaping @MainActor () -> Bool) {
        linger?.cancel()
        returned = false
        Push.scheduleRefresh()
        let task = Task { @MainActor in
            try? await Task.sleep(for: lingerTime)
            if !returned { await session.pauseSync(keepRunning: keepRunning()) }
        }
        let work = BackgroundWork("linger-sync") { task.cancel() }
        Task { @MainActor in
            await task.value
            work.end()
        }
        linger = task
    }

    /// Back in the app before the linger ran out: keep the connection that is still open
    static func returnToApp() {
        returned = true
        linger?.cancel()
        linger = nil
    }
}

/// Asks iOS for a little time in the background to finish `name`; `onExpire` runs when that time is up
@MainActor
final class BackgroundWork {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String, onExpire: (() -> Void)? = nil) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            MainActor.assumeIsolated {
                onExpire?()
                self?.end()
            }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
