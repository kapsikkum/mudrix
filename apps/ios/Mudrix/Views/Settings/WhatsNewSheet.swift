import SwiftUI

enum WhatsNew {
    struct Entry: Identifiable {
        let version: String
        let markdown: String
        let date: Date?
        var id: String { version }
    }

    private struct Note {
        let meta: [String: String]
        let markdown: String
    }

    private static let seenKey = "whatsNew.seen"
    // Namespaced storage key, deliberately not shaped like a translation key. The history
    // written by the unreleased first cut of the per-version record under a whatsNew-prefixed
    // key is not carried over: every released build wrote the legacy key above on every mark,
    // so migration from it loses nothing a released build ever recorded.
    private static let seenVersionsKey = "chat.mudrix.whatsNewSeenVersions"

    // <version>[.<lang>].md; a pre-release keeps its suffix: 26.12.21-next.1.md, 26.12.21-next.1.de.md
    // (the same pattern as the web's whatsNew.ts)
    private static let filePattern = try! NSRegularExpression(
        pattern: #"^(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*?)?)(?:\.([a-z]{2}))?\.md$"#)
    private static let versionPattern = try! NSRegularExpression(
        pattern: #"^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$"#)

    static func latest() -> Entry? {
        guard let folder = Bundle.main.url(forResource: "whatsnew", withExtension: nil),
              let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return nil }
        let texts: [(name: String, text: String)] = files.compactMap { file in
            guard file.pathExtension == "md", let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
            return (file.lastPathComponent, text)
        }
        // CFBundleShortVersionString is numeric only, so the full version (suffix included) is WZFullVersion
        let language = Locale.current.language.languageCode?.identifier ?? ""
        return entryFromFiles(texts, currentVersion: AppUpdates.currentFullVersion(), language: language)
    }

    static func entryFromFiles(_ files: [(name: String, text: String)], currentVersion: String, language: String) -> Entry? {
        var notes: [String: [String: Note]] = [:]
        for file in files {
            guard let parsed = parseFileName(file.name),
                  !file.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            notes[parsed.version, default: [:]][parsed.language] = parse(file.text.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        // Only a note with a usable (non-empty) body in the reader's language or the default
        // note can be shown, so an exact preview in another language, or with only empty
        // bodies, falls back to the previous usable stable instead of showing nothing
        let usable = notes.filter { byLanguage in
            byLanguage.value[language]?.markdown.isEmpty == false || byLanguage.value[""]?.markdown.isEmpty == false
        }
        guard let selected = selectVersion(from: Array(usable.keys), current: currentVersion) else { return nil }
        let fallback = usable[selected]?[""]
        func usableNote(_ note: Note?) -> Note? {
            guard let note = note, !note.markdown.isEmpty else { return nil }
            return note
        }
        guard let note = usableNote(usable[selected]?[language]) ?? usableNote(fallback) else { return nil }
        return Entry(version: selected, markdown: note.markdown, date: (note.meta["date"] ?? fallback?.meta["date"]).flatMap(day))
    }

    /// A notes file name split into the version it belongs to and its language ("" for the default note)
    struct NoteFile {
        let version: String
        let language: String
    }

    /// The version and language of a notes file name, or nil for a file that is not a note
    static func parseFileName(_ name: String) -> NoteFile? {
        let range = NSRange(name.startIndex..<name.endIndex, in: name)
        guard let match = filePattern.firstMatch(in: name, range: range) else { return nil }
        func group(_ index: Int) -> String {
            let groupRange = match.range(at: index)
            guard groupRange.location != NSNotFound, let range = Range(groupRange, in: name) else { return "" }
            return String(name[range])
        }
        return NoteFile(version: group(1), language: group(2))
    }

    /// Oldest first: base numbers, then a pre-release before its stable release (-next.2 < -next.10 < stable)
    static func compareVersions(_ a: String, _ b: String) -> Int {
        func split(_ version: String) -> (base: String, pre: String?) {
            guard let dash = version.firstIndex(of: "-") else { return (version, nil) }
            return (String(version[..<dash]), String(version[version.index(after: dash)...]))
        }
        let (baseA, preA) = split(a)
        let (baseB, preB) = split(b)
        let numbersA = baseA.split(separator: ".").map { Int($0) ?? 0 }
        let numbersB = baseB.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(numbersA.count, numbersB.count) {
            let diff = (i < numbersA.count ? numbersA[i] : 0) - (i < numbersB.count ? numbersB[i] : 0)
            if diff != 0 { return diff }
        }
        if preA != nil && preB == nil { return -1 }
        if preA == nil && preB != nil { return 1 }
        guard let preA = preA, let preB = preB else { return 0 }
        let idsA = preA.split(separator: ".")
        let idsB = preB.split(separator: ".")
        for i in 0..<max(idsA.count, idsB.count) {
            if i >= idsA.count { return -1 }
            if i >= idsB.count { return 1 }
            let x = idsA[i]
            let y = idsB[i]
            let diff: Int
            if let numericX = Int(x), let numericY = Int(y) {
                diff = numericX - numericY
            } else {
                diff = x < y ? -1 : (x > y ? 1 : 0)
            }
            if diff != 0 { return diff }
        }
        return 0
    }

    /**
     * The note this build may show: its exact version when there is one (a preview build on its own
     * -next.N note), otherwise the newest stable note older than this build. A stable build therefore
     * never shows a preview note or a note for a newer version, and a preview build without its exact
     * note falls back to the last stable, never to a newer preview.
     */
    static func selectVersion(from available: [String], current currentVersion: String) -> String? {
        if available.contains(currentVersion) { return currentVersion }
        let stable = available.filter { !$0.contains("-") }
        guard !stable.isEmpty else { return nil }
        let newestStable = stable.max { compareVersions($0, $1) < 0 }
        // A versionless build (the 0.0.0 placeholder before set-version.sh ran) shows the newest stable
        let isVersion = versionPattern.firstMatch(in: currentVersion,
                                                  range: NSRange(currentVersion.startIndex..<currentVersion.endIndex, in: currentVersion)) != nil
        guard isVersion, currentVersion != "0.0.0" else { return newestStable }
        return stable.filter { compareVersions($0, currentVersion) < 0 }.max { compareVersions($0, $1) < 0 }
    }

    private static func day(_ text: String) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    private static func parse(_ text: String) -> Note {
        let lines = text.components(separatedBy: .newlines)
        guard lines.first == "---", let end = lines.dropFirst().firstIndex(of: "---") else { return Note(meta: [:], markdown: text) }
        var meta: [String: String] = [:]
        for line in lines[1..<end] {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            if !value.isEmpty { meta[line[..<colon].trimmingCharacters(in: .whitespaces)] = value }
        }
        let markdown = lines[(end + 1)...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return Note(meta: meta, markdown: markdown)
    }

    /// Whether any seen record exists yet, in the current or the legacy single-version form
    static func hasSeenRecord(legacy: String?, stored: String?) -> Bool {
        !(legacy ?? "").isEmpty || !(stored ?? "").isEmpty
    }

    /// Every version whose notes were seen: the stored list plus the legacy single seen version
    static func seenVersions(legacy: String?, stored: String?) -> Set<String> {
        var seen = Set((stored ?? "").split(separator: ",").map(String.init))
        if let legacy = legacy, !legacy.isEmpty { seen.insert(legacy) }
        return seen
    }

    static func seenAfterMark(_ seen: Set<String>, _ version: String) -> Set<String> {
        seen.union([version])
    }

    /**
     * The seen list to persist when a legacy seen version has not reached the per-version
     * record yet, or nil when there is nothing to persist (in particular, no bogus record
     * on a first install where both keys are empty)
     */
    static func migratedSeenVersions(legacy: String?, stored: String?) -> String? {
        guard let legacy = legacy, !legacy.isEmpty else { return nil }
        if seenVersions(legacy: nil, stored: stored).contains(legacy) { return nil }
        return seenVersions(legacy: legacy, stored: stored).sorted().joined(separator: ",")
    }

    /// Nothing is new to somebody who just installed the app: the first start only remembers the version
    static var unseen: Entry? {
        let legacy = UserDefaults.standard.string(forKey: seenKey)
        let stored = UserDefaults.standard.string(forKey: seenVersionsKey)
        // Persist a legacy seen version into the per-version history at first read, even when
        // no note would show now, so a downgrade that overwrites the legacy key cannot lose it
        if let migrated = migratedSeenVersions(legacy: legacy, stored: stored) {
            UserDefaults.standard.set(migrated, forKey: seenVersionsKey)
        }
        guard let entry = latest() else { return nil }
        guard hasSeenRecord(legacy: legacy, stored: stored) else {
            markSeen(entry)
            return nil
        }
        // Per-version: a later build falling back to an already-read stable note stays silent
        return seenVersions(legacy: legacy, stored: stored).contains(entry.version) ? nil : entry
    }

    static func markSeen(_ entry: Entry) {
        let seen = seenAfterMark(seenVersions(legacy: UserDefaults.standard.string(forKey: seenKey),
                                              stored: UserDefaults.standard.string(forKey: seenVersionsKey)),
                                 entry.version)
        // The legacy key keeps the newest seen version, so an older build reads the same record
        UserDefaults.standard.set(entry.version, forKey: seenKey)
        UserDefaults.standard.set(seen.sorted().joined(separator: ","), forKey: seenVersionsKey)
    }
}

struct WhatsNewSheet: View {
    let entry: WhatsNew.Entry
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss

    private static let changelogURL = URL(string: "https://github.com/kapsikkum/mudrix/releases")!
    private static let socials: [(icon: String, label: String, url: URL)] = [
        ("ph-globe-simple-regular", "GitHub", URL(string: "https://github.com/kapsikkum/mudrix")!),
    ]

    var body: some View {
        VStack(spacing: 0) {
            header
            rule
            ScrollView {
                VStack(alignment: .leading, spacing: WZ.Space.space4) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                        lineView(line, first: index == 0)
                    }
                }
                .foregroundStyle(theme.textPrimary)
                .tint(theme.linkColor)
                .padding(WZ.Space.space7)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            rule
            footer
        }
        .background(theme.bgSecondary)
        .presentationDragIndicator(.hidden)
        .onDisappear { WhatsNew.markSeen(entry) }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: WZ.Space.space5) {
            VStack(alignment: .leading, spacing: WZ.Space.space1) {
                Text(String(localized: "whatsNew.title"))
                    .font(.wizard(WZ.FontSize.xl, .bold))
                    .foregroundStyle(theme.textPrimary)
                Text(subtitle)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
            Spacer(minLength: 0)
            Button { dismiss() } label: {
                Image("ph-x-regular")
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textMuted)
                    .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(String(localized: "common.close"))
        }
        .padding(.leading, WZ.Space.space7)
        .padding(.trailing, WZ.Space.space5)
        .padding(.vertical, WZ.Space.space6)
    }

    private var footer: some View {
        HStack(spacing: WZ.Space.space2) {
            ForEach(Self.socials, id: \.icon) { social in
                Link(destination: social.url) {
                    Image(social.icon)
                        .font(.system(size: WZ.SizeIcon.md))
                        .foregroundStyle(theme.textMuted)
                        .frame(width: WZ.Space.space9, height: WZ.Space.space9)
                }
                .accessibilityLabel(social.label)
            }
            Spacer(minLength: WZ.Space.space4)
            Link(destination: Self.changelogURL) {
                HStack(spacing: WZ.Space.space3) {
                    Text(String(localized: "whatsNew.fullChangelog"))
                    Image("ph-arrow-square-out-regular")
                }
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
                .multilineTextAlignment(.trailing)
            }
        }
        .padding(.horizontal, WZ.Space.space6)
        .padding(.vertical, WZ.Space.space4)
    }

    private var rule: some View {
        Rectangle().fill(theme.border).frame(height: WZ.BorderWidth.thin)
    }

    private var subtitle: String {
        guard let date = entry.date else { return L10n.format("whatsNew.version", entry.version) }
        return L10n.format("whatsNew.dateVersion", date.formatted(date: .long, time: .omitted), entry.version)
    }

    private var lines: [String] {
        entry.markdown.components(separatedBy: .newlines).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    }

    @ViewBuilder
    private func lineView(_ line: String, first: Bool) -> some View {
        if line.hasPrefix("#") {
            HStack(spacing: WZ.Space.space5) {
                Text(inline(line.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)))
                    .font(.wizard(WZ.FontSize.md, .bold))
                    .foregroundStyle(theme.accent)
                    .layoutPriority(1)
                Rectangle().fill(theme.border).frame(height: WZ.BorderWidth.thin).frame(minWidth: WZ.Space.space8)
            }
            .padding(.top, first ? 0 : WZ.Space.space6)
        } else if line.hasPrefix("- ") || line.hasPrefix("* ") {
            HStack(alignment: .firstTextBaseline, spacing: WZ.Space.space4) {
                Text(verbatim: "•").foregroundStyle(theme.textMuted)
                Text(inline(String(line.dropFirst(2))))
            }
            .font(.wizard(WZ.FontSize.md))
        } else {
            Text(inline(line)).font(.wizard(WZ.FontSize.md))
        }
    }

    private func inline(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
    }
}
