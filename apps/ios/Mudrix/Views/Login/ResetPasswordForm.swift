import MudrixCore
import SwiftUI

/// A new password through a link the server mails; the web's `ResetPasswordForm`
struct ResetPasswordForm: View {
    @ObservedObject var server: HomeserverModel
    @Binding var serverOpen: Bool
    var focus: FocusState<LoginField?>.Binding
    let onBackToLogin: () -> Void

    private enum Step: Equatable { case email, password, done }

    @Environment(\.theme) private var theme
    @State private var step = Step.email
    @State private var email = ""
    @State private var newPassword = ""
    @State private var confirmation = ""
    @State private var emailError: String?
    @State private var passwordError: String?
    @State private var confirmationError: String?
    @State private var formError: String?
    @State private var busy = false
    /// Kept for the whole reset: the server ties the mailed link to it
    @State private var secret = Self.makeSecret()
    @State private var attempt = 1
    @State private var request: (server: String, sid: String)?

    private var trimmedEmail: String { email.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space7) {
            switch step {
            case .email:
                ServerPicker(server: server, label: "welcome.serverLabelReset", isOpen: $serverOpen, focus: focus) {
                    focus.wrappedValue = .email
                }
                note(String(localized: "welcome.resetEmailPrompt"))
                AuthField(label: "welcome.email", field: .email, text: $email, focus: focus,
                          prompt: "welcome.emailPlaceholder", contentType: .emailAddress, keyboard: .emailAddress,
                          submitLabel: .send, error: emailError, onSubmit: { Task { await sendLink() } })
                errorLine
                primaryButton(busy ? "welcome.sending" : "welcome.resetSendCode") { await sendLink() }
                back
            case .password:
                note(L10n.format("welcome.resetLinkSent", trimmedEmail))
                VStack(alignment: .leading, spacing: WZ.Space.space6) {
                    AuthField(label: "welcome.newPassword", field: .newPassword, text: $newPassword, focus: focus,
                              isSecret: true, contentType: .newPassword, error: passwordError,
                              onSubmit: { focus.wrappedValue = .confirmPassword })
                    PasswordChecklist(password: newPassword)
                    AuthField(label: "welcome.confirmPassword", field: .confirmPassword, text: $confirmation, focus: focus,
                              isSecret: true, contentType: .newPassword, submitLabel: .go, error: confirmationError,
                              onSubmit: { Task { await setPassword() } })
                }
                errorLine
                primaryButton(busy ? "welcome.resetting" : "welcome.resetComplete") { await setPassword() }
                back
            case .done:
                Text("welcome.resetSuccess")
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.success)
                Button("welcome.backToLogin", action: onBackToLogin)
                    .buttonStyle(PrimaryButtonStyle())
            }
        }
        .onChange(of: email) { emailError = nil }
        .onChange(of: newPassword) { passwordError = nil }
        .onChange(of: confirmation) { confirmationError = nil }
    }

    private var back: some View {
        Button("welcome.backToLogin", action: onBackToLogin)
            .font(.wizard(WZ.FontSize.md))
            .foregroundStyle(theme.accent)
            .frame(minHeight: WZ.SizeControl.lg)
    }

    @ViewBuilder
    private var errorLine: some View {
        if let formError { AuthErrorLine(text: formError) }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.wizard(WZ.FontSize.md))
            .foregroundStyle(theme.textMuted)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func primaryButton(_ title: String.LocalizationValue, action: @escaping () async -> Void) -> some View {
        Button { Task { await action() } } label: { AuthButtonLabel(text: String(localized: title), busy: busy) }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(busy)
    }

    private func sendLink() async {
        guard !busy else { return }
        guard !trimmedEmail.isEmpty else {
            emailError = String(localized: "welcome.emailRequired")
            focus.wrappedValue = .email
            return
        }
        busy = true
        formError = nil
        defer { busy = false }
        // The server that answered, not a typed name: these calls do no discovery of their own
        var address = server.address
        if case .found(let found)? = server.answer { address = found.info.homeserverUrl }
        do {
            let sid = try await MudrixClient.requestPasswordReset(server: address, email: trimmedEmail, secret: secret, attempt: attempt)
            attempt += 1
            request = (address, sid)
            focus.wrappedValue = nil
            withAnimation(.easeOut(duration: WZ.MotionDuration.fast)) { step = .password }
        } catch let error as WizardError where error.errcode == "M_UNRECOGNIZED" {
            formError = String(localized: "welcome.resetNotSupported")
        } catch let error as WizardError where error.errcode == "M_THREEPID_NOT_FOUND" {
            emailError = L10n.format("welcome.resetEmailUnknown", server.host)
            focus.wrappedValue = .email
        } catch {
            formError = message(for: error)
        }
    }

    private func setPassword() async {
        guard !busy, let request else { return }
        if newPassword.isEmpty {
            passwordError = String(localized: "welcome.passwordRequired")
        } else if !PasswordRules.isValid(newPassword) {
            passwordError = String(localized: "welcome.passwordTooWeak")
        } else if confirmation != newPassword {
            confirmationError = String(localized: "welcome.passwordMismatch")
        }
        guard passwordError == nil, confirmationError == nil else {
            focus.wrappedValue = passwordError != nil ? .newPassword : .confirmPassword
            return
        }
        busy = true
        formError = nil
        defer { busy = false }
        do {
            try await MudrixClient.resetPassword(server: request.server, newPassword: newPassword, secret: secret,
                                                 sid: request.sid, logoutDevices: true)
            focus.wrappedValue = nil
            withAnimation(.easeOut(duration: WZ.MotionDuration.fast)) { step = .done }
        } catch let error as WizardError where error.errcode == "M_UNAUTHORIZED" {
            formError = String(localized: "welcome.resetClickLinkFirst")
        } catch {
            formError = message(for: error)
        }
    }

    private func message(for error: Error) -> String {
        L10n.format("auth.errors.generic", (error as? WizardError)?.message ?? error.localizedDescription)
    }

    private static func makeSecret() -> String {
        let characters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
        return String((0..<32).map { _ in characters.randomElement()! })
    }
}

/// Neutral until something is typed, then each rule ticks as it is met
private struct PasswordChecklist: View {
    let password: String
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space2) {
            ForEach(PasswordRules.Rule.allCases, id: \.self) { rule in
                let isMet = rule.isMet(by: password)
                HStack(spacing: WZ.Space.space3) {
                    Icon(isMet ? "check" : password.isEmpty ? "circle" : "x", isMet || !password.isEmpty ? .bold : .regular,
                         size: WZ.SizeIcon.xs)
                    Text(NSLocalizedString("welcome.passwordRules.\(rule.rawValue)", comment: ""))
                }
                .foregroundStyle(isMet ? theme.success : theme.textMuted)
                .accessibilityElement(children: .combine)
                .accessibilityValue(isMet ? Text("welcome.passwordRules.met") : Text(verbatim: ""))
            }
        }
        .font(.wizard(WZ.FontSize.sm))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("welcome.passwordRules.title"))
    }
}
