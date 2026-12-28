import SwiftUI
import MudrixCore

private enum ThreadSort: String {
    case activity, newest
}

struct ThreadListView: View {
    let room: RoomSummary
    let client: MudrixClient
    var unreads: [String: ThreadUnread] = [:]
    let onMarkRead: (String) -> Void
    let onOpen: (String) -> Void

    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @AppStorage("threadSort") private var sort: ThreadSort = .activity
    @State private var mine = false
    @State private var threads: [ThreadInfo] = []
    @State private var next: String?
    @State private var loading = true
    @State private var error: String?

    private var sorted: [ThreadInfo] {
        threads.sorted { time(of: $0) > time(of: $1) }
    }

    private func time(of thread: ThreadInfo) -> Int {
        sort == .newest ? thread.timestamp : thread.latestTimestamp ?? thread.timestamp
    }

    var body: some View {
        NavigationStack {
            List {
                Picker("", selection: $mine) {
                    Text(String(localized: "timeline.threadsAll")).tag(false)
                    Text(String(localized: "timeline.threadsMy")).tag(true)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())

                if let error {
                    StatusText(text: error).listRowBackground(Color.clear)
                } else if threads.isEmpty && !loading {
                    Text(String(localized: mine ? "timeline.threadListEmptyMy" : "timeline.threadListEmpty"))
                        .font(.wizard(WZ.FontSize.md))
                        .foregroundStyle(theme.textMuted)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, WZ.Space.space8)
                        .listRowBackground(Color.clear)
                }
                ForEach(sorted, id: \.rootEventId) { thread in
                    Button { onOpen(thread.rootEventId) } label: {
                        ThreadRow(thread: thread, roomId: room.id, time: time(of: thread), unread: unreads[thread.rootEventId])
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(theme.groupedRow)
                    .contextMenu {
                        if unreads[thread.rootEventId] != nil {
                            Button { onMarkRead(thread.rootEventId) } label: {
                                Label(String(localized: "common.markRead"), systemImage: "envelope.open")
                            }
                        }
                    }
                    .onAppear {
                        if thread.rootEventId == sorted.last?.rootEventId, next != nil { Task { await load(more: true) } }
                    }
                }
                if loading {
                    ProgressView().tint(theme.accent)
                        .frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(theme.groupedBackground.ignoresSafeArea())
            .navigationTitle(String(localized: "timeline.threads"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Picker(String(localized: "roomList.sort"), selection: $sort) {
                            Text(String(localized: "timeline.threadsSortActivity")).tag(ThreadSort.activity)
                            Text(String(localized: "timeline.threadsSortNewest")).tag(ThreadSort.newest)
                        }
                        .pickerStyle(.inline)
                    } label: {
                        Image.ph("sort-ascending")
                    }
                    .accessibilityLabel(String(localized: "roomList.sort"))
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "common.done")) { dismiss() }
                }
            }
            .tint(theme.control)
        }
        .task(id: mine) { await load(more: false) }
    }

    private func load(more: Bool) async {
        if !more {
            threads = []
            next = nil
        }
        loading = true
        error = nil
        defer { loading = false }
        do {
            let page = try await client.threads(roomId: room.id, mine: mine, from: more ? next : nil)
            threads += page.threads.filter { new in !threads.contains { $0.rootEventId == new.rootEventId } }
            next = page.next
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct ThreadRow: View {
    let thread: ThreadInfo
    let roomId: String
    let time: Int
    let unread: ThreadUnread?
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @Environment(\.roomRoles) private var roomRoles
    @EnvironmentObject private var prefs: AppPreferences
    @State private var name: String?
    @State private var avatarUrl: String?
    @State private var latestName: String?

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space2) {
            HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space3) {
                Text(thread.title.isEmpty ? String(localized: "timeline.threadPanel") : thread.title)
                    .font(.wizard(WZ.FontSize.lg, unread == nil ? .medium : .bold))
                    .foregroundStyle(theme.textPrimary)
                    .lineLimit(thread.preview.isEmpty ? 2 : 1)
                Spacer(minLength: WZ.Space.space0)
                Text(verbatim: Formats.threadAge(time, prefs.dateFormat))
                    .font(.wizard(WZ.FontSize.xs))
                    .foregroundStyle(theme.textMuted)
                    .lineLimit(1)
                    .fixedSize()
                if let unread { UnreadDot(mention: unread.mentions > 0) }
            }
            if !thread.preview.isEmpty {
                Text(thread.preview)
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textMuted)
                    .lineLimit(1)
            }
            HStack(spacing: WZ.Space.space4) {
                CosmeticAvatar(userId: thread.sender, name: rootName, url: thread.persona.avatar(or: avatarUrl), size: WZ.SizeAvatar.xs)
                Text(rootName)
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(roomRoles.color(of: thread.sender) ?? theme.textPrimary)
                    .lineLimit(1)
                HStack(spacing: WZ.Space.space2) {
                    Image.ph("chat-dots")
                        .resizable()
                        .frame(width: WZ.SizeIcon.sm, height: WZ.SizeIcon.sm)
                    Text(verbatim: "\(thread.replies)")
                        .font(.wizard(WZ.FontSize.sm))
                }
                .fixedSize()
                .foregroundStyle(theme.textMuted)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(L10n.format("timeline.threadReplies", thread.replies))
                if let latestSender = thread.latestSender, let latestTitle = thread.latestTitle {
                    Text("\(thread.latestPersona?.displayName ?? latestName ?? latestSender): \(latestTitle)")
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                        .lineLimit(1)
                }
            }
        }
        .padding(.vertical, WZ.Space.space2)
        .contentShape(Rectangle())
        .task(id: [thread.rootEventId, thread.latestSender]) {
            let profile = await session.memberProfile(thread.sender, in: roomId)
            name = profile.name
            avatarUrl = profile.avatarUrl
            if let latest = thread.latestSender {
                latestName = await session.memberProfile(latest, in: roomId).name
            }
        }
    }

    /// A root sent with a persona shows the persona's name
    private var rootName: String {
        thread.persona?.displayName ?? name ?? thread.sender
    }

    private static func date(_ milliseconds: Int) -> Date {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000)
    }
}
