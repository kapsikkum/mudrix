import SwiftUI
import MudrixCore

extension CosmeticPacks {
    /// A nameplate palette as a colour
    static func paletteColor(_ palette: String?) -> Color {
        let rgb = paletteRGB(palette)
        return Color(red: rgb.red, green: rgb.green, blue: rgb.blue)
    }
}

private struct OnNameplateKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The view sits on a list row's nameplate art
    var onNameplate: Bool {
        get { self[OnNameplateKey.self] }
        set { self[OnNameplateKey.self] = newValue }
    }

    /// Avatar decorations play here, as on a profile card; in lists they stay still
    var playsDecorations: Bool {
        get { self[PlaysDecorationsKey.self] }
        set { self[PlaysDecorationsKey.self] = newValue }
    }
}

private struct PlaysDecorationsKey: EnvironmentKey {
    static let defaultValue = false
}

/// A picture that covers its whole box and is cut off below when it is taller, as effects are on the web
private struct CoveringPicture<Picture: View>: View {
    let size: CGSize
    @ViewBuilder let picture: () -> Picture

    var body: some View {
        Color.clear
            .overlay(alignment: .top) {
                picture().aspectRatio(size.width / max(size.height, 1), contentMode: .fill)
            }
            .clipped()
    }
}

/// A pack cosmetic's image, fetched with the session's own login
struct CosmeticImage: View {
    let url: String
    var contentMode: ContentMode = .fit

    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().aspectRatio(contentMode: contentMode)
            } else {
                Color.clear
            }
        }
        .task(id: url) { image = await mediaLoader?.thumbnail(url, size: 320) }
    }
}

/// A pack cosmetic that plays when it is animated (GIF, APNG, WebP)
struct CosmeticAnimatedImage: View {
    let url: String
    /// Covers the whole box instead of fitting in it
    var covers = false

    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image, covers {
                CoveringPicture(size: image.size) { picture(image) }
            } else if let image {
                picture(image).scaledToFit()
            } else {
                Color.clear
            }
        }
        .task(id: url) {
            image = await mediaLoader?.thumbnail(url, size: 320)
            if let full = await mediaLoader?.image(for: .object(["url": .string(url)]), thumbnailSize: nil, animated: true) {
                image = full
            }
        }
    }

    @ViewBuilder
    private func picture(_ image: UIImage) -> some View {
        if image.images != nil {
            AnimatedImageView(image: image, contentMode: .scaleAspectFit)
                .allowsHitTesting(false)
        } else {
            Image(uiImage: image).resizable()
        }
    }
}

/// A pack effect's one-shot intro, played once and then handing over to the loop
struct CosmeticIntroImage: View {
    let url: String
    let onFinished: () -> Void

    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                CoveringPicture(size: image.size) {
                    AnimatedImageView(image: image, contentMode: .scaleAspectFit, loops: 1)
                }
            } else {
                Color.clear
            }
        }
        .task(id: url) {
            guard let loaded = await mediaLoader?.image(for: .object(["url": .string(url)]),
                                                        thumbnailSize: nil, animated: true) else {
                onFinished()
                return
            }
            image = loaded
            let seconds = max(loaded.duration, 0.4)
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            onFinished()
        }
    }
}

/// The avatar decoration of a resolved cosmetic, drawn over the avatar
struct CosmeticDecoration: View {
    let value: CosmeticValue?
    let size: CGFloat

    @Environment(\.playsDecorations) private var plays

    var body: some View {
        if let url = CosmeticPacks.mediaURL(value) {
            Group {
                if plays { CosmeticAnimatedImage(url: url) } else { CosmeticImage(url: url) }
            }
            .frame(width: size * 1.2, height: size * 1.2)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        } else if case .id(let id)? = value, let image = BuiltinCosmetics.decoration(id) {
            Image(decorative: image)
                .resizable()
                .scaledToFit()
                .frame(width: size * 1.2, height: size * 1.2)
                .allowsHitTesting(false)
        }
    }
}

/// The presence dot on an avatar's corner (online green, away amber, busy red, offline none), gated on
/// `prefs.showPresenceDots`. `dot` carries a custom status's mode (`StatusFields.dot`); without one the
/// plain presence decides.
struct PresenceDot: View {
    let presence: Presence?
    var dot: DotPresence? = nil
    var size: CGFloat = WZ.SizeAvatar.md
    var ringColor: Color? = nil

    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    private var resolved: DotPresence? {
        dot ?? presence.map { DotPresence($0) }
    }

    private var color: Color? {
        guard prefs.showPresenceDots else { return nil }
        switch resolved {
        case .online: return theme.presenceOnline
        case .unavailable: return theme.presenceAway
        case .dnd: return theme.presenceBusy
        case .offline, nil: return nil
        }
    }

    var body: some View {
        if let color {
            // 12pt at the corner, a 2pt ring of the page's own background so it separates from art
            let diameter = min(12, max(8, size * 0.3))
            let inset = diameter / 6
            Circle()
                .fill(color)
                .padding(inset)
                .frame(width: diameter, height: diameter)
                .background(ringColor ?? theme.bgPrimary, in: Circle())
                .allowsHitTesting(false)
        }
    }
}

/// The avatar of a person, with their decoration when cosmetic packs are on
struct CosmeticAvatar: View {
    let userId: String
    let name: String
    let url: String?
    var size: CGFloat = WZ.SizeAvatar.md
    var cornerRadius: CGFloat? = nil
    var presence: Presence? = nil
    var presenceRingColor: Color? = nil
    /// The dot once a custom status's mode is applied (`StatusFields.dot`), which wins over `presence`
    var dot: DotPresence? = nil
    /// Rooms (shown here without a person): always the name's first letter
    var initial = false
    /// Picks the placeholder colour when it isn't [userId] (a room)
    var colorId: String? = nil
    /// What to draw instead of what the person has saved, for a preview
    var worn: ExtendedProfile? = nil

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @State private var profile: ExtendedProfile?

    private var decoration: CosmeticValue? {
        if let worn { return worn.avatarDecoration }
        return CosmeticPacks.resolve((profile ?? CosmeticCache.shared.lastKnown(userId))?.avatarDecoration, showPacks: prefs.showCosmeticPacks)
    }

    var body: some View {
        AvatarView(name: name, url: url, id: colorId ?? (userId.isEmpty ? nil : userId), size: size, cornerRadius: cornerRadius,
                   decoration: decoration, initial: initial)
            .overlay(alignment: .bottomTrailing) {
                if dot != nil || presence != nil {
                    PresenceDot(presence: presence, dot: dot, size: size, ringColor: presenceRingColor)
                }
            }
            .task(id: "\(userId)|\(prefs.showCosmeticPacks)") {
                guard worn == nil, prefs.showCosmeticPacks, !userId.isEmpty, let client = session.client else { return }
                profile = await CosmeticCache.shared.profile(userId, client: client)
            }
    }
}

/// A nameplate's tint and art behind a name; the content alone without one
struct CosmeticNameplate<Content: View>: View {
    let value: CosmeticValue?
    /// A list row's card: the art fills the row edge to edge, so the content brings its own inset
    var fullBleed = false
    @ViewBuilder let content: () -> Content

    @EnvironmentObject private var session: MatrixSession
    @State private var packPalette: String?

    var body: some View {
        if let value {
            let palette = CosmeticPacks.paletteColor(CosmeticPacks.nameplatePalette(value) ?? packPalette)
            content()
                .padding(.horizontal, fullBleed ? 0 : WZ.Space.space3)
                .padding(.vertical, fullBleed ? 0 : WZ.Space.space1)
                .background {
                    LinearGradient(colors: [palette.opacity(0.2), palette.opacity(0.55)], startPoint: .leading, endPoint: .trailing)
                        .overlay {
                            if let url = CosmeticPacks.mediaURL(value) {
                                CosmeticImage(url: url, contentMode: .fill)
                            } else if let image = builtinArt(value) {
                                Image(image).resizable().scaledToFill()
                            }
                        }
                        .mask { if fullBleed { fade } else { Color.black } }
                        // Only the art is clipped: an avatar's frame or decoration may reach past the card
                        .clipShape(RoundedRectangle(cornerRadius: fullBleed ? WZ.Radius.md : WZ.Radius.sm, style: .continuous))
                        // The card reaches into the list's margins, so its avatar lines up with the plain rows
                        .padding(.horizontal, fullBleed ? -WZ.Space.space4 : 0)
                }
                .environment(\.onNameplate, fullBleed)
                .task(id: "\(value.url)|\(CosmeticPacks.nameplatePalette(value) ?? "")") {
                    packPalette = nil
                    guard CosmeticPacks.nameplatePalette(value) == nil,
                          let url = CosmeticPacks.mediaURL(value) else { return }
                    packPalette = await CosmeticPackLibrary.nameplatePalette(for: url, session: session)
                }
        } else {
            content()
        }
    }

    /// Keeps the name and preview readable on the left and lets the artwork show on the right. The art
    /// fades by its own alpha: a solid wash over it would leave a coloured hairline at the rounded corners.
    private var fade: some View {
        LinearGradient(stops: [
            .init(color: .clear, location: 0),
            .init(color: .black.opacity(0.08), location: 0.40),
            .init(color: .black.opacity(0.65), location: 0.74),
            .init(color: .black, location: 1),
        ], startPoint: .leading, endPoint: .trailing)
    }

    private func builtinArt(_ value: CosmeticValue) -> String? {
        guard case .id(let id) = value else { return nil }
        return BuiltinCosmetics.nameplate(id)?.image
    }
}

/// A person's name with their nameplate, loaded once per person
struct CosmeticName<Content: View>: View {
    let userId: String
    /// A list row's nameplate is the row's whole card, so its art reaches the row's edges
    var fullBleed = false
    /// What to draw instead of what the person has saved, for a preview
    var worn: ExtendedProfile? = nil
    @ViewBuilder let content: () -> Content

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @State private var profile: ExtendedProfile?

    private var nameplate: CosmeticValue? {
        if let worn { return worn.nameplate }
        return CosmeticPacks.resolve((profile ?? CosmeticCache.shared.lastKnown(userId))?.nameplate, showPacks: prefs.showCosmeticPacks)
    }

    var body: some View {
        CosmeticNameplate(value: nameplate, fullBleed: fullBleed, content: content)
            .task(id: "\(userId)|\(prefs.showCosmeticPacks)") {
                guard worn == nil, prefs.showCosmeticPacks, !userId.isEmpty, let client = session.client else { return }
                profile = await CosmeticCache.shared.profile(userId, client: client)
            }
    }
}

/// A person's profile effect, looping over their profile card
struct CosmeticEffect: View {
    let value: CosmeticValue?

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

    @State private var intro: String?
    @State private var introDone = false
    @State private var introResolved = false

    private var reducedMotion: Bool { prefs.reducesMotion(systemSetting: systemReduceMotion) }

    var body: some View {
        Group {
            if reducedMotion {
                EmptyView()
            } else if let url = CosmeticPacks.mediaURL(value) {
                if !introResolved {
                    Color.clear
                } else if let intro, !introDone {
                    CosmeticIntroImage(url: intro) { introDone = true }
                } else {
                    CosmeticAnimatedImage(url: url, covers: true)
                }
            } else if case .id(let id)? = value, BuiltinEffectArt.draws(id) {
                BuiltinProfileEffect(id: id)
            }
        }
        .allowsHitTesting(false)
        .task(id: "\(value?.url ?? "")|\(reducedMotion)") {
            intro = nil
            introDone = false
            introResolved = reducedMotion || CosmeticPacks.mediaURL(value) == nil
            guard !reducedMotion, let url = CosmeticPacks.mediaURL(value) else { return }
            intro = await CosmeticPackLibrary.effectIntro(for: url, session: session)
            introResolved = true
        }
    }
}
