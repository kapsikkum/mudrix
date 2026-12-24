import SwiftUI
import UniformTypeIdentifiers

struct SettingsView: View {
    var isTab = false
    /// Changes when the You tab is tapped again, to go back to the list
    var popToRoot = 0
    var initialPage: Page? = nil
    @State private var path: [Page]
    @State private var search = ""
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss

    init(isTab: Bool = false, popToRoot: Int = 0, initialPage: Page? = nil) {
        self.isTab = isTab
        self.popToRoot = popToRoot
        self.initialPage = initialPage
        _path = State(initialValue: initialPage.map { [$0] } ?? [])
    }

    enum Page: Hashable, CaseIterable {
        case profile, account, privacy, emojis, cosmetics, soundboard, media, integrations, activity, notifications, voiceVideo, appearance, accessibility, language, sessions, encryption, developer, about

        var title: LocalizedStringKey { LocalizedStringKey(titleKey) }
        var name: String { NSLocalizedString(titleKey, comment: "") }

        var titleKey: String {
            switch self {
            case .profile: return "settings.profile.title"
            case .account: return "settings.account.title"
            case .privacy: return "settings.privacy.title"
            case .media: return "settings.media.title"
            case .integrations: return "settings.integrations.title"
            case .emojis: return "room.settings.emojis.title"
            case .cosmetics: return "settings.cosmetics.title"
            case .soundboard: return "settings.soundboard.title"
            case .activity: return "settings.activity.title"
            case .notifications: return "settings.notifications.title"
            case .voiceVideo: return "settings.voiceVideo.title"
            case .appearance: return "settings.appearance.title"
            case .accessibility: return "settings.accessibility.title"
            case .language: return "settings.language.title"
            case .sessions: return "settings.sessions.title"
            case .encryption: return "settings.encryption.title"
            case .developer: return "developer.title"
            case .about: return "settings.about.title"
            }
        }

        var icon: String {
            switch self {
            case .profile: return "ph-user-circle-regular"
            case .account: return "ph-user-regular"
            case .privacy: return "ph-shield-regular"
            case .media: return "ph-film-strip-regular"
            case .integrations: return "ph-plugs-connected-regular"
            case .emojis: return "ph-smiley-sticker-regular"
            case .cosmetics: return "ph-sparkle-regular"
            case .soundboard: return "ph-speaker-high-regular"
            case .activity: return "ph-game-controller-regular"
            case .notifications: return "ph-bell-regular"
            case .voiceVideo: return "ph-microphone-regular"
            case .appearance: return "ph-palette-regular"
            case .accessibility: return "ph-person-simple-circle-regular"
            case .language: return "ph-globe-simple-regular"
            case .sessions: return "ph-devices-regular"
            case .encryption: return "ph-lock-key-regular"
            case .developer: return "ph-wrench-regular"
            case .about: return "ph-info-regular"
            }
        }
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if !search.trimmingCharacters(in: .whitespaces).isEmpty {
                    let matches = Page.allCases.filter { $0.name.localizedCaseInsensitiveContains(search.trimmingCharacters(in: .whitespaces)) }
                    Section {
                        if matches.isEmpty {
                            Text(String(localized: "nav.noMatches")).foregroundStyle(theme.textMuted)
                        }
                        ForEach(matches) { pageRow($0) }
                    }
                    .listRowBackground(theme.groupedRow)
                } else {
                Section {
                    NavigationLink(value: Page.profile) {
                        HStack(spacing: WZ.Space.space5) {
                            let name = session.displayName ?? session.userId ?? ""
                            AvatarView(name: name, url: session.avatarUrl, size: WZ.SizeAvatar.lg)
                            VStack(alignment: .leading, spacing: WZ.Space.space1) {
                                Text(name)
                                    .font(.wizard(WZ.FontSize.xxl, .semibold))
                                    .foregroundStyle(theme.textPrimary)
                                if let status = session.customStatus?.text {
                                    Text(status)
                                        .font(.wizard(WZ.FontSize.sm))
                                        .foregroundStyle(theme.textSecondary)
                                }
                            }
                            .lineLimit(1)
                        }
                        .padding(.vertical, WZ.Space.space2)
                    }
                    AccountSwitcher(onLogout: { if !isTab { dismiss() } })
                }
                .listRowBackground(theme.groupedRow)

                Section {
                    ForEach([Page.account, .privacy, .notifications, .emojis, .cosmetics, .soundboard, .media, .activity, .integrations]) { pageRow($0) }
                }
                Section {
                    ForEach([Page.voiceVideo, .appearance, .accessibility, .language]) { pageRow($0) }
                }
                Section {
                    ForEach([Page.sessions, .encryption, .developer, .about]) { pageRow($0) }
                }
                }

            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .listRowBackground(theme.groupedRow)
            .background(theme.groupedBackground.ignoresSafeArea())
            .modifier(SettingsTitle(isTab: isTab))
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .automatic),
                        prompt: Text(String(localized: "settings.search")))
            .navigationDestination(for: Page.self) { page in
                switch page {
                case .profile: ProfileSettings()
                case .account: AccountSettings()
                case .privacy: PrivacySettings()
                case .media: MediaSettings()
                case .integrations: IntegrationsSettings()
                case .emojis: EmojisSettings()
                case .cosmetics: CosmeticSettings()
                case .soundboard: SoundboardSettings()
                case .activity: ActivitySettings()
                case .notifications: NotificationSettingsPage()
                case .voiceVideo: VoiceVideoSettings()
                case .appearance: AppearanceSettings()
                case .accessibility: AccessibilitySettings()
                case .language: LanguageSettings()
                case .sessions: SessionsSettings()
                case .encryption: EncryptionSettings()
                case .developer: DeveloperSettings()
                case .about: AboutSettings()
                }
            }
            .tint(theme.control)
        }
        .onChange(of: popToRoot) { _, _ in path = [] }
    }

    private func pageRow(_ page: Page) -> some View {
        NavigationLink(value: page) {
            Label {
                Text(page.title)
                    .font(.wizard(WZ.FontSize.lg))
                    .foregroundStyle(theme.textPrimary)
            } icon: {
                Image(page.icon)
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textMuted)
            }
        }
        .listRowBackground(theme.groupedRow)
    }
}

private struct AccountSwitcher: View {
    let onLogout: () -> Void
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var avatars: [String: UIImage] = [:]

    var body: some View {
        Menu {
            Section {
                ForEach(session.accounts) { account in
                    Button {
                        Task { await session.switchAccount(to: account.userId) }
                    } label: {
                        Text(account.displayName ?? account.userId)
                        Text(account.userId)
                        if let avatar = avatars[account.userId] { Image(uiImage: avatar) }
                    }
                }
            }
            Button { session.isAddingAccount = true } label: {
                Label(menu: String(localized: "settings.accounts.add"), icon: "ph-plus-regular")
            }
            Divider()
            Button(role: .destructive) {
                onLogout()
                Task { await session.logout() }
            } label: {
                Label(menu: L10n.format("settings.accounts.logoutOf", session.displayName ?? session.userId ?? ""), icon: "ph-sign-out-regular", destructive: true)
            }
        } label: {
            // Lined up with the icon and text columns of the rows below
            HStack(spacing: WZ.Space.space6) {
                Image("ph-users-regular")
                    .font(.system(size: WZ.SizeIcon.md))
                    .imageScale(.large)
                    .foregroundStyle(theme.textMuted)
                Text(String(localized: "settings.accounts.switch"))
                    .font(.wizard(WZ.FontSize.lg))
                    .foregroundStyle(theme.textPrimary)
                Spacer()
                Image("ph-caret-up-down-regular")
                    .font(.system(size: WZ.SizeIcon.sm))
                    .foregroundStyle(theme.textMuted)
            }
            .contentShape(Rectangle())
        }
        .listRowBackground(theme.groupedRow)
        .task { await session.refreshAccountProfiles() }
        .task(id: "\(session.userId ?? "")|\(session.accounts.map { "\($0.userId)\($0.avatarUrl ?? "")" })") { await loadAvatars() }
    }

    private func loadAvatars() async {
        var first: [String: UIImage] = [:]
        for account in session.accounts {
            if let image = await AvatarImage.circular(nil, name: account.displayName ?? account.userId, media: nil,
                                                      theme: theme, side: WZ.SizeAvatar.sm,
                                                      fallback: SessionStore.savedAvatar(account.userId)) {
                first[account.userId] = mark(image, for: account.userId)
            }
        }
        avatars = first
        // Another account's server isn't always reachable from this one, so its saved copy stays
        // unless a fresh picture arrives
        await withTaskGroup(of: Void.self) { group in
            for account in session.accounts {
                guard let url = account.avatarUrl else { continue }
                group.addTask { @MainActor in
                    guard let picture = await session.media?.thumbnail(url), !Task.isCancelled else { return }
                    if account.userId == session.userId { SessionStore.saveAvatar(picture, for: account.userId) }
                    avatars[account.userId] = mark(AvatarImage.circle(picture, side: WZ.SizeAvatar.sm), for: account.userId)
                }
            }
        }
    }

    private func mark(_ image: UIImage, for userId: String) -> UIImage {
        userId == session.userId ? checked(image) : image
    }

    private func checked(_ avatar: UIImage) -> UIImage {
        let side = avatar.size.width
        let badge = side * 0.5
        let rect = CGRect(x: side - badge, y: side - badge, width: badge, height: badge)
        return UIGraphicsImageRenderer(size: avatar.size).image { _ in
            avatar.draw(at: .zero)
            UIColor(theme.accent).setFill()
            UIBezierPath(ovalIn: rect).fill()
            let config = UIImage.SymbolConfiguration(pointSize: badge * 0.55, weight: .bold)
            if let mark = UIImage(systemName: "checkmark", withConfiguration: config)?
                .withTintColor(UIColor(theme.textOnAccent), renderingMode: .alwaysOriginal) {
                mark.draw(at: CGPoint(x: rect.midX - mark.size.width / 2, y: rect.midY - mark.size.height / 2))
            }
        }.withRenderingMode(.alwaysOriginal)
    }
}

struct AddAccountSheet: View {
    @EnvironmentObject private var session: MatrixSession

    var body: some View {
        NavigationStack {
            LoginView(isAddingAccount: true)
                .navigationTitle(String(localized: "auth.addAccountTitle"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(String(localized: "common.cancel")) { session.isAddingAccount = false }
                    }
                }
        }
    }
}

extension SettingsView.Page: Identifiable {
    var id: Self { self }
}

struct SettingsPage<Content: View>: View {
    let title: LocalizedStringKey
    @ViewBuilder let content: () -> Content
    @Environment(\.theme) private var theme

    var body: some View {
        // A List in the same inset-grouped style as the settings root: a Form adds its own row
        // margins, so the pages did not line up with the list above them.
        List {
            content()
                .listRowBackground(theme.groupedRow)
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .background(theme.groupedBackground.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .font(.wizard(WZ.FontSize.lg))
        .foregroundStyle(theme.textPrimary)
    }
}

struct SettingsSection<Content: View>: View {
    var title: LocalizedStringKey?
    var note: LocalizedStringKey?
    var status: (String, Bool)?
    @ViewBuilder let content: () -> Content
    @Environment(\.theme) private var theme

    var body: some View {
        Section {
            content()
        } header: {
            if let title {
                Text(title).settingsFootnote()
            }
        } footer: {
            if note != nil || status != nil {
                VStack(alignment: .leading, spacing: WZ.Space.space2) {
                    if let note { Text(note) }
                    if let status { StatusText(text: status.0, isError: status.1) }
                }
                .settingsFootnote()
            }
        }
        .listRowBackground(theme.groupedRow)
    }
}

struct SettingsCard<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        SettingsSection(content: content)
    }
}

extension View {
    func settingsFootnote() -> some View { modifier(SettingsFootnote()) }
}

private struct SettingsFootnote: ViewModifier {
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content.font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
    }
}

struct ActionRow: View {
    let label: String
    var role: ButtonRole?
    var busy = false
    let action: () -> Void
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(role: role, action: action) {
            HStack {
                Text(label)
                Spacer(minLength: WZ.Space.space4)
                if busy { ProgressView().tint(theme.textMuted) }
            }
            .contentShape(Rectangle())
        }
        .foregroundStyle(!isEnabled ? theme.textMuted : role == .destructive ? theme.danger : theme.control)
    }
}

struct EditRow: View {
    let label: LocalizedStringKey
    let value: String
    let action: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: action) {
            HStack(spacing: WZ.Space.space4) {
                Text(label).foregroundStyle(theme.textPrimary)
                Spacer(minLength: WZ.Space.space4)
                Text(value.isEmpty ? String(localized: "common.notSet") : value)
                    .foregroundStyle(value.isEmpty ? theme.textDisabled : theme.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

extension View {
    func textEntryAlert(
        _ title: LocalizedStringKey,
        isPresented: Binding<Bool>,
        text: Binding<String>,
        placeholder: String,
        confirm: LocalizedStringKey = "common.add",
        capitalization: TextInputAutocapitalization = .never,
        isValid: @escaping (String) -> Bool = { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty },
        onConfirm: @escaping (String) -> Void
    ) -> some View {
        alert(title, isPresented: isPresented) {
            TextField(placeholder, text: text)
                .textInputAutocapitalization(capitalization)
                .autocorrectionDisabled()
            Button(confirm) { onConfirm(text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .disabled(!isValid(text.wrappedValue))
            Button("common.cancel", role: .cancel) {}
        }
    }
}

struct InlineActionStyle: ButtonStyle {
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(!isEnabled ? theme.textMuted : configuration.role == .destructive ? theme.danger : theme.control)
            .opacity(configuration.isPressed ? 0.5 : 1)
    }
}

extension View {
    func settingsCard() -> some View { self }
}

struct SettingsDivider: View {
    var body: some View { EmptyView() }
}

struct SettingRow<Control: View>: View {
    let label: LocalizedStringKey
    var note: LocalizedStringKey?
    @ViewBuilder let control: () -> Control
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space5) {
            RowLabel(label: label, note: note)
            Spacer(minLength: 8)
            control()
        }
    }
}

private struct RowLabel: View {
    let label: LocalizedStringKey
    var note: LocalizedStringKey?
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space1) {
            Text(label)
                .font(.wizard(WZ.FontSize.lg))
                .foregroundStyle(theme.textPrimary)
            if let note {
                Text(note)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct ToggleRow: View {
    let label: LocalizedStringKey
    var note: LocalizedStringKey?
    @Binding var isOn: Bool
    var disabled = false
    @Environment(\.theme) private var theme

    var body: some View {
        Toggle(isOn: $isOn) {
            RowLabel(label: label, note: note)
        }
        .tint(theme.accent)
        .disabled(disabled)
    }
}

struct CheckRow: View {
    let label: LocalizedStringKey
    @Binding var isOn: Bool
    @Environment(\.theme) private var theme

    var body: some View {
        Button { isOn.toggle() } label: {
            HStack {
                RowLabel(label: label)
                Spacer(minLength: WZ.Space.space5)
                Image("ph-check-bold")
                    .font(.system(size: WZ.SizeIcon.sm, weight: .bold))
                    .foregroundStyle(theme.accent)
                    .opacity(isOn ? 1 : 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
    }
}

struct PickerRow<Value: Hashable>: View {
    let label: LocalizedStringKey
    var note: LocalizedStringKey?
    @Binding var selection: Value
    let options: [(Value, LocalizedStringKey)]
    @Environment(\.theme) private var theme

    var body: some View {
        MenuPicker(selection: $selection, options: options.map { ($0.0, Text($0.1)) }) {
            RowLabel(label: label, note: note)
        }
    }
}

/// A row that opens a menu of choices. A `Picker` in the menu style moves its value below a long label and
/// indents it there; here the label wraps and the value stays at the end of the row.
struct MenuPicker<Value: Hashable, Title: View>: View {
    @Binding var selection: Value
    let options: [(Value, Text)]
    @ViewBuilder let label: () -> Title
    @Environment(\.theme) private var theme

    var body: some View {
        Menu {
            Picker(selection: $selection) {
                ForEach(options.indices, id: \.self) { index in
                    options[index].1.tag(options[index].0)
                }
            } label: {
                EmptyView()
            }
            .pickerStyle(.inline)
        } label: {
            HStack(spacing: WZ.Space.space3) {
                label().multilineTextAlignment(.leading)
                Spacer(minLength: WZ.Space.space2)
                options.first { $0.0 == selection }?.1
                    .multilineTextAlignment(.trailing)
                Image("ph-caret-up-down-regular")
                    .font(.system(size: WZ.SizeIcon.sm))
            }
            .font(.wizard(WZ.FontSize.lg))
            .foregroundStyle(theme.textMuted)
            .contentShape(Rectangle())
        }
        .menuOrder(.fixed)
    }
}

/// Copies something that must not stay on the clipboard (a recovery key, an access token): this
/// device only, and gone after a minute.
@MainActor
enum SecretClipboard {
    static func copy(_ value: String) {
        let items: [[String: Any]] = [[UTType.utf8PlainText.identifier: value]]
        UIPasteboard.general.setItems(items, options: [
            .localOnly: true,
            .expirationDate: Date().addingTimeInterval(60),
        ])
    }
}

struct CopyRow: View {
    let label: LocalizedStringKey
    let value: String
    var secret = false
    @Environment(\.theme) private var theme
    @State private var revealed = false
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space2) {
            Text(label)
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
            HStack(spacing: WZ.Space.space5) {
                Text(secret && !revealed ? String(repeating: "•", count: 24) : value)
                    .font(.system(size: WZ.SizeIcon.sm, design: .monospaced))
                    .foregroundStyle(theme.textPrimary)
                    .lineLimit(secret && revealed ? nil : 1)
                    .truncationMode(.middle)
                Spacer(minLength: 4)
                if secret {
                    Button {
                        revealed.toggle()
                    } label: {
                        Image(revealed ? "ph-eye-slash-regular" : "ph-eye-regular")
                    }
                    .accessibilityLabel(revealed ? String(localized: "common.hide") : String(localized: "common.show"))
                }
                Button {
                    if secret { SecretClipboard.copy(value) } else { UIPasteboard.general.string = value }
                    copied = true
                } label: {
                    Image(copied ? "ph-check-bold" : "ph-copy-regular")
                }
                .accessibilityLabel(String(localized: "common.copy"))
            }
            .font(.system(size: WZ.SizeIcon.sm))
            .foregroundStyle(theme.control)
            .buttonStyle(.borderless)
        }
        .padding(.vertical, WZ.Space.space1)
    }
}

struct StatusText: View {
    let text: String
    var isError = true
    @Environment(\.theme) private var theme

    var body: some View {
        Text(text)
            .font(.wizard(WZ.FontSize.sm))
            .foregroundStyle(isError ? theme.error : theme.success)
            .listRowBackground(Color.clear)
    }
}

private struct SettingsTitle: ViewModifier {
    let isTab: Bool
    @Environment(\.dismiss) private var dismiss

    func body(content: Content) -> some View {
        if isTab {
            content.tabTitle(String(localized: "common.settings"))
        } else {
            content.navigationTitle(String(localized: "common.settings"))
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button(String(localized: "common.done")) { dismiss() } }
                }
        }
    }
}
