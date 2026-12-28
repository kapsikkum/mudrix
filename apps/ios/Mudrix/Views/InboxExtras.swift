import SwiftUI
import MudrixCore

/// Rooms looked at for threads: the busiest ones, so the tab does not ask every room
private let threadRooms = 25
private let threadRows = 50

struct InboxThread: Identifiable {
    let room: RoomSummary
    let thread: ThreadInfo

    var id: String { "\(room.id)|\(thread.rootEventId)" }
    var time: Int { thread.latestTimestamp ?? thread.timestamp }
}

/// Which threads the Inbox tab shows, and which rooms are asked for them
enum InboxThreadList {
    /// The emptiness text for a filter: the room thread list's own words
    static func emptyKey(mine: Bool) -> String {
        mine ? "timeline.threadListEmptyMy" : "timeline.threadListEmpty"
    }

    /// The busiest rooms, plus any room with unread thread replies the server reported,
    /// whatever its activity; spaces are never asked. The busiest cap comes first, so an
    /// unread-thread room outside it still gets asked.
    static func rooms(_ joinedRooms: [RoomSummary], threadRoomIds: Set<String>) -> [RoomSummary] {
        let eligible = joinedRooms.filter { !$0.isSpace }
        let busiest = eligible
            .sorted { ($0.lastActivity ?? 0) > ($1.lastActivity ?? 0) }
            .prefix(threadRooms)
        var result = Array(busiest)
        var seen = Set(result.map(\.id))
        for room in eligible where threadRoomIds.contains(room.id) && seen.insert(room.id).inserted {
            result.append(room)
        }
        return result
    }

    /// One load's two first pages: every thread, and the participated ones. They are kept
    /// apart on purpose (see `requests`): neither page is filtered into the other.
    struct Loaded {
        let all: [InboxThread]
        let my: [InboxThread]
    }

    /// The requests one load makes: for each room, its newest threads overall and its
    /// newest participated threads, first page of each (the core pages 30 at a time).
    /// Both pages are needed because the overall page alone can miss every thread the
    /// user took part in: in a busy room the first 30 overall may contain none of them,
    /// while the participated page still starts with their newest. Asking for both keeps
    /// All a true first page and My exactly what this tab showed before the filter
    /// existed, at the cost of two requests per room, still only four at a time (the
    /// caller batches `requests` four-wide). A failed request empties only its own page.
    static func requests(rooms: [RoomSummary]) -> [(room: RoomSummary, mine: Bool)] {
        var jobs: [(room: RoomSummary, mine: Bool)] = []
        for room in rooms {
            jobs.append((room: room, mine: false))
            jobs.append((room: room, mine: true))
        }
        return jobs
    }

    /// The threads a filter shows, newest activity first, capped per filter. The cap
    /// applies after the source is picked, so a busy filter cannot crowd out the other.
    /// The My page is shown as the server returned it: it is already the participated
    /// threads, as this tab showed them before the filter existed.
    static func visible(_ loaded: Loaded, mine: Bool, limit: Int = threadRows) -> [InboxThread] {
        Array((mine ? loaded.my : loaded.all)
            .sorted { $0.time > $1.time }
            .prefix(limit))
    }
}

private struct InboxEmptyText: View {
    let text: String
    @Environment(\.theme) private var theme

    var body: some View {
        Text(text)
            .font(.wizard(WZ.FontSize.md))
            .foregroundStyle(theme.textMuted)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.vertical, WZ.Space.space10)
            .padding(.horizontal, WZ.Space.space6)
    }
}

/// Every thread across the busiest rooms, with the room thread list's All / My filter.
/// Both first pages are asked for in one load (see `InboxThreadList.requests`), so
/// switching the filter never asks the server again.
struct InboxThreadsList: View {
    @ObservedObject var roomList: RoomListModel
    /// Called with the room and the thread's root event
    let onOpen: (String, String) -> Void

    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @ObservedObject private var lastSeen = ThreadLastSeen.shared
    @Environment(\.theme) private var theme
    @State private var loaded: InboxThreadList.Loaded?
    /// The account the loaded threads belong to; another account's threads never show
    @State private var loadedUserId: String?
    @State private var mine = false

    /// Asked again when a room has new activity, not on every redraw. The account and the
    /// rooms with unread thread replies are part of the key: switching account cancels the
    /// old load, and the server's thread rooms joining the set reloads with them included.
    private var activity: Int { roomList.joinedRooms.reduce(0) { $0 + ($1.lastActivity ?? 0) } }
    private var loadKey: String {
        "\(activity)|\(session.userId ?? "")|\(roomList.threadRoomIds.sorted().joined(separator: ","))"
    }

    /// The loaded account's threads for the current filter; nil while loading, and
    /// after an account switch until the new account's load lands
    private var shownThreads: [InboxThread]? {
        guard let loaded, loadedUserId == session.userId else { return nil }
        return InboxThreadList.visible(loaded, mine: mine)
    }

    var body: some View {
        Group {
            // The load hangs off the picker, which is always here: a task on this Group
            // would restart when the rows under it change (a toggle, or rows appearing),
            // asking for the same threads again. The picker neither appears nor goes,
            // and `mine` is not part of the load key.
            Picker("", selection: $mine) {
                Text(String(localized: "timeline.threadsAll")).tag(false)
                Text(String(localized: "timeline.threadsMy")).tag(true)
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
            .task(id: loadKey) { await load() }

            if let shownThreads {
                if shownThreads.isEmpty {
                    InboxEmptyText(text: L10n.format(InboxThreadList.emptyKey(mine: mine)))
                } else {
                    ForEach(shownThreads) { row($0) }
                }
            } else {
                ProgressView().tint(theme.accent).frame(maxWidth: .infinity).padding(WZ.Space.space6)
            }
        }
    }

    private func row(_ item: InboxThread) -> some View {
        let unread = lastSeen.isUnread(item.thread, myUserId: session.userId)
        return Button { onOpen(item.room.id, item.thread.rootEventId) } label: {
            HStack(spacing: WZ.Space.space4) {
                AvatarView(name: item.room.displayName, url: item.room.avatarUrl, id: item.room.avatarId, size: WZ.SizeAvatar.sm,
                           initial: !item.room.isDirect)
                VStack(alignment: .leading, spacing: WZ.Space.space0) {
                    Text(item.thread.title.isEmpty ? item.thread.body.split(separator: "\n").first.map(String.init) ?? "" : item.thread.title)
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.textPrimary)
                    Text("\(item.room.displayName) \u{00B7} \(L10n.format("timeline.threadReplies", item.thread.replies))")
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
                .lineLimit(1)
                Spacer(minLength: 4)
                if unread {
                    Circle().fill(theme.accent).frame(width: WZ.Space.space4, height: WZ.Space.space4)
                }
                Text(verbatim: Formats.threadAge(item.time, prefs.dateFormat))
                    .font(.wizard(WZ.FontSize.xs))
                    .foregroundStyle(theme.textMuted)
            }
            .padding(WZ.Space.space4)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
    }

    private func load() async {
        guard let client = session.client else { return }
        let owner = session.userId
        let rooms = InboxThreadList.rooms(roomList.joinedRooms, threadRoomIds: roomList.threadRoomIds)
        let jobs = InboxThreadList.requests(rooms: rooms)
        var allFound: [InboxThread] = []
        var myFound: [InboxThread] = []
        // Four requests at a time across both pages, so the total in flight stays four
        // however many rooms are asked. Each request fails on its own: `try?` turns it
        // into an empty page here, leaving the other filter's threads untouched.
        for start in stride(from: 0, to: jobs.count, by: 4) {
            guard !Task.isCancelled, session.userId == owner else { return }
            let batch = jobs[start..<min(start + 4, jobs.count)]
            await withTaskGroup(of: (Bool, [InboxThread]).self) { group in
                for job in batch {
                    group.addTask {
                        let page = try? await client.threads(roomId: job.room.id, mine: job.mine)
                        return (job.mine, (page?.threads ?? []).map { InboxThread(room: job.room, thread: $0) })
                    }
                }
                for await (isMine, part) in group {
                    if isMine { myFound += part } else { allFound += part }
                }
            }
        }
        // A load asked for by an older key (activity moved on, or the account switched)
        // must not land over the newer one's threads
        guard !Task.isCancelled, session.userId == owner else { return }
        loaded = InboxThreadList.Loaded(all: allFound.sorted { $0.time > $1.time },
                                        my: myFound.sorted { $0.time > $1.time })
        loadedUserId = owner
    }
}

/// Messages saved from the message menu, with their first line fetched and decrypted
struct InboxSavedList: View {
    @ObservedObject var roomList: RoomListModel
    let onOpen: (String, String) -> Void

    @EnvironmentObject private var session: MatrixSession
    @ObservedObject private var saved = SavedMessages.shared
    @Environment(\.theme) private var theme
    /// Looked up so far; a message that could not be fetched is `.some(nil)`
    @State private var previews: [String: EventPreview?] = [:]

    var body: some View {
        Group {
            if saved.items.isEmpty {
                InboxEmptyText(text: String(localized: "inbox.emptySaved"))
            } else {
                ForEach(saved.items) { row($0) }
            }
        }
    }

    private func title(_ message: SavedMessage) -> String {
        guard let entry = previews[message.eventId] else { return "\u{2026}" }
        guard let preview = entry else { return String(localized: "inbox.savedUnavailable") }
        if preview.redacted { return String(localized: "timeline.messageDeleted") }
        return preview.body.split(separator: "\n").first.map(String.init) ?? ""
    }

    private func row(_ message: SavedMessage) -> some View {
        let room = roomList.room(id: message.roomId)
        let sender = previews[message.eventId].flatMap { $0 }?.sender ?? ""
        let subtitle = [room?.displayName ?? "", sender].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
        return HStack(spacing: WZ.Space.space4) {
            AvatarView(name: room?.displayName ?? "?", url: room?.avatarUrl, id: room?.avatarId, size: WZ.SizeAvatar.sm,
                       initial: room?.isDirect != true)
            VStack(alignment: .leading, spacing: WZ.Space.space0) {
                Text(title(message))
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.textPrimary)
                Text(subtitle)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
            .lineLimit(1)
            Spacer(minLength: 4)
            Button {
                guard let client = session.client else { return }
                Task { _ = try? await saved.toggle(client: client, roomId: message.roomId, eventId: message.eventId) }
            } label: {
                Image("ph-bookmark-simple-fill")
                    .font(.system(size: WZ.SizeIcon.sm))
                    .foregroundStyle(theme.accent)
                    .frame(width: WZ.Space.space8, height: WZ.Space.space8)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "timeline.unsaveMessage"))
        }
        .padding(WZ.Space.space4)
        .contentShape(Rectangle())
        .onTapGesture { onOpen(message.roomId, message.eventId) }
        .task(id: message.eventId) {
            guard previews[message.eventId] == nil, let client = session.client else { return }
            previews[message.eventId] = .some(await SavedMessages.resolve(client: client, roomId: message.roomId,
                                                                          eventId: message.eventId))
        }
    }
}
