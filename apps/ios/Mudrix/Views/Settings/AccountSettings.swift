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
            SettingsSection {
                NavigationLink(value: SettingsView.Page.accounts) {
                    Text(String(localized: "settings.accounts.switch"))
                }
            }
            if session.isOAuthAccount {
                SettingsSection(note: "settings.account.externalManagement", status: status) {
                    AccountActionRow(title: "settings.account.manageAccount", icon: "ph-arrow-square-out-regular") {
                        await open()
                    }
                    AccountActionRow(title: "settings.account.deactivateAccount", icon: "ph-trash-regular", destructive: true) {
                        await open()
                    }
                }
            } else {
                PasswordSection()
                EmailSection()
                SettingsSection {
                    AccountActionRow(title: "settings.account.deactivateAccount", icon: "ph-trash-regular", destructive: true) {
                        showDeactivate = true
                    }
                }
            }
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
                Text(title).font(.wizard(WZ.FontSize.lg))
                Spacer()
                if let icon { Image(icon).font(.system(size: WZ.SizeIcon.sm)) }
            }
            .contentShape(Rectangle())
        }
        .foregroundStyle(destructive ? theme.danger : theme.control)
    }
}

private struct PasswordSection: View {
    @State private var changing = false
    @State private var status: (String, Bool)?

    var body: some View {
        SettingsSection(title: "auth.password", status: status) {
            AccountActionRow(title: "settings.account.changePassword") {
                status = nil
                changing = true
            }
        }
        .sheet(isPresented: $changing) {
            ChangePasswordSheet { status = (String(localized: "settings.account.passwordChanged"), false) }
        }
    }
}

private struct ChangePasswordSheet: View {
    let onChanged: () -> Void
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @State private var current = ""
    @State private var new = ""
    @State private var confirm = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    SecureField("", text: $current, prompt: Text(String(localized: "auth.password")).foregroundColor(theme.textMuted))
                        .textContentType(.password)
                }
                .listRowBackground(theme.groupedRow)
                Section {
                    SecureField("", text: $new, prompt: Text(String(localized: "settings.account.newPassword")).foregroundColor(theme.textMuted))
                        .textContentType(.newPassword)
                    SecureField("", text: $confirm, prompt: Text(String(localized: "settings.account.confirmNewPassword")).foregroundColor(theme.textMuted))
                        .textContentType(.newPassword)
                } footer: {
                    if let error { StatusText(text: error) }
                }
                .listRowBackground(theme.groupedRow)
            }
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .background(theme.groupedBackground.ignoresSafeArea())
            .font(.wizard(WZ.FontSize.lg))
            .foregroundStyle(theme.textPrimary)
            .navigationTitle(String(localized: "settings.account.changePassword"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "common.cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button(String(localized: "common.save")) { Task { await change() } }
                            .fontWeight(.semibold)
                            .disabled(current.isEmpty || new.isEmpty || confirm.isEmpty)
                    }
                }
            }
            .tint(theme.control)
        }
        .interactiveDismissDisabled(busy)
    }

    private func change() async {
        guard new.count >= 8 else {
            error = String(localized: "settings.account.passwordTooShort"); return
        }
        guard new == confirm else {
            error = String(localized: "common.passwordMismatch"); return
        }
        busy = true
        defer { busy = false }
        error = nil
        do {
            try await session.changePassword(current: current, new: new)
            onChanged()
            dismiss()
        } catch let failure {
            error = failure.localizedDescription
        }
    }
}

/// Whether the Add email prompt's address can be sent to the server for a token
enum EmailAddressEntry {
    static func isValid(_ address: String) -> Bool {
        let trimmed = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = trimmed.split(separator: "@", omittingEmptySubsequences: false)
        return parts.count == 2 && parts.allSatisfy { !$0.isEmpty }
            && !trimmed.contains(where: \.isWhitespace)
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
    @State private var adding = false
    @State private var verifying = false
    @State private var removing: String?

    var body: some View {
        SettingsSection(title: "settings.account.emailTitle", note: pending != nil ? LocalizedStringKey("settings.account.checkEmail") : nil, status: status) {
            if emails.isEmpty {
                Text(String(localized: "settings.account.noEmails"))
                    .font(.wizard(WZ.FontSize.lg))
                    .foregroundStyle(theme.textMuted)
            }
            ForEach(emails, id: \.self) { email in
                HStack {
                    Text(email).font(.wizard(WZ.FontSize.lg)).foregroundStyle(theme.textPrimary)
                        .sensitive()
                    Spacer()
                    Button(String(localized: "settings.account.removeEmail"), role: .destructive) {
                        removing = email
                    }
                    .buttonStyle(InlineActionStyle())
                }
            }
            if pending == nil {
                AccountActionRow(title: "settings.account.addEmail", icon: "ph-plus-regular") {
                    newEmail = ""
                    status = nil
                    adding = true
                }
                .disabled(busy)
            } else {
                AccountActionRow(title: "settings.account.verify") {
                    password = ""
                    verifying = true
                }
                .disabled(busy)
                AccountActionRow(title: "common.cancel") {
                    pending = nil
                    newEmail = ""
                }
                .disabled(busy)
            }
        }
        .task { emails = (try? await session.emailAddresses()) ?? [] }
        .alert(String(localized: "settings.account.addEmail"), isPresented: $adding) {
            TextField(String(localized: "settings.account.emailPlaceholder"), text: $newEmail)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button(String(localized: "settings.account.addEmail")) { Task { await requestToken() } }
                .disabled(!EmailAddressEntry.isValid(newEmail))
            Button(String(localized: "common.cancel"), role: .cancel) {}
        }
        .alert(String(localized: "settings.account.verify"), isPresented: $verifying) {
            SecureField(String(localized: "auth.password"), text: $password)
            Button(String(localized: "settings.account.verify")) { Task { await finish() } }
                .disabled(password.isEmpty)
            Button(String(localized: "common.cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: "settings.account.emailLinkHint"))
        }
        .alert(String(localized: "settings.account.removeEmail"), isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
            Button(String(localized: "common.remove"), role: .destructive) {
                guard let email = removing else { return }
                Task { await remove(email) }
            }
            Button(String(localized: "common.cancel"), role: .cancel) {}
        } message: {
            Text(L10n.format("settings.account.removeEmailConfirm", removing ?? ""))
        }
    }

    private func requestToken() async {
        busy = true; defer { busy = false }
        do {
            pending = try await session.requestEmailToken(newEmail.trimmingCharacters(in: .whitespacesAndNewlines))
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
                // Disabled does not dim a custom background, so say so with opacity as well
                .opacity(busy || password.isEmpty ? 0.4 : 1)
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
    @State private var pickingEmoji = false
    @State private var emoji = ""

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
                    HStack(spacing: WZ.Space.space4) {
                        Button {
                            pickingEmoji = true
                        } label: {
                            Group {
                                if emoji.isEmpty {
                                    Image("ph-smiley-regular")
                                        .font(.system(size: WZ.SizeIcon.md))
                                        .foregroundStyle(theme.textMuted)
                                } else {
                                    Text(emoji).font(.system(size: 24))
                                }
                            }
                            .frame(width: 32, height: 32)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(String(localized: emoji.isEmpty ? "status.addEmoji" : "status.changeEmoji"))
                        .overlay(alignment: .topTrailing) {
                            if !emoji.isEmpty {
                                Button {
                                    emoji = ""
                                } label: {
                                    Image("ph-x-bold")
                                        .font(.system(size: 8))
                                        .foregroundStyle(theme.textMuted)
                                        .frame(width: 16, height: 16)
                                        .background(Circle().fill(theme.bgTertiary))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(String(localized: "status.removeEmoji"))
                                .offset(x: 6, y: -6)
                            }
                        }
                        TextField("", text: $text, prompt: Text(String(localized: "status.placeholder")).foregroundColor(theme.textMuted))
                            .font(.wizard(WZ.FontSize.lg))
                            .onChange(of: text) { _, value in if value.count > 128 { text = String(value.prefix(128)) } }
                    }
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
        .sheet(isPresented: $pickingEmoji) {
            EmojiGrid(packs: [], unicodeOnly: true) { picked, image in
                if image == nil { emoji = picked }
                pickingEmoji = false
            }
            .padding(.top, WZ.Space.space4)
            .background(theme.bgSecondary.ignoresSafeArea())
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .onAppear {
            text = session.customStatus?.text ?? ""
            clearAfter = session.customStatus == nil || session.customStatus?.expiresAt != nil ? .today : .never
        }
        .task {
            // The emoji is kept in the status field; a status written with the emoji in its text is split
            var stored = ""
            if let client = session.client, let userId = session.userId {
                stored = await StatusFields.readEmoji(client: client, userId: userId)
            }
            if stored.isEmpty {
                let parts = StatusEmoji.split(text)
                if !parts.emoji.isEmpty {
                    emoji = parts.emoji
                    text = parts.rest
                }
            } else {
                emoji = stored
            }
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
                try await session.setCustomStatus(text, emoji: emoji, expiresAt: clearAfter.expiry)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
