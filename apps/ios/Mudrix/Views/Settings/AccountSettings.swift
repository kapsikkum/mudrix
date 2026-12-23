import MudrixCore
import SwiftUI

struct AccountSettings: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @Environment(\.openURL) private var openURL

    @State private var status: (String, Bool)?
    @State private var showDeactivate = false

    var body: some View {
        SettingsPage(title: "settings.account.title") {
            if session.isOAuthAccount {
                SettingsSection(note: "settings.account.externalManagement") {
                    AccountActionRow(title: "settings.account.manageAccount", icon: "ph-arrow-square-out-regular") {
                        await open()
                    }
                    AccountActionRow(title: "settings.account.deactivateAccount", icon: "ph-user-minus-regular", destructive: true) {
                        await open()
                    }
                }
            } else {
                PasswordSection()
                EmailSection()
                SettingsSection {
                    AccountActionRow(title: "settings.account.deactivateAccount", icon: "ph-user-minus-regular", destructive: true) {
                        showDeactivate = true
                    }
                }
            }

            if let status { StatusText(text: status.0, isError: status.1) }
        }
        .sheet(isPresented: $showDeactivate) { DeactivateSheet() }
    }

    private func open() async {
        if let url = await session.accountManagementUrl() {
            openURL(url)
        } else {
            status = (String(localized: "settings.account.authMethodUnsupported"), true)
        }
    }
}

/// A full-width row that runs an action, with an optional icon at the end
private struct AccountActionRow: View {
    let title: LocalizedStringKey
    var icon: String?
    var destructive = false
    let action: () async -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button {
            Task { await action() }
        } label: {
            HStack {
                Text(title).font(.wizard(WZ.FontSize.md))
                Spacer()
                if let icon { Image(icon).font(.system(size: WZ.SizeIcon.sm)) }
            }
            .foregroundStyle(destructive ? theme.error : theme.textPrimary)
            .frame(minHeight: WZ.Space.space11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private struct PasswordSection: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var current = ""
    @State private var new = ""
    @State private var confirm = ""
    @State private var busy = false
    @State private var status: (String, Bool)?

    var body: some View {
        SettingsSection(title: "auth.password") {
            VStack(spacing: WZ.Space.space3) {
                SecureField("", text: $current, prompt: Text(String(localized: "auth.password")).foregroundColor(theme.textMuted))
                    .textContentType(.password).wizardField()
                SecureField("", text: $new, prompt: Text(String(localized: "settings.account.newPassword")).foregroundColor(theme.textMuted))
                    .textContentType(.newPassword).wizardField()
                SecureField("", text: $confirm, prompt: Text(String(localized: "settings.account.confirmNewPassword")).foregroundColor(theme.textMuted))
                    .textContentType(.newPassword).wizardField()
                Button(String(localized: "settings.account.changePassword")) { Task { await change() } }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(busy || current.isEmpty || new.isEmpty || confirm.isEmpty)
                if let status { StatusText(text: status.0, isError: status.1) }
            }
        }
    }

    private func change() async {
        guard new.count >= 8 else {
            status = (String(localized: "settings.account.passwordTooShort"), true); return
        }
        guard new == confirm else {
            status = (String(localized: "common.passwordMismatch"), true); return
        }
        busy = true
        defer { busy = false }
        do {
            try await session.changePassword(current: current, new: new)
            current = ""; new = ""; confirm = ""
            status = (String(localized: "settings.account.passwordChanged"), false)
        } catch {
            status = (error.localizedDescription, true)
        }
    }
}

private struct EmailSection: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var emails: [String] = []
    @State private var newEmail = ""
    @State private var pending: (sid: String, secret: String)?
    @State private var password = ""
    @State private var busy = false
    @State private var status: (String, Bool)?

    var body: some View {
        SettingsSection(title: "settings.account.emailTitle") {
            VStack(alignment: .leading, spacing: WZ.Space.space3) {
                if emails.isEmpty {
                    Text(String(localized: "settings.account.noEmails"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
                ForEach(emails, id: \.self) { email in
                    HStack {
                        Text(email).font(.wizard(WZ.FontSize.md)).foregroundStyle(theme.textPrimary)
                            .sensitive()
                        Spacer()
                        Button(String(localized: "settings.account.removeEmail"), role: .destructive) {
                            Task { await remove(email) }
                        }
                        .font(.wizard(WZ.FontSize.sm, .semibold))
                        .foregroundStyle(theme.error)
                    }
                }
                if pending == nil {
                    HStack(spacing: WZ.Space.space4) {
                        TextField("", text: $newEmail, prompt: Text(String(localized: "settings.account.emailPlaceholder")).foregroundColor(theme.textMuted))
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .wizardField()
                        Button(String(localized: "settings.account.addEmail")) { Task { await requestToken() } }
                            .buttonStyle(PrimaryButtonStyle())
                            .frame(width: WZ.SizeAvatar.xxl)
                            .disabled(busy || !newEmail.contains("@"))
                    }
                } else {
                    Text(String(localized: "settings.account.checkEmail"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                    Text(String(localized: "settings.account.emailLinkHint"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                    SecureField("", text: $password, prompt: Text(String(localized: "auth.password")).foregroundColor(theme.textMuted))
                        .wizardField()
                    Button(String(localized: "settings.account.verify")) { Task { await finish() } }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(busy)
                }
                if let status { StatusText(text: status.0, isError: status.1) }
            }
        }
        .task { emails = (try? await session.emailAddresses()) ?? [] }
    }

    private func requestToken() async {
        busy = true; defer { busy = false }
        do {
            pending = try await session.requestEmailToken(newEmail)
            status = nil
        } catch { status = (error.localizedDescription, true) }
    }

    private func finish() async {
        guard let pending else { return }
        busy = true; defer { busy = false }
        do {
            try await session.addEmail(sid: pending.sid, secret: pending.secret, password: password)
            self.pending = nil; newEmail = ""; password = ""
            emails = (try? await session.emailAddresses()) ?? emails
            status = (String(localized: "settings.account.emailAdded"), false)
        } catch { status = (error.localizedDescription, true) }
    }

    private func remove(_ email: String) async {
        do {
            try await session.removeEmail(email)
            emails.removeAll { $0 == email }
            status = (String(localized: "settings.account.emailRemoved"), false)
        } catch { status = (error.localizedDescription, true) }
    }
}

private struct DeactivateSheet: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var erase = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: WZ.Space.space5) {
                Text(String(localized: "settings.account.deactivateConfirm"))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textPrimary)
                Toggle(String(localized: "settings.account.eraseData"), isOn: $erase)
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textPrimary)
                    .tint(theme.danger)
                SecureField("", text: $password, prompt: Text(String(localized: "auth.password")).foregroundColor(theme.textMuted))
                    .wizardField()
                Button(String(localized: "settings.account.deactivateAccount")) {
                    Task {
                        busy = true; defer { busy = false }
                        do { try await session.deactivateAccount(password: password, eraseData: erase) }
                        catch let failure { error = failure.localizedDescription }
                    }
                }
                .font(.wizard(WZ.FontSize.md, .semibold))
                .foregroundStyle(theme.textOnAccent)
                .frame(maxWidth: .infinity, minHeight: WZ.Space.space10)
                .background(theme.danger, in: RoundedRectangle(cornerRadius: MudrixTheme.radiusMd))
                .disabled(busy || password.isEmpty)
                if let error { StatusText(text: error) }
                Spacer()
            }
            .padding(WZ.Space.space6)
            .background(theme.bgSecondary)
            .navigationTitle(String(localized: "settings.account.deactivateAccount"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "common.cancel")) { dismiss() } }
            }
        }
        .presentationDetents([.medium])
    }
}

struct CustomStatusSheet: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var clearAfter = ClearAfter.today
    @State private var saving = false
    @State private var error: String?

    enum ClearAfter: CaseIterable, Hashable {
        case today, fourHours, oneHour, thirtyMinutes, never

        var label: String {
            switch self {
            case .today: String(localized: "status.clearToday")
            case .fourHours: L10n.format("status.clearHours", 4)
            case .oneHour: L10n.format("status.clearHours", 1)
            case .thirtyMinutes: L10n.format("status.clearMinutes", 30)
            case .never: String(localized: "status.clearNever")
            }
        }

        var expiry: Date? {
            switch self {
            case .today: Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: .now))
            case .fourHours: .now.addingTimeInterval(4 * 3600)
            case .oneHour: .now.addingTimeInterval(3600)
            case .thirtyMinutes: .now.addingTimeInterval(30 * 60)
            case .never: nil
            }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("", text: $text, prompt: Text(String(localized: "status.placeholder")).foregroundColor(theme.textMuted))
                        .font(.wizard(WZ.FontSize.lg))
                        .onChange(of: text) { _, value in if value.count > 128 { text = String(value.prefix(128)) } }
                } header: {
                    Text(String(localized: "status.whatsUp")).foregroundStyle(theme.textMuted)
                }
                .listRowBackground(theme.groupedRow)
                Section {
                    Picker(String(localized: "status.clearAfter"), selection: $clearAfter) {
                        ForEach(ClearAfter.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .tint(theme.textMuted)
                }
                .listRowBackground(theme.groupedRow)
                if session.customStatus != nil {
                    Section {
                        Button(String(localized: "status.clearStatus"), role: .destructive) { clear() }
                            .foregroundStyle(theme.error)
                            .frame(maxWidth: .infinity)
                            .disabled(saving)
                    }
                    .listRowBackground(theme.groupedRow)
                }
                if let error {
                    StatusText(text: error).listRowBackground(Color.clear)
                }
            }
            .scrollContentBackground(.hidden)
            .background(theme.groupedBackground.ignoresSafeArea())
            .navigationTitle(String(localized: "status.setCustomStatus"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "common.cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "common.save")) { save() }
                        .fontWeight(.semibold)
                        .disabled(saving)
                }
            }
            .tint(theme.control)
        }
        .presentationDetents([.medium])
        .onAppear {
            text = session.customStatus?.text ?? ""
            clearAfter = session.customStatus == nil || session.customStatus?.expiresAt != nil ? .today : .never
        }
    }

    private func clear() {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await session.setCustomStatus("", expiresAt: nil)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await session.setCustomStatus(text, expiresAt: clearAfter.expiry)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
