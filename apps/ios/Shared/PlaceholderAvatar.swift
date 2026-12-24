import SwiftUI

/// What avatars without a picture show, shared by the app and the share extension
enum PlaceholderAvatar {
    /// People: the Mudrix logo or their first letter. Rooms and spaces always show a letter.
    enum Style: String, CaseIterable { case logo, letter }

    static let defaultsKey = "avatarPlaceholder"

    /// The stored style; the upstream base calls the logo `hat`
    static func style(from raw: String?) -> Style? {
        switch raw {
        case "logo", "hat": return .logo
        case "letter": return .letter
        default: return nil
        }
    }

    /// Which of the theme's placeholder colours a key gets (FNV-1a over UTF-16 units, the same as the web)
    static func colorIndex(id: String?, name: String, count: Int = 8) -> Int {
        let key = id.flatMap { $0.isEmpty ? nil : $0 } ?? (name.isEmpty ? "?" : name)
        var hash: UInt32 = 0x811c9dc5
        for unit in key.utf16 {
            hash ^= UInt32(unit)
            hash = hash &* 0x01000193
        }
        return Int(hash % UInt32(count))
    }

    /// The first character of a name, whole (an emoji or accented letter stays one), skipping id and alias sigils
    static func letter(_ name: String) -> String {
        let trimmed = name.drop { $0.isWhitespace || "@#!+".contains($0) }
        guard let first = trimmed.first else { return "?" }
        let upper = String(first).uppercased()
        return upper.count == 1 ? upper : String(first)
    }
}

extension WZ.ThemeColors {
    /// Placeholder colours of avatars without a picture
    var avatar: [Color] { [avatarC0, avatarC1, avatarC2, avatarC3, avatarC4, avatarC5, avatarC6, avatarC7] }

    /// The placeholder colour by user or room id, or by name when there is no id
    func avatarColor(id: String?, name: String) -> Color {
        avatar[PlaceholderAvatar.colorIndex(id: id, name: name, count: avatar.count)]
    }
}
