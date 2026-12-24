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

    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image, image.images != nil {
                AnimatedImageView(image: image, contentMode: .scaleAspectFit)
                    .allowsHitTesting(false)
            } else if let image {
                Image(uiImage: image).resizable().scaledToFit()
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
                AnimatedImageView(image: image, contentMode: .scaleAspectFit, loops: 1)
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

    var body: some View {
        if let url = CosmeticPacks.mediaURL(value) {
            CosmeticImage(url: url)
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

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @State private var profile: ExtendedProfile?

    var body: some View {
        AvatarView(name: name, url: url, id: colorId ?? (userId.isEmpty ? nil : userId), size: size, cornerRadius: cornerRadius,
                   decoration: CosmeticPacks.resolve((profile ?? CosmeticCache.shared.lastKnown(userId))?.avatarDecoration, showPacks: prefs.showCosmeticPacks),
                   initial: initial)
            .overlay(alignment: .bottomTrailing) {
                if dot != nil || presence != nil {
                    PresenceDot(presence: presence, dot: dot, size: size, ringColor: presenceRingColor)
                }
            }
            .task(id: "\(userId)|\(prefs.showCosmeticPacks)") {
                guard prefs.showCosmeticPacks, !userId.isEmpty, let client = session.client else { return }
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
    @Environment(\.theme) private var theme
    @State private var packPalette: String?

    var body: some View {
        if let value {
            let palette = CosmeticPacks.paletteColor(CosmeticPacks.nameplatePalette(value) ?? packPalette)
            content()
                .padding(.horizontal, fullBleed ? 0 : WZ.Space.space3)
                .padding(.vertical, fullBleed ? 0 : WZ.Space.space1)
                .background {
                    ZStack {
                        LinearGradient(colors: [palette.opacity(0.2), palette.opacity(0.55)], startPoint: .leading,
                                       endPoint: .trailing)
                        if let url = CosmeticPacks.mediaURL(value) {
                            CosmeticImage(url: url, contentMode: .fill)
                        } else if let image = builtinArt(value) {
                            Image(image).resizable().scaledToFill()
                        }
                        if fullBleed { scrim }
                    }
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

    /// Keeps the name and preview readable on the left and lets the artwork show on the right. It is a
    /// surface wash over the art, not a lower opacity on the art itself.
    private var scrim: some View {
        LinearGradient(stops: [
            .init(color: theme.bgPrimary, location: 0),
            .init(color: theme.bgPrimary.opacity(0.92), location: 0.40),
            .init(color: theme.bgPrimary.opacity(0.35), location: 0.74),
            .init(color: theme.bgPrimary.opacity(0), location: 1),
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
    @ViewBuilder let content: () -> Content

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @State private var profile: ExtendedProfile?

    var body: some View {
        CosmeticNameplate(value: CosmeticPacks.resolve((profile ?? CosmeticCache.shared.lastKnown(userId))?.nameplate, showPacks: prefs.showCosmeticPacks),
                          fullBleed: fullBleed, content: content)
            .task(id: "\(userId)|\(prefs.showCosmeticPacks)") {
                guard prefs.showCosmeticPacks, !userId.isEmpty, let client = session.client else { return }
                profile = await CosmeticCache.shared.profile(userId, client: client)
            }
    }
}

/// A profile frame's pieces for one layer, placed around the avatar by position
struct CosmeticFramePieces: View {
    let value: CosmeticValue?
    let layer: String
    let size: CGFloat

    private var pieces: [CosmeticFramePiece] {
        switch value {
        case .frame(let url, let pieces)?:
            if !pieces.isEmpty { return pieces.filter { ($0.layer ?? "front") == layer } }
            guard !url.isEmpty, layer == "front" else { return [] }
            return [CosmeticFramePiece(url: url, pos: "center", layer: "front")]
        case .id(let url)? where url.hasPrefix("mxc://"):
            return layer == "front" ? [CosmeticFramePiece(url: url, pos: "center", layer: "front")] : []
        default: return []
        }
    }

    private var builtinPieces: [BuiltinFrameArt] {
        guard case .id(let id)? = value, !id.hasPrefix("mxc://") else { return [] }
        return BuiltinCosmetics.frame(id).filter { $0.layer == layer }
    }

    var body: some View {
        if !pieces.isEmpty {
            ZStack {
                ForEach(Array(pieces.enumerated()), id: \.offset) { _, piece in
                    CosmeticImage(url: piece.url)
                        .frame(width: size, height: piece.pos == "center" ? size : max(1, size * 0.45))
                        .offset(y: piece.pos == "top" ? -size * 0.3 : piece.pos == "bottom" ? size * 0.3 : 0)
                }
            }
            .frame(width: size, height: size)
            .allowsHitTesting(false)
        } else if !builtinPieces.isEmpty {
            BuiltinFrameArtLayer(pieces: builtinPieces, size: size)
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
                    CosmeticAnimatedImage(url: url)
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
