import Foundation

/// The name in the new/rename section prompt: what Save may act on, trimmed as it will be stored
enum RoomSectionName {
    static func normalized(_ name: String) -> String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Whether Save is enabled: a name with visible characters, and (when renaming) a different one
    static func canSave(name: String, existingName: String? = nil) -> Bool {
        let trimmed = normalized(name)
        guard !trimmed.isEmpty else { return false }
        return trimmed != existingName.map(normalized)
    }
}
