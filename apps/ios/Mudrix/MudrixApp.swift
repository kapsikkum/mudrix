import MudrixCore
import SwiftUI
import UIKit

@main
struct MudrixApp: App {
    @UIApplicationDelegateAdaptor(PushAppDelegate.self) private var pushDelegate
    @StateObject private var session = AppServices.session
    @StateObject private var prefs = AppServices.prefs
    @StateObject private var notifier = AppServices.notifier
    @StateObject private var calls = AppServices.calls
    @StateObject private var recentEmoji = AppServices.recentEmoji
    @StateObject private var verificationRequests = AppServices.verificationRequests
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase


    init() {
        // Before any client is restored: the store the notification extension needs is in the app group
        SessionStore.prepare()
        FontRegistry.registerFonts()
        // UIKit views (navigation bars, sheets) take this at launch, so the change applies after a restart
        if UserDefaults.standard.object(forKey: "mirrorRtl") as? Bool == false {
            UIView.appearance().semanticContentAttribute = .forceLeftToRight
        }
    }

    var body: some Scene {
        WindowGroup {
            ThemedRoot(prefs: prefs) { theme in
            Group {
                switch session.state {
                case .restoring:
                    ZStack {
                        theme.bgPrimary.ignoresSafeArea()
                        WizardLogo(size: WZ.SizeAvatar.xl)
                    }
                    .task { await session.restore() }
                case .loggedOut:
                    LoginView()
                case .restoreFailed(let message):
                    VStack(spacing: WZ.Space.space6) {
                        WizardLogo(size: WZ.SizeAvatar.xl)
                        Text("auth.sessionLoadFailed")
                            .font(.wizard(WZ.FontSize.xxl, .bold))
                            .foregroundStyle(theme.textPrimary)
                        Text(message)
                            .font(.wizard(WZ.FontSize.md))
                            .foregroundStyle(theme.textMuted)
                            .multilineTextAlignment(.center)
                        Button("common.retry") { Task { await session.retryRestore() } }
                            .buttonStyle(PrimaryButtonStyle())
                            .frame(maxWidth: WZ.Size.sidebar)
                        Button("auth.signOut") { Task { await session.signOutUnrestored() } }
                            .buttonStyle(SecondaryButtonStyle())
                            .frame(maxWidth: WZ.Size.sidebar)
                    }
                    .padding(WZ.Space.space9)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(theme.bgPrimary.ignoresSafeArea())
                case .loggedIn:
                    if let roomList = session.roomList {
                        MainTabView(roomList: roomList)
                            .id(session.userId)
                            .background(CallPictureInPictureSource())
                            .sheet(item: $verificationRequests.presented) { VerificationSheet(model: $0) }
                    }
                }
            }
            .font(.wizard(WZ.FontSize.lg))
            .id(dynamicTypeSize)
            .environmentObject(session)
            .environmentObject(prefs)
            .environmentObject(notifier)
            .environmentObject(calls)
            .environmentObject(recentEmoji)
            .environment(\.mediaLoader, session.media)
            }
            .transaction { transaction in
                if prefs.reducesMotion(systemSetting: systemReduceMotion) {
                    transaction.animation = nil
                    transaction.disablesAnimations = true
                }
            }
            .task(id: session.state == .loggedIn ? session.userId : nil) { await AppServices.loginChanged() }
            // A sign-in finished in the browser comes back on the scheme ASWebAuthenticationSession
            // watches; the core checks the nonce in the query, so the URL is passed on whole
            .onOpenURL { url in
                if url.scheme?.lowercased() == "matrix" {
                    notifier.linkToOpen = url.absoluteString
                    return
                }
                guard url.scheme == MatrixSession.callbackScheme else { return }
                Task { try? await session.finishBrowserLogin(callbackUrl: url) }
            }
            .onChange(of: notifier.accountToOpen) { _, _ in AppServices.openNotificationAccount() }
            .onChange(of: prefs.theme, initial: true) { _, _ in applyAppIcon() }
            .onChange(of: prefs.followSystemTheme) { _, _ in applyAppIcon() }
            .onChange(of: prefs.themedAppIcon) { _, _ in applyAppIcon() }
            // Streamer mode: integrations and link cards ask nothing on their own (IntegrationNetwork),
            // and the notification service extension shows no text when it is on
            // "Auto" also follows this device sharing its own screen in a call, like the web
            .onChange(of: calls.screenSharing, initial: true) { _, sharing in
                prefs.setOwnScreenSharing(sharing)
            }
            .onChange(of: prefs.streamerModeActive, initial: true) { _, active in
                IntegrationNetwork.setPassiveBlocked(active)
                ShareInbox.saveHideContent(active)
            }
            .onChange(of: prefs.showPresence) { _, visible in
                Task { await session.applyPresence(visible, choice: prefs.presenceChoice) }
            }
            .onChange(of: prefs.presenceChoice) { _, choice in
                Task { await session.applyPresence(prefs.showPresence, choice: choice) }
            }
            // The notification service extension can't read these, and the gateway's alerts would
            // otherwise always play the system sound
            .onChange(of: prefs.notificationSounds, initial: true) { _, on in
                ShareInbox.saveNotificationSounds(on)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background:
                UIApplication.shared.ignoreSnapshotOnNextApplicationLaunch()
                // Nothing typed just before leaving should wait for the stores to close
                DraftStore.shared.flush()
                BackgroundSync.leave()
            case .active:
                BackgroundSync.returnToApp()
                Task {
                    await MessageNotifier.removeQuiet()
                    await session.resumeSync()
                    await AppServices.showPresence()
                }
            default:
                break
            }
        }
    }

    private func applyAppIcon() {
        var name: String?
        if prefs.themedAppIcon && !prefs.followSystemTheme {
            if prefs.theme == WZ.Theme.parrot.name { name = "AppIcon-Parrot" }
            if prefs.theme == WZ.Theme.hallow.name { name = "AppIcon-Hallow" }
        }
        guard UIApplication.shared.supportsAlternateIcons,
              UIApplication.shared.alternateIconName != name else { return }
        UIApplication.shared.setAlternateIconName(name)
    }
}

/// What lives as long as the app does, also when iOS starts it in the background without a screen
@MainActor
enum AppServices {
    static let session = MatrixSession()
    static let prefs = AppPreferences()
    static let notifier = MessageNotifier()
    static let calls = CallManager()
    static let recentEmoji = RecentEmoji()
    static let verificationRequests = VerificationRequests()
    private static var syncer: SettingsSyncer?
    private static weak var startedClient: MudrixClient?
    private static var started = false
    private static var presenceShown = false

    /// Signs in and starts the account when no screen has done so yet. Only background work calls
    /// this, so it never signs an account out.
    static func wake() async {
        await session.restore(allowSignOut: false)
        await loginChanged()
    }

    static func loginChanged() async {
        let client = session.state == .loggedIn ? session.client : nil
        // Something in the background may have started this account already
        if let client, client === startedClient { return }
        if started { stop() }
        started = client != nil
        startedClient = client
        presenceShown = false
        // Not part of the view's task, which ends with its screen
        await Task { await start(client) }.value
    }

    private static func stop() {
        notifier.stop()
        SavedMessages.shared.stop()
        Reminders.shared.stop()
        calls.stopWatchingIncoming()
        calls.leave()
        recentEmoji.stop()
        MudrixRoomStates.shared.stop()
        GifFavourites.shared.stop()
        VoiceMoves.stop()
        verificationRequests.stop()
        MemberDirectory.shared.reset()
        PresenceCache.shared.reset()
        syncer?.stop()
        syncer = nil
    }

    private static func start(_ client: MudrixClient?) async {
        prefs.loadChatBackground(for: client == nil ? nil : session.userId)
        RoleTagStore.shared.start(client)
        guard let client else { return }
        if openNotificationAccount() { return }
        // Notifications first: the settings and presence below wait on the server
        if let roomList = session.roomList {
            roomList.prefs = prefs
            notifier.start(roomList: roomList, prefs: prefs)
        }
        let next = SettingsSyncer(client: client, prefs: prefs)
        syncer = next
        next.start()
        await showPresence()
        await session.ensureMudrixUserFlag()
        guard session.client === client else { return }
        Push.requestToken()
        Push.scheduleRefresh()
        calls.watchIncoming(client, session: session) { [weak notifier] call in notifier?.notifyMissedCall(call) }
        SavedMessages.shared.start(client: client)
        GifFavourites.shared.start(client: client)
        Task { await GifFavourites.shared.migrateLegacy() }
        Reminders.shared.start(client: client) { session.roomList?.room(id: $0)?.displayName }
        recentEmoji.start(client: client)
        MudrixRoomStates.shared.start(client: client)
        if let roomList = session.roomList {
            VoiceMoves.start(client: client, calls: calls, session: session, roomList: roomList, prefs: prefs)
        }
        verificationRequests.start(client: client)
    }

    /// Tells the server about the chosen presence once per sign-in; a background start waits until the app is opened
    static func showPresence() async {
        guard !presenceShown, session.state == .loggedIn,
              UIApplication.shared.applicationState != .background else { return }
        presenceShown = true
        await session.applyPresence(prefs.showPresence, choice: prefs.presenceChoice)
    }

    static func updateBadge() {
        guard session.state == .loggedIn, let roomList = session.roomList, roomList.isLoaded else { return }
        notifier.updateBadge(roomList.unreadTotal)
    }

    @discardableResult
    static func openNotificationAccount() -> Bool {
        guard let userId = notifier.accountToOpen else { return false }
        guard session.state == .loggedIn, session.userId != userId else {
            if session.userId == userId { notifier.accountToOpen = nil }
            return false
        }
        guard session.accounts.contains(where: { $0.userId == userId }) else {
            notifier.accountToOpen = nil
            return false
        }
        Task { await session.switchAccount(to: userId) }
        return true
    }
}

private struct ThemedRoot<Content: View>: View {
    @ObservedObject var prefs: AppPreferences
    @ViewBuilder let content: (MudrixTheme) -> Content
    @Environment(\.colorScheme) private var systemScheme
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let name = prefs.effectiveThemeName(systemDark: systemScheme == .dark)
        let theme = Themes.resolve(name, customs: prefs.customThemes)
        content(theme)
            .environment(\.theme, theme)
            .environment(\.avatarPlaceholder, prefs.avatarPlaceholder)
            .transformEnvironment(\.layoutDirection) { if !prefs.mirrorRtl { $0 = .leftToRight } }
            .tint(theme.control)
            .toggleStyle(ThemedToggleStyle())
            .preferredColorScheme(prefs.followSystemTheme ? nil : theme.colorScheme)
            .background(theme.bgPrimary.ignoresSafeArea())
            // The switcher thumbnail is taken while the app is inactive: cover everything before that
            .overlay {
                if scenePhase != .active {
                    PrivacyCover(theme: theme)
                }
            }
            .onChange(of: theme.id, initial: true) { _, id in ShareInbox.saveTheme(id.rawValue) }
            .onAppear {
                ToastWindow.style = { [prefs] systemDark in
                    (Themes.resolve(prefs.effectiveThemeName(systemDark: systemDark), customs: prefs.customThemes),
                     prefs.reducesMotion(systemSetting: UIAccessibility.isReduceMotionEnabled))
                }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active {
                    PrivacyCoverWindow.hide()
                } else {
                    PrivacyCoverWindow.show(theme: theme)
                }
            }
    }
}

/// An opaque cover over the app while it is not active, so the app switcher thumbnail never shows a chat
private struct PrivacyCover: View {
    let theme: MudrixTheme

    var body: some View {
        ZStack {
            theme.bgPrimary
            WizardLogoShape()
                .frame(width: WZ.SizeAvatar.xl, height: WZ.SizeAvatar.xl)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

/// The cover in a window above every screen, sheets included, which the root view's overlay cannot cover
@MainActor
private enum PrivacyCoverWindow {
    private static var window: UIWindow?

    static func show(theme: MudrixTheme) {
        guard window == nil else { return }
        guard let scene = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState != .background }) else { return }
        let background = UIColor(theme.bgPrimary)
        let host = UIHostingController(rootView: PrivacyCover(theme: theme))
        host.view.backgroundColor = background
        let window = CoverWindow(windowScene: scene)
        window.rootViewController = host
        window.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.alert.rawValue + 1)
        window.backgroundColor = background
        window.isUserInteractionEnabled = false
        window.isHidden = false
        self.window = window
    }

    static func hide() {
        window?.isHidden = true
        window = nil
    }
}

/// A cover window is only there to be seen: it must not take key status or focus from the app
private final class CoverWindow: UIWindow {
    override var canBecomeKey: Bool { false }
}
