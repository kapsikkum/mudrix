import MudrixCore
import SwiftUI

struct GiphyGif: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let url: String
    let previewUrl: String
    let width: Int
    let height: Int
}

/// The categories under a service's results while nothing is searched: each searches its English term (both services
/// search best in English) and shows a translated label and an icon
private struct GifCategory: Identifiable, Hashable {
    let id: String
    let term: String
    let icon: String

    static let all = [
        GifCategory(id: "hello", term: "hello", icon: "hand-waving"),
        GifCategory(id: "lol", term: "lol", icon: "smiley"),
        GifCategory(id: "love", term: "love", icon: "heart"),
        GifCategory(id: "birthday", term: "happy birthday", icon: "cake"),
        GifCategory(id: "thanks", term: "thank you", icon: "hands-praying"),
        GifCategory(id: "excited", term: "excited", icon: "confetti"),
        GifCategory(id: "yes", term: "yes", icon: "thumbs-up"),
        GifCategory(id: "no", term: "no", icon: "thumbs-down"),
        GifCategory(id: "goodMorning", term: "good morning", icon: "sun"),
        GifCategory(id: "goodNight", term: "good night", icon: "moon"),
        GifCategory(id: "sad", term: "sad", icon: "smiley-sad"),
        GifCategory(id: "facepalm", term: "facepalm", icon: "smiley-x-eyes"),
        GifCategory(id: "applause", term: "applause", icon: "hands-clapping"),
        GifCategory(id: "hug", term: "hug", icon: "hand-heart"),
        GifCategory(id: "sorry", term: "sorry", icon: "smiley-nervous"),
        GifCategory(id: "shrug", term: "shrug", icon: "smiley-meh"),
    ]

    var label: String { NSLocalizedString("composer.gifCategories.\(id)", comment: "") }
}

struct GifPicker: View {
    /// Set by the docked picker, which has its own search field
    var search: String? = nil
    let onPick: (GiphyGif) async -> Void

    /// Both services' keys are set at build time (GIPHY_API_KEY / KLIPY_API_KEY in Config/Secrets.xcconfig, see
    /// docs/SECRETS.md); a service with an empty key is not offered
    private static var providers: [GifProvider] { GifProvider.allCases.filter(\.isConfigured) }
    private static let api = "https://api.giphy.com/v1/gifs"

    @Environment(\.theme) private var theme
    @AppStorage("gifConsent") private var consented = false
    /// The starred GIFs live in the account's data (`GifFavourites`), not on this device
    @ObservedObject private var favourites = GifFavourites.shared
    @EnvironmentObject private var session: MatrixSession
    @State private var provider = GifProvider.giphy
    @State private var ownSearch = ""
    /// The category browsed while nothing is searched; nil is trending
    @State private var category: GifCategory?
    @State private var shelf = Shelf.feed
    @State private var recent: [GiphyGif] = []
    @State private var results: [GiphyGif] = []
    @State private var loading = false
    @State private var sending = false

    /// What the grid shows: a service's trending or searched GIFs, the starred ones, or the ones sent from here
    private enum Shelf {
        case feed
        case favourites
        case recent
    }

    private var showFavourites: Bool { shelf == .favourites }
    private var inPanel: Bool { search != nil }
    private var query: String { (search ?? ownSearch).trimmingCharacters(in: .whitespaces) }
    /// What the feed loads: the search, else the category's term, else (empty) trending
    private var term: String { query.isEmpty ? category?.term ?? "" : query }

    /// The provider in use: the chosen one, or the only configured one (a tab whose service has no key falls back)
    private var activeProvider: GifProvider {
        Self.providers.contains(provider) ? provider : (Self.providers.first ?? .giphy)
    }

    /// A favourite is only its URL, as the web's `favouriteGifItem`: no Giphy id or dimensions
    private var favouriteGifs: [GiphyGif] {
        favourites.urls.map { url in
            GiphyGif(id: url, title: String(localized: "composer.gif"), url: url, previewUrl: url, width: 0, height: 0)
        }
    }

    var body: some View {
        if Self.providers.isEmpty {
            VStack(spacing: WZ.Space.space5) {
                Image("ph-images-regular").font(.system(size: WZ.SizeIcon.xxl)).foregroundStyle(theme.textMuted)
                Text(String(localized: "composer.gifNotConfiguredTooltip"))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textMuted)
                    .multilineTextAlignment(.center)
            }
            .padding(WZ.Space.space8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if !consented {
            VStack(spacing: WZ.Space.space5) {
                Image("ph-images-regular").font(.system(size: WZ.SizeIcon.xxl)).foregroundStyle(theme.accent)
                Text(String(localized: "composer.gifConsentTitle"))
                    .font(.wizard(WZ.FontSize.xl, .bold))
                    .foregroundStyle(theme.textPrimary)
                Text(String(localized: "composer.gifConsentBody"))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textMuted)
                    .multilineTextAlignment(.center)
                Button(String(localized: "composer.gifConsentEnable")) { consented = true }
                    .buttonStyle(PrimaryButtonStyle())
                    .frame(maxWidth: WZ.Size.sidebar)
            }
            .padding(WZ.Space.space8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            VStack(spacing: WZ.Space.space0) {
                providerTabs
                if !inPanel {
                HStack(spacing: WZ.Space.space0) {
                    SearchBar(text: $ownSearch, prompt: activeProvider == .giphy ? "composer.searchGiphy" : "composer.searchKlipy")
                    Button {
                        shelf = showFavourites ? .feed : .favourites
                    } label: {
                        Image(showFavourites ? "ph-star-fill" : "ph-star-regular")
                            .font(.system(size: WZ.SizeIcon.md))
                            .frame(width: WZ.Size.touchTarget, height: WZ.Size.touchTarget)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(showFavourites ? theme.accent : theme.textMuted)
                    .padding(.trailing, WZ.Space.space3)
                    .accessibilityLabel(String(localized: "nav.favourites"))
                    .accessibilityAddTraits(showFavourites ? [.isButton, .isSelected] : .isButton)
                }
                }
                ZStack {
                    switch shelf {
                    case .feed: grid(results)
                    case .favourites: favouritesGrid
                    case .recent: grid(recent)
                    }
                    if shelf == .favourites && favourites.urls.isEmpty {
                        emptyShelf(String(localized: "composer.noFavourites"))
                    } else if shelf == .recent && recent.isEmpty {
                        emptyShelf(String(localized: "composer.noRecent"))
                    } else if shelf == .feed && loading && results.isEmpty {
                        ProgressView().tint(theme.accent)
                    }
                    if sending {
                        ProgressView(String(localized: "composer.sendingGif"))
                            .padding(WZ.Space.space7)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
                    }
                }
                if shelf == .feed && query.isEmpty {
                    categoryBar
                }
                // The provider's credit line, as on the web
                Text(L10n.format("composer.poweredBy", activeProvider.title))
                    .font(.wizard(WZ.FontSize.xs, .semibold))
                    .foregroundStyle(theme.textMuted)
                    .padding(.vertical, WZ.Space.space3)
            }
            .task(id: "\(activeProvider.id)|\(term)") {
                if !query.isEmpty { try? await Task.sleep(for: .milliseconds(350)) }
                guard !Task.isCancelled else { return }
                await load()
            }
            .task(id: session.userId ?? "") {
                recent = GifRecent.load(userId: session.userId ?? "")
            }
        }
    }

    /// Trending, then the categories, as small icon buttons
    private var categoryBar: some View {
        PickerBar {
            PickerBarButton(label: String(localized: "composer.trending"), selected: category == nil, action: { category = nil }) {
                Icon("trend-up", size: WZ.SizeIcon.md)
            }
            ForEach(GifCategory.all) { entry in
                PickerBarButton(label: entry.label, selected: category == entry, action: { category = entry }) {
                    Icon(entry.icon, size: WZ.SizeIcon.md)
                }
            }
        }
        .padding(.horizontal, WZ.Space.space4)
        .padding(.top, WZ.Space.space3)
    }

    private func emptyShelf(_ text: String) -> some View {
        Text(text)
            .font(.wizard(WZ.FontSize.md))
            .foregroundStyle(theme.textMuted)
            .multilineTextAlignment(.center)
            .padding(WZ.Space.space9)
    }

    /// GIPHY and KLIPY side by side, then Recent; a service with no key in this build is not offered
    private var providerTabs: some View {
        HStack(spacing: WZ.Space.space2) {
            if Self.providers.count > 1 {
                ForEach(Self.providers) { option in
                    let active = option == activeProvider && shelf == .feed
                    tab(option.title, active: active) {
                        if option != activeProvider { results = [] }
                        provider = option
                        shelf = .feed
                    }
                }
            }
            tab(String(localized: "composer.gifTabRecent"), active: shelf == .recent) {
                shelf = .recent
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, WZ.Space.space5)
        .padding(.top, WZ.Space.space3)
    }

    private func tab(_ title: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.wizard(WZ.FontSize.sm, active ? .semibold : .regular))
                .foregroundStyle(active ? theme.textPrimary : theme.textMuted)
                .padding(.horizontal, WZ.Space.space5)
                .frame(height: WZ.Space.space8)
                .background(active ? theme.fill : .clear, in: Capsule())
                .frame(minHeight: WZ.Size.touchTarget)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? [.isButton, .isSelected] : .isButton)
    }

    private func grid(_ gifs: [GiphyGif]) -> some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: WZ.Space.space3), GridItem(.flexible(), spacing: WZ.Space.space3)], spacing: WZ.Space.space3) {
                ForEach(gifs) { gif in
                    RemoteAnimatedImage(url: gif.previewUrl)
                        .aspectRatio(gif.width > 0 && gif.height > 0 ? CGFloat(gif.width) / CGFloat(gif.height) : 1, contentMode: .fit)
                        .frame(maxWidth: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                        // A Button around the UIKit image view misses taps, so the cell takes them
                        .allowsHitTesting(false)
                        .contentShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                        .onTapGesture {
                            send(gif)
                        }
                        .accessibilityAddTraits(.isButton)
                        .overlay(alignment: .topTrailing) {
                            let isFavourite = favourites.isFavourite(gif.url)
                            Button {
                                Task { await favourites.toggle(gif.url) }
                            } label: {
                                Image(isFavourite ? "ph-star-fill" : "ph-star-regular")
                                    .font(.system(size: WZ.SizeIcon.xs, weight: .semibold))
                                    .foregroundStyle(isFavourite ? theme.warningColor : theme.textOnAccent)
                                    .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                                    .background(theme.overlay, in: Circle())
                            }
                            .padding(WZ.Space.space2)
                            .accessibilityLabel(isFavourite ? String(localized: "room.removeFavourite") : String(localized: "room.addFavourite"))
                        }
                        .accessibilityLabel(gif.title)
                }
            }
            .padding(.horizontal, WZ.Space.space5)
        }
    }

    /// The starred GIFs: square tiles drawn from their URL alone, since only the URL is kept
    private var favouritesGrid: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: WZ.Space.space3), GridItem(.flexible(), spacing: WZ.Space.space3)], spacing: WZ.Space.space3) {
                ForEach(favouriteGifs) { gif in
                    RemoteAnimatedImage(url: gif.previewUrl)
                        .aspectRatio(1, contentMode: .fit)
                        .frame(maxWidth: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                        // A Button around the UIKit image view misses taps, so the cell takes them
                        .allowsHitTesting(false)
                        .contentShape(RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
                        .onTapGesture {
                            send(gif)
                        }
                        .accessibilityAddTraits(.isButton)
                        .overlay(alignment: .topTrailing) {
                            Button {
                                Task { await favourites.toggle(gif.url) }
                            } label: {
                                Image("ph-star-fill")
                                    .font(.system(size: WZ.SizeIcon.xs, weight: .semibold))
                                    .foregroundStyle(theme.warningColor)
                                    .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                                    .background(theme.overlay, in: Circle())
                            }
                            .padding(WZ.Space.space2)
                            .accessibilityLabel(String(localized: "room.removeFavourite"))
                        }
                        .accessibilityLabel(gif.title)
                }
            }
            .padding(.horizontal, WZ.Space.space5)
        }
    }

    private func send(_ gif: GiphyGif) {
        guard !sending else { return }
        // Recorded before it is sent: picking closes the picker
        recent = GifRecent.record(gif, userId: session.userId ?? "")
        Task {
            sending = true
            await onPick(gif)
            sending = false
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        let query = term
        if activeProvider == .klipy {
            results = query.isEmpty ? await GifApi.klipyTrending() : await GifApi.klipySearch(query)
            return
        }
        let key = GifProvider.giphy.key
        guard !key.isEmpty else {
            results = []
            return
        }
        let endpoint = query.isEmpty
            ? "\(Self.api)/trending?api_key=\(key)&limit=30"
            : "\(Self.api)/search?q=\(query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")&api_key=\(key)&limit=30"
        guard let url = URL(string: endpoint),
              let (data, _) = try? await URLSession.shared.data(from: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let items = json["data"] as? [[String: Any]] else { return }
        results = items.compactMap { item in
            guard let id = item["id"] as? String, let images = item["images"] as? [String: [String: Any]] else { return nil }
            let full = images["downsized"] ?? images["original"]
            let preview = images["fixed_width"] ?? full
            guard let url = full?["url"] as? String, let previewUrl = preview?["url"] as? String else { return nil }
            return GiphyGif(id: id, title: item["title"] as? String ?? String(localized: "composer.gif"), url: url, previewUrl: previewUrl,
                            width: Int(full?["width"] as? String ?? "") ?? 200,
                            height: Int(full?["height"] as? String ?? "") ?? 200)
        }
    }
}

struct RemoteAnimatedImage: View {
    let url: String
    @Environment(\.theme) private var theme
    @Environment(\.mediaLoader) private var mediaLoader
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image { AnimatedImageView(image: image) } else { theme.fill }
        }
        .task(id: url) {
            // A GIF favourited from a message lives on the homeserver, where only the account can fetch it
            if url.hasPrefix("mxc://") {
                let source: MediaSource = .object(["url": .string(url)])
                image = await mediaLoader?.image(for: source, thumbnailSize: nil, animated: true)
                return
            }
            guard let url = URL(string: url), let (data, _) = try? await URLSession.shared.data(from: url) else { return }
            image = AnimatedImage.image(from: data, animated: true)
        }
    }
}
