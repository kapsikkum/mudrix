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

    /// <version>[.<lang>].md; a pre-release keeps its suffix: 26.11.0-next.2.md, 26.11.0-next.2.de.md
    private static let filePattern = try? NSRegularExpression(
        pattern: #"^(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*?)?)(?:\.([a-z]{2}))?\.md$"#)

    static func latest() -> Entry? {
        guard let folder = Bundle.main.url(forResource: "whatsnew", withExtension: nil),
              let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return nil }
        var files: [String: String] = [:]
        for url in urls where url.pathExtension == "md" {
            if let text = try? String(contentsOf: url, encoding: .utf8) { files[url.lastPathComponent] = text }
        }
        return select(files: files, language: Locale.current.language.languageCode?.identifier ?? "")
    }

    /// The newest note out of file name -> contents, in `language` when it has that translation
    static func select(files: [String: String], language: String) -> Entry? {
        var notes: [String: [String: Note]] = [:]
        for (name, text) in files {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, let file = parseFileName(name) else { continue }
            notes[file.version, default: [:]][file.language] = parse(trimmed)
        }
        guard let newest = notes.keys.max(by: { compareVersions($0, $1) == .orderedAscending }) else { return nil }
        let fallback = notes[newest]?[""]
        guard let note = notes[newest]?[language] ?? fallback, !note.markdown.isEmpty else { return nil }
        return Entry(version: newest, markdown: note.markdown, date: (note.meta["date"] ?? fallback?.meta["date"]).flatMap(day))
    }

    /// The version and language ("" for the default note) of a note's file name, nil when it is not a note
    static func parseFileName(_ name: String) -> (version: String, language: String)? {
        guard let pattern = filePattern,
              let match = pattern.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)),
              let version = Range(match.range(at: 1), in: name) else { return nil }
        let language = Range(match.range(at: 2), in: name).map { String(name[$0]) } ?? ""
        return (String(name[version]), language)
    }

    /// Oldest first: base numbers, then a pre-release before its stable release (-next.2 < -next.10 < stable)
    static func compareVersions(_ a: String, _ b: String) -> ComparisonResult {
        let partsA = a.split(separator: "-", maxSplits: 1)
        let partsB = b.split(separator: "-", maxSplits: 1)
        let baseA = (partsA.first ?? "").split(separator: ".").map { Int($0) ?? 0 }
        let baseB = (partsB.first ?? "").split(separator: ".").map { Int($0) ?? 0 }
        for index in 0..<max(baseA.count, baseB.count) {
            let x = index < baseA.count ? baseA[index] : 0
            let y = index < baseB.count ? baseB[index] : 0
            if x != y { return x < y ? .orderedAscending : .orderedDescending }
        }
        let preA = partsA.count > 1 ? partsA[1].split(separator: ".") : []
        let preB = partsB.count > 1 ? partsB[1].split(separator: ".") : []
        if preA.isEmpty || preB.isEmpty {
            if !preA.isEmpty { return .orderedAscending }
            return preB.isEmpty ? .orderedSame : .orderedDescending
        }
        for index in 0..<max(preA.count, preB.count) {
            guard index < preA.count else { return .orderedAscending }
            guard index < preB.count else { return .orderedDescending }
            let x = preA[index], y = preB[index]
            if x == y { continue }
            if let numberX = Int(x), let numberY = Int(y) {
                if numberX != numberY { return numberX < numberY ? .orderedAscending : .orderedDescending }
            } else {
                return x < y ? .orderedAscending : .orderedDescending
            }
        }
        return .orderedSame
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

    /// Nothing is new to somebody who just installed the app: the first start only remembers the version
    static var unseen: Entry? {
        guard let entry = latest() else { return nil }
        guard let seen = UserDefaults.standard.string(forKey: seenKey) else {
            markSeen(entry)
            return nil
        }
        return seen == entry.version ? nil : entry
    }

    static func markSeen(_ entry: Entry) {
        UserDefaults.standard.set(entry.version, forKey: seenKey)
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
