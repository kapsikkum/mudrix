import Combine
import Foundation
import MudrixCore

/// The GIFs starred in the picker, in Matrix account data like the web (`useGifFavourites.ts`):
/// `{ urls: [...] }` under `io.github.kapsikkum.mudrix.gif_favourites`, newest first and at most 50.
///
/// The picker kept them on this device only (`@AppStorage("gifFavourites")`) until now; `migrateLegacy`
/// folds that list into the account's once. The upstream base's event is read until the first save
/// writes the Mudrix one, as the web does.
@MainActor
final class GifFavourites: ObservableObject {
    static let shared = GifFavourites()

    /// The web's `GIF_FAVOURITES_CAP`
    static let cap = 50

    static let type = Namespace.mudrixKey("gif_favourites")
    /// Where the base this app is forked from kept them; never written
    static let upstreamType = Namespace.upstreamKey("gif_favourites")
    static let readTypes = [type, upstreamType]

    /// The device-only list the picker used before this existed
    static let legacyKey = "gifFavourites"

    /// The starred URLs, newest first
    @Published private(set) var urls: [String] = []

    private var contents: [String: JSONValue] = [:]
    /// `Combine` is imported too, so the core's watcher class is named in full
    private var subscriptions: [MudrixCore.Subscription] = []
    private var client: MudrixClient?
    private var migrated = false

    /// Follows the account's list; call when a session starts
    func start(client: MudrixClient) {
        stop()
        self.client = client
        for type in Self.readTypes {
            let subscription = client.watchAccountData(eventType: type) { [weak self] content in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    if let content { self.contents[type] = content } else { self.contents.removeValue(forKey: type) }
                    self.urls = Self.parse(Self.readTypes.compactMap { self.contents[$0] }.first)
                }
            }
            subscriptions.append(subscription)
        }
    }

    func stop() {
        subscriptions.forEach { $0.cancel() }
        subscriptions = []
        contents = [:]
        urls = []
        client = nil
        migrated = false
    }

    func isFavourite(_ url: String) -> Bool { urls.contains(url) }

    /// Stars or unstars a GIF, like the web's `toggleFavourite`: the newest goes first and the oldest falls
    /// off the end. The change is applied to the list the server has; the list on screen goes back when the
    /// account cannot be written.
    func toggle(_ url: String) async {
        guard let client, Self.isStorable(url) else { return }
        let adding = !urls.contains(url)
        urls = Self.changed(urls, url: url, adding: adding)
        do {
            let written = try await client.changeAccountData(Self.readTypes) { current in
                Self.content(Self.changed(Self.parse(current), url: url, adding: adding), previous: current)
            }
            if let written { contents[Self.type] = written }
        } catch {
            urls = Self.changed(urls, url: url, adding: !adding)
        }
    }

    /// Adds the picker's old device-only list to the account's, once, and leaves a copy on the device for
    /// older builds. Nothing is written when there is nothing to add or the account already has them.
    func migrateLegacy(defaults: UserDefaults = .standard) async {
        guard let client, !migrated else { return }
        migrated = true
        let data = defaults.data(forKey: Self.legacyKey) ?? Data()
        let legacy = Self.legacyUrls(from: data)
        guard !legacy.isEmpty else { return }
        do {
            let written = try await client.changeAccountData(Self.readTypes) { raw in
                let current = Self.parse(raw)
                let merged = Self.sanitize(current + legacy)
                guard merged != current else { return nil }
                return Self.content(merged, previous: raw)
            }
            if let written {
                contents[Self.type] = written
                urls = Self.parse(written)
            }
        } catch {
            return
        }
    }

    // MARK: Values

    /// Whether a URL may be stored: the web keeps `https://` and `mxc://` only
    static func isStorable(_ url: String) -> Bool {
        url.hasPrefix("https://") || url.hasPrefix("mxc://")
    }

    /// The URLs of a list, without duplicates, storables only, newest first and capped
    static func sanitize(_ raw: [String]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for url in raw where isStorable(url) {
            guard seen.insert(url).inserted else { continue }
            out.append(url)
            if out.count == cap { break }
        }
        return out
    }

    /// Whether starring `url` is refused because the list is full (unstarring is always allowed)
    static func isFull(_ urls: [String], adding url: String) -> Bool {
        !urls.contains(url) && urls.count >= cap
    }

    /// The URL a received picture can be starred under: a GIF stored on the homeserver unencrypted, as the web's
    /// `content.tsx` (`image/gif` and a plain `mxc://` URL)
    static func receivedGifUrl(mimetype: String?, url: String?) -> String? {
        guard mimetype == "image/gif", let url, url.hasPrefix("mxc://") else { return nil }
        return url
    }

    /// The list after starring or unstarring `url`
    static func toggled(_ urls: [String], url: String) -> [String] {
        changed(urls, url: url, adding: !urls.contains(url))
    }

    /// The list with `url` starred (first) or taken out
    static func changed(_ urls: [String], url: String, adding: Bool) -> [String] {
        guard isStorable(url) else { return urls }
        if adding { return sanitize([url] + urls) }
        return urls.filter { $0 != url }
    }

    /// The stored event for a list
    static func content(_ urls: [String], previous: JSONValue? = nil) -> JSONValue {
        let kept = sanitize(urls)
        var fields = previous?.object ?? [:]
        fields.removeValue(forKey: "urls")
        if let stored = fields["files"]?.object {
            let files = stored.filter { kept.contains($0.key) }
            if files.isEmpty {
                fields.removeValue(forKey: "files")
            } else {
                fields["files"] = .object(files)
            }
        }
        fields["urls"] = .array(kept.map { JSONValue.string($0) })
        return .object(fields)
    }

    /// The list in a stored event
    static func parse(_ value: JSONValue?) -> [String] {
        guard let fields = value?.object, let list = fields["urls"]?.array else { return [] }
        return sanitize(list.compactMap(\.string))
    }

    /// The URLs of the picker's old list: encoded GIFs, or plain strings
    static func legacyUrls(from data: Data) -> [String] {
        if let gifs = try? JSONDecoder().decode([LegacyGif].self, from: data) {
            return sanitize(gifs.map(\.url))
        }
        if let list = try? JSONDecoder().decode([String].self, from: data) {
            return sanitize(list)
        }
        return []
    }

    /// The part of the picker's old entries this needs
    private struct LegacyGif: Decodable {
        let url: String
    }
}
