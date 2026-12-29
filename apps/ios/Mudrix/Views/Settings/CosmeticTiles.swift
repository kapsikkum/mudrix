import SwiftUI
import MudrixCore

/// Who the cosmetics are drawn on: your own name and picture
struct CosmeticMe: Equatable {
    let name: String
    let url: String?
    let id: String?
}

/// The tiles of one group, built lazily; a long group shows its first items until you ask for all of them
struct CosmeticItemGrid<First: View, Tile: View>: View {
    let items: [CosmeticPackItem]
    let kind: CosmeticKind
    @ViewBuilder let first: () -> First
    @ViewBuilder let tile: (CosmeticPackItem) -> Tile

    @Environment(\.theme) private var theme
    @State private var showingAll = false

    private var columns: [GridItem] {
        [GridItem(.adaptive(minimum: kind == .nameplate ? 160 : 96), spacing: WZ.Space.space4)]
    }

    var body: some View {
        let shown = CosmeticCatalog.visible(items, showAll: showingAll)
        VStack(alignment: .leading, spacing: WZ.Space.space4) {
            LazyVGrid(columns: columns, spacing: WZ.Space.space4) {
                first()
                ForEach(shown, id: \.shortcode) { item in tile(item) }
            }
            if shown.count < items.count {
                Button { showingAll = true } label: {
                    Text(L10n.format("settings.cosmetics.showAll", items.count))
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.control)
                        .padding(.horizontal, WZ.Space.space5)
                        .minTouchTarget()
                        .background(theme.fill, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// The first tile of My uploads: picks pictures from the Photos or the Files app
struct CosmeticUploadTile: View {
    let kind: CosmeticKind
    let uploading: Bool
    let onPhoto: () -> Void
    let onFile: () -> Void

    @Environment(\.theme) private var theme

    var body: some View {
        Menu {
            Button(action: onPhoto) { Label(menu: String(localized: "timeline.photo"), icon: "ph-images-regular") }
            Button(action: onFile) { Label(menu: String(localized: "composer.file"), icon: "ph-file-regular") }
        } label: {
            label
        }
        .buttonStyle(.plain)
        .disabled(uploading)
        .accessibilityLabel(String(localized: "settings.emojisStickers.upload"))
    }

    private var label: some View {
        VStack(spacing: WZ.Space.space2) {
            if uploading {
                ProgressView()
            } else {
                Image("ph-upload-simple-regular").font(.system(size: WZ.SizeIcon.lg))
            }
            Text(String(localized: "settings.emojisStickers.upload"))
                .font(.wizard(WZ.FontSize.md, .semibold))
            Text(L10n.format("settings.cosmetics.uploadLimit", CosmeticUpload.maxMegabytes(of: kind)))
                .font(.wizard(WZ.FontSize.xs))
                .foregroundStyle(theme.textMuted)
                .multilineTextAlignment(.center)
        }
        .foregroundStyle(theme.textPrimary)
        .padding(WZ.Space.space3)
        .frame(maxWidth: .infinity, minHeight: kind == .nameplate ? 96 : 132)
        .overlay {
            RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous)
                .strokeBorder(theme.textMuted.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
        }
        .contentShape(Rectangle())
    }
}

/// One cosmetic: tap to wear it, tap the worn one to take it off. Your uploads also have a menu to rename and delete.
struct CosmeticTile: View {
    let item: CosmeticPackItem
    let me: CosmeticMe
    let worn: Bool
    /// Plays the real file: the worn one and your uploads; the others show a small still
    let live: Bool
    let enabled: Bool
    let onPress: () -> Void
    var onRename: (() -> Void)? = nil
    var onDelete: (() -> Void)? = nil

    @Environment(\.theme) private var theme

    private var artHeight: CGFloat { item.kind == .nameplate ? 52 : 84 }

    @ViewBuilder
    var body: some View {
        if let onRename, let onDelete {
            card.contextMenu { actions(onRename, onDelete) }
        } else {
            card
        }
    }

    private var card: some View {
        VStack(spacing: 0) {
            wearButton
            caption
        }
        .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous)
                .strokeBorder(worn ? theme.accent : .clear, lineWidth: WZ.BorderWidth.thick)
        }
    }

    private var wearButton: some View {
        Button(action: onPress) {
            CosmeticArt(item: item, me: me, live: live)
                .frame(maxWidth: .infinity)
                .frame(height: artHeight)
                .background(theme.bgTertiary, in: RoundedRectangle(cornerRadius: WZ.Radius.md, style: .continuous))
                .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.md, style: .continuous))
                .overlay(alignment: .topTrailing) { if worn { wornMark } }
                .padding(WZ.Space.space2)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.format(worn ? "settings.cosmetics.takeOff" : "settings.cosmetics.wear", item.name))
        .accessibilityAddTraits(worn ? [.isButton, .isSelected] : .isButton)
    }

    private var wornMark: some View {
        Image("ph-check-bold")
            .font(.system(size: WZ.SizeIcon.xs))
            .foregroundStyle(.white)
            .frame(width: 20, height: 20)
            .background(theme.accent, in: Circle())
            .padding(WZ.Space.space2)
    }

    private var caption: some View {
        HStack(spacing: WZ.Space.space2) {
            Text(verbatim: item.name)
                .font(.wizard(WZ.FontSize.xs))
                .foregroundStyle(theme.textSecondary)
                .lineLimit(1)
            Spacer(minLength: 0)
            if let onRename, let onDelete { menu(onRename, onDelete) }
        }
        .padding(.leading, WZ.Space.space3)
        .padding(.trailing, onRename == nil ? WZ.Space.space3 : 0)
        .frame(minHeight: onRename == nil ? 28 : WZ.Size.touchTarget)
    }

    private func menu(_ onRename: @escaping () -> Void, _ onDelete: @escaping () -> Void) -> some View {
        Menu {
            actions(onRename, onDelete)
        } label: {
            Image("ph-dots-three-bold")
                .font(.system(size: WZ.SizeIcon.md))
                .foregroundStyle(theme.textSecondary)
                .frame(width: WZ.Size.touchTarget, height: WZ.Size.touchTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: "\(String(localized: "common.more")): \(item.name)"))
    }

    @ViewBuilder
    private func actions(_ onRename: @escaping () -> Void, _ onDelete: @escaping () -> Void) -> some View {
        Button(action: onRename) {
            Label(menu: String(localized: "settings.cosmetics.rename"), icon: "ph-pencil-simple-regular")
        }
        Button(role: .destructive, action: onDelete) {
            Label(menu: String(localized: "common.delete"), icon: "ph-trash-regular", destructive: true)
        }
    }
}

/// The picture of a cosmetic, drawn on you
private struct CosmeticArt: View {
    let item: CosmeticPackItem
    let me: CosmeticMe
    let live: Bool

    var body: some View {
        switch item.kind {
        case .decoration: DecorationArt(item: item, me: me, live: live)
        case .effect: EffectArt(item: item, live: live)
        case .nameplate: NameplateArt(item: item, me: me, live: live)
        case .profileFrame: FrameArt(item: item, me: me)
        }
    }
}

private struct DecorationArt: View {
    let item: CosmeticPackItem
    let me: CosmeticMe
    let live: Bool

    private let size: CGFloat = 40

    var body: some View {
        ZStack {
            AvatarView(name: me.name, url: me.url, id: me.id, size: size)
            if live, item.url.hasPrefix("mxc://") {
                CosmeticAnimatedImage(url: item.url)
                    .frame(width: size * 1.2, height: size * 1.2)
                    .allowsHitTesting(false)
            } else {
                CosmeticDecoration(value: .id(item.url), size: size)
            }
        }
    }
}

/// A stand-in for a profile card, for the effects to play over
private struct MiniCard: View {
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(spacing: 0) {
            theme.accent.opacity(0.55).frame(height: 26)
            theme.bgPrimary
        }
        .overlay(alignment: .topLeading) {
            Circle()
                .fill(theme.textMuted.opacity(0.5))
                .overlay(Circle().strokeBorder(theme.bgPrimary, lineWidth: 2))
                .frame(width: 26, height: 26)
                .padding(.leading, WZ.Space.space3)
                .padding(.top, 13)
        }
        .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.sm, style: .continuous))
        .padding(WZ.Space.space3)
    }
}

private struct EffectArt: View {
    let item: CosmeticPackItem
    let live: Bool

    var body: some View {
        MiniCard()
            .overlay { effect }
    }

    @ViewBuilder
    private var effect: some View {
        if !item.url.hasPrefix("mxc://") {
            BuiltinEffectPreview(id: item.url)
        } else if live {
            CosmeticAnimatedImage(url: item.url)
        } else {
            CosmeticImage(url: item.url)
        }
    }
}

private struct NameplateArt: View {
    let item: CosmeticPackItem
    let me: CosmeticMe
    let live: Bool

    private var palette: String? { item.palette ?? CosmeticPacks.nameplatePalette(.id(item.url)) }

    var body: some View {
        let color = CosmeticPacks.paletteColor(palette)
        LinearGradient(colors: [color.opacity(0.2), color.opacity(0.55)], startPoint: .leading, endPoint: .trailing)
            .overlay { art }
            .overlay(alignment: .leading) {
                Text(verbatim: me.name)
                    .font(.wizard(WZ.FontSize.sm, .bold))
                    .foregroundStyle(.white)
                    .shadow(color: .black.opacity(0.6), radius: 2)
                    .lineLimit(1)
                    .padding(.leading, WZ.Space.space4)
            }
    }

    @ViewBuilder
    private var art: some View {
        if let image = BuiltinCosmetics.nameplate(item.url)?.image {
            Image(image).resizable().scaledToFill()
        } else if live {
            CosmeticAnimatedImage(url: item.url)
        } else if item.url.hasPrefix("mxc://") {
            CosmeticImage(url: item.url, contentMode: .fill)
        }
    }
}

private struct FrameArt: View {
    let item: CosmeticPackItem
    let me: CosmeticMe

    private let size: CGFloat = 44

    var body: some View {
        let value = CosmeticPacks.parse(.profileFrame, CosmeticPacks.profileValue(of: item))
        ZStack {
            CosmeticFramePieces(value: value, layer: "back", size: size)
            AvatarView(name: me.name, url: me.url, id: me.id, size: size)
            CosmeticFramePieces(value: value, layer: "front", size: size)
        }
    }
}
