import MudrixCore
import SwiftUI

struct HighlightedText: View {
    let text: String
    let query: String
    var font: Font = .wizard(WZ.FontSize.md)
    @Environment(\.theme) private var theme

    var body: some View {
        Text(attributed).font(font)
    }

    private var attributed: AttributedString {
        var result = AttributedString()
        var end = text.startIndex
        for match in text.matches(of: query) {
            var part = AttributedString(String(text[match]))
            part.foregroundColor = theme.accent
            part.inlinePresentationIntent = .stronglyEmphasized
            result += AttributedString(String(text[end..<match.lowerBound]))
            result += part
            end = match.upperBound
        }
        result += AttributedString(String(text[end...]))
        return result
    }
}

/// What a finished search could not look at
private struct ReachNotes: View {
    let reach: SearchReach

    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    var body: some View {
        let notes = reach.notes { Formats.abbreviatedDateTime($0, prefs.dateFormat, prefs.timeFormat) }
        VStack(alignment: .leading, spacing: WZ.Space.space2) {
            ForEach(notes, id: \.self) { Text(verbatim: $0) }
        }
        .font(.wizard(WZ.FontSize.sm))
        .foregroundStyle(theme.textMuted)
    }
}

private extension View {
    /// Keeps `results` at what is found for `request`, with a pause while it is being typed
    func searchesMessages(_ request: MessageSearchRequest, client: MudrixClient?, roomId: String? = nil,
                          results: Binding<MessageResults>) -> some View {
        task(id: request) {
            guard let client, !request.term.isEmpty else {
                results.wrappedValue = MessageResults()
                return
            }
            if results.wrappedValue.request.term != request.term {
                try? await Task.sleep(for: .milliseconds(400))
            }
            guard !Task.isCancelled else { return }
            for await found in client.messages(matching: request, roomId: roomId) {
                results.wrappedValue = results.wrappedValue.then(request, found)
            }
        }
    }
}

/// A message as the room search shows it
private struct SearchEntry: Identifiable {
    let id: String
    let eventId: String
    var threadRoot: String?
    let sender: String
    let senderName: String
    let senderAvatarUrl: String?
    let personaAccountName: String?
    let timestamp: Date
    let summary: String

    init?(_ entry: ChatEntry) {
        guard let eventId = entry.eventId else { return nil }
        id = entry.id
        self.eventId = eventId
        sender = entry.sender
        senderName = entry.senderName
        senderAvatarUrl = entry.senderAvatarUrl
        personaAccountName = entry.personaAccountName
        timestamp = entry.timestamp
        summary = entry.summary
    }

    init?(threadReply hit: SearchHit) {
        guard let root = hit.threadRoot else { return nil }
        id = hit.eventId
        eventId = hit.eventId
        threadRoot = root
        sender = hit.sender
        senderName = hit.displaySender
        senderAvatarUrl = hit.persona.avatar(or: hit.senderAvatar)
        personaAccountName = hit.persona?.displayName == nil ? nil : hit.senderName ?? hit.sender
        timestamp = hit.date
        summary = hit.body
    }
}

struct RoomSearchView: View {
    /// How many of the room's newest results are looked through for thread replies
    private static let threadReplies = 300

    let room: RoomSummary
    let client: MudrixClient
    /// Gets an event ID, and the first message of its thread for a thread reply
    let onJump: (String, String?) -> Void

    @StateObject private var model: TimelineModel
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme
    @State private var query = ""
    @State private var stored = MessageResults()
    @FocusState private var searchFocused: Bool

    init(room: RoomSummary, client: MudrixClient, onJump: @escaping (String, String?) -> Void) {
        self.room = room
        self.client = client
        self.onJump = onJump
        _model = StateObject(wrappedValue: TimelineModel(
            client: client, roomId: room.id, onlyTypes: [.text, .notice, .emote, .file, .image, .video, .audio, .location]))
    }

    private var needle: String { query.trimmingCharacters(in: .whitespaces) }

    /// The room's own messages leave thread replies out. Searched again once the whole room has been loaded.
    private var storedRequest: MessageSearchRequest {
        MessageSearchRequest(term: needle, limit: Self.threadReplies, pass: model.reachedStart)
    }

    private var searching: Bool { !model.reachedStart || stored.isSearching(storedRequest) }

    private var results: [SearchEntry] {
        guard !needle.isEmpty else { return [] }
        let messages: [SearchEntry] = model.entries.reversed().compactMap { entry in
            guard entry.summary.hasEveryWord(of: needle) || entry.senderName.hasEveryWord(of: needle) else { return nil }
            return SearchEntry(entry)
        }
        let known = Set(messages.map(\.eventId))
        let replies: [SearchEntry] = stored.hits(for: storedRequest).compactMap { hit in
            known.contains(hit.eventId) ? nil : SearchEntry(threadReply: hit)
        }
        return replies.isEmpty ? messages : (messages + replies).sorted { $0.timestamp > $1.timestamp }
    }

    var body: some View {
        let results = results
        List {
            ForEach(results) { entry in
                Button { onJump(entry.eventId, entry.threadRoot) } label: { row(entry) }
                    .buttonStyle(.plain)
                    .listRowBackground(theme.bgSecondary)
            }
            if !needle.isEmpty {
                footer(isEmpty: results.isEmpty)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(theme.bgSecondary)
        .overlay {
            if needle.isEmpty {
                EmptyState(title: String(localized: "search.title"), image: "ph-magnifying-glass-regular",
                           description: String(localized: "search.roomHint"))
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: String(localized: "search.thisRoom"))
        .searchFocused($searchFocused)
        .autocorrectionDisabled()
        .navigationTitle(String(localized: "common.search"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.start() }
        .searchesMessages(storedRequest, client: client, roomId: room.id, results: $stored)
        .task {
            try? await Task.sleep(for: .milliseconds(400))
            searchFocused = true
        }
    }

    private func row(_ entry: SearchEntry) -> some View {
        HStack(alignment: .top, spacing: WZ.Space.space4) {
            AvatarView(name: entry.senderName, url: entry.senderAvatarUrl, id: entry.sender, size: WZ.SizeAvatar.sm)
            VStack(alignment: .leading, spacing: WZ.Space.space1) {
                HStack {
                    HighlightedText(text: entry.senderName, query: needle, font: .wizard(WZ.FontSize.md, .semibold))
                    if let account = entry.personaAccountName {
                        Text(L10n.plain("timeline.personaVia", account))
                            .font(.wizard(WZ.FontSize.xs))
                            .foregroundStyle(theme.textMuted)
                            .lineLimit(1)
                    }
                    Spacer()
                    Text(verbatim: Formats.abbreviatedDateTime(entry.timestamp, prefs.dateFormat, prefs.timeFormat))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
                HighlightedText(text: entry.summary.snippet(around: needle), query: needle)
                    .foregroundStyle(theme.textPrimary)
                    .lineLimit(3)
            }
        }
        .padding(.vertical, WZ.Space.space1)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private func footer(isEmpty: Bool) -> some View {
        if searching {
            HStack(spacing: WZ.Space.space4) {
                ProgressView()
                Text(String(localized: "search.searchingOlder")).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
            }
            .frame(maxWidth: .infinity)
            .padding(WZ.Space.space6)
            .task(id: needle) {
                while !Task.isCancelled && !model.reachedStart {
                    await model.paginateBackwards()
                    try? await Task.sleep(for: .milliseconds(100))
                }
            }
        } else {
            VStack(spacing: WZ.Space.space4) {
                if isEmpty {
                    Text(String(localized: "search.noResults")).font(.wizard(WZ.FontSize.md)).foregroundStyle(theme.textMuted)
                        .frame(maxWidth: .infinity)
                        .padding(WZ.Space.space8)
                }
                // The whole room is loaded by now, so only unreadable messages are left out
                if let unreadable = stored.reach(for: storedRequest)?.undecryptable, unreadable > 0 {
                    ReachNotes(reach: SearchReach(partialRooms: 0, undecryptable: unreadable, serverFailed: false))
                }
            }
        }
    }
}

/// What this account searched for lately, shown over the list until something is typed
struct RecentSearchesView: View {
    let userId: String?
    let onPick: (String) -> Void

    @Environment(\.theme) private var theme
    @State private var terms: [String]

    init(userId: String?, onPick: @escaping (String) -> Void) {
        self.userId = userId
        self.onPick = onPick
        _terms = State(initialValue: RecentSearches.all(for: userId))
    }

    var body: some View {
        if !terms.isEmpty {
            List {
                Section(String(localized: "search.global.recent")) {
                    ForEach(terms, id: \.self) { term in
                        Button { onPick(term) } label: { row(term, icon: "ph-clock-counter-clockwise-regular") }
                            .buttonStyle(.plain)
                    }
                    Button {
                        if let userId { RecentSearches.forget(userId) }
                        terms = []
                    } label: { row(String(localized: "common.clear"), icon: "ph-trash-regular") }
                        .buttonStyle(.plain)
                }
            }
            .scrollContentBackground(.hidden)
            .background(theme.bgPrimary)
        }
    }

    private func row(_ text: String, icon: String) -> some View {
        HStack(spacing: WZ.Space.space5) {
            Image(icon).foregroundStyle(theme.textMuted)
            Text(verbatim: text).font(.wizard(WZ.FontSize.lg)).foregroundStyle(theme.textPrimary).lineLimit(1)
            Spacer()
        }
        .contentShape(Rectangle())
    }
}

struct GlobalSearchResults: View {
    @ObservedObject var roomList: RoomListModel
    let query: String

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var notifier: MessageNotifier
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.roomOpener) private var roomOpener
    @Environment(\.theme) private var theme
    @State private var messages = MessageResults()
    @State private var wanted = MessageSearchRequest(term: "")

    private var prefix: Character? { query.first.flatMap { "#@*".contains($0) ? $0 : nil } }
    private var text: String {
        var trimmed = query.trimmingCharacters(in: .whitespaces)
        if prefix != nil { trimmed.removeFirst() }
        return trimmed.trimmingCharacters(in: .whitespaces)
    }

    private var request: MessageSearchRequest {
        let term = prefix == nil && text.count >= 2 ? text : ""
        return wanted.term == term ? wanted : MessageSearchRequest(term: term)
    }

    private func rank<T>(_ items: [T], name: (T) -> String) -> [T] {
        guard !text.isEmpty else { return items }
        let lower = text.lowercased()
        let matching = items.filter { name($0).lowercased().contains(lower) }
        return matching.filter { name($0).lowercased().hasPrefix(lower) }
            + matching.filter { !name($0).lowercased().hasPrefix(lower) }
    }

    private var rooms: [RoomSummary] {
        let all = roomList.allJoinedRooms
        switch prefix {
        case "#": return rank(all.filter { !$0.isDirect }, name: \.displayName)
        case "@": return rank(all.filter(\.isDirect), name: \.displayName)
        case "*": return []
        default: return rank(all, name: \.displayName)
        }
    }

    private var spaces: [SpaceSummary] {
        guard prefix == nil || prefix == "*" else { return [] }
        return rank(roomList.spaces, name: \.name)
    }

    var body: some View {
        let rooms = Array(rooms.prefix(prefix == nil ? 12 : 40))
        let spaces = Array(spaces.prefix(8))
        List {
            if !rooms.isEmpty {
                Section(String(localized: "search.roomsAndDms")) {
                    ForEach(rooms) { room in
                        Button {
                            keepSearch()
                            openRoom(room.id, notifier: notifier)
                        } label: { roomRow(room) }
                            .buttonStyle(.plain)
                    }
                }
            }
            if !spaces.isEmpty {
                Section(String(localized: "room.settings.permissions.groups.spaces")) {
                    ForEach(spaces) { space in
                        let label = row(name: space.name, avatarUrl: space.avatarUrl, id: space.id, isSpace: true, initial: true, icon: "ph-squares-four-regular")
                        if prefs.navigationStyle == .rail {
                            Button {
                                keepSearch()
                                roomOpener.open(space.id, true)
                            } label: { label }
                                .buttonStyle(.plain)
                        } else {
                            NavigationLink(value: Route.space(space.id)) { label }
                                .simultaneousGesture(TapGesture().onEnded { keepSearch() })
                        }
                    }
                }
            }
            if !request.term.isEmpty {
                messageSection
            }
            if rooms.isEmpty && spaces.isEmpty && request.term.isEmpty {
                Text(String(localized: "common.noResults")).font(.wizard(WZ.FontSize.md)).foregroundStyle(theme.textMuted)
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(theme.bgPrimary)
        .searchesMessages(request, client: session.client, results: $messages)
    }

    private var messageSection: some View {
        let hits = messages.hits(for: request)
        return Section {
            ForEach(hits, id: \.self) { hit in
                Button { show(hit) } label: { messageRow(hit) }
                    .buttonStyle(.plain)
            }
            if messages.isSearching(request) {
                ProgressView().frame(maxWidth: .infinity)
            } else if hits.isEmpty {
                Text(String(localized: "search.noResults")).font(.wizard(WZ.FontSize.md)).foregroundStyle(theme.textMuted)
            } else if messages.found.more {
                Button(String(localized: "room.header.loadMoreResults")) {
                    wanted = MessageSearchRequest(term: request.term, limit: request.limit + MessageSearchRequest.page)
                }
                .frame(maxWidth: .infinity)
            }
        } header: {
            Text(String(localized: "room.settings.permissions.groups.messages")).settingsFootnote()
        } footer: {
            if let reach = messages.reach(for: request) { ReachNotes(reach: reach) }
        }
    }

    private func keepSearch() { RecentSearches.add(query, for: session.userId) }

    private func show(_ hit: SearchHit) {
        keepSearch()
        if let root = hit.threadRoot {
            notifier.replyToFocus = (root, hit.eventId)
            notifier.threadToOpen = (hit.roomId, root)
            notifier.eventToFocus = nil
        } else {
            notifier.threadToOpen = nil
            notifier.eventToFocus = (hit.roomId, hit.eventId)
        }
        openRoom(hit.roomId, notifier: notifier)
    }

    private func roomRow(_ room: RoomSummary) -> some View {
        row(name: room.displayName, avatarUrl: room.avatarUrl, id: room.avatarId, isSpace: false, initial: !room.isDirect,
            icon: room.isDirect ? "ph-user-regular" : room.isVoice ? "ph-speaker-high-regular" : "ph-hash-straight-regular")
    }

    private func row(name: String, avatarUrl: String?, id: String, isSpace: Bool, initial: Bool, icon: String) -> some View {
        HStack(spacing: WZ.Space.space5) {
            AvatarView(name: name, url: avatarUrl, id: id, size: WZ.SizeAvatar.md, cornerRadius: isSpace ? 9 : nil,
                       initial: initial)
            HighlightedText(text: name, query: text, font: .wizard(WZ.FontSize.lg, .medium))
                .foregroundStyle(theme.textPrimary)
                .lineLimit(1)
            Spacer()
            Image(icon)
                .font(.system(size: WZ.SizeIcon.xs, weight: .semibold))
                .foregroundStyle(theme.textMuted)
        }
        .contentShape(Rectangle())
    }

    private func messageRow(_ hit: SearchHit) -> some View {
        let room = roomList.room(id: hit.roomId)?.displayName ?? hit.roomName ?? hit.roomId
        // A direct chat is named after the person who wrote it
        let title = hit.displaySender == room ? room : "\(hit.displaySender) · \(room)"
        return VStack(alignment: .leading, spacing: WZ.Space.space1) {
            HStack {
                Text(verbatim: title).font(.wizard(WZ.FontSize.sm, .semibold)).foregroundStyle(theme.textMuted).lineLimit(1)
                Spacer()
                Text(verbatim: Formats.abbreviatedDate(hit.date, prefs.dateFormat) + " " + Formats.time(hit.date, prefs.timeFormat)).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
            }
            HighlightedText(text: hit.body.snippet(around: text), query: text)
                .foregroundStyle(theme.textPrimary)
                .lineLimit(3)
        }
        .contentShape(Rectangle())
    }
}
