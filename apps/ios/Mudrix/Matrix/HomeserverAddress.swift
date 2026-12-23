import Foundation

/// A server address as typed into the sign-in box; `authInput.ts` in Swift
enum HomeserverAddress {
    /// The popular servers, one tap away; the web's `presetServers`
    static let popular = ["matrix.org", "mozilla.org", "unredacted.org"]

    /// The address as a URL, with https when it names no scheme
    static func url(_ input: String) -> URL? {
        let typed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty,
              let url = URL(string: typed.contains("://") ? typed : "https://\(typed)"),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              url.host?.isEmpty == false
        else { return nil }
        return url
    }

    /// The host and port, for comparing with the server part of a user id
    static func serverName(_ input: String) -> String {
        guard let url = url(input), let host = url.host else { return "" }
        let name = host.contains(":") ? "[\(host)]" : host
        return (url.port.map { "\(name):\($0)" } ?? name).lowercased()
    }

    /// The address as people write it. An http:// stays visible: it matters, and it was typed.
    static func display(_ input: String) -> String {
        guard let url = url(input) else { return input.trimmingCharacters(in: .whitespacesAndNewlines) }
        let path = url.path.hasSuffix("/") ? String(url.path.dropLast()) : url.path
        return (url.scheme?.lowercased() == "http" ? "http://" : "") + serverName(input) + path
    }

    /// Whether it is worth asking about: `matrix.o` is somebody still typing
    static func isComplete(_ input: String) -> Bool {
        guard let host = url(input)?.host?.lowercased() else { return false }
        if host == "localhost" || host.contains(":") { return true }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        if labels.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isASCIIDigit) }) {
            return labels.count == 4 && labels.allSatisfy { (Int($0) ?? 256) <= 255 }
        }
        guard labels.count >= 2, labels.allSatisfy({ !$0.isEmpty }), let last = labels.last else { return false }
        return last.count >= 2 && last.first?.isLetter == true
    }
}

private extension Character {
    var isASCIIDigit: Bool { ("0"..."9").contains(self) }
}
