import Foundation
import MudrixCore

/// What counts as a server worth asking for its public directory (#408), and when a wait counts
/// as a long one. An address as typed (a scheme, a path and capitals are forgiven) is reduced
/// to the server name the directory is asked for, or nil when it is not one — so the sheet can
/// say so instead of failing in the request. Mirrors Android's `ExploreServer`.
enum ExploreServer {
    /// How long a roomless load may run before the sheet says it is taking a while
    static let takingLongMs: Double = 4000

    static func isTakingLong(loading: Bool, hasRooms: Bool, elapsedMs: Double) -> Bool {
        loading && !hasRooms && elapsedMs >= takingLongMs
    }

    /// The server name (`matrix.org`, `chat.example.org:8448`, `[::1]:8448`) or nil
    static func normalize(_ input: String) -> String? {
        var rest = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !rest.isEmpty,
              !rest.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }),
              !rest.contains(where: \.isWhitespace)
        else { return nil }
        if let schemeEnd = rest.range(of: "://") {
            let scheme = rest[..<schemeEnd.lowerBound]
            guard scheme == "http" || scheme == "https" else { return nil }
            rest = String(rest[schemeEnd.upperBound...])
        }
        // A pasted address keeps only its authority: no path, query or fragment after it
        rest = String(rest.split(whereSeparator: { $0 == "/" || $0 == "?" || $0 == "#" }).first ?? "")
        guard !rest.isEmpty, !rest.contains("@") else { return nil }

        var host = rest
        var port: Int?
        if rest.hasPrefix("[") {
            guard let close = rest.firstIndex(of: "]") else { return nil }
            host = String(rest[rest.index(after: rest.startIndex)..<close])
            let tail = rest[rest.index(after: close)...]
            if !tail.isEmpty {
                guard tail.hasPrefix(":") else { return nil }
                port = Int(tail.dropFirst())
                guard port != nil else { return nil }
            }
            guard host.contains(":"), host.allSatisfy({ "0123456789abcdef:.".contains($0) }) else { return nil }
        } else {
            if let colon = rest.lastIndex(of: ":") {
                // An unbracketed second colon is an IPv6 literal without its brackets: not a server name
                if rest[..<colon].contains(":") { return nil }
                host = String(rest[..<colon])
                let portText = rest[rest.index(after: colon)...]
                guard !portText.isEmpty, portText.allSatisfy(\.isNumber), let parsed = Int(portText) else { return nil }
                port = parsed
            }
            guard isCompleteHost(host) else { return nil }
        }
        if let port, !(1...65535).contains(port) { return nil }
        let name = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        return port.map { "\(name):\($0)" } ?? name
    }

    /// Whether a host is finished enough to ask, as in `HomeserverAddress.isComplete`:
    /// `matrix.o` is somebody still typing
    private static func isCompleteHost(_ host: String) -> Bool {
        if host == "localhost" { return true }
        guard !host.isEmpty, host.count <= 253 else { return false }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        if labels.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }) {
            return labels.count == 4 && labels.allSatisfy { (Int($0) ?? 256) <= 255 }
        }
        guard labels.count >= 2 else { return false }
        let labelsOk = labels.allSatisfy { label in
            (1...63).contains(label.count) && label.first != "-" && label.last != "-"
                && label.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
        }
        guard labelsOk, let last = labels.last else { return false }
        return last.count >= 2 && last.first?.isLetter == true
    }
}

@MainActor
final class ExploreModel: ObservableObject {
    @Published private(set) var rooms: [PublicRoom] = []
    @Published private(set) var isLoading = false
    @Published private(set) var isAtEnd = false
    @Published private(set) var error: String?

    private let client: MudrixClient
    private var server: String?
    private var filter = ""
    private var next: String?
    private var searchTask: Task<Void, Never>?

    init(client: MudrixClient) {
        self.client = client
    }

    func load(server: String?, filter: String?) {
        self.server = server
        self.filter = filter?.trimmingCharacters(in: .whitespaces) ?? ""
        next = nil
        rooms = []
        isAtEnd = false
        fetch()
    }

    func loadNextPage() {
        guard !isLoading, !isAtEnd else { return }
        fetch()
    }

    private func fetch() {
        searchTask?.cancel()
        isLoading = true
        error = nil
        searchTask = Task {
            defer { isLoading = false }
            do {
                let page = try await client.publicRoomsPage(query: filter, server: server, kind: nil, limit: 30, since: next)
                guard !Task.isCancelled else { return }
                rooms += page.rooms.filter { room in !rooms.contains { $0.id == room.id } }
                next = page.next
                isAtEnd = page.next == nil
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }
}
