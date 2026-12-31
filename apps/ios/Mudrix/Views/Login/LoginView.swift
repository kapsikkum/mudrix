import AuthenticationServices
import MudrixCore
import SwiftUI

/// Sign in, create an account or reset a password, laid out like the web's welcome page. It asks
/// the server what it supports first and only offers that: the server's own page (OIDC), a
/// password form, or single sign-on.
struct LoginView: View {
    /// The add-account sheet: a language and version belong to the app's own first page only
    var isAddingAccount = false

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @Environment(\.theme) private var theme
    @StateObject private var server = HomeserverModel()

    private enum Mode { case login, register, reset }

    private enum UsernameState { case idle, checking, available, taken, reserved, invalid }

    private static let serverListURL = URL(string: "https://servers.joinmatrix.org")!
    private static let localpartCharacters = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789._=-/+")

    @State private var mode = Mode.login
    @State private var serverOpen = false
    @State private var username = ""
    @State private var password = ""
    @State private var usernameState = UsernameState.idle
    @State private var usernameMissing = false
    @State private var passwordMissing = false
    @State private var busy = false
    @State private var errorMessage: String?
    @State private var showQrSignIn = false
    @State private var pageHeight: CGFloat = 0
    @FocusState private var focus: LoginField?
    @AccessibilityFocusState private var titleFocused: Bool

    /// What the box holds: a username, `@name:server`, an email address or a phone number
    private var identifier: SignInIdentifier? {
        SignInIdentifier.interpret(username, serverName: server.serverName)
    }

    private var byEmail: Bool { identifier?.isEmailOrPhone == true }

    /// The name part for a new account
    private var localpart: String {
        let typed = username.trimmingCharacters(in: .whitespaces)
        return typed.hasPrefix("@") ? String(typed.dropFirst()) : typed
    }

    var body: some View {
        ScrollView {
            VStack(spacing: WZ.Space.space0) {
                header
                VStack(alignment: .leading, spacing: WZ.Space.space7) {
                    content
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .id(mode)
                // Only the new form fades: two forms fading over each other is unreadable
                .transition(.asymmetric(insertion: .opacity, removal: .identity))
                if !isAddingAccount {
                    Spacer(minLength: WZ.Space.space8)
                    LoginFooter()
                }
            }
            .padding(.horizontal, WZ.Space.space7)
            .padding(.top, isAddingAccount ? WZ.Space.space8 : WZ.Space.space11)
            .padding(.bottom, WZ.Space.space5)
            .frame(minHeight: pageHeight, alignment: .top)
        }
        .scrollDismissesKeyboard(.interactively)
        .scrollBounceBehavior(.basedOnSize)
        .hidingScrollEdgeEffects()
        .background {
            // Measured without the keyboard, so the footer stays put when it opens
            Color.clear
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { pageHeight = $0 }
                .ignoresSafeArea(.keyboard)
        }
        .background(theme.bgPrimary.ignoresSafeArea())
        .tint(theme.control)
        .task(id: "\(server.address)|\(server.attempt)") {
            errorMessage = nil
            await server.check(with: session)
        }
        .task(id: "\(server.address)|\(localpart)|\(mode == .register)|\(canRegisterHere)") {
            await checkUsername()
        }
        .onChange(of: username) { usernameMissing = false }
        .onChange(of: password) { passwordMissing = false }
    }

    // MARK: Sections

    private var header: some View {
        VStack(spacing: WZ.Space.space3) {
            WizardLogo(size: WZ.SizeAvatar.xl)
                .padding(.bottom, WZ.Space.space3)
            Text(title)
                .font(.wizard(WZ.FontSize.xl, .bold))
                .foregroundStyle(theme.textPrimary)
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($titleFocused)
            Text(subtitle)
                .font(.wizard(WZ.FontSize.md))
                .foregroundStyle(theme.textMuted)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.bottom, WZ.Space.space9)
        .transaction { $0.animation = nil }
    }

    private var title: LocalizedStringKey {
        switch mode {
        case .login: return "welcome.title"
        case .register: return "welcome.registerTitle"
        case .reset: return "welcome.resetTitle"
        }
    }

    private var subtitle: LocalizedStringKey {
        switch mode {
        case .login: return "welcome.tagline"
        case .register: return "welcome.registerSubtitle"
        case .reset: return "welcome.resetSubtitle"
        }
    }

    @ViewBuilder
    private var content: some View {
        switch mode {
        case .login:
            serverPicker("welcome.serverLabelLogin")
            if let methods {
                loginOptions(methods.info)
            } else {
                waiting
            }
            switchLine("welcome.noAccount", action: "welcome.registerLink", to: .register)
        case .register:
            serverPicker("welcome.serverLabelRegister")
            Link("auth.whichServer", destination: Self.serverListURL)
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.accent)
                .frame(maxWidth: .infinity)
            if let methods {
                registerOptions(methods)
            } else {
                waiting
            }
            switchLine("welcome.haveAccount", action: "welcome.loginLink", to: .login)
        case .reset:
            ResetPasswordForm(server: server, serverOpen: $serverOpen, focus: $focus) { show(.login) }
        }
    }

    /// What the forms offer: the answer for this address, or the last one while a new address is checked
    private var methods: HomeserverModel.Methods? {
        if case .found(let found)? = server.answer { return found }
        return server.answer == nil ? server.methods : nil
    }

    private func serverPicker(_ label: LocalizedStringKey) -> some View {
        ServerPicker(server: server, label: label, isOpen: $serverOpen, focus: $focus) {
            focus = methods?.info.password == true || mode == .register ? .username : nil
        }
    }

    /// Room for the button that follows; the server's row says what is being waited for
    @ViewBuilder
    private var waiting: some View {
        if server.checking { Color.clear.frame(height: WZ.Space.space11) }
    }

    @ViewBuilder
    private func loginOptions(_ info: ServerInfo) -> some View {
        if info.password {
            VStack(alignment: .leading, spacing: WZ.Space.space6) {
                AuthField(label: "welcome.identifier", field: .username, text: $username, focus: $focus,
                          contentType: .username, keyboard: .emailAddress,
                          error: usernameMissing ? String(localized: "welcome.idRequired") : nil,
                          onSubmit: { focus = .password }) {
                    if let identifierHint { Text(identifierHint) }
                }
                AuthField(label: "welcome.password", field: .password, text: $password, focus: $focus,
                          isSecret: true, contentType: .password, submitLabel: .go,
                          error: passwordMissing ? String(localized: "welcome.passwordRequired") : nil,
                          onSubmit: { Task { await logInWithPassword() } }) {
                    Button("welcome.forgotPassword") { show(.reset) }
                        .foregroundStyle(theme.accent)
                }
            }
            errorLine
            primaryButton(busy ? "welcome.loggingIn" : "welcome.loginSubmit") { await logInWithPassword() }
        } else {
            errorLine
        }

        if info.oauth || !info.sso.isEmpty {
            if info.password { orDivider }
            VStack(spacing: WZ.Space.space4) {
                if info.oauth {
                    let label = busy ? String(localized: "welcome.redirecting") : L10n.format("welcome.oidcContinue", server.host)
                    if info.password {
                        Button(label) { Task { await signInWithBrowser() } }
                            .buttonStyle(SecondaryButtonStyle())
                            .disabled(busy)
                    } else {
                        Button { Task { await signInWithBrowser() } } label: { AuthButtonLabel(text: label, busy: busy) }
                            .buttonStyle(PrimaryButtonStyle())
                            .disabled(busy)
                    }
                    if info.qrLoginByScanning {
                        Button { showQrSignIn = true } label: {
                            Label(String(localized: "auth.qr.signInTitle"), image: "ph-qr-code-regular")
                        }
                        .buttonStyle(SecondaryButtonStyle())
                        .disabled(busy)
                        .sheet(isPresented: $showQrSignIn) { QrSignInSheet(server: info.homeserverUrl, canShow: info.qrLogin) }
                    }
                } else {
                    ssoButtons(info)
                }
            }
        } else if !info.password {
            note("auth.noLoginMethod")
        }
    }

    @ViewBuilder
    private func registerOptions(_ methods: HomeserverModel.Methods) -> some View {
        let info = methods.info
        if info.oauth {
            note(L10n.format("welcome.browserSignUpNote", server.host))
            errorLine
            Button { Task { await signInWithBrowser(createAccount: true) } } label: {
                AuthButtonLabel(text: busy ? String(localized: "welcome.redirecting")
                                           : L10n.format("welcome.oidcRegisterOn", server.host), busy: busy)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(busy)
        } else {
            if canRegisterHere {
                VStack(alignment: .leading, spacing: WZ.Space.space6) {
                    AuthField(label: "welcome.username", field: .username, text: $username, focus: $focus,
                              contentType: .username, error: usernameError, onSubmit: { focus = .password }) {
                        if let usernameHint { Text(usernameHint) }
                    }
                    AuthField(label: "welcome.password", field: .password, text: $password, focus: $focus,
                              isSecret: true, contentType: .newPassword, submitLabel: .go, error: passwordError,
                              onSubmit: { Task { await register() } }) {
                        if !password.isEmpty { PasswordStrengthLine(password: password) }
                    }
                }
                errorLine
                primaryButton(busy ? "welcome.registering" : "welcome.registerSubmit") { await register() }
            } else {
                errorLine
            }
            if !info.sso.isEmpty {
                if canRegisterHere { orDivider }
                VStack(spacing: WZ.Space.space4) { ssoButtons(info) }
            } else if !canRegisterHere {
                note(methods.registrationRateLimited ? "welcome.registrationRateLimited" : "welcome.registrationUnavailable")
            }
        }
    }

    private func ssoButtons(_ info: ServerInfo) -> some View {
        ForEach(info.sso, id: \.self) { provider in
            Button(provider.id == nil
                ? String(localized: "common.continueWithSso")
                : L10n.format("welcome.continueWithIdp", provider.name)) {
                Task { await signInWithBrowser(sso: provider) }
            }
            .buttonStyle(SecondaryButtonStyle())
            .disabled(busy)
        }
    }

    private func primaryButton(_ title: String.LocalizationValue, action: @escaping () async -> Void) -> some View {
        Button { Task { await action() } } label: { AuthButtonLabel(text: String(localized: title), busy: busy) }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(busy)
    }

    private var orDivider: some View {
        LineDivider(text: String(localized: "common.or"))
            .font(.wizard(WZ.FontSize.sm))
            .foregroundStyle(theme.textMuted)
    }

    @ViewBuilder
    private var errorLine: some View {
        if let errorMessage { AuthErrorLine(text: errorMessage) }
    }

    private func switchLine(_ question: LocalizedStringKey, action: LocalizedStringKey, to next: Mode) -> some View {
        HStack(spacing: WZ.Space.space2) {
            Text(question).foregroundStyle(theme.textMuted)
            Button(action) { show(next) }
                .foregroundStyle(theme.accent)
                .frame(minHeight: WZ.SizeControl.lg)
        }
        .font(.wizard(WZ.FontSize.md))
    }

    private func note(_ key: String.LocalizationValue) -> some View { note(String(localized: key)) }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.wizard(WZ.FontSize.md))
            .foregroundStyle(theme.textMuted)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func show(_ next: Mode) {
        focus = nil
        withAnimation(.easeOut(duration: WZ.MotionDuration.fast)) {
            mode = next
            serverOpen = false
            errorMessage = nil
            password = ""
            usernameMissing = false
            passwordMissing = false
        }
        titleFocused = true
    }

    private var identifierHint: String? {
        switch identifier {
        case .email?: return String(localized: "welcome.idEmail")
        case .phone?: return String(localized: "welcome.idPhone")
        case .mxid(let id)?: return L10n.format("welcome.idPreview", id)
        case .user(let user)? where !server.serverName.isEmpty && !user.contains(":"):
            return L10n.format("welcome.idPreview", "@\(user):\(server.serverName)")
        default: return nil
        }
    }

    // MARK: Creating an account

    private var canRegisterHere: Bool {
        guard let methods else { return false }
        return !methods.info.oauth && methods.registration?.enabled == true
    }

    private var usernameError: String? {
        if usernameMissing { return String(localized: "welcome.usernameRequired") }
        switch usernameState {
        case .taken: return String(localized: "auth.usernameTaken")
        case .reserved: return String(localized: "auth.usernameReserved")
        case .invalid: return String(localized: "auth.usernameInvalidChars")
        case .idle, .checking, .available: return nil
        }
    }

    private var usernameHint: String? {
        guard !localpart.isEmpty, !server.serverName.isEmpty else { return nil }
        let fullId = "@\(localpart):\(server.serverName)"
        switch usernameState {
        case .available: return L10n.format("auth.usernameAvailable", fullId)
        case .checking: return L10n.format("auth.usernameChecking", fullId)
        default: return L10n.format("auth.usernameHint", fullId)
        }
    }

    private var passwordError: String? {
        if passwordMissing { return String(localized: "welcome.passwordRequired") }
        // Not while it is still being typed for the first time
        let isShort = !password.isEmpty && password.count < PasswordRules.minLength
        return isShort && focus != .password ? String(localized: "welcome.passwordTooShort") : nil
    }

    private func checkUsername() async {
        guard mode == .register, !localpart.isEmpty, canRegisterHere else {
            usernameState = .idle
            return
        }
        guard localpart.unicodeScalars.allSatisfy(Self.localpartCharacters.contains) else {
            usernameState = .invalid
            return
        }
        usernameState = .checking
        try? await Task.sleep(for: .milliseconds(500))
        guard !Task.isCancelled else { return }
        do {
            let available = try await MudrixClient.usernameAvailable(server: server.address, username: localpart)
            guard !Task.isCancelled else { return }
            usernameState = available ? .available : .taken
        } catch let error as WizardError {
            guard !Task.isCancelled else { return }
            switch error.errcode ?? "" {
            case "M_USER_IN_USE": usernameState = .taken
            case "M_INVALID_USERNAME": usernameState = .invalid
            case "M_EXCLUSIVE": usernameState = .reserved
            default: usernameState = .idle
            }
        } catch {
            if !Task.isCancelled { usernameState = .idle }
        }
    }

    // MARK: Actions

    /// Marks the boxes that still have to be filled in and moves the keyboard to the first
    private func hasMissingFields(name: String) -> Bool {
        usernameMissing = name.isEmpty
        passwordMissing = password.isEmpty
        guard usernameMissing || passwordMissing else { return false }
        focus = usernameMissing ? .username : .password
        return true
    }

    private func signInWithBrowser(sso: IdentityProvider? = nil, createAccount: Bool = false) async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            let url = try await session.startBrowserLogin(server: server.address, sso: sso, createAccount: createAccount)
            let callbackUrl = try await webAuthenticationSession.authenticate(
                using: url,
                callbackURLScheme: MatrixSession.callbackScheme,
                preferredBrowserSession: .shared
            )
            try await session.finishBrowserLogin(callbackUrl: callbackUrl)
            server.remember()
        } catch ASWebAuthenticationSessionError.canceledLogin {
            await session.cancelBrowserLogin()
        } catch {
            await session.cancelBrowserLogin()
            errorMessage = message(for: error)
        }
    }

    private func logInWithPassword() async {
        guard !busy, !hasMissingFields(name: username.trimmingCharacters(in: .whitespaces)), let identifier else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await session.login(server: server.address, identifier: identifier.toCore(), password: password)
            server.remember()
        } catch {
            errorMessage = message(for: error)
        }
    }

    private func register() async {
        guard !busy, !hasMissingFields(name: localpart) else { return }
        guard password.count >= PasswordRules.minLength else {
            focus = nil
            return
        }
        guard usernameError == nil else {
            focus = .username
            return
        }
        // Only flows without extra steps (dummy, terms) can be completed here
        let flows = methods?.registration?.flows ?? []
        let supported: (String) -> Bool = { $0 == "m.login.dummy" || $0 == "m.login.terms" }
        if !flows.isEmpty && !flows.contains(where: { $0.allSatisfy(supported) }) {
            let names = flows.map { $0.joined(separator: " -> ") }.joined(separator: ", ")
            errorMessage = L10n.format("auth.additionalVerification", names)
            return
        }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await session.register(server: server.address, username: localpart, password: password)
            server.remember()
        } catch let error as WizardError {
            switch error.errcode ?? "" {
            case "M_USER_IN_USE": errorMessage = String(localized: "auth.usernameTaken")
            case "M_INVALID_USERNAME": errorMessage = String(localized: "auth.invalidUsername")
            case "M_EXCLUSIVE": errorMessage = String(localized: "auth.usernameReserved")
            case "M_WEAK_PASSWORD": errorMessage = L10n.format("auth.weakPassword", error.message)
            default: errorMessage = L10n.format("auth.registrationFailed", error.message)
            }
        } catch {
            errorMessage = L10n.format("auth.registrationFailed", error.localizedDescription)
        }
    }

    private func message(for error: Error) -> String {
        if let error = error as? WizardError {
            if error.code == "notMatrix" { return String(localized: "welcome.errNotAServer") }
            if mode == .login, byEmail {
                if error.code == "invalidCredentials" {
                    return L10n.format("welcome.errWrongEmail", server.host)
                }
                if ["M_INVALID_USERNAME", "M_INVALID_PARAM", "M_UNKNOWN", "M_UNRECOGNIZED"].contains(error.errcode ?? "") {
                    return String(localized: "welcome.errNoEmailLogin")
                }
            }
            switch error.code {
            case "invalidCredentials": return String(localized: "auth.errors.credentials")
            case "homeserver": return L10n.format("auth.errors.homeserver", server.host)
            default: return L10n.format("auth.errors.generic", error.message)
            }
        }
        if let error = error as? LocalizedError, let description = error.errorDescription {
            return description
        }
        return L10n.format("auth.loginFailed", "\(error)")
    }
}

/// A button's text with a spinner beside it while it works
struct AuthButtonLabel: View {
    let text: String
    let busy: Bool
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            if busy { ProgressView().tint(theme.textOnAccent) }
            Text(text).lineLimit(1).minimumScaleFactor(0.7)
        }
        .padding(.horizontal, WZ.Space.space5)
    }
}

struct AuthErrorLine: View {
    let text: String
    @Environment(\.theme) private var theme

    var body: some View {
        Text(text)
            .font(.wizard(WZ.FontSize.md))
            .foregroundStyle(theme.error)
            .fixedSize(horizontal: false, vertical: true)
            .onAppear { AccessibilityNotification.Announcement(text).post() }
            .onChange(of: text) { _, new in AccessibilityNotification.Announcement(new).post() }
    }
}

private struct PasswordStrengthLine: View {
    let password: String
    @Environment(\.theme) private var theme

    var body: some View {
        let strength = PasswordRules.strength(of: password)
        HStack(spacing: WZ.Space.space4) {
            HStack(spacing: WZ.Space.space2) {
                ForEach(1...3, id: \.self) { bar in
                    Capsule()
                        .fill(bar <= strength.rawValue ? color(strength) : theme.border)
                        .frame(height: WZ.Space.space2)
                }
            }
            .frame(maxWidth: WZ.SizeAvatar.xxl)
            .accessibilityHidden(true)
            switch strength {
            case .weak: Text("welcome.passwordStrength.weak")
            case .okay: Text("welcome.passwordStrength.okay")
            case .strong: Text("welcome.passwordStrength.strong")
            }
        }
        .animation(.easeOut(duration: WZ.MotionDuration.fast), value: strength)
    }

    private func color(_ strength: PasswordRules.Strength) -> Color {
        switch strength {
        case .weak: return theme.error
        case .okay: return theme.warningColor
        case .strong: return theme.success
        }
    }
}

/// The display language and the version, like the web's welcome page
private struct LoginFooter: View {
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @State private var changed = false

    var body: some View {
        VStack(spacing: WZ.Space.space4) {
            if changed {
                Text("settings.language.restartHint")
                    .font(.wizard(WZ.FontSize.sm))
                    .multilineTextAlignment(.center)
            }
            HStack(spacing: WZ.Space.space5) {
                Menu {
                    Picker("settings.language.languageDisplay", selection: $prefs.language) {
                        ForEach(LanguageSettings.options.indices, id: \.self) { index in
                            Text(LanguageSettings.options[index].1).tag(LanguageSettings.options[index].0)
                        }
                    }
                } label: {
                    HStack(spacing: WZ.Space.space4) {
                        Icon("globe-simple", size: WZ.SizeIcon.sm)
                        Text(LanguageSettings.options.first { $0.0 == prefs.language }?.1 ?? "settings.language.languageSystem")
                        Icon("caret-down", size: WZ.SizeIcon.xs)
                    }
                    .frame(minHeight: WZ.SizeControl.lg)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("settings.language.languageDisplay"))
                Text(AboutSettings.version)
            }
            .font(.wizard(WZ.FontSize.sm))
        }
        .foregroundStyle(theme.textMuted)
        .onChange(of: prefs.language) { changed = true }
    }
}
