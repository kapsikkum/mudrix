import SwiftUI

private struct MediaLoaderKey: EnvironmentKey {
    static let defaultValue: MediaLoader? = nil
}

extension EnvironmentValues {
    var mediaLoader: MediaLoader? {
        get { self[MediaLoaderKey.self] }
        set { self[MediaLoaderKey.self] = newValue }
    }
}

struct AvatarView: View {
    let name: String
    let url: String?
    /// The user or room id, which picks the placeholder colour (the name does when it is missing)
    var id: String? = nil
    var size: CGFloat = WZ.SizeAvatar.md
    var cornerRadius: CGFloat? = nil
    /// A resolved avatar decoration drawn around the picture; opt-in, so other avatars are unchanged
    var decoration: CosmeticValue? = nil
    /// Rooms and spaces: always the name's first letter; people follow the avatar placeholder setting
    var initial = false

    @Environment(\.mediaLoader) private var mediaLoader
    @Environment(\.theme) private var theme
    @Environment(\.avatarPlaceholder) private var placeholderStyle
    @State private var image: UIImage?

    var body: some View {
        // The colour is only for the placeholder; transparent pictures show what's behind them
        let shown = image ?? url.flatMap { mediaLoader?.cachedThumbnail($0) }
        shape
            .fill(shown == nil ? theme.avatarColor(id: id, name: name) : .clear)
            .overlay {
                if let shown {
                    Image(uiImage: shown)
                        .resizable()
                        .scaledToFill()
                        .accessibilityHidden(true)
                } else if initial || placeholderStyle == .letter {
                    // The placeholder colours are deep enough for white in every theme
                    Text(PlaceholderAvatar.letter(name))
                        .font(.wizard(size * 0.4, .semibold))
                        .foregroundStyle(.white)
                        .accessibilityHidden(true)
                } else {
                    ShadedWizardMark(color: .white)
                        .frame(width: size * 0.58, height: size * 0.58)
                        .accessibilityHidden(true)
                }
            }
            .clipShape(shape)
            .frame(width: size, height: size)
            .task(id: url) {
                guard let url, let mediaLoader else {
                    image = nil
                    return
                }
                image = await mediaLoader.thumbnail(url, size: Int(size * 3))
            }
            .overlay { CosmeticDecoration(value: decoration, size: size) }
    }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius ?? size / 2, style: .continuous)
    }
}

struct WizardLogo: View {
    var size: CGFloat = WZ.SizeAvatar.xl
    @EnvironmentObject private var prefs: AppPreferences

    /// Themed tones only when the themed app icon is on, so it matches the home screen icon.
    private var tones: (colors: [String], highlight: String) {
        guard prefs.themedAppIcon, !prefs.followSystemTheme else { return (MudMound.baseTones, MudMound.baseHighlight) }
        if prefs.theme == WZ.Theme.parrot.name {
            return (["#1E5128", "#34743E", "#A8201A", "#D7412F", "#E0A526", "#F5D547"], "#79C183")
        }
        if prefs.theme == WZ.Theme.hallow.name {
            return (["#111111", "#2B1F3A", "#4A2A78", "#7A4BC0", "#E65F00", "#FF9D00"], "#FFB84D")
        }
        return (MudMound.baseTones, MudMound.baseHighlight)
    }

    var body: some View {
        WizardLogoShape(colors: tones.colors.map { Color(hexString: $0) }, highlight: Color(hexString: tones.highlight))
            .frame(width: size, height: size)
            .accessibilityLabel(String(localized: "app.name"))
    }
}

/// The whole mud mound as one silhouette (every facet in one path), for single-colour uses such as CallKit's icon.
struct WizardMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        for facet in MudMound.facets {
            path.addPath(MudMound.path(facet.points, in: rect))
        }
        return path
    }
}

/// One tone of the mound, so a single-colour mark can keep its faceting (see `ShadedWizardMark`)
private struct WizardMarkTone: Shape {
    let tone: Int

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for facet in MudMound.facets where facet.tone == tone {
            path.addPath(MudMound.path(facet.points, in: rect))
        }
        return path
    }
}

/// The mud mound in one colour, with facets shaded by tone (same opacities as the web mark)
struct ShadedWizardMark: View {
    var color: Color

    var body: some View {
        ZStack {
            ForEach(0..<MudMound.toneOpacity.count, id: \.self) { tone in
                WizardMarkTone(tone: tone).fill(color.opacity(MudMound.toneOpacity[tone]))
            }
        }
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    /// Shows a spinner beside the label and keeps the button at full strength while it is disabled
    var loading = false
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: WZ.Space.space2) {
            if loading { ProgressView().tint(theme.textOnAccent) }
            configuration.label
        }
        .font(.wizard(WZ.FontSize.lg, .semibold))
        .foregroundStyle(theme.textOnAccent)
        .frame(maxWidth: .infinity, minHeight: WZ.Space.space11)
        .background(configuration.isPressed ? theme.accentHover : theme.accent, in: Capsule())
        .opacity(isEnabled || loading ? 1 : 0.4)
        .scaleEffect(configuration.isPressed ? 0.98 : 1)
        .animation(.easeOut(duration: WZ.MotionDuration.fast), value: configuration.isPressed)
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    var destructive = false
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.wizard(WZ.FontSize.lg, .medium))
            .foregroundStyle(destructive ? theme.danger : theme.control)
            .frame(maxWidth: .infinity, minHeight: WZ.Space.space11)
            .background(configuration.isPressed ? theme.bgActive : theme.fill, in: Capsule())
            .opacity(isEnabled ? 1 : 0.4)
    }
}

struct WizardFieldStyle: ViewModifier {
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content
            // The list's automatic field style paints its own filled box inside ours, which is what
            // made settings' fields look like grey blocks with extra insets.
            .textFieldStyle(.plain)
            .font(.wizard(WZ.FontSize.lg))
            .foregroundStyle(theme.textPrimary)
            .padding(.horizontal, WZ.Space.space5)
            // Only fields with several lines are high enough to need it
            .padding(.vertical, WZ.Space.space4)
            .frame(minHeight: WZ.Space.space11)
            .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
    }
}

extension View {
    func wizardField() -> some View { modifier(WizardFieldStyle()) }

    /// Liquid Glass on iOS 26+ for floating controls (HIG: only the functional layer, sparingly);
    /// a thick material before that.
    @ViewBuilder
    func floatingGlass<S: Shape>(in shape: S) -> some View {
        if #available(iOS 26, *) {
            self.glassEffect(.regular, in: shape)
        } else {
            self.background(.thickMaterial, in: shape)
        }
    }
}

extension ToolbarContent {
    @ToolbarContentBuilder
    func glassBackgroundHidden() -> some ToolbarContent {
        if #available(iOS 26, *) {
            self.sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
    }
}

extension MudrixTheme {
    var fill: Color { bgHover }
    var groupedBackground: Color { colorScheme == .dark ? bgPrimary : bgSecondary }
    var groupedRow: Color { colorScheme == .dark ? bgSecondary : bgPrimary }
}

/// The system switch with its title in the theme's text colour and its accent when on
struct ThemedToggleStyle: ToggleStyle {
    @Environment(\.theme) private var theme

    func makeBody(configuration: Configuration) -> some View {
        Toggle(configuration)
            .toggleStyle(SwitchToggleStyle(tint: theme.accent))
            .foregroundStyle(theme.textPrimary)
    }
}

struct ThemedForm<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @Environment(\.theme) private var theme

    var body: some View {
        Form { content().listRowBackground(theme.groupedRow) }
            .scrollContentBackground(.hidden)
            .background(theme.groupedBackground.ignoresSafeArea())
    }
}

struct ThemedList<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @Environment(\.theme) private var theme

    var body: some View {
        List { content().listRowBackground(theme.groupedRow) }
            .scrollContentBackground(.hidden)
            .background(theme.groupedBackground.ignoresSafeArea())
    }
}

/// A short message or step in the middle of the page; it only scrolls when it does not fit
struct CenteredPage<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            content()
                .frame(maxWidth: .infinity, minHeight: height)
        }
        .scrollBounceBehavior(.basedOnSize)
        .hidingScrollEdgeEffects()
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
    }
}

struct LineDivider: View {
    let text: String
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: WZ.Space.space4) {
            line
            Text(text).layoutPriority(1)
            line
        }
    }

    private var line: some View {
        Rectangle().fill(theme.border).frame(height: WZ.BorderWidth.thin)
    }
}

/// Unread mentions: a red badge with their number
struct MentionBadge: View {
    let count: Int
    @Environment(\.theme) private var theme

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.wizard(WZ.FontSize.xs, .bold))
            .foregroundStyle(.white)
            .padding(.horizontal, WZ.Space.space3)
            .padding(.vertical, WZ.Space.space0)
            .frame(minWidth: WZ.Space.space6)
            .background(theme.danger, in: Capsule())
    }
}

/// A small round dot where a number doesn't fit: accent, or red when someone mentioned the user
struct UnreadDot: View {
    var mention = false
    var size: CGFloat = WZ.Space.space4
    @Environment(\.theme) private var theme

    var body: some View {
        Circle().fill(mention ? theme.danger : theme.accent).frame(width: size, height: size)
    }
}

/// A room's or a group's unread: a red badge with the mentions, else an accent dot when something is new
struct UnreadIndicator: View {
    let unread: UnreadState

    var body: some View {
        if unread.mention {
            MentionBadge(count: unread.mentions)
        } else if unread.unread {
            UnreadDot()
        }
    }
}

@MainActor
final class CopyToast: ObservableObject {
    static let shared = CopyToast()
    /// What happened: something worked, something failed, or a plain remark
    enum Kind { case success, error, note }

    @Published private(set) var message: String?
    private(set) var kind = Kind.success
    private var hideTask: Task<Void, Never>?

    /// How long a message stays: longer ones take longer to read
    nonisolated static func duration(of message: String) -> Double {
        min(max(1.6, Double(message.count) * 0.06), 6)
    }

    func show(_ message: String, _ kind: Kind = .success) {
        ToastWindow.present()
        switch kind {
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
        case .note: break
        }
        hideTask?.cancel()
        hideTask = Task {
            // Set once the window is up, so the first message slides in like the others
            self.kind = kind
            self.message = message
            try? await Task.sleep(for: .seconds(Self.duration(of: message)))
            guard !Task.isCancelled else { return }
            self.message = nil
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            ToastWindow.hide()
        }
    }
}

/// The strip at the top of the screen short messages show in: a window of its own, since a view in the app's window is
/// behind every sheet and full-screen cover
@MainActor
enum ToastWindow {
    /// The app's theme and whether motion is reduced, asked for each time: a custom theme can be edited meanwhile
    static var style: ((_ systemDark: Bool) -> (theme: MudrixTheme, reducedMotion: Bool))?
    private static var window: UIWindow?
    private static let host = UIHostingController(rootView: AnyView(EmptyView()))

    static func present() {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first,
              let (theme, reducedMotion) = style?(scene.traitCollection.userInterfaceStyle == .dark) else { return }
        if window?.windowScene !== scene {
            window?.isHidden = true
            let window = UIWindow(windowScene: scene)
            host.view.backgroundColor = .clear
            window.rootViewController = host
            // Above alerts, below the cover of the app switcher
            window.windowLevel = .alert
            window.isUserInteractionEnabled = false
            self.window = window
        }
        guard let window else { return }
        host.rootView = AnyView(CopyToastView(reducedMotion: reducedMotion).environment(\.theme, theme))
        window.overrideUserInterfaceStyle = theme.colorScheme == .dark ? .dark : .light
        // Not the whole screen: a window that covers it would take over the status bar
        let bounds = scene.coordinateSpace.bounds
        window.frame = CGRect(x: 0, y: 0, width: bounds.width, height: min(bounds.height / 2, 320))
        window.isHidden = false
    }

    static func hide() { window?.isHidden = true }
}

@MainActor
func copyToClipboard(_ text: String, message: String = String(localized: "common.copied")) {
    UIPasteboard.general.string = text
    CopyToast.shared.show(message)
}

struct CopyToastView: View {
    var reducedMotion = false
    @ObservedObject private var toast = CopyToast.shared
    @Environment(\.theme) private var theme

    var body: some View {
        ZStack(alignment: .top) {
            if let message = toast.message { label(message) }
        }
        // Below the navigation bar, whose title it would cover half of
        .padding(.top, 54 + WZ.Space.space2)
        .padding(.horizontal, WZ.Space.space6)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .animation(reducedMotion ? nil : .spring(duration: WZ.MotionDuration.slow), value: toast.message)
        .allowsHitTesting(false)
    }

    private var icon: (name: String, color: Color) {
        switch toast.kind {
        case .success: ("ph-check-circle-fill", theme.success)
        case .error: ("ph-warning-circle-fill", theme.danger)
        case .note: ("ph-info-fill", theme.textMuted)
        }
    }

    private func label(_ message: String) -> some View {
        HStack(spacing: WZ.Space.space3) {
            Image(icon.name).foregroundStyle(icon.color)
            Text(message).foregroundStyle(theme.textPrimary).lineLimit(5)
        }
        .font(.wizard(WZ.FontSize.md, .semibold))
        .padding(.horizontal, WZ.Space.space6)
        .padding(.vertical, WZ.Space.space4)
        // A capsule for one line, rounded corners once the text wraps
        .floatingGlass(in: RoundedRectangle(cornerRadius: WZ.Space.space7, style: .continuous))
        .transition(.move(edge: .top).combined(with: .opacity))
        .accessibilityAddTraits(.updatesFrequently)
        .onAppear { UIAccessibility.post(notification: .announcement, argument: message) }
        .onChange(of: message) { _, new in UIAccessibility.post(notification: .announcement, argument: new) }
    }
}

struct CopyButton: View {
    let title: LocalizedStringKey
    let image: String
    let value: String
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = value
            copied = true
            Task {
                try? await Task.sleep(for: .seconds(1.6))
                copied = false
            }
        } label: {
            if copied {
                Label(String(localized: "common.copied"), image: "ph-check-bold")
            } else {
                Label(title, image: image)
            }
        }
        .animation(.easeOut(duration: WZ.MotionDuration.fast), value: copied)
        .sensoryFeedback(.success, trigger: copied) { _, new in new }
    }
}

struct ConnectionBanner: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme

    var body: some View {
        ZStack {
            if session.connectionLost {
                HStack(spacing: WZ.Space.space4) {
                    ProgressView().controlSize(.small).tint(theme.textOnAccent)
                    Text(String(localized: "banner.offline"))
                        .font(.wizard(WZ.FontSize.md, .semibold))
                }
                .foregroundStyle(theme.textOnAccent)
                .padding(.horizontal, WZ.Space.space6)
                .frame(minHeight: WZ.Size.touchTarget)
                .background(theme.warningColor, in: Capsule())
                .accessibilityElement(children: .combine)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.spring(duration: WZ.MotionDuration.slow), value: session.connectionLost)
    }
}

struct VerificationBanner: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var showVerify = false

    var body: some View {
        if session.encryption?.deviceVerified == false && !session.confirmChoices.contains(.bannerDismissed) {
            ZStack(alignment: .trailing) {
                Button {
                    showVerify = true
                } label: {
                    HStack(spacing: WZ.Space.space5) {
                        Image("ph-shield-warning-regular")
                            .font(.system(size: WZ.SizeIcon.lg))
                            .foregroundStyle(theme.danger)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: WZ.Space.space1) {
                            Text(String(localized: "verification.session.title"))
                                .font(.wizard(WZ.FontSize.md, .semibold))
                                .foregroundStyle(theme.textPrimary)
                            Text(String(localized: "common.useAnotherDeviceOr"))
                                .font(.wizard(WZ.FontSize.sm))
                                .foregroundStyle(theme.textMuted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                        Color.clear
                            .frame(width: WZ.Size.touchTarget, height: WZ.Size.touchTarget)
                    }
                    .padding(WZ.Space.space5)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(String(localized: "verification.session.title"))
                .accessibilityHint(String(localized: "common.useAnotherDeviceOr"))
                .accessibilityAddTraits(.isButton)
                Button { session.choose(.bannerDismissed) } label: {
                    Image("ph-x-regular").font(.system(size: WZ.SizeIcon.xs, weight: .bold)).foregroundStyle(theme.textMuted)
                        .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                        .minTouchTarget()
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "common.dismiss"))
                .padding(.trailing, WZ.Space.space5)
            }
            .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
            .sheet(isPresented: $showVerify) {
                NavigationStack {
                    SessionsSettings()
                        .toolbar(.hidden, for: .navigationBar)
                }
                .presentationDragIndicator(.visible)
            }
        }
    }
}

extension Label where Title == Text, Icon == Image {
    init(menu title: String, icon: String, destructive: Bool = false) {
        self.init { Text(title) } icon: { Image.menuIcon(icon, destructive: destructive) }
    }

    init(menu title: LocalizedStringKey, icon: String, destructive: Bool = false) {
        self.init { Text(title) } icon: { Image.menuIcon(icon, destructive: destructive) }
    }
}

extension Image {
    /// A bundled icon, or the SF Symbol of that name when there is none
    static func icon(_ name: String) -> Image {
        UIImage(named: name) == nil ? Image(systemName: name) : Image(name)
    }

    static func menuIcon(_ name: String, destructive: Bool = false) -> Image {
        guard let image = UIImage(named: name) ?? UIImage(systemName: name) else { return Image(name) }
        return Image(uiImage: image.withTintColor(destructive ? .systemRed : .label, renderingMode: .alwaysOriginal))
    }
}

/// An empty screen's icon, title and optional note, in the app's font
struct EmptyState: View {
    let title: String
    let image: String
    var description: String? = nil

    var body: some View {
        ContentUnavailableView {
            Label {
                Text(title).font(.wizard(WZ.FontSize.lg, .semibold))
            } icon: {
                Image(image)
            }
        } description: {
            if let description {
                Text(description).font(.wizard(WZ.FontSize.sm))
            }
        }
    }
}

private struct TabTitle: ViewModifier {
    let title: String
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) { Color.clear.frame(width: 0, height: 0) }
                ToolbarItem(placement: .topBarLeading) {
                    Text(title)
                        .font(.wizard(WZ.FontSize.display, .bold))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(1)
                        .fixedSize()
                        .accessibilityAddTraits(.isHeader)
                }
                .glassBackgroundHidden()
            }
    }
}

extension View {
    func tabTitle(_ title: String) -> some View { modifier(TabTitle(title: title)) }
}

/// Goes behind a bar that floats over a list, so rows fade out instead of showing around the bar
struct BottomFade: View {
    let color: Color

    var body: some View {
        LinearGradient(stops: [
            .init(color: color.opacity(0), location: 0),
            .init(color: color.opacity(0.9), location: 0.5),
            .init(color: color, location: 1),
        ], startPoint: .top, endPoint: .bottom)
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
    }
}

extension View {
    /// The small round badge the room list uses to say what an avatar is: a room, a voice room or a space; nil shows none
    func typeBadge(_ icon: String?, _ weight: PhosphorWeight = .bold, active: Bool = false) -> some View {
        modifier(TypeBadge(icon: icon, weight: weight, active: active))
    }
}

private struct TypeBadge: ViewModifier {
    let icon: String?
    let weight: PhosphorWeight
    let active: Bool
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottomTrailing) {
            if let icon {
                Icon(icon, weight, size: WZ.SizeIcon.xs)
                    .foregroundStyle(active ? theme.success : theme.textMuted)
                    .frame(width: WZ.Space.space7, height: WZ.Space.space7)
                    .background(theme.bgPrimary, in: Circle())
                    .overlay(Circle().stroke(active ? theme.success : theme.border, lineWidth: WZ.BorderWidth.thin))
                    .offset(x: WZ.Space.space2, y: WZ.Space.space2)
            }
        }
    }
}
