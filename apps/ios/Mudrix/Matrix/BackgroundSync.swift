import MudrixCore
import UIKit

/// Keeps syncing for a short while after leaving the app, so room keys, tokens and rooms are current
/// when the next push arrives and the notification service extension has less to catch up on. The
/// background refreshes every 15 minutes are `Push`'s app refresh task, which both push modes use.
///
/// The account's stores are closed whenever nothing needs them in the background: they are in the
/// app group, and iOS kills an app it suspends while a file there is locked.
@MainActor
enum BackgroundSync {
    private static let lingerTime: Duration = .seconds(20)
    private static let refreshTime: Duration = .seconds(20)
    private static var linger: Task<Void, Never>?
    private static var uses: Set<UUID> = []
    private static var closing: Task<Void, Never>?

    private static var storesNeeded: Bool {
        !uses.isEmpty || AppServices.calls.isInCall || UIApplication.shared.applicationState != .background
    }

    /// Call once at launch: the stores open again before the first screen asks for something
    static func watchForeground() {
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil,
                                               queue: .main) { _ in
            Task { @MainActor in await openStores() }
        }
    }

    /// The app went to the background: sync a little longer, then close the stores
    static func leave() {
        linger?.cancel()
        Push.scheduleRefresh()
        linger = Task {
            await use("linger-sync") {
                await AppServices.session.resumeSync()
                try? await Task.sleep(for: lingerTime)
            }
        }
    }

    /// Back in the app before the linger ran out: keep the connection that is still open
    static func returnToApp() {
        linger?.cancel()
        linger = nil
    }

    /// A background refresh: signs in first when iOS started the app for it
    static func refresh() async {
        await use("refresh") {
            await AppServices.wake()
            guard AppServices.session.client != nil else { return }
            await AppServices.session.resumeSync()
            try? await Task.sleep(for: refreshTime)
            AppServices.updateBadge()
        }
    }

    /// Runs work that needs the account's stores, open for as long as it takes or iOS allows
    static func use<T>(_ name: String, _ body: () async -> T) async -> T {
        let id = UUID()
        uses.insert(id)
        let work = BackgroundWork(name) {
            uses.remove(id)
            await closeStores(finishSending: false)
        }
        await openStores()
        let result = await body()
        uses.remove(id)
        await closeStores(finishSending: !Task.isCancelled)
        work.end()
        return result
    }

    static func openStores() async {
        guard let client = AppServices.session.client else { return }
        let running = closing
        await resume(client)
        // A pause asked for just before can still reach the core after the resume
        guard let running else { return }
        await running.value
        await resume(client)
    }

    private static func resume(_ client: MudrixClient) async {
        while client === AppServices.session.client {
            do {
                return try await client.resume()
            } catch {
                Runtime.log("stores", "couldn't reopen: \(error)", warning: true)
                guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
            }
        }
    }

    private static func closeStores(finishSending: Bool) async {
        guard !storesNeeded, let client = AppServices.session.client else { return }
        // Nothing typed just before leaving should be lost to the draft store's write delay
        DraftStore.shared.flush()
        let previous = closing
        let task = Task {
            do {
                try await client.pause(finishSending: finishSending)
            } catch {
                Runtime.log("stores", "couldn't close: \(error)", warning: true)
            }
            await previous?.value
        }
        closing = task
        await task.value
        if closing == task { closing = nil }
    }
}

/// Asks iOS for a little time in the background to finish `name`; `onExpire` runs when that time is up
@MainActor
final class BackgroundWork {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String, onExpire: (() async -> Void)? = nil) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            MainActor.assumeIsolated {
                guard let onExpire else {
                    self?.end()
                    return
                }
                Task {
                    await onExpire()
                    self?.end()
                }
            }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
