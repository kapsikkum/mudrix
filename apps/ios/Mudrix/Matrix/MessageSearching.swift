import Foundation
import MudrixCore

private let looseMatch: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]

extension String {
    private var searchWords: [String] { split(whereSeparator: \.isWhitespace).map(String.init) }

    private func looseRanges(of needle: String) -> [Range<String.Index>] {
        var found: [Range<String.Index>] = []
        var start = startIndex
        while let match = range(of: needle, options: looseMatch, range: start..<endIndex), !match.isEmpty {
            found.append(match)
            start = match.upperBound
        }
        return found
    }

    /// Whether the text has every word of `query`, in any order, also inside other words
    func hasEveryWord(of query: String) -> Bool {
        query.searchWords.allSatisfy { range(of: $0, options: looseMatch) != nil }
    }

    /// Where `query` is in the text, or each of its words when they are apart; in order and never overlapping
    func matches(of query: String) -> [Range<String.Index>] {
        let phrase = looseRanges(of: query.trimmingCharacters(in: .whitespaces))
        guard phrase.isEmpty else { return phrase }
        var kept: [Range<String.Index>] = []
        for match in query.searchWords.flatMap({ looseRanges(of: $0) }).sorted(by: { $0.lowerBound < $1.lowerBound }) {
            if let last = kept.last, match.lowerBound < last.upperBound { continue }
            kept.append(match)
        }
        return kept
    }

    /// The part of the text around the first match of `query`
    func snippet(around query: String, radius: Int = 60) -> String {
        guard let match = matches(of: query).first else { return String(prefix(radius * 2)) }
        let start = index(match.lowerBound, offsetBy: -radius, limitedBy: startIndex) ?? startIndex
        let end = index(match.upperBound, offsetBy: radius, limitedBy: endIndex) ?? endIndex
        var piece = String(self[start..<end]).replacingOccurrences(of: "\n", with: " ")
        if start > startIndex { piece = "…" + piece }
        if end < endIndex { piece += "…" }
        return piece
    }
}

/// What to search for. Another one stops the search that is running; another `pass` searches for the same again.
struct MessageSearchRequest: Equatable {
    static let page = 50

    var term: String
    var limit = MessageSearchRequest.page
    var pass = false
}

/// What a search for messages has found so far
struct MessageResults {
    var request = MessageSearchRequest(term: "", limit: 0)
    var found = MessageSearch(hits: [], more: false)

    /// Searching again for the same words keeps the list as it is until the new one is complete
    func then(_ request: MessageSearchRequest, _ found: MessageSearch) -> MessageResults {
        let shortens = self.request.term == request.term && self.found.reach != nil && found.reach == nil
        return shortens ? self : MessageResults(request: request, found: found)
    }

    func isSearching(_ request: MessageSearchRequest) -> Bool {
        self.request != request || found.reach == nil
    }

    /// Nothing while these are still the results for other words
    func hits(for request: MessageSearchRequest) -> [SearchHit] {
        self.request.term == request.term ? found.hits : []
    }

    /// Once the search is over, what it could not look at
    func reach(for request: MessageSearchRequest) -> SearchReach? {
        self.request.term == request.term ? found.reach : nil
    }
}

extension MudrixClient {
    /// Searches the messages on this device, encrypted rooms included, and the server's for unencrypted rooms;
    /// in every room without `roomId`. Ends with the results that say how far back the search went.
    func messages(matching request: MessageSearchRequest, roomId: String?) -> AsyncStream<MessageSearch> {
        AsyncStream { continuation in
            let subscription = watchMessageSearch(term: request.term, roomId: roomId, limit: request.limit) { found in
                continuation.yield(found)
                if found.reach != nil { continuation.finish() }
            }
            continuation.onTermination = { _ in subscription.cancel() }
        }
    }
}

extension SearchHit {
    var displaySender: String { persona?.displayName ?? senderName ?? TimelineModel.localpart(sender) }

    var date: Date { Date(timeIntervalSince1970: TimeInterval(timestamp) / 1000) }
}

extension SearchReach {
    /// What a finished search could not look at, so "no results" isn't taken for "doesn't exist"
    func notes(date: (Date) -> String) -> [String] {
        var notes: [String] = []
        if serverFailed { notes.append(L10n.format("search.reach.serverFailed")) }
        if partialRooms > 0 {
            var older = L10n.format("search.reach.unknown")
            if let since {
                older = L10n.format("search.reach.since", date(Date(timeIntervalSince1970: TimeInterval(since) / 1000)))
            }
            notes.append(older + " " + L10n.format("search.reach.inRoom"))
        }
        if undecryptable > 0 { notes.append(L10n.plural("search.reach.undecryptable", count: undecryptable, undecryptable)) }
        return notes
    }
}
