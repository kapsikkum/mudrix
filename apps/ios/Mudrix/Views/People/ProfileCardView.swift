import MudrixCore
import SwiftUI

/// A profile card as other people see it: banner, picture, name, handle, pronouns, status and badges, with the person's
/// effect playing over all of it and their frame around it. The profile sheet and the preview on the Cosmetics page
/// both draw it, so they cannot differ. `profile` holds the cosmetics to draw, already resolved.
struct ProfileCardView<MenuButton: View, HandleBadge: View, Below: View>: View {
    let userId: String
    let name: String
    let avatarUrl: String?
    let status: String?
    let profile: ExtendedProfile
    let software: HomeserverSoftware?
    var corner: CGFloat = 0
    /// Over the banner's top corner
    @ViewBuilder let menu: () -> MenuButton
    /// Next to the handle
    @ViewBuilder let handleBadge: () -> HandleBadge
    /// Under the badges, still on the card
    @ViewBuilder let below: () -> Below

    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

    var body: some View {
        VStack(spacing: 0) {
            ProfileBannerHeader(userId: userId, name: name, avatarUrl: avatarUrl, accent: profile.accent,
                                decoration: profile.avatarDecoration, menu: menu)
                .environment(\.playsDecorations, !prefs.reducesMotion(systemSetting: systemReduceMotion))
            identity
            below()
        }
        .padding(.bottom, WZ.Space.space4)
        .clipShape(RoundedRectangle(cornerRadius: corner, style: .continuous))
        .overlay { CosmeticEffect(value: profile.profileEffect).clipShape(RoundedRectangle(cornerRadius: corner, style: .continuous)) }
        .background { ProfileCardFrame(value: profile.profileFrame, layer: "back") }
        .overlay { ProfileCardFrame(value: profile.profileFrame, layer: "front") }
    }

    private var identity: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space3) {
            Text(name)
                .font(.wizard(WZ.FontSize.xxl, .bold))
                .foregroundStyle(theme.textPrimary)
                .lineLimit(2)
            handle
            if !profile.pronouns.isEmpty {
                Text(profile.pronouns.joined(separator: ", "))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textSecondary)
            }
            if let status {
                Text(status)
                    .font(StatusEmoji.isEmojiOnly(status) ? .system(size: 32) : .wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textSecondary)
            }
            ProfileBadges(isMudrixUser: profile.isMudrixUser, software: software)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, WZ.Space.space6)
        .padding(.top, WZ.Space.space3)
    }

    private var handle: some View {
        HStack(spacing: WZ.Space.space3) {
            Text(userId)
                .font(.wizard(WZ.FontSize.md))
                .foregroundStyle(theme.textMuted)
                .lineLimit(1)
                .textSelection(.enabled)
            handleBadge()
        }
    }
}

/// One layer of a profile frame around the card it is put on, reaching past its edges. The layers are drawn
/// behind and over the card, which must not clip them.
struct ProfileCardFrame: View {
    let value: CosmeticValue?
    let layer: String
    /// The size of the picture asked of the server: tiles need less than a full card
    var pixels = 800

    var body: some View {
        let all = CardFramePiece.pieces(of: value)
        let mine = all.filter { $0.layer == layer }
        if !mine.isEmpty {
            let side = CardFrameLayout.sideOverflow(widths: all.compactMap(\.assetWidth))
            let centerOnly = all.allSatisfy { $0.pos == "center" }
            GeometryReader { proxy in
                ZStack {
                    ForEach(Array(mine.enumerated()), id: \.offset) { _, piece in
                        ProfileCardFramePiece(piece: piece, card: proxy.size, side: side, centerOnly: centerOnly, pixels: pixels)
                    }
                }
                .frame(width: proxy.size.width, height: proxy.size.height)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

private extension CardFramePiece {
    var assetWidth: Double? {
        if case .asset(_, let width, _) = source { return width }
        return nil
    }
}

private struct ProfileCardFramePiece: View {
    let piece: CardFramePiece
    let card: CGSize
    let side: Double
    let centerOnly: Bool
    let pixels: Int

    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    /// The picture's size: built-in ones are known, a downloaded one is taken to be as wide as a design card
    private var natural: CGSize {
        switch piece.source {
        case .asset(_, let width, let height):
            return CGSize(width: width, height: height)
        case .media:
            guard let image, image.size.width > 0 else { return .zero }
            return CGSize(width: CardFrameLayout.designWidth, height: CardFrameLayout.designWidth * image.size.height / image.size.width)
        }
    }

    var body: some View {
        let rect = CardFrameLayout.rect(pos: piece.pos, natural: natural, sideOverflow: side, centerOnly: centerOnly, card: card)
        picture
            .frame(width: rect.width, height: rect.height)
            .position(x: rect.midX, y: rect.midY)
            .task(id: piece.mediaURL) {
                guard let url = piece.mediaURL else { return }
                image = await mediaLoader?.thumbnail(url, size: pixels)
            }
    }

    @ViewBuilder
    private var picture: some View {
        switch piece.source {
        case .asset(let name, _, _):
            Image(name).resizable()
        case .media:
            if let image { Image(uiImage: image).resizable() } else { Color.clear }
        }
    }
}
